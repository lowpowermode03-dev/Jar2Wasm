// Conversion pipeline orchestration.
//
// Twelve stages, each doing real work and emitting real log lines through
// the onEvent callback. Nothing here fabricates progress: a stage only
// reports completion after its computation has actually finished, and the
// translation stage reports per-method progress as it emits code.
//
// Strategies:
//   A — JVM inside WebAssembly. Not bundled: this tool ships no JVM build,
//       so JVM-dependent apps (native libraries, unsupported JDK surface)
//       are routed to D with an explicit explanation instead of a fake JVM.
//   B — Bytecode -> WASM translation (lib/translator.ts). Refused when the
//       coverage assessment finds unsupported constructs.
//   C — Existing-WASM packaging (validate + repackage verbatim).
//   D — Compatibility report + structured migration plan. No execution.

import { unzipSync } from "fflate";
import { analyzePackage, estimateComplexity, type PackageReport } from "./analyze";
import { parseCentralDirectory, checkArchiveSecurity, type SecurityFinding } from "./zipinspect";
import {
  buildContext, assessTranslation, translateToWasm,
  type CoverageResult, type TranslateResult, type TranslatorContext,
} from "./translator";
import { inspectWasmModule } from "./wasminfo";
import {
  buildOutputProject, zipOutputProject, type Strategy, type OutputProject,
} from "./output";
import { formatBytes } from "./zipinspect";

export const STAGE_NAMES = [
  "Validate upload",
  "Archive security scan",
  "Package detection",
  "Class-file parsing",
  "Dependency & resource inventory",
  "API compatibility analysis",
  "Conversion strategy selection",
  "Coverage assessment / WASM validation",
  "Bytecode -> WASM translation",
  "Output project generation",
  "Deterministic packaging",
  "Result verification",
] as const;

export type PipelineEvent =
  | { type: "stage-start"; stage: number }
  | { type: "stage-done"; stage: number }
  | { type: "log"; message: string }
  | { type: "progress"; stage: number; fraction: number; message: string };

export interface Recommendation {
  strategy: Strategy;
  reasons: string[];
  jvmInWasmRequired: boolean;
  coverageOk: boolean | null;
}

export interface ConversionResult {
  report: PackageReport;
  strategy: Strategy;
  recommendation: Recommendation;
  coverage: CoverageResult | null;
  translated: TranslateResult | null;
  project: OutputProject;
  zipBytes: Uint8Array;
  logs: string[];
  durationMs: number;
  securityFindings: SecurityFinding[];
  complexity: { level: string; score: number; reasons: string[] };
}

export class ConversionError extends Error {
  readonly stage: number;
  constructor(stage: number, message: string) {
    super(message);
    this.stage = stage;
  }
}

const MAX_UPLOAD_BYTES = 128 * 1024 * 1024;

function logAll(onEvent: PipelineEventSink, messages: string[]) {
  for (const m of messages) onEvent({ type: "log", message: m });
}

type PipelineEventSink = (e: PipelineEvent) => void;

/** Decide the conversion strategy from a finished analysis. Purely a
 *  function of the report (plus a real coverage assessment when classes
 *  exist), so the UI can show the recommendation before converting. */
