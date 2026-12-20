import { describe, it, expect } from "vitest";
import vm from "node:vm";
import { runSample, translateSample } from "./helpers";
import { translateToWasm } from "../lib/translator";
import { RUNTIME_JS_SOURCE } from "../lib/runtimeTemplate";

// Run the translated module through the *generated* standalone runtime
// (lib/runtimeTemplate.ts) instead of the TS host — this is the code path
// used by generated projects (strategy B), so parity is behaviorally tested.
async function runViaGeneratedRuntime(name: string): Promise<{ out: string; err: string }> {
  const { report, ctx, coverage } = await translateSample(name);
  const translated = translateToWasm(ctx, coverage, report.mainClass!, "main", "([Ljava/lang/String;)V");
  const sandbox: Record<string, unknown> = { console, TextEncoder, TextDecoder, BigInt };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(RUNTIME_JS_SOURCE, sandbox);
  const rt = (sandbox as { Jar2WasmRuntime: { createHost: Function } }).Jar2WasmRuntime;
  let out = "";
  let err = "";
  const holder: { memory: WebAssembly.Memory | null } = { memory: null };
  const host = rt.createHost(
    () => holder.memory,
    { write: (t: string, isErr: boolean) => { if (isErr) err += t; else out += t; } },
    { classNames: translated.classNames }
  );
  const { instance } = await WebAssembly.instantiate(translated.wasm as BufferSource, { env: host });
  holder.memory = instance.exports.memory as WebAssembly.Memory;
  (instance.exports.run as () => void)();
  return { out, err };
}

// Expected outputs verified against a real JVM (Temurin oracle) running the
// same hand-assembled fixtures. Regenerate fixtures with `npm run samples`.

const TRY_CATCH_EXPECTED =
  "5\n-1\ncaught-bounds\ncaught-npe\njava.lang.RuntimeException\nnull\ncaught-rt\ndone\n";

const CLASSLIB_EXPECTED = [
  "abc", "ABC", "2", "3", "3", "true", "a+b", "heLLo", "ababab",
  "3", "b", "115", "hi", "yAx!", "Ax", "yA",
  "0.0", "1.0", "1.4142135623730951", "0.7853981633974483", "2.718281828459045",
  "-4", "1", "4", "2.0",
  "ff", "ff", "255", "3", "-1", "27", "4",
  "ff", "5", "8", "true", "true", "65", "2.5", "true",
].join("\n") + "\n";

describe("exception translation (try/catch subset)", () => {
  it("trycatch.jar: div-by-zero, bounds, NPE and athrow are caught", async () => {
    const r = await runSample("trycatch.jar");
    expect(r.output).toBe(TRY_CATCH_EXPECTED);
    expect(r.errOutput).toBe("");
  });
});

describe("generated runtime parity (strategy B path)", () => {
  it("trycatch.jar runs identically under the standalone JS runtime", async () => {
    const r = await runViaGeneratedRuntime("trycatch.jar");
    expect(r.out).toBe(TRY_CATCH_EXPECTED);
    expect(r.err).toBe("");
  });

  it("classlib.jar runs identically under the standalone JS runtime", async () => {
    const r = await runViaGeneratedRuntime("classlib.jar");
    expect(r.out).toBe(CLASSLIB_EXPECTED);
    expect(r.err).toBe("");
  });
});

describe("TeaVM-inspired classlib expansion", () => {
  it("classlib.jar: String/SB/Math/Integer/Long/Character/Float/Boolean surface", async () => {
    const r = await runSample("classlib.jar");
    expect(r.output).toBe(CLASSLIB_EXPECTED);
    expect(r.errOutput).toBe("");
  });
});
