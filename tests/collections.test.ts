import { describe, it, expect } from "vitest";
import vm from "node:vm";
import { runSample, translateSample } from "./helpers";
import { translateToWasm } from "../lib/translator";
import { RUNTIME_JS_SOURCE } from "../lib/runtimeTemplate";

// Run the translated module through the *generated* standalone runtime
// (lib/runtimeTemplate.ts) instead of the TS host — parity is behaviorally
// tested for the whole TeaVM-level classlib surface.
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

// Expected output verified against a real JVM (Temurin oracle) running the
// same hand-assembled fixture. Regenerate fixtures with `npm run samples`.
const COLLECTIONS_EXPECTED = [
  "[banana, apple, cherry]", "3", "apple", "2", "true", "[apricot, apple, banana, cherry]", "true", "2101159629", "apricot", "apple", "cherry", "[apple, cherry]", "1", "cherry", "1", "[apple, fig]", "[apple, fig]", "[apple]", "[7, 5, 9]", "9", "7", "[5]", "2", "true", "true", "3", "1", "2", "9", "2", "2", "true", "2", "true", "false", "[b, a, c]", "[x, y]", "y", "[1, 2, 3]", "true", "[fig, pear]", "[c, b, a]", "[b, c, a]", "0", "[only]", "-1170105035", "63", "-5843495416241995736", "false", "0.9420735430282128", "0.7077105641365051", "4", "the", "quick", "brown", "fox", "a", "b", "c", "false", "123456799", "1728", "1048576", "41152263", "0", "1", "1", "123456779", "123456789", "x", "false", "def", "Optional[y]", "Optional.empty", "hi!", "3", "3", "104", "2", "33", "0", "abc", "42", "line", "", "l1", "l2", "-1", "120", "6", "true", "5", "[1, 2, 3]", "dflt", "keep", "npe-caught", "noelem-caught", "arith-caught", "oob-caught"
].join("\n") + "\n";

describe("TeaVM-level classlib (collections/io/util)", () => {
  it("collections.jar is fully translatable", async () => {
    const r = await runSample("collections.jar");
    expect(r.coverage.ok).toBe(true);
  });

  it("collections.jar matches the JVM oracle under the TS host", async () => {
    const r = await runSample("collections.jar");
    expect(r.output).toBe(COLLECTIONS_EXPECTED);
    expect(r.errOutput).toBe("");
  });

  it("collections.jar matches the JVM oracle under the generated runtime", async () => {
    const r = await runViaGeneratedRuntime("collections.jar");
    expect(r.out).toBe(COLLECTIONS_EXPECTED);
    expect(r.err).toBe("");
  });
});
