// Java class-file parser (JVMS §4) and bytecode instruction decoder (§6).

export interface CPClass { tag: 7; nameIndex: number }
export interface CPString { tag: 8; stringIndex: number }
export interface CPRef { tag: 9 | 10 | 11; classIndex: number; natIndex: number }
export interface CPNameAndType { tag: 12; nameIndex: number; descIndex: number }
export interface CPMethodHandle { tag: 15; kind: number; refIndex: number }
export interface CPMethodType { tag: 16; descIndex: number }
export interface CPDynamic { tag: 17 | 18; bootstrapIndex: number; natIndex: number }
export type CPEntry =
  | { tag: 1; value: string }
  | { tag: 3; value: number }
  | { tag: 4; value: number }
  | { tag: 5; value: bigint }
  | { tag: 6; value: number }
  | CPClass | CPString | CPRef | CPNameAndType | CPMethodHandle | CPMethodType | CPDynamic
  | { tag: 19 | 20; nameIndex: number }
  | null;

export interface ClassField {
  name: string;
  descriptor: string;
  access: number;
  /** ConstantValue attribute value if present (JVMS §4.7.2). */
  constantValue: number | string | bigint | null;
}

export interface TryCatch {
  startPc: number; endPc: number; handlerPc: number; catchType: number; // CP index into class, 0 = finally
}

export interface ClassMethod {
  name: string;
  descriptor: string;
  access: number;
  maxStack: number;
  maxLocals: number;
  code: Uint8Array | null;
  exceptions: TryCatch[];
  /** BootstrapMethods attribute (index 0 = first). Raw entries parsed lazily. */
  bootstrapMethods: BootstrapMethod[];
  instructions: Instruction[];
}

export interface BootstrapMethod {
  handleRefIndex: number;
  args: number[]; // CP indices
}

export interface ClassFile {
  minorVersion: number;
  majorVersion: number;
  access: number;
  thisClass: string;
  superClass: string | null;
  interfaces: string[];
  fields: ClassField[];
  methods: ClassMethod[];
  cp: CPEntry[];
  attributes: string[];
  sourceFile: string | null;
  raw: Uint8Array;
}

export const ACC_PUBLIC = 0x0001;
export const ACC_STATIC = 0x0008;
export const ACC_NATIVE = 0x0100;
export const ACC_INTERFACE = 0x0200;
export const ACC_ABSTRACT = 0x0400;
export const ACC_SYNTHETIC = 0x1000;

export function isPublic(access: number) { return (access & ACC_PUBLIC) !== 0; }
export function isStatic(access: number) { return (access & ACC_STATIC) !== 0; }
export function isNative(access: number) { return (access & ACC_NATIVE) !== 0; }

class Reader {
  private dv: DataView;
  pos = 0;
  constructor(private data: Uint8Array) {
    this.dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }
  u1() { const v = this.dv.getUint8(this.pos); this.pos += 1; return v; }
  u2() { const v = this.dv.getUint16(this.pos); this.pos += 2; return v; }
  u4() { const v = this.dv.getUint32(this.pos); this.pos += 4; return v; }
  i4() { const v = this.dv.getInt32(this.pos); this.pos += 4; return v; }
  u8() { const v = this.dv.getBigUint64(this.pos); this.pos += 8; return v; }
  bytes(n: number) { const b = this.data.subarray(this.pos, this.pos + n); this.pos += n; return b; }
  skip(n: number) { this.pos += n; }
}

const utf8Decoder = new TextDecoder("utf-8");

function decodeModifiedUtf8(bytes: Uint8Array): string {
  // Class files use modified UTF-8 (NUL as 0xC0 0x80, supplementary chars as surrogate pairs).
  // TextDecoder with fatal=false is close enough for identifiers; fix the NUL encoding.
  const fixed = new Uint8Array(bytes.length);
  let j = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0xc0 && bytes[i + 1] === 0x80) { fixed[j++] = 0; i++; }
    else fixed[j++] = bytes[i];
  }
  return utf8Decoder.decode(fixed.subarray(0, j));
}