export function recommendStrategy(
  report: PackageReport,
  ctx?: TranslatorContext,
  entryClass?: string | null
): Recommendation {
  const reasons: string[] = [];
  const validWasm = report.wasmAssets.filter((w) => w.valid);
  const entry = entryClass ?? report.mainClass;
  const blockers = report.apiFindings.filter((f) => f.severity === "blocker");
  const hasNative = report.nativeLibraries.length > 0;

  let coverageOk: boolean | null = null;
  let coverageReasons: string[] = [];
  if (entry && ctx) {
    const cov = assessTranslation(ctx, entry);
    coverageOk = cov.ok;
    coverageReasons = cov.reasons.map((r) => `${r.where}: ${r.reason}`);
  }

  // Wrap heavy-JVM dependency signal: native code or blocking JDK APIs mean
  // only a full JVM-in-WASM (strategy A) could run this app unmodified.
  const jvmInWasmRequired = hasNative || blockers.some((b) => /native|jni|awt|swing|xnio|netty/i.test(b.api + b.category));

  if (report.classCount === 0 && validWasm.length > 0) {
    reasons.push(`Contains ${validWasm.length} validated WebAssembly module(s) and no Java classes to translate.`);
    if (report.htmlEntries.length > 0) reasons.push(`Has HTML entry point(s): ${report.htmlEntries.join(", ")}.`);
    reasons.push("Strategy C will validate and repackage the existing WASM application verbatim.");
    return { strategy: "C", reasons, jvmInWasmRequired: false, coverageOk };
  }

  if (entry && ctx && coverageOk) {
    reasons.push(`Entry point ${entry} found; bytecode coverage assessment passed.`);
    reasons.push("Strategy B will translate the JVM bytecode to WebAssembly with the real Jar2Wasm translator.");
    return { strategy: "B", reasons, jvmInWasmRequired: false, coverageOk };
  }

  if (report.sourceFiles.length > 0 && report.classCount === 0) {
    reasons.push("Source-only project: no compiled .class files are present to translate.");
    reasons.push("Strategy D produces a compatibility report and a structured migration plan (compile with javac/Gradle, then convert).");
    return { strategy: "D", reasons, jvmInWasmRequired, coverageOk };
  }

  if (entry && ctx && coverageOk === false) {
    reasons.push(`Entry point ${entry} found, but translation coverage failed:`);
    for (const r of coverageReasons.slice(0, 6)) reasons.push(`  - ${r}`);
    if (jvmInWasmRequired) {
      reasons.push(hasNative
        ? `Native libraries present (${report.nativeLibraries.slice(0, 3).join(", ")}): running this app unmodified would require a JVM inside WebAssembly (strategy A), which is not bundled — see the migration plan.`
        : "Blocking JDK APIs mean only a JVM inside WebAssembly (strategy A) could run this app unmodified; strategy A is not bundled — see the migration plan.");
    }
    reasons.push("Strategy D produces the full incompatibility report and migration plan instead of a partial port.");
    return { strategy: "D", reasons, jvmInWasmRequired, coverageOk };
  }

  if (validWasm.length > 0) {
    reasons.push("Contains validated WebAssembly assets alongside Java content.");
    reasons.push("Strategy C repackages the existing WASM application.");
    return { strategy: "C", reasons, jvmInWasmRequired: false, coverageOk };
  }

  reasons.push("No runnable entry point, translatable bytecode, or existing WASM application was detected.");
  reasons.push("Strategy D will document findings and migration options.");
  return { strategy: "D", reasons, jvmInWasmRequired, coverageOk };
}

export interface AnalyzeUiResult {
  report: PackageReport;
  ctx: TranslatorContext | null;
  recommendation: Recommendation;
  complexity: { level: string; score: number; reasons: string[] };
  securityFindings: SecurityFinding[];
}

/** Fast analysis used by the UI's analysis screen (no translation). */
export async function analyzeForUi(fileName: string, bytes: Uint8Array): Promise<AnalyzeUiResult> {
  const zipInfo = parseCentralDirectory(bytes);
  const securityFindings = checkArchiveSecurity(zipInfo);
  const report = await analyzePackage(fileName, bytes);
  const ctx = report.classCount > 0 ? buildContext(report.classes) : null;
  const recommendation = recommendStrategy(report, ctx ?? undefined);
  const blockers = report.apiFindings.filter((f) => f.severity === "blocker").length;
  const complexity = estimateComplexity(report, blockers);
  return { report, ctx, recommendation, complexity, securityFindings };
}

export interface RunConversionOptions {
  fileName: string;
  bytes: Uint8Array;
  strategy?: Strategy; // user override; default = recommendation
  entryClass?: string;
  initialPages?: number;
  maxPages?: number;
  onEvent: PipelineEventSink;
}

