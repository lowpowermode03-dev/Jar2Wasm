// Conversion verification center.
//
// After a conversion pipeline run, these checks independently re-verify the
// produced artifact from the outside (re-opening the ZIP, re-validating the
// WASM, checking strategy consistency). "Build successful" in Jar2Wasm means
// these checks passed — not merely that some bytes were written.

import { unzipSync } from "fflate";
import { parseCentralDirectory, formatBytes } from "./zipinspect";
import { inspectWasmModule } from "./wasminfo";
import type { PackageReport } from "./analyze";
import type { Strategy } from "./output";

export type VerificationStatus = "pass" | "fail" | "warn" | "na";

export interface VerificationCheck {
  id: string;
  label: string;
  status: VerificationStatus;
  detail: string;
}

export interface VerifyInput {
  strategy: Strategy;
  report: PackageReport;
  zipBytes: Uint8Array;
  /** Translated module bytes for strategy B (null for C/D). */
  translatedWasm?: Uint8Array | null;
  translatedEntryKey?: string | null;
  /** Validated upload ceiling for the output package (bytes). */
  maxZipBytes?: number;
}

export function verifyConversion(input: VerifyInput): VerificationCheck[] {
  const checks: VerificationCheck[] = [];
  const { strategy, report, zipBytes } = input;
  const push = (id: string, label: string, status: VerificationStatus, detail: string) =>
    checks.push({ id, label, status, detail });

  // 1. Archive integrity: re-open the produced ZIP two independent ways.
  let files: Record<string, Uint8Array> | null = null;
  try {
    const cd = parseCentralDirectory(zipBytes);
    files = unzipSync(zipBytes) as Record<string, Uint8Array>;
    push("archive-integrity", "Output ZIP integrity", "pass",
      `Re-opened ${cd.entries.length} entries (${formatBytes(zipBytes.length)}); central directory and decompression agree.`);
  } catch (err) {
    push("archive-integrity", "Output ZIP integrity", "fail",
      `Output ZIP could not be re-opened: ${err instanceof Error ? err.message : String(err)}`);
  }

  // 2. Compatibility report present.
  if (files) {
    const hasReport = Boolean(files["diagnostics/compatibility-report.json"]);
    push("report-present", "Compatibility report included", hasReport ? "pass" : "fail",
      hasReport ? "diagnostics/compatibility-report.json present in package." : "diagnostics/compatibility-report.json is MISSING from the output package.");
  } else {
    push("report-present", "Compatibility report included", "na", "Skipped: output ZIP unreadable.");
  }

  // Strategy B writes wasm/application.wasm; strategy C preserves the
  // source module's original path (see lib/output.ts).
  const bEntry = files?.["wasm/application.wasm"] ? "wasm/application.wasm" : undefined;
  const cAsset = strategy === "C"
    ? (report.wasmAssets.find((w) => w.valid)?.path ?? report.wasmAssets[0]?.path)
    : undefined;
  const cEntry = cAsset && files?.[cAsset] ? cAsset : undefined;
  const wasmEntry = bEntry ?? cEntry;
  const anyWasm = files ? Object.keys(files).filter((k) => k.endsWith(".wasm")) : [];

  // 3. Executable presence matches the strategy (no faked executables for D,
  //    no missing executables for B/C).
  if (strategy === "B" || strategy === "C") {
    push("wasm-present", "WASM module present", wasmEntry ? "pass" : "fail",
      wasmEntry ? `${wasmEntry} (${formatBytes(files![wasmEntry].length)})${strategy === "C" ? " — original module path preserved" : ""}.`
        : `Strategy ${strategy} must ship a WASM module; entries found: ${anyWasm.join(", ") || "none"}.`);
  } else {
    push("wasm-present", "No executable produced (strategy D)", anyWasm.length === 0 ? "pass" : "fail",
      anyWasm.length === 0 ? "Strategy D correctly contains no .wasm executable."
        : `Strategy D package unexpectedly contains: ${anyWasm.join(", ")}.`);
  }

  // 4. WASM validity via the platform validator + module construction.
  const wasmBytes = (strategy === "B" ? input.translatedWasm : null)
    ?? (wasmEntry && files ? files[wasmEntry] : null)
    ?? (strategy === "C" && anyWasm.length > 0 && files ? files[anyWasm[0]] : null);
  if (strategy === "B" || strategy === "C") {
    if (wasmBytes) {
      const info = inspectWasmModule(wasmBytes);
      let platformOk = false;
      try {
        platformOk = WebAssembly.validate(wasmBytes as BufferSource) && Boolean(new WebAssembly.Module(wasmBytes as BufferSource));
      } catch { platformOk = false; }
      push("wasm-valid", "WASM validates and instantiates as a module", info.valid && platformOk ? "pass" : "fail",
        info.valid && platformOk
          ? `Module compiles cleanly (${info.exports.length} exports, ${info.imports.length} imports).`
          : `WASM validation failed${info.error ? `: ${info.error}` : ""}.`);
      if (info.valid) {
        const hasMemory = info.hasMemory || info.exports.includes("memory");
        const hasEntry = info.exports.some((e) => e === "run" || e === "main" || e === "_start" || e === "start");
        push("wasm-exports", "Expected exports (memory + entry)", hasMemory && hasEntry ? "pass" : "warn",
          `memory: ${hasMemory ? "yes" : "NO"}; entry (run/main/_start): ${hasEntry ? "yes" : "no"}; exports: [${info.exports.slice(0, 8).join(", ")}${info.exports.length > 8 ? ", …" : ""}].`);
      }
    } else {
      push("wasm-valid", "WASM validates and instantiates as a module", "fail", "No WASM bytes available to validate.");
    }
  } else {
    push("wasm-valid", "WASM validates and instantiates as a module", "na", "Strategy D produces no module by design.");
    push("wasm-exports", "Expected exports (memory + entry)", "na", "Not applicable to a report-only package.");
  }

  // 5. Strategy consistency with the source analysis.
  if (strategy === "B") {
    const ok = Boolean(input.translatedWasm) && Boolean(input.translatedEntryKey ?? report.mainClass);
    push("strategy-consistency", "Strategy consistent with analysis", ok ? "pass" : "fail",
      ok ? `Entry ${input.translatedEntryKey ?? report.mainClass} translated; ${report.classCount} class(es) in source package.`
        : "Strategy B claimed but translation output or entry point is missing.");
  } else if (strategy === "C") {
    const valid = report.wasmAssets.filter((w) => w.valid).length;
    push("strategy-consistency", "Strategy consistent with analysis", valid > 0 ? "pass" : "fail",
      valid > 0 ? `${valid} valid source WASM asset(s) repackaged.` : "Strategy C claimed but the source package has no valid WASM asset.");
  } else {
    push("strategy-consistency", "Strategy consistent with analysis", "pass",
      `${report.apiFindings.filter((f) => f.severity === "blocker").length} blocker finding(s) documented in the migration plan.`);
  }

  // 6. Size sanity.
  const cap = input.maxZipBytes ?? 512 * 1024 * 1024;
  push("size-sanity", "Output size within limits", zipBytes.length <= cap ? "pass" : "fail",
    `Output ZIP is ${formatBytes(zipBytes.length)} (ceiling ${formatBytes(cap)}).`);

  return checks;
}

export function verificationSummary(checks: VerificationCheck[]): string {
  const passed = checks.filter((c) => c.status === "pass").length;
  const failed = checks.filter((c) => c.status === "fail").length;
  const warned = checks.filter((c) => c.status === "warn").length;
  return `${passed} passed, ${failed} failed, ${warned} warning(s) of ${checks.length} checks`;
}

export function verificationOk(checks: VerificationCheck[]): boolean {
  return checks.every((c) => c.status !== "fail");
}
