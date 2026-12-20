// Inspect an existing WebAssembly module using the platform WebAssembly API.

export interface WasmModuleInfo {
  valid: boolean;
  error?: string;
  imports: { module: string; name: string; kind: string }[];
  exports: string[];
  hasMemory: boolean;
  hasStart: boolean;
}

const MAGIC = [0x00, 0x61, 0x73, 0x6d];

export function inspectWasmModule(bytes: Uint8Array): WasmModuleInfo {
  if (bytes.length < 8 || !MAGIC.every((b, i) => bytes[i] === b)) {
    return { valid: false, error: "Missing WASM magic bytes (\\0asm)", imports: [], exports: [], hasMemory: false, hasStart: false };
  }
  try {
    const mod = new WebAssembly.Module(bytes as BufferSource);
    const imports = WebAssembly.Module.imports(mod).map((i) => ({ module: i.module, name: i.name, kind: i.kind }));
    const exports = WebAssembly.Module.exports(mod);
    return {
      valid: true,
      imports,
      exports: exports.map((e) => e.name),
      hasMemory: exports.some((e) => e.kind === "memory"),
      hasStart: exports.some((e) => e.name === "_start" || e.name === "start"),
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      imports: [], exports: [], hasMemory: false, hasStart: false,
    };
  }
}
