import { describe, it, expect } from "vitest";
import { writeFileSync } from "node:fs";
import vm from "node:vm";
import { HOST_IMPORTS } from "../lib/translator";
import { createHost } from "../lib/host";
import { RUNTIME_JS_SOURCE } from "../lib/runtimeTemplate";

// The module's import table is generated from HOST_IMPORTS; both host
// implementations (TS host for previews/tests, standalone JS runtime for
// generated projects) must provide every entry or instantiation fails
// with a LinkError. This test keeps the three lists in sync.
describe("host import table sync (translator <-> host.ts <-> runtimeTemplate)", () => {
  it("every HOST_IMPORTS entry is implemented by both hosts", () => {
    const memory = new WebAssembly.Memory({ initial: 2 });
    const hooks = { write: () => {} };
    const host = createHost(() => memory, hooks, { classNames: [] }) as Record<string, unknown>;
    const sandbox: Record<string, unknown> = { console, TextEncoder, TextDecoder, BigInt };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(RUNTIME_JS_SOURCE, sandbox);
    const rt = (sandbox as { Jar2WasmRuntime: { createHost: (g: () => WebAssembly.Memory, h: object, o: object) => Record<string, unknown> } }).Jar2WasmRuntime;
    const rtHost = rt.createHost(() => memory, hooks, { classNames: [] });
    expect(HOST_IMPORTS.length).toBeGreaterThan(140);
    const seen = new Set<string>();
    for (const spec of HOST_IMPORTS) {
      expect(seen.has(spec.name), `duplicate import ${spec.name}`).toBe(false);
      seen.add(spec.name);
      expect(typeof host[spec.name], `host.ts missing ${spec.name}`).toBe("function");
      expect(typeof rtHost[spec.name], `runtimeTemplate missing ${spec.name}`).toBe("function");
    }
  });

  it("generated runtime source is syntactically valid JS", () => {
    const file = "/tmp/jar2wasm-runtime-check.js";
    writeFileSync(file, RUNTIME_JS_SOURCE);
    expect(RUNTIME_JS_SOURCE).toContain("Jar2WasmRuntime");
    // vm.Script parses without executing network/DOM code paths beyond definitions.
    expect(() => new vm.Script(RUNTIME_JS_SOURCE)).not.toThrow();
  });
});