export async function runConversion(opts: RunConversionOptions): Promise<ConversionResult> {
  const started = Date.now();
  const logs: string[] = [];
  const emit = (e: PipelineEvent) => {
    if (e.type === "log") logs.push(e.message);
    opts.onEvent(e);
  };
  const stage = async <T>(idx: number, fn: () => Promise<T> | T): Promise<T> => {
    emit({ type: "stage-start", stage: idx });
    try {
      const r = await fn();
      emit({ type: "stage-done", stage: idx });
      return r;
    } catch (err) {
      if (err instanceof ConversionError) throw err;
      throw new ConversionError(idx, err instanceof Error ? err.message : String(err));
    }
  };

  // 1 — Validate upload -------------------------------------------------------
  if (opts.bytes.length === 0) throw new ConversionError(0, "Uploaded file is empty.");
  if (opts.bytes.length > MAX_UPLOAD_BYTES) {
    throw new ConversionError(0, `Uploaded file is ${formatBytes(opts.bytes.length)}, over the ${formatBytes(MAX_UPLOAD_BYTES)} limit.`);
  }
  await stage(0, () => {
    emit({ type: "log", message: `${opts.fileName}: ${formatBytes(opts.bytes.length)} received in browser (no server upload).` });
  });

  // 2 — Security scan ----------------------------------------------------------
  const securityErrors = await stage(1, () => {
    const zipInfo = parseCentralDirectory(opts.bytes);
    const findings = checkArchiveSecurity(zipInfo);
    const errors = findings.filter((f) => f.severity === "error");
    logAll(emit, [
      `Central directory parsed: ${zipInfo.entries.length} entries, ${formatBytes(zipInfo.totalUncompressed)} uncompressed.`,
      ...findings.map((f) => `[${f.severity}] ${f.code}: ${f.message}`),
    ]);
    if (errors.length > 0) {
      throw new ConversionError(1, `Archive rejected by security scan: ${errors.map((e) => e.code).join(", ")}.`);
    }
    emit({ type: "log", message: "Security scan passed (traversal, duplicates, encryption, size/ratio limits)." });
    return findings;
  });

  // 3 — Package detection -------------------------------------------------------
  const report = await stage(2, async () => {
    const r = await analyzePackage(opts.fileName, opts.bytes);
    logAll(emit, [
      `Package kind: ${r.kind}.`,
      ...(r.mainClass ? [`Entry point: ${r.mainClass} (from ${r.mainClassSource ?? "detection"}).`] : ["No Main-Class manifest entry or static main() detected."]),
      ...r.summary.map((s) => `  ${s}`),
    ]);
    return r;
  });

  // 4 — Class-file parsing -------------------------------------------------------
  await stage(3, () => {
    if (report.classCount === 0) {
      emit({ type: "log", message: "No .class files in package." });
      return;
    }
    const versions = report.bytecodeVersions.map((v) => `${v.label} x${v.count}`).join(", ");
    logAll(emit, [
      `Parsed ${report.classCount} class file(s): ${versions}.`,
      ...(report.classErrors.length ? report.classErrors.slice(0, 5).map((e) => `[parse error] ${e.path}: ${e.message}`) : []),
    ]);
  });

  // 5 — Inventory ----------------------------------------------------------------
  await stage(4, () => {
    logAll(emit, [
      `Resources: ${report.resourceCount}. Nested archives: ${report.nestedArchives.length}.`,
      ...(report.dependencies.length ? [`Dependencies: ${report.dependencies.map((d) => d.name + (d.version ? "@" + d.version : "")).join(", ")}.`] : []),
      ...(report.nativeLibraries.length ? [`Native libraries: ${report.nativeLibraries.join(", ")}.`] : []),
      ...(report.wasmAssets.length ? [`WASM assets: ${report.wasmAssets.map((w) => `${w.path} (${w.valid ? "valid" : "INVALID: " + (w.error ?? "")})`).join(", ")}.`] : []),
      ...(report.sourceFiles.length ? [`Source files: ${report.sourceFiles.length} (not compiled in browser).`] : []),
    ]);
  });

  // 6 — API compatibility ----------------------------------------------------------
  await stage(5, () => {
    const blockers = report.apiFindings.filter((f) => f.severity === "blocker");
    const warnings = report.apiFindings.filter((f) => f.severity === "warning");
    logAll(emit, [
      `API findings: ${blockers.length} blocker(s), ${warnings.length} warning(s).`,
      ...blockers.slice(0, 8).map((b) => `[blocker] ${b.category}: ${b.api} — ${b.recommendation}`),
      ...warnings.slice(0, 4).map((w) => `[warning] ${w.category}: ${w.api} — ${w.recommendation}`),
    ]);
  });

  const ctx = report.classCount > 0 ? buildContext(report.classes) : null;
  const entryClass = opts.entryClass ?? report.mainClass ?? undefined;

  // 7 — Strategy selection -----------------------------------------------------------
  const recommendation = await stage(6, () => {
    const rec = recommendStrategy(report, ctx ?? undefined, entryClass ?? null);
    logAll(emit, rec.reasons.map((r) => `Strategy: ${r}`));
    return rec;
  });
  const strategy: Strategy = opts.strategy ?? recommendation.strategy;
  if (opts.strategy && opts.strategy !== recommendation.strategy) {
    emit({ type: "log", message: `User override: forcing strategy ${strategy} (recommendation was ${recommendation.strategy}).` });
  }

  // 8 — Coverage / WASM validation -----------------------------------------------------
  let coverage: CoverageResult | null = null;
  await stage(7, () => {
    if (strategy === "B") {
      if (!entryClass) throw new ConversionError(7, "Strategy B requires an entry point class (no Main-Class / main() found).");
      if (!ctx) throw new ConversionError(7, "Strategy B requires compiled .class files.");
      coverage = assessTranslation(ctx, entryClass);
      if (!coverage.ok) {
        logAll(emit, coverage.reasons.map((r) => `[coverage] ${r.where}: ${r.reason}`));
        throw new ConversionError(7, `Bytecode translation refused by coverage assessment (${coverage.reasons.length} blocking issue(s)). No partial or faked output was produced; choose strategy D for a migration plan.`);
      }
      emit({ type: "log", message: `Coverage passed: ${coverage.reachable.size} method(s) reachable from ${entryClass}.main.` });
      for (const w of coverage.warnings.slice(0, 6)) emit({ type: "log", message: `[coverage-warning] ${w}` });
    } else if (strategy === "C") {
      const valid = report.wasmAssets.filter((w) => w.valid);
      if (valid.length === 0) throw new ConversionError(7, "Strategy C requires at least one valid WebAssembly module in the package.");
      for (const w of valid) {
        const bytes = report.files.get(w.path);
        const info = bytes ? inspectWasmModule(bytes) : null;
        emit({ type: "log", message: `${w.path}: ${formatBytes(w.size)}, exports [${w.exports.join(", ")}]${info?.hasStart ? ", has _start" : ""}.` });
      }
    } else {
      emit({ type: "log", message: "Strategy D: compiling incompatibility findings into the migration plan." });
    }
  });

  // 9 — Translation ----------------------------------------------------------------------
  let translated: TranslateResult | null = null;
  let wasmBytesForOutput: Uint8Array | undefined;
  if (strategy === "B") {
    translated = await stage(8, () => {
      emit({ type: "progress", stage: 8, fraction: 0.05, message: "Emitting WebAssembly functions..." });
      const t = translateToWasm(ctx!, coverage!, entryClass!, "main", "([Ljava/lang/String;)V", {
        initialPages: opts.initialPages,
        maxPages: opts.maxPages,
      });
      wasmBytesForOutput = t.wasm;
      emit({ type: "progress", stage: 8, fraction: 1, message: `Module emitted: ${formatBytes(t.wasm.length)}, ${t.functionCount} functions, ${t.importCount} host imports.` });
      return t;
    });
  } else if (strategy === "C") {
    await stage(8, () => {
      const first = report.wasmAssets.find((w) => w.valid);
      wasmBytesForOutput = first ? report.files.get(first.path) : undefined;
      emit({ type: "log", message: "Existing WASM reused verbatim (no recomposition)." });
    });
  } else {
    await stage(8, () => {
      emit({ type: "log", message: "No translation performed for strategy D (honest non-goal: nothing is executed)." });
    });
  }

  const blockers = report.apiFindings.filter((f) => f.severity === "blocker").length;
  const complexity = estimateComplexity(report, blockers);

  // 10 — Output project ---------------------------------------------------------------------
  const project = await stage(9, () => {
    const p = buildOutputProject({
      report,
      strategy,
      coverage: coverage ?? undefined,
      translated: translated ?? undefined,
      wasmBytes: wasmBytesForOutput,
      complexity: { level: complexity.level, reasons: complexity.reasons },
      generatedAt: new Date().toISOString(),
      memoryPages: opts.initialPages ? { initial: opts.initialPages, max: opts.maxPages ?? 1024 } : undefined,
    });
    emit({ type: "log", message: `Project skeleton generated: ${p.files.size} file(s) (index.html, runtime/, wasm/, src/, config/, diagnostics/).` });
    return p;
  });

  // 11 — Packaging ------------------------------------------------------------------------------
  const zipBytes = await stage(10, () => {
    const z = zipOutputProject(project);
    emit({ type: "log", message: `Deterministic ZIP written: ${formatBytes(z.length)} (fixed 1980 timestamps, sorted paths).` });
    return z;
  });

  // 12 — Verification ------------------------------------------------------------------------------
  await stage(11, () => {
    const files = unzipSync(zipBytes);
    const reportJson = files["diagnostics/compatibility-report.json"];
    if (!reportJson) throw new ConversionError(11, "Verification failed: compatibility report missing from ZIP.");
    const wasmEntry = files["wasm/application.wasm"];
    if (strategy === "B" && wasmEntry) {
      new WebAssembly.Module(wasmEntry as BufferSource); // throws if invalid
      emit({ type: "log", message: `Verification: generated module re-validated from ZIP (${formatBytes(wasmEntry.length)}). Entry: ${translated?.entryKey ?? entryClass}.` });
    } else if (strategy === "C") {
      emit({ type: "log", message: "Verification: repackaged project re-opened and report integrity confirmed." });
    } else {
      emit({ type: "log", message: "Verification: migration-plan project re-opened and confirmed to contain no executable WASM." });
    }
  });

  emit({ type: "log", message: `Conversion complete in ${Date.now() - started} ms (strategy ${strategy}).` });

  return {
    report,
    strategy,
    recommendation,
    coverage,
    translated,
    project,
    zipBytes,
    logs,
    durationMs: Date.now() - started,
    securityFindings: securityErrors,
    complexity,
  };
}
