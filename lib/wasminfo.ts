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

export interface WasmSectionInfo {
  id: number;
  name: string;
  /** Section payload size in bytes (excluding id and size fields). */
  size: number;
  /** Entry count for count-prefixed sections (import/function/memory/table/code), when parsed. */
  count?: number;
}

export interface WasmDeepInfo extends WasmModuleInfo {
  sections: WasmSectionInfo[];
  importedFunctions: number;
  definedFunctions: number;
  memoryCount: number;
  hasSharedMemory: boolean;
}

const SECTION_NAMES: Record<number, string> = {
  0: "custom", 1: "type", 2: "import", 3: "function", 4: "table",
  5: "memory", 6: "global", 7: "export", 8: "start", 9: "element", 10: "code", 11: "data", 12: "datacount",
};

function readUleb(bytes: Uint8Array, pos: { i: number }): number {
  let result = 0;
  let shift = 0;
  for (;;) {
    if (pos.i >= bytes.length) throw new Error("unexpected EOF in section header");
    const b = bytes[pos.i++];
    result |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) break;
    shift += 7;
    if (shift > 28) throw new Error("section size varuint too large");
  }
  return result >>> 0;
}

/**
 * Parse the module's section table (id/size/count only — no validation of
 * section contents, which remains WebAssembly.Module's job) so the UI can
 * show where the bytes went and how many functions/memories are declared.
 */
export function inspectWasmModuleDeep(bytes: Uint8Array): WasmDeepInfo {
  const base = inspectWasmModule(bytes);
  const deep: WasmDeepInfo = {
    ...base, sections: [], importedFunctions: 0, definedFunctions: 0,
    memoryCount: 0, hasSharedMemory: false,
  };
  if (!base.valid && (bytes.length < 8 || !MAGIC.every((b, i) => bytes[i] === b))) return deep;
  try {
    const pos = { i: 8 };
    while (pos.i < bytes.length) {
      const id = readUleb(bytes, pos);
      const size = readUleb(bytes, pos);
      const start = pos.i;
      const entry: WasmSectionInfo = { id, name: SECTION_NAMES[id] ?? `unknown-${id}`, size };
      if (id === 2 || id === 3 || id === 4 || id === 5 || id === 9 || id === 10 || id === 11) {
        const save = pos.i;
        try { entry.count = readUleb(bytes, pos); } catch { pos.i = save; }
      }
      if (id === 5 && entry.count !== undefined) {
        deep.memoryCount = entry.count;
        // Memory entries: limits flags (bit0 hasMax, bit1 shared, bit2 mem64), min, [max]
        try {
          let p = pos.i;
          const holder = { i: p };
          // skip entries to look for a shared flag
          for (let k = 0; k < entry.count; k++) {
            const flags = readUleb(bytes, holder);
            if (flags & 0x02) deep.hasSharedMemory = true;
            readUleb(bytes, holder); // min
            if (flags & 0x01) readUleb(bytes, holder); // max
          }
          p = holder.i;
          void p;
        } catch { /* counts already recorded */ }
      }
      if (id === 3) deep.definedFunctions = entry.count ?? 0;
      if (id === 2) {
        // imported functions: entries whose kind byte is 0x00 — count fields cheaply
        try {
          const holder = { i: pos.i };
          const count = entry.count ?? 0;
          let fns = 0;
          const utf8len = () => { const n = readUleb(bytes, holder); holder.i += n; };
          for (let k = 0; k < count; k++) {
            utf8len(); utf8len();
            const kind = bytes[holder.i++];
            if (kind === 0x00) { fns++; readUleb(bytes, holder); }
            else if (kind === 0x01) { holder.i++; const fl = readUleb(bytes, holder); readUleb(bytes, holder); if (fl & 1) readUleb(bytes, holder); }
            else if (kind === 0x02) { const fl = readUleb(bytes, holder); readUleb(bytes, holder); if (fl & 1) readUleb(bytes, holder); }
            else if (kind === 0x03) { holder.i += 2; }
            else break;
          }
          deep.importedFunctions = fns;
        } catch { /* keep 0 */ }
      }
      deep.sections.push(entry);
      pos.i = start + size;
    }
  } catch {
    // Section-table parse is best-effort diagnostics; validity verdict above stands.
  }
  return deep;
}