export function parseClassFile(bytes: Uint8Array): ClassFile {
  const r = new Reader(bytes);
  const magic = r.u4();
  if (magic !== 0xcafebabe) throw new Error("Invalid class file magic");
  const minorVersion = r.u2();
  const majorVersion = r.u2();
  const cpCount = r.u2();
  const cp: CPEntry[] = new Array(cpCount).fill(null);
  for (let i = 1; i < cpCount; i++) {
    const tag = r.u1();
    switch (tag) {
      case 1: { const len = r.u2(); cp[i] = { tag: 1, value: decodeModifiedUtf8(r.bytes(len)) }; break; }
      case 3: cp[i] = { tag: 3, value: r.i4() }; break;
      case 4: { const bits = r.u4(); const buf = new Uint8Array(4); new DataView(buf.buffer).setUint32(0, bits); cp[i] = { tag: 4, value: new DataView(buf.buffer).getFloat32(0) }; break; }
      case 5: cp[i] = { tag: 5, value: r.u8() }; i++; break;
      case 6: { const hi = r.u4(); const lo = r.u4(); const buf = new Uint8Array(8); const dv = new DataView(buf.buffer); dv.setUint32(0, hi); dv.setUint32(4, lo); cp[i] = { tag: 6, value: dv.getFloat64(0) }; i++; break; }
      case 7: cp[i] = { tag: 7, nameIndex: r.u2() }; break;
      case 8: cp[i] = { tag: 8, stringIndex: r.u2() }; break;
      case 9: case 10: case 11: cp[i] = { tag: tag as 9, classIndex: r.u2(), natIndex: r.u2() }; break;
      case 12: cp[i] = { tag: 12, nameIndex: r.u2(), descIndex: r.u2() }; break;
      case 15: cp[i] = { tag: 15, kind: r.u1(), refIndex: r.u2() }; break;
      case 16: cp[i] = { tag: 16, descIndex: r.u2() }; break;
      case 17: case 18: cp[i] = { tag: tag as 18, bootstrapIndex: r.u2(), natIndex: r.u2() }; break;
      case 19: case 20: cp[i] = { tag: tag as 19, nameIndex: r.u2() }; break;
      default: throw new Error(`Unknown constant pool tag ${tag} at index ${i}`);
    }
  }

  const utf8 = (idx: number): string => {
    const e = cp[idx];
    if (!e || e.tag !== 1) throw new Error(`CP[${idx}] is not Utf8 (tag ${e?.tag})`);
    return e.value;
  };
  const className = (idx: number): string => {
    if (idx === 0) return "";
    const e = cp[idx];
    if (!e || e.tag !== 7) throw new Error(`CP[${idx}] is not Class`);
    return utf8(e.nameIndex);
  };

  const access = r.u2();
  const thisIdx = r.u2();
  const superIdx = r.u2();
  const thisClass = className(thisIdx);
  const superClass = superIdx === 0 ? null : className(superIdx);
  const ifaceCount = r.u2();
  const interfaces: string[] = [];
  for (let i = 0; i < ifaceCount; i++) interfaces.push(className(r.u2()));

  const readAttrs = (
    collect: (name: string, start: number, len: number) => void
  ) => {
    const count = r.u2();
    for (let i = 0; i < count; i++) {
      const nameIdx = r.u2();
      const len = r.u4();
      const name = utf8(nameIdx);
      collect(name, r.pos, len);
      r.skip(len);
    }
  };

  const fields: ClassField[] = [];
  const fieldCount = r.u2();
  for (let i = 0; i < fieldCount; i++) {
    const fAccess = r.u2();
    const name = utf8(r.u2());
    const descriptor = utf8(r.u2());
    let constantValue: ClassField["constantValue"] = null;
    readAttrs((aname, start, len) => {
      if (aname === "ConstantValue") {
        const saved = r.pos;
        r.pos = start;
        const idx = r.u2();
        const e = cp[idx];
        if (e) {
          if (e.tag === 3 || e.tag === 4) constantValue = e.value;
          else if (e.tag === 5) constantValue = e.value;
          else if (e.tag === 6) constantValue = e.value;
          else if (e.tag === 8) constantValue = utf8(e.stringIndex);
        }
        r.pos = saved;
      }
    });
    fields.push({ name, descriptor, access: fAccess, constantValue });
  }

  // First pass over methods needs BootstrapMethods available before decoding
  // invokedynamic; they live in class-level attributes read afterwards, so we
  // store raw method data then decode after reading class attributes.
  interface RawMethod {
    name: string; descriptor: string; access: number;
    maxStack: number; maxLocals: number; code: Uint8Array | null; exceptions: TryCatch[];
  }
  const rawMethods: RawMethod[] = [];
  const methodCount = r.u2();
  for (let i = 0; i < methodCount; i++) {
    const mAccess = r.u2();
    const name = utf8(r.u2());
    const descriptor = utf8(r.u2());
    let maxStack = 0, maxLocals = 0;
    let code: Uint8Array | null = null;
    const exceptions: TryCatch[] = [];
    readAttrs((aname, start, len) => {
      if (aname === "Code") {
        const saved = r.pos;
        r.pos = start;
        maxStack = r.u2();
        maxLocals = r.u2();
        const codeLen = r.u4();
        code = new Uint8Array(r.bytes(codeLen));
        const excCount = r.u2();
        for (let k = 0; k < excCount; k++) {
          exceptions.push({
            startPc: r.u2(), endPc: r.u2(), handlerPc: r.u2(), catchType: r.u2(),
          });
        }
        r.pos = saved;
      }
    });
    rawMethods.push({ name, descriptor, access: mAccess, maxStack, maxLocals, code, exceptions });
  }

  const attributes: string[] = [];
  let sourceFile: string | null = null;
  const bootstrapMethods: BootstrapMethod[] = [];
  readAttrs((aname, start, len) => {
    attributes.push(aname);
    if (aname === "SourceFile") {
      const saved = r.pos;
      r.pos = start;
      sourceFile = utf8(r.u2());
      r.pos = saved;
    } else if (aname === "BootstrapMethods") {
      const saved = r.pos;
      r.pos = start;
      const n = r.u2();
      for (let k = 0; k < n; k++) {
        const handleRefIndex = r.u2();
        const argc = r.u2();
        const args: number[] = [];
        for (let a = 0; a < argc; a++) args.push(r.u2());
        bootstrapMethods.push({ handleRefIndex, args });
      }
      r.pos = saved;
    }
  });

  const methods: ClassMethod[] = rawMethods.map((m) => ({
    ...m,
    bootstrapMethods,
    instructions: m.code ? decodeInstructions(m.code) : [],
  }));

  return {
    minorVersion, majorVersion, access, thisClass, superClass, interfaces,
    fields, methods, cp, attributes, sourceFile, raw: bytes,
  };
}

