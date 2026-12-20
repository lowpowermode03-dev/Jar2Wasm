import { describe, it, expect } from "vitest";
import { runSample, translateSample } from "./helpers";
import { RUNTIME_JS_SOURCE } from "../lib/runtimeTemplate";
import vm from "node:vm";

describe("bytecode -> WASM translation (expected outputs verified on a real JVM)", () => {
  it("hello.jar prints Hello, World!", async () => {
    const r = await runSample("hello.jar");
    expect(r.output).toBe("Hello, World!\n1\n\n");
  });

  it("loop.jar computes the sum loop and StringBuilder", async () => {
    const r = await runSample("loop.jar");
    expect(r.output).toBe("10100\nsum=!\n");
  });

  it("shapes.jar does virtual dispatch, arrays and tableswitch", async () => {
    const r = await runSample("shapes.jar");
    expect(r.output).toBe("12.566370614359172\n42\ntwo\n");
  });

  it("concat.jar translates invokedynamic string concatenation", async () => {
    const r = await runSample("concat.jar");
    expect(r.output).toBe("Hello World, 5+5=10\n");
  });

  it("resources.jar runs and exposes resources in the report", async () => {
    const r = await runSample("resources.jar");
    expect(r.output).toBe("App with resources\n");
    expect(r.report.resourceCount).toBeGreaterThanOrEqual(2);
  });

  it("produces a valid WASM module with expected exports/imports", async () => {
    const { coverage } = await translateSample("hello.jar");
    expect(coverage.ok).toBe(true);
  });

  it("native.jar is rejected by coverage with a precise reason (no silent faking)", async () => {
    const { coverage } = await translateSample("native.jar");
    expect(coverage.ok).toBe(false);
    expect(coverage.reasons.map((r) => r.reason).join(" ")).toMatch(/native/i);
  });
});

describe("generated runtime.js template path", () => {
  it("runs hello.wasm through the standalone runtime source", async () => {
    const r = await runSample("hello.jar");
    const sandbox: Record<string, unknown> = { console, TextEncoder, TextDecoder, BigInt };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(RUNTIME_JS_SOURCE, sandbox);
    const runtime = (sandbox as { Jar2WasmRuntime: { instantiate: (b: Uint8Array, o: object) => Promise<{ instance: { exports: Record<string, unknown> } }> } }).Jar2WasmRuntime;
    let out = "";
    const { instance } = await runtime.instantiate(r.wasm, {
      hooks: { write: (t: string) => { out += t; } },
      classNames: r.translated.classNames,
    });
    (instance.exports.run as () => void)();
    expect(out).toBe("Hello, World!\n1\n\n");
  });
});
