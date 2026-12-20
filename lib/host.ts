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
        const th = throwableLabel(ptr);
        if (th !== null) return allocStringFromJs(th);
        const name = classNames[cid];
        const label = name ? name.replace(/\//g, ".") : "java.lang.Object";
        return allocStringFromJs(`${label}@${(ptr >>> 0).toString(16)}`);
      }
    }
  }

  function throwableLabel(ptr: number): string | null {
    const cid = readI32(ptr);
    const name = classNames[cid];
    if (!name) return null;
    const simple = name.slice(name.lastIndexOf("/") + 1);
    if (simple === "Throwable" || simple.endsWith("Exception") || simple.endsWith("Error")) {
      const dotted = name.replace(/\//g, ".");
      const msgPtr = readI32(ptr + 4);
      if (msgPtr !== 0) {
        const msg = readStringOrNull(msgPtr);
        if (msg) return `${dotted}: ${msg}`;
      }
      return dotted;
    }
    return null;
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

  // --- TeaVM-inspired classlib support helpers (append-only HOST_IMPORTS;
  // keep in sync with lib/translator.ts and lib/runtimeTemplate.ts) ---
  function readCharArray(ptr: number): string {
    const len = readI32(ptr + 4);
    const mem = new Uint8Array(getMemory().buffer);
    let out = "";
    for (let i = 0; i < len; i++) {
      const off = ptr + 12 + i * 2;
      out += String.fromCharCode(mem[off] | (mem[off + 1] << 8));
    }
    return out;
  }
  function allocCharArrayFromJs(str: string): number {
    const p = alloc(12 + str.length * 2);
    writeI32(p, CID.ARRAY); writeI32(p + 4, str.length); writeI32(p + 8, 5); // typecode 5 = char
    const mem = new Uint8Array(getMemory().buffer);
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      mem[p + 12 + i * 2] = c & 0xff;
      mem[p + 13 + i * 2] = (c >> 8) & 0xff;
    }
    return p;
  }
  function allocStringArrayFromJs(parts: string[]): number {
    const p = alloc(12 + parts.length * 4);
    writeI32(p, CID.ARRAY); writeI32(p + 4, parts.length); writeI32(p + 8, CID.STRING);
    for (let i = 0; i < parts.length; i++) writeI32(p + 12 + i * 4, allocStringFromJs(parts[i]));
    return p;
  }
  function intToRadix(v: number, radix: number): string {
    let r = radix | 0;
    if (r < 2 || r > 36) r = 10;
    return (v | 0).toString(r);
  }
  function longToRadix(v: bigint, radix: number): string {
    let r = radix | 0;
    if (r < 2 || r > 36) r = 10;
    return v.toString(r);
  }
  function parseRadixToBigInt(str: string, radix: number): bigint {
    function fail(): never { throw new Error(`NumberFormatException: For input string: "${str}"`); }
    if (str.length === 0) fail();
    let idx = 0;
    let neg = false;
    if (str[0] === "-") { neg = true; idx = 1; }
    else if (str[0] === "+") idx = 1;
    if (idx >= str.length) fail();
    let val = 0n;
    for (; idx < str.length; idx++) {
      const c = str.charCodeAt(idx);
      let d = -1;
      if (c >= 48 && c <= 57) d = c - 48;
      else if (c >= 97 && c <= 122) d = c - 87;
      else if (c >= 65 && c <= 90) d = c - 55;
      if (d < 0 || d >= radix) fail();
      val = val * BigInt(radix) + BigInt(d);
    }
    return neg ? -val : val;
  }
  function intBitCount(v: number): number {
    // Adapted from TeaVM TInteger.bitCount (Apache-2.0): the classic SWAR popcount.
    let i = v | 0;
    i = ((i & 0xAAAAAAAA) >>> 1) + (i & 0x55555555);
    i = ((i & 0xCCCCCCCC) >>> 2) + (i & 0x33333333);
    i = ((i & 0x70707070) >>> 4) + (i & 0x07070707);
    i = ((i & 0x0F000F00) >>> 8) + (i & 0x000F000F);
    i = ((i & 0x001F0000) >>> 16) + (i & 0x0000001F);
    return i | 0;
  }
  function longBitCount(v: bigint): number {
    let i = v & 0xffffffffffffffffn;
    let n = 0;
    while (i !== 0n) { i &= i - 1n; n++; }
    return n;
  }
  function floorDivModI(a: number, b: number): [number, number] {
    if ((b | 0) === 0) throw new Error("ArithmeticException: / by zero");
    const r0 = (a | 0) % (b | 0);
    let q = ((a | 0) - r0) / (b | 0);
    let r = r0;
    if (r !== 0 && (r < 0) !== (b < 0)) { q -= 1; r += b; }
    return [q | 0, r | 0];
  }
  function ceilDivModI(a: number, b: number): [number, number] {
    if ((b | 0) === 0) throw new Error("ArithmeticException: / by zero");
    const r0 = (a | 0) % (b | 0);
    let q = ((a | 0) - r0) / (b | 0);
    let r = r0;
    if (r !== 0 && (r < 0) === (b < 0)) { q += 1; r -= b; }
    return [q | 0, r | 0];
  }
  function floorDivModJ(a: bigint, b: bigint): [bigint, bigint] {
    if (b === 0n) throw new Error("ArithmeticException: / by zero");
    let q = a / b;
    let r = a % b;
    if (r !== 0n && (r < 0n) !== (b < 0n)) { q -= 1n; r += b; }
    return [q, r];
  }
  function ceilDivModJ(a: bigint, b: bigint): [bigint, bigint] {
    if (b === 0n) throw new Error("ArithmeticException: / by zero");
    let q = a / b;
    let r = a % b;
    if (r !== 0n && (r < 0n) === (b < 0n)) { q += 1n; r -= b; }
    return [q, r];
  }
  function mathRint(x: number): number {
    if (!Number.isFinite(x)) return x;
    const f = Math.floor(x);
    const diff = x - f;
    let r: number;
    if (diff < 0.5) r = f;
    else if (diff > 0.5) r = f + 1;
    else r = f % 2 === 0 ? f : f + 1;
    return r === 0 && x < 0 ? -0 : r;
  }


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
    // --- TeaVM-inspired classlib expansion (append-only) ---
    strLastIndexOf: (a: number, b: number) => readString(a).lastIndexOf(readString(b)),
    strLastIndexOfFrom: (a: number, b: number, from: number) => { const f = from | 0; return f < 0 ? -1 : readString(a).lastIndexOf(readString(b), f); },
    strLastIndexOfChar: (a: number, c: number) => readString(a).lastIndexOf(String.fromCharCode(c & 0xffff)),
    strLastIndexOfCharFrom: (a: number, c: number, from: number) => { const f = from | 0; return f < 0 ? -1 : readString(a).lastIndexOf(String.fromCharCode(c & 0xffff), f); },
    strIndexOfCharFrom: (a: number, c: number, from: number) => readString(a).indexOf(String.fromCharCode(c & 0xffff), Math.max(0, from | 0)),
    strEqualsIgnoreCase: (a: number, b: number) => (readString(a).toLowerCase() === readString(b).toLowerCase() ? 1 : 0),
    strReplaceChar: (a: number, oldC: number, newC: number) => allocStringFromJs(readString(a).split(String.fromCharCode(oldC & 0xffff)).join(String.fromCharCode(newC & 0xffff))),
    strReplaceSeq: (a: number, b: number, c: number) => allocStringFromJs(readString(a).split(readString(b)).join(readString(c))),
    strRepeat: (a: number, n: number) => {
      const count = n | 0;
      if (count < 0) throw new Error("IllegalArgumentException: count is negative");
      return allocStringFromJs(readString(a).repeat(count));
    },
    strSplit: (a: number, regexPtr: number) => {
      const str = readString(a);
      const pattern = readString(regexPtr);
      let parts: string[];
      try { parts = str.split(new RegExp(pattern)); }
      catch { parts = str.split(pattern); }
      if (str !== "") {
        while (parts.length > 0 && parts[parts.length - 1] === "") parts.pop();
      }
      return allocStringArrayFromJs(parts);
    },
    strToCharArray: (a: number) => allocCharArrayFromJs(readString(a)),
    strValueOfCharArray: (a: number) => allocStringFromJs(readCharArray(a)),
    strInitCharArray: (dst: number, arr: number) => {
      const o = allocStringFromJs(readCharArray(arr));
      writeI32(dst + 4, readI32(o + 4));
    },
    strInitByteArray: (dst: number, arr: number) => {
      const len = readI32(arr + 4);
      const bytes = new Uint8Array(getMemory().buffer, arr + 12, len);
      const buf = alloc(4 + len);
      writeI32(buf, len);
      new Uint8Array(getMemory().buffer, buf + 4, len).set(bytes);
      writeI32(dst + 4, buf);
    },
    sbReverse: (sb: number) => sbWrite(sb, [...sbRead(sb)].reverse().join("")),
    sbDelete: (sb: number, i: number, j: number) => {
      const str = sbRead(sb);
      const from = i | 0;
      let to = j | 0;
      if (from < 0 || from > str.length || to < from) throw new Error(`StringIndexOutOfBoundsException: ${from}, ${to}, ${str.length}`);
      if (to > str.length) to = str.length;
      return sbWrite(sb, str.slice(0, from) + str.slice(to));
    },
    sbInsertStr: (sb: number, off: number, sPtr: number) => {
      const str = sbRead(sb);
      const o = off | 0;
      if (o < 0 || o > str.length) throw new Error(`StringIndexOutOfBoundsException: String index out of range: ${o}`);
      return sbWrite(sb, str.slice(0, o) + readString(sPtr) + str.slice(o));
    },
    sbAppendCharArray: (sb: number, arr: number) => sbWrite(sb, sbRead(sb) + readCharArray(arr)),
    sbAppendSb: (sb: number, other: number) => sbWrite(sb, sbRead(sb) + sbRead(other)),
    sbSubstring: (sb: number, i: number, j: number) => { const str = sbRead(sb); strBounds(str, i | 0, j | 0); return allocStringFromJs(str.slice(i | 0, j | 0)); },
    sbSubstringFrom: (sb: number, i: number) => { const str = sbRead(sb); strBounds(str, i | 0); return allocStringFromJs(str.slice(i | 0)); },
    sbSetLength: (sb: number, n: number) => {
      const len = n | 0;
      if (len < 0) throw new Error(`IndexOutOfBoundsException: ${len}`);
      const str = sbRead(sb);
      sbWrite(sb, len <= str.length ? str.slice(0, len) : str + "\0".repeat(len - str.length));
    },
    sbInitCharArray: (sb: number, arr: number) => { sbWrite(sb, readCharArray(arr)); },
    mathSin: (a: number) => Math.sin(a),
    mathCos: (a: number) => Math.cos(a),
    mathTan: (a: number) => Math.tan(a),
    mathAsin: (a: number) => Math.asin(a),
    mathAcos: (a: number) => Math.acos(a),
    mathAtan: (a: number) => Math.atan(a),
    mathSinh: (a: number) => Math.sinh(a),
    mathCosh: (a: number) => Math.cosh(a),
    mathTanh: (a: number) => Math.tanh(a),
    mathExp: (a: number) => Math.exp(a),
    mathLog: (a: number) => Math.log(a),
    mathLog10: (a: number) => Math.log10(a),
    mathExpm1: (a: number) => Math.expm1(a),
    mathLog1p: (a: number) => Math.log1p(a),
    mathCbrt: (a: number) => Math.cbrt(a),
    mathToRadians: (a: number) => a * (Math.PI / 180),
    mathToDegrees: (a: number) => a * (180 / Math.PI),
    mathRint: (a: number) => mathRint(a),
    mathAtan2: (a: number, b: number) => Math.atan2(a, b),
    mathHypot: (a: number, b: number) => Math.hypot(a, b),
    mathFloorF: (a: number) => Math.fround(Math.floor(a)),
    mathCeilF: (a: number) => Math.fround(Math.ceil(a)),
    mathFloorDivI: (a: number, b: number) => floorDivModI(a, b)[0],
    mathFloorModI: (a: number, b: number) => floorDivModI(a, b)[1],
    mathCeilDivI: (a: number, b: number) => ceilDivModI(a, b)[0],
    mathCeilModI: (a: number, b: number) => ceilDivModI(a, b)[1],
    mathFloorDivJ: (a: bigint, b: bigint) => floorDivModJ(a, b)[0],
    mathFloorModJ: (a: bigint, b: bigint) => floorDivModJ(a, b)[1],
    mathCeilDivJ: (a: bigint, b: bigint) => ceilDivModJ(a, b)[0],
    mathCeilModJ: (a: bigint, b: bigint) => ceilDivModJ(a, b)[1],
    mathFloorDivJI: (a: bigint, b: number) => floorDivModJ(a, BigInt(b | 0))[0],
    mathFloorModJI: (a: bigint, b: number) => floorDivModJ(a, BigInt(b | 0))[1],
    mathCeilDivJI: (a: bigint, b: number) => ceilDivModJ(a, BigInt(b | 0))[0],
    mathCeilModJI: (a: bigint, b: number) => ceilDivModJ(a, BigInt(b | 0))[1],
    intToStringRadix: (v: number, r: number) => allocStringFromJs(intToRadix(v, r)),
    longToStringRadix: (v: bigint, r: number) => allocStringFromJs(longToRadix(v, r)),
    parseIntRadix: (p: number, r: number) => {
      const str = readString(p);
      const v = parseRadixToBigInt(str, r | 0);
      if (v > 2147483647n || v < -2147483648n) throw new Error(`NumberFormatException: For input string: "${str}"`);
      return Number(v);
    },
    parseLongRadix: (p: number, r: number) => {
      const str = readString(p);
      const v = parseRadixToBigInt(str, r | 0);
      if (v > 9223372036854775807n || v < -9223372036854775808n) throw new Error(`NumberFormatException: For input string: "${str}"`);
      return v;
    },
    intBitCount: (v: number) => intBitCount(v),
    longBitCount: (v: bigint) => longBitCount(v),
    intSignum: (v: number) => Math.sign(v | 0),
    longSignum: (v: bigint) => (v > 0n ? 1 : v < 0n ? -1 : 0),
    intNumberOfLeadingZeros: (v: number) => Math.clz32(v | 0),
    intNumberOfTrailingZeros: (v: number) => {
      let x = v | 0;
      if (x === 0) return 32;
      let n = 0;
      while ((x & 1) === 0) { x >>>= 1; n++; }
      return n;
    },
    longNumberOfLeadingZeros: (v: bigint) => {
      const u = v & 0xffffffffffffffffn;
      return u === 0n ? 64 : 64 - u.toString(2).length;
    },
    longNumberOfTrailingZeros: (v: bigint) => {
      let x = v & 0xffffffffffffffffn;
      if (x === 0n) return 64;
      let n = 0;
      while ((x & 1n) === 0n) { x >>= 1n; n++; }
      return n;
    },
    intToHexString: (v: number) => allocStringFromJs(((v | 0) >>> 0).toString(16)),
    intToBinaryString: (v: number) => allocStringFromJs(((v | 0) >>> 0).toString(2)),
    intToOctalString: (v: number) => allocStringFromJs(((v | 0) >>> 0).toString(8)),
    longToHexString: (v: bigint) => allocStringFromJs((v & 0xffffffffffffffffn).toString(16)),
    longToBinaryString: (v: bigint) => allocStringFromJs((v & 0xffffffffffffffffn).toString(2)),
    longToOctalString: (v: bigint) => allocStringFromJs((v & 0xffffffffffffffffn).toString(8)),
    parseFloat: (p: number) => {
      const str = readString(p).trim();
      const core = /[fFdD]$/.test(str) ? str.slice(0, -1) : str;
      const v = Number(core);
      if (core === "" || Number.isNaN(v)) throw new Error(`NumberFormatException: For input string: "${str}"`);
      return Math.fround(v);
    },
    parseBool: (p: number) => (readString(p).toLowerCase() === "true" ? 1 : 0),
    charIsDigit: (c: number) => (/^\p{Nd}$/u.test(String.fromCharCode(c & 0xffff)) ? 1 : 0),
    charIsLetter: (c: number) => (/^\p{L}$/u.test(String.fromCharCode(c & 0xffff)) ? 1 : 0),
    charIsLetterOrDigit: (c: number) => {
      const ch = String.fromCharCode(c & 0xffff);
      return (/^\p{L}$/u.test(ch) || /^\p{Nd}$/u.test(ch) ? 1 : 0);
    },
    charIsWhitespace: (c: number) => {
      const cp = c & 0xffff;
      if (cp === 0x20 || (cp >= 0x09 && cp <= 0x0d) || (cp >= 0x1c && cp <= 0x1f)) return 1;
      if (cp === 0xa0 || cp === 0x2007 || cp === 0x202f) return 0; // Java excludes non-breaking spaces
      return (/^\p{Zs}$/u.test(String.fromCharCode(cp)) || cp === 0x2028 || cp === 0x2029 ? 1 : 0);
    },
    charToUpper: (c: number) => String.fromCharCode(c & 0xffff).toUpperCase().charCodeAt(0) & 0xffff,
    charToLower: (c: number) => String.fromCharCode(c & 0xffff).toLowerCase().charCodeAt(0) & 0xffff,
    excInitMsg: (p: number, msg: number) => { writeI32(p + 4, msg | 0); },
    excInitMsg2: (p: number, msg: number) => { writeI32(p + 4, msg | 0); }, // cause argument ignored (no cause chain in this subset)
    objPrintStackTrace: (p: number) => {
      const label = throwableLabel(p);
      hooks.write((label !== null ? label : readString(objToString(p))) + "\n", true);
    },
  };
}

export type HostFunctionTable = ReturnType<typeof createHost>;