// ---- Constant pool helpers -------------------------------------------------

export function cpUtf8(cf: ClassFile, idx: number): string {
  const e = cf.cp[idx];
  if (!e || e.tag !== 1) throw new Error(`CP[${idx}] is not a Utf8 entry`);
  return e.value;
}

export function cpClassName(cf: ClassFile, idx: number): string {
  const e = cf.cp[idx];
  if (!e || e.tag !== 7) throw new Error(`CP[${idx}] is not a Class entry`);
  return cpUtf8(cf, e.nameIndex);
}

export function cpStringValue(cf: ClassFile, idx: number): string {
  const e = cf.cp[idx];
  if (!e || e.tag !== 8) throw new Error(`CP[${idx}] is not a String entry`);
  return cpUtf8(cf, e.stringIndex);
}

export function cpNat(cf: ClassFile, idx: number): { name: string; descriptor: string } {
  const e = cf.cp[idx];
  if (!e || e.tag !== 12) throw new Error(`CP[${idx}] is not a NameAndType entry`);
  return { name: cpUtf8(cf, e.nameIndex), descriptor: cpUtf8(cf, e.descIndex) };
}

export interface ResolvedRef {
  owner: string;
  name: string;
  descriptor: string;
  kind: "field" | "method" | "interface-method";
}

export function cpRef(cf: ClassFile, idx: number): ResolvedRef {
  const e = cf.cp[idx];
  if (!e || (e.tag !== 9 && e.tag !== 10 && e.tag !== 11)) throw new Error(`CP[${idx}] is not a member ref`);
  const nat = cpNat(cf, e.natIndex);
  return {
    owner: cpClassName(cf, e.classIndex),
    name: nat.name,
    descriptor: nat.descriptor,
    kind: e.tag === 9 ? "field" : e.tag === 10 ? "method" : "interface-method",
  };
}

// ---- Instruction decoding ---------------------------------------------------

export interface Instruction {
  offset: number;
  opcode: number;
  name: string;
  /** Raw operand bytes after the opcode (variable-length for switch/wide). */
  operands: Uint8Array;
  length: number;
}

