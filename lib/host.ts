// Host function implementations for the generated WASM modules.
// These are the "env.*" imports the translator emits. The same logic is
// shipped to users as runtime/runtime.js (see runtimeTemplate.ts); a test
// verifies both paths produce identical output.

export interface HostHooks {
  write: (text: string, isErr: boolean) => void;
}

export interface HostOptions {
  classNames?: string[]; // index -> internal class name (for Object.toString)
}

const CID = {
  OBJECT: 1, STRING: 2, STRING_BUILDER: 3, INTEGER: 4, LONG: 5, FLOAT: 6, DOUBLE: 7,
  BOOLEAN: 11, CHARACTER: 12, BYTE: 13, SHORT: 14, ARRAY: -1,
};

export function javaDoubleToString(x: number): string {
  if (Number.isNaN(x)) return "NaN";
  if (x === Infinity) return "Infinity";
  if (x === -Infinity) return "-Infinity";
  if (x === 0) return Object.is(x, -0) ? "-0.0" : "0.0";
  let s = String(x);
  if (/^-?\d+$/.test(s)) s += ".0";
  else if (/^-?\d+(\.\d+)?[eE][+-]?\d+$/.test(s)) {
    // JS: 1e+21 / 1.5e-7 ; Java: 1.0E21 / 1.5E-7
    s = s.replace("e+", "E").replace("e", "E");
    const [mant, exp] = s.split("E");
    s = (mant.includes(".") ? mant : mant + ".0") + "E" + exp;
  }
  return s;
}

export function javaFloatToString(x: number): string {
  return javaDoubleToString(Math.fround(x));
}

