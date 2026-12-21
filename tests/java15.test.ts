import { describe, it, expect } from "vitest";
import vm from "node:vm";
import { runSample, translateSample } from "./helpers";
import { translateToWasm } from "../lib/translator";
import { RUNTIME_JS_SOURCE } from "../lib/runtimeTemplate";

// Java 5 (major 49) fixture: in-memory File VFS, RandomAccessFile seeks,
// URL value semantics, AWT Point/Dimension value classes, monitorenter/
// monitorexit (synchronized) as no-ops in the single-threaded runtime.
// Output below was verified against a real JVM (Temurin oracle) running
// the same hand-assembled fixture. Regenerate with `npm run samples`.
const JAVA15_EXPECTED = [
  "true", "note.txt", "data", "true", "12", "12", "hello java15", "66", "3", "2",
  "raf-done", "https", "Example.COM", "443", "/a/../b", "x=1", "frag",
  "User@Example.COM:443", "User", "https://User@Example.COM:443/a/../b?x=1#frag",
  "false", "java.awt.Point[x=4,y=3]", "4", "3", "10", "20",
  "java.awt.Dimension[width=10,height=20]", "2", "done",
].join("\n") + "\n";

async function runViaGeneratedRuntime(name: string): Promise<{ out: string; err: string }> {
  const { ctx, coverage, report } = await translateSample(name);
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

describe("Java 5 bytecode acceptance (java15.jar)", () => {
  it("is fully translatable at major version 49", async () => {
    const r = await runSample("java15.jar");
    expect(r.coverage.ok).toBe(true);
  });

  it("matches the JVM oracle under the TS host", async () => {
    const r = await runSample("java15.jar");
    expect(r.output).toBe(JAVA15_EXPECTED);
    expect(r.errOutput).toBe("");
  });

  it("matches the JVM oracle under the generated runtime", async () => {
    const r = await runViaGeneratedRuntime("java15.jar");
    expect(r.out).toBe(JAVA15_EXPECTED);
    expect(r.err).toBe("");
  });
});