export const OPCODES: Record<number, string> = {
  0x00: "nop", 0x01: "aconst_null", 0x02: "iconst_m1", 0x03: "iconst_0", 0x04: "iconst_1",
  0x05: "iconst_2", 0x06: "iconst_3", 0x07: "iconst_4", 0x08: "iconst_5",
  0x09: "lconst_0", 0x0a: "lconst_1", 0x0b: "fconst_0", 0x0c: "fconst_1", 0x0d: "fconst_2",
  0x0e: "dconst_0", 0x0f: "dconst_1", 0x10: "bipush", 0x11: "sipush", 0x12: "ldc", 0x13: "ldc_w",
  0x14: "ldc2_w", 0x15: "iload", 0x16: "lload", 0x17: "fload", 0x18: "dload", 0x19: "aload",
  0x1a: "iload_0", 0x1b: "iload_1", 0x1c: "iload_2", 0x1d: "iload_3",
  0x1e: "lload_0", 0x1f: "lload_1", 0x20: "lload_2", 0x21: "lload_3",
  0x22: "fload_0", 0x23: "fload_1", 0x24: "fload_2", 0x25: "fload_3",
  0x26: "dload_0", 0x27: "dload_1", 0x28: "dload_2", 0x29: "dload_3",
  0x2a: "aload_0", 0x2b: "aload_1", 0x2c: "aload_2", 0x2d: "aload_3",
  0x2e: "iaload", 0x2f: "laload", 0x30: "faload", 0x31: "daload", 0x32: "aaload",
  0x33: "baload", 0x34: "caload", 0x35: "saload",
  0x36: "istore", 0x37: "lstore", 0x38: "fstore", 0x39: "dstore", 0x3a: "astore",
  0x3b: "istore_0", 0x3c: "istore_1", 0x3d: "istore_2", 0x3e: "istore_3",
  0x3f: "lstore_0", 0x40: "lstore_1", 0x41: "lstore_2", 0x42: "lstore_3",
  0x43: "fstore_0", 0x44: "fstore_1", 0x45: "fstore_2", 0x46: "fstore_3",
  0x47: "dstore_0", 0x48: "dstore_1", 0x49: "dstore_2", 0x4a: "dstore_3",
  0x4b: "astore_0", 0x4c: "astore_1", 0x4d: "astore_2", 0x4e: "astore_3",
  0x4f: "iastore", 0x50: "lastore", 0x51: "fastore", 0x52: "dastore", 0x53: "aastore",
  0x54: "bastore", 0x55: "castore", 0x56: "sastore",
  0x57: "pop", 0x58: "pop2", 0x59: "dup", 0x5a: "dup_x1", 0x5b: "dup_x2", 0x5c: "dup2",
  0x5d: "dup2_x1", 0x5e: "dup2_x2", 0x5f: "swap",
  0x60: "iadd", 0x61: "ladd", 0x62: "fadd", 0x63: "dadd",
  0x64: "isub", 0x65: "lsub", 0x66: "fsub", 0x67: "dsub",
  0x68: "imul", 0x69: "lmul", 0x6a: "fmul", 0x6b: "dmul",
  0x6c: "idiv", 0x6d: "ldiv", 0x6e: "fdiv", 0x6f: "ddiv",
  0x70: "irem", 0x71: "lrem", 0x72: "frem", 0x73: "drem",
  0x74: "ineg", 0x75: "lneg", 0x76: "fneg", 0x77: "dneg",
  0x78: "ishl", 0x79: "lshl", 0x7a: "ishr", 0x7b: "lshr", 0x7c: "iushr", 0x7d: "lushr",
  0x7e: "iand", 0x7f: "land", 0x80: "ior", 0x81: "lor", 0x82: "ixor", 0x83: "lxor",
  0x84: "iinc",
  0x85: "i2l", 0x86: "i2f", 0x87: "i2d", 0x88: "l2i", 0x89: "l2f", 0x8a: "l2d",
  0x8b: "f2i", 0x8c: "f2l", 0x8d: "f2d", 0x8e: "d2i", 0x8f: "d2l", 0x90: "d2f",
  0x91: "i2b", 0x92: "i2c", 0x93: "i2s",
  0x94: "lcmp", 0x95: "fcmpl", 0x96: "fcmpg", 0x97: "dcmpl", 0x98: "dcmpg",
  0x99: "ifeq", 0x9a: "ifne", 0x9b: "iflt", 0x9c: "ifge", 0x9d: "ifgt", 0x9e: "ifle",
  0x9f: "if_icmpeq", 0xa0: "if_icmpne", 0xa1: "if_icmplt", 0xa2: "if_icmpge", 0xa3: "if_icmpgt", 0xa4: "if_icmple",
  0xa5: "if_acmpeq", 0xa6: "if_acmpne", 0xa7: "goto", 0xa8: "jsr", 0xa9: "ret", 0xaa: "tableswitch",
  0xab: "lookupswitch", 0xac: "ireturn", 0xad: "lreturn", 0xae: "freturn", 0xaf: "dreturn",
  0xb0: "areturn", 0xb1: "return", 0xb2: "getstatic", 0xb3: "putstatic", 0xb4: "getfield", 0xb5: "putfield",
  0xb6: "invokevirtual", 0xb7: "invokespecial", 0xb8: "invokestatic", 0xb9: "invokeinterface",
  0xba: "invokedynamic", 0xbb: "new", 0xbc: "newarray", 0xbd: "anewarray", 0xbe: "arraylength",
  0xbf: "athrow", 0xc0: "checkcast", 0xc1: "instanceof", 0xc2: "monitorenter", 0xc3: "monitorexit",
  0xc4: "wide", 0xc5: "multianewarray", 0xc6: "ifnull", 0xc7: "ifnonnull", 0xc8: "goto_w", 0xc9: "jsr_w",
};