export function createHost(
  getMemory: () => WebAssembly.Memory,
  hooks: HostHooks,
  options: HostOptions = {}
) {
  const classNames = options.classNames ?? [];
  const enc = new TextEncoder();
  const dec = new TextDecoder();

  const dv = () => new DataView(getMemory().buffer);
  const readI32 = (addr: number) => dv().getInt32(addr, true);
  const writeI32 = (addr: number, v: number) => dv().setInt32(addr, v, true);

  function alloc(size: number): number {
    const aligned = (size + 7) & ~7;
    const heapPtr = readI32(4);
    const end = heapPtr + aligned;
    const mem = getMemory();
    while (end > mem.buffer.byteLength) {
      const pages = Math.ceil((end - mem.buffer.byteLength) / 65536) || 1;
      const res = mem.grow(pages);
      if (res === -1) throw new Error("Out of memory: WASM heap cannot grow");
    }
    writeI32(4, end);
    return heapPtr;
  }

  function allocStringFromJs(s: string): number {
    const bytes = enc.encode(s);
    const bufObjSize = 4 + bytes.length;
    const buf = alloc(bufObjSize);
    writeI32(buf, bytes.length);
    new Uint8Array(getMemory().buffer).set(bytes, buf + 4);
    const obj = alloc(12);
    writeI32(obj, CID.STRING);
    writeI32(obj + 4, buf);
    return obj;
  }

  function readString(ptr: number): string {
    if (ptr === 0) return "null";
    const buf = readI32(ptr + 4);
    const len = readI32(buf);
    return dec.decode(new Uint8Array(getMemory().buffer, buf + 4, len));
  }
  function readStringOrNull(ptr: number): string | null {
    if (ptr === 0) return null;
    return readString(ptr);
  }

  function sbRead(sb: number): string {
    const buf = readI32(sb + 4);
    if (buf === 0) return "";
    const len = readI32(buf);
    return dec.decode(new Uint8Array(getMemory().buffer, buf + 4, len));
  }
  function sbWrite(sb: number, s: string): number {
    const bytes = enc.encode(s);
    let buf = readI32(sb + 4);
    const cap = buf === 0 ? 0 : readI32(buf);
    if (buf === 0 || cap < bytes.length) {
      buf = alloc(4 + bytes.length);
      writeI32(sb + 4, buf);
    }
    writeI32(buf, bytes.length);
    new Uint8Array(getMemory().buffer, buf + 4, bytes.length).set(bytes);
    writeI32(sb + 8, s.length); // char length (UTF-16 units)
    return sb;
  }

  function box(classId: number, writeValue: (ptr: number) => void): number {
    const p = alloc(16);
    writeI32(p, classId);
    writeValue(p);
    return p;
  }

  function objToString(ptr: number): number {
    if (ptr === 0) return allocStringFromJs("null");
    const cid = readI32(ptr);
    switch (cid) {
      case CID.STRING: return ptr;
      case CID.STRING_BUILDER: return allocStringFromJs(sbRead(ptr));
      case CID.INTEGER: return allocStringFromJs(String(readI32(ptr + 8)));
      case CID.LONG: return allocStringFromJs(dv().getBigInt64(ptr + 8, true).toString());
      case CID.FLOAT: return allocStringFromJs(javaFloatToString(dv().getFloat32(ptr + 8, true)));
      case CID.DOUBLE: return allocStringFromJs(javaDoubleToString(dv().getFloat64(ptr + 8, true)));
      case CID.BOOLEAN: return allocStringFromJs(readI32(ptr + 8) !== 0 ? "true" : "false");
      case CID.CHARACTER: return allocStringFromJs(String.fromCharCode(readI32(ptr + 8) & 0xffff));
      case CID.BYTE: return allocStringFromJs(String(dv().getInt8(ptr + 8)));
      case CID.SHORT: return allocStringFromJs(String(dv().getInt16(ptr + 8, true)));
      default: {
        const name = classNames[cid];
        const label = name ? name.replace(/\//g, ".") : "java.lang.Object";
        return allocStringFromJs(`${label}@${(ptr >>> 0).toString(16)}`);
      }
    }
  }

  const strBounds = (s: string, from: number, to?: number) => {
    const end = to ?? s.length;
    if (from < 0 || end < from || end > s.length) {
      throw new Error(`StringIndexOutOfBoundsException: ${from}, ${end}, ${s.length}`);
    }
  };

  const printVal = (v: string, isErr: boolean, newline: boolean) => {
    hooks.write(newline ? v + "\n" : v, isErr);
  };

  return {
    // output
    printlnString: (p: number) => printVal(readString(p), false, true),
    printString: (p: number) => printVal(readString(p), false, false),
    printlnInt: (v: number) => printVal(String(v | 0), false, true),
    printInt: (v: number) => printVal(String(v | 0), false, false),
    printlnLong: (v: bigint) => printVal(v.toString(), false, true),
    printLong: (v: bigint) => printVal(v.toString(), false, false),
    printlnDouble: (v: number) => printVal(javaDoubleToString(v), false, true),
    printDouble: (v: number) => printVal(javaDoubleToString(v), false, false),
    printlnFloat: (v: number) => printVal(javaFloatToString(v), false, true),
    printFloat: (v: number) => printVal(javaFloatToString(v), false, false),
    printlnBool: (v: number) => printVal(v !== 0 ? "true" : "false", false, true),
    printBool: (v: number) => printVal(v !== 0 ? "true" : "false", false, false),
    printlnChar: (v: number) => printVal(String.fromCharCode(v & 0xffff), false, true),
    printChar: (v: number) => printVal(String.fromCharCode(v & 0xffff), false, false),
    println0: () => printVal("", false, true),
    eprintlnString: (p: number) => printVal(readString(p), true, true),
    eprintString: (p: number) => printVal(readString(p), true, false),
    eprintlnInt: (v: number) => printVal(String(v | 0), true, true),
    eprintlnLong: (v: bigint) => printVal(v.toString(), true, true),
    eprintlnDouble: (v: number) => printVal(javaDoubleToString(v), true, true),
    eprintln0: () => printVal("", true, true),
    // strings
    strConcat: (a: number, b: number) => allocStringFromJs(readString(a) + readString(b)),
    strEquals: (a: number, b: number) => {
      const sa = readStringOrNull(a);
      if (sa === null) {
        // equals() on null receiver traps in Java before reaching host; identity for safety
        return b === 0 ? 1 : 0;
      }
      return sa === readStringOrNull(b) ? 1 : 0;
    },
    strCharAt: (a: number, i: number) => {
      const s = readString(a);
      if (i < 0 || i >= s.length) throw new Error(`StringIndexOutOfBoundsException: String index out of range: ${i}`);
      return s.charCodeAt(i);
    },
    strContains: (a: number, b: number) => (readString(a).includes(readString(b)) ? 1 : 0),
    strStartsWith: (a: number, b: number) => (readString(a).startsWith(readString(b)) ? 1 : 0),
    strEndsWith: (a: number, b: number) => (readString(a).endsWith(readString(b)) ? 1 : 0),
    strCompareTo: (a: number, b: number) => {
      const sa = readString(a); const sb = readString(b);
      if (sa === sb) return 0;
      return sa < sb ? -1 : 1;
    },
    strIndexOf: (a: number, b: number) => readString(a).indexOf(readString(b)),
    strIndexOfFrom: (a: number, b: number, from: number) => readString(a).indexOf(readString(b), Math.max(0, from | 0)),
    strIndexOfChar: (a: number, c: number) => readString(a).indexOf(String.fromCharCode(c & 0xffff)),
    strSubstring: (a: number, from: number) => {
      const s = readString(a);
      strBounds(s, from | 0);
      return allocStringFromJs(s.slice(from | 0));
    },
    strSubstring2: (a: number, from: number, to: number) => {
      const s = readString(a);
      strBounds(s, from | 0, to | 0);
      return allocStringFromJs(s.slice(from | 0, to | 0));
    },
    strTrim: (a: number) => allocStringFromJs(readString(a).replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, "")),
    strUpper: (a: number) => allocStringFromJs(readString(a).toUpperCase()),
    strLower: (a: number) => allocStringFromJs(readString(a).toLowerCase()),
    strHashCode: (a: number) => {
      const s = readString(a);
      let h = 0;
      for (let i = 0; i < s.length; i++) h = (31 * h + s.charCodeAt(i)) | 0;
      return h;
    },
    intToString: (v: number) => allocStringFromJs(String(v | 0)),
    longToString: (v: bigint) => allocStringFromJs(v.toString()),
    doubleToString: (v: number) => allocStringFromJs(javaDoubleToString(v)),
    floatToString: (v: number) => allocStringFromJs(javaFloatToString(v)),
    boolToString: (v: number) => allocStringFromJs(v !== 0 ? "true" : "false"),
    charToString: (v: number) => allocStringFromJs(String.fromCharCode(v & 0xffff)),
    parseInt: (p: number) => {
      const s = readString(p);
      if (!/^[+-]?\d+$/.test(s)) throw new Error(`NumberFormatException: For input string: "${s}"`);
      const v = BigInt(s);
      if (v > 2147483647n || v < -2147483648n) throw new Error(`NumberFormatException: For input string: "${s}"`);
      return Number(v);
    },
    parseLong: (p: number) => {
      const s = readString(p);
      if (!/^[+-]?\d+$/.test(s)) throw new Error(`NumberFormatException: For input string: "${s}"`);
      const v = BigInt(s);
      if (v > 9223372036854775807n || v < -9223372036854775808n) throw new Error(`NumberFormatException: For input string: "${s}"`);
      return v;
    },
    parseDouble: (p: number) => {
      const s = readString(p);
      const v = Number(s);
      if (s.trim() === "" || Number.isNaN(v)) throw new Error(`NumberFormatException: For input string: "${s}"`);
      return v;
    },
    boxInt: (v: number) => box(CID.INTEGER, (p) => writeI32(p + 8, v | 0)),
    boxLong: (v: bigint) => box(CID.LONG, (p) => dv().setBigInt64(p + 8, v, true)),
    boxFloat: (v: number) => box(CID.FLOAT, (p) => dv().setFloat32(p + 8, v, true)),
    boxDouble: (v: number) => box(CID.DOUBLE, (p) => dv().setFloat64(p + 8, v, true)),
    boxBool: (v: number) => box(CID.BOOLEAN, (p) => writeI32(p + 8, v !== 0 ? 1 : 0)),
    boxChar: (v: number) => box(CID.CHARACTER, (p) => writeI32(p + 8, v & 0xffff)),
    initBoxInt: (p: number, v: number) => { writeI32(p + 8, v | 0); },
    initBoxLong: (p: number, v: bigint) => { dv().setBigInt64(p + 8, v, true); },
    initBoxFloat: (p: number, v: number) => { dv().setFloat32(p + 8, v, true); },
    initBoxDouble: (p: number, v: number) => { dv().setFloat64(p + 8, v, true); },
    strInit: (dst: number, src: number) => { writeI32(dst + 4, readI32(src + 4)); },
    objToString: (p: number) => objToString(p),
    // StringBuilder
    sbNew: () => {
      const p = alloc(32);
      writeI32(p, CID.STRING_BUILDER);
      writeI32(p + 4, 0); writeI32(p + 8, 0); writeI32(p + 12, 0);
      return p;
    },
    sbInitStr: (sb: number, s: number) => { sbWrite(sb, readString(s)); },
    sbAppendStr: (sb: number, s: number) => sbWrite(sb, sbRead(sb) + readString(s)),
    sbAppendInt: (sb: number, v: number) => sbWrite(sb, sbRead(sb) + String(v | 0)),
    sbAppendLong: (sb: number, v: bigint) => sbWrite(sb, sbRead(sb) + v.toString()),
    sbAppendChar: (sb: number, v: number) => sbWrite(sb, sbRead(sb) + String.fromCharCode(v & 0xffff)),
    sbAppendBool: (sb: number, v: number) => sbWrite(sb, sbRead(sb) + (v !== 0 ? "true" : "false")),
    sbAppendDouble: (sb: number, v: number) => sbWrite(sb, sbRead(sb) + javaDoubleToString(v)),
    sbAppendFloat: (sb: number, v: number) => sbWrite(sb, sbRead(sb) + javaFloatToString(v)),
    sbToString: (sb: number) => allocStringFromJs(sbRead(sb)),
    sbCharAt: (sb: number, i: number) => {
      const s = sbRead(sb);
      if (i < 0 || i >= s.length) throw new Error(`StringIndexOutOfBoundsException: String index out of range: ${i}`);
      return s.charCodeAt(i);
    },
    emptyStringArray: () => {
      const p = alloc(12);
      writeI32(p, CID.ARRAY);
      writeI32(p + 4, 0);
      writeI32(p + 8, CID.STRING);
      return p;
    },
    mathMaxF: (a: number, b: number) => Math.max(a, b),
    mathMinF: (a: number, b: number) => Math.min(a, b),
    mathMaxD: (a: number, b: number) => Math.max(a, b),
    mathMinD: (a: number, b: number) => Math.min(a, b),
    mathPow: (a: number, b: number) => Math.pow(a, b),
  };
}

export type HostFunctionTable = ReturnType<typeof createHost>;
