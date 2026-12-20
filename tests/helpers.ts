import { readFileSync } from "node:fs";
import path from "node:path";
import { analyzePackage, type PackageReport } from "../lib/analyze";
import {
  buildContext, assessTranslation, translateToWasm,
  type CoverageResult, type TranslateResult,
} from "../lib/translator";
import { createHost } from "../lib/host";

export function sampleBytes(name: string): Uint8Array {
  return new Uint8Array(readFileSync(path.join(process.cwd(), "public/samples", name)));
}

export interface RunResult {
  output: string;
  errOutput: string;
  report: PackageReport;
  coverage: CoverageResult;
  translated: TranslateResult;
  wasm: Uint8Array;
}

export async function analyzeSample(name: string): Promise<PackageReport> {
  return analyzePackage(name, sampleBytes(name));
}

export async function translateSample(name: string, entryClass?: string) {
  const report = await analyzeSample(name);
  const ctx = buildContext(report.classes);
  const main = entryClass ?? report.mainClass;
  if (!main) throw new Error(`No main class in ${name}`);
  const coverage = assessTranslation(ctx, main);
  return { report, ctx, coverage };
}

export async function runSample(name: string, entryClass?: string): Promise<RunResult> {
  const { report, ctx, coverage } = await translateSample(name, entryClass);
  if (!coverage.ok) {
    throw new Error("Coverage failed: " + coverage.reasons.map((r) => `${r.where}: ${r.reason}`).join("; "));
  }
  const translated = translateToWasm(ctx, coverage, report.mainClass!, "main", "([Ljava/lang/String;)V");
  let output = "";
  let errOutput = "";
  const holder: { memory: WebAssembly.Memory | null } = { memory: null };
  const host = createHost(
    () => holder.memory!,
    { write: (t, isErr) => { if (isErr) errOutput += t; else output += t; } },
    { classNames: translated.classNames }
  );
  const { instance } = await WebAssembly.instantiate(translated.wasm as BufferSource, { env: host });
  holder.memory = instance.exports.memory as WebAssembly.Memory;
  const run = (instance.exports.run ?? instance.exports.main) as () => void;
  run();
  return { output, errOutput, report, coverage, translated, wasm: translated.wasm };
}