// Operand byte-counts for fixed-length instructions (opcode not listed = 0).
const OPERAND_LEN: Record<number, number> = {};
for (const op of [0x10, 0x12, 0x15, 0x16, 0x17, 0x18, 0x19, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x84, 0xa9, 0xbc]) {
  OPERAND_LEN[op] = op === 0x84 ? 2 : 1;
}
for (const op of [0x11, 0x13, 0x14, 0x99, 0x9a, 0x9b, 0x9c, 0x9d, 0x9e, 0x9f, 0xa0, 0xa1, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xbb, 0xbd, 0xbe, 0xc0, 0xc1, 0xc6, 0xc7]) {
  OPERAND_LEN[op] = 2;
}
OPERAND_LEN[0xb9] = 4; // invokeinterface
OPERAND_LEN[0xba] = 4; // invokedynamic
OPERAND_LEN[0xc5] = 3; // multianewarray
OPERAND_LEN[0xc8] = 4; // goto_w
OPERAND_LEN[0xc9] = 4; // jsr_w
delete OPERAND_LEN[0xbe]; // arraylength has no operands

export function decodeInstructions(code: Uint8Array): Instruction[] {
  const out: Instruction[] = [];
  const dv = new DataView(code.buffer, code.byteOffset, code.byteLength);
  let offset = 0;
  while (offset < code.length) {
    const opcode = code[offset];
    const name = OPCODES[opcode] ?? `unknown_${opcode.toString(16)}`;
    let length: number;
    if (opcode === 0xaa || opcode === 0xab) {
      const pad = (4 - ((offset + 1) % 4)) % 4;
      const base = offset + 1 + pad;
      if (opcode === 0xaa) {
        const low = dv.getInt32(base + 4);
        const high = dv.getInt32(base + 8);
        const n = high - low + 1;
        if (n < 0 || n > 1_000_000) throw new Error(`Invalid tableswitch at ${offset}`);
        length = 1 + pad + 12 + n * 4;
      } else {
        const npairs = dv.getInt32(base + 4);
        if (npairs < 0 || npairs > 1_000_000) throw new Error(`Invalid lookupswitch at ${offset}`);
        length = 1 + pad + 8 + npairs * 8;
      }
    } else if (opcode === 0xc4) {
      const sub = code[offset + 1];
      length = sub === 0x84 ? 6 : 4; // wide iinc = 6, wide load/store = 4
    } else {
      length = 1 + (OPERAND_LEN[opcode] ?? 0);
    }
    if (offset + length > code.length) throw new Error(`Truncated instruction ${name} at ${offset}`);
    out.push({
      offset, opcode, name,
      operands: code.subarray(offset + 1, offset + length),
      length,
    });
    offset += length;
  }
  return out;
}

export function u2At(b: Uint8Array, i: number): number {
  return (b[i] << 8) | b[i + 1];
}
export function i2At(b: Uint8Array, i: number): number {
  const v = (b[i] << 8) | b[i + 1];
  return v >= 0x8000 ? v - 0x10000 : v;
}
export function i4At(b: Uint8Array, i: number): number {
  return (b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3];
}
