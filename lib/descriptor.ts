// JVM type-descriptor parsing (JVMS §4.3).

export type JvmType =
  | { kind: "byte" | "char" | "short" | "int" | "boolean"; raw: string; slots: 1; wasm: "i32" }
  | { kind: "long"; raw: string; slots: 2; wasm: "i64" }
  | { kind: "float"; raw: string; slots: 1; wasm: "f32" }
  | { kind: "double"; raw: string; slots: 2; wasm: "f64" }
  | { kind: "ref"; raw: string; slots: 1; wasm: "i32"; className?: string }
  | { kind: "void"; raw: string; slots: 0; wasm: "void" };

const PRIMS: Record<string, JvmType["kind"]> = {
  B: "byte", C: "char", S: "short", I: "int", Z: "boolean", J: "long", F: "float", D: "double",
};

export function parseType(desc: string, pos: { i: number }): JvmType {
  const ch = desc[pos.i++];
  if (ch === "V") return { kind: "void", raw: "V", slots: 0, wasm: "void" } as JvmType;
  if (ch === "L") {
    const end = desc.indexOf(";", pos.i);
    const className = desc.slice(pos.i, end);
    pos.i = end + 1;
    return { kind: "ref", raw: `L${className};`, slots: 1, wasm: "i32", className };
  }
  if (ch === "[") {
    let dims = 1;
    while (desc[pos.i] === "[") { dims++; pos.i++; }
    const start = pos.i - dims;
    // re-parse component for class name
    const inner = parseType(desc, pos);
    const raw = desc.slice(start, pos.i);
    return { kind: "ref", raw, slots: 1, wasm: "i32", className: inner.kind === "ref" ? `[${inner.raw}` : raw };
  }
  const kind = PRIMS[ch];
  if (!kind) throw new Error(`Bad type descriptor '${ch}' in '${desc}'`);
  if (kind === "long") return { kind, raw: ch, slots: 2, wasm: "i64" };
  if (kind === "double") return { kind, raw: ch, slots: 2, wasm: "f64" };
  if (kind === "float") return { kind, raw: ch, slots: 1, wasm: "f32" };
  return { kind: kind as "int", raw: ch, slots: 1, wasm: "i32" };
}

export interface MethodDescriptor {
  params: JvmType[];
  returns: JvmType;
  /** JVM local-slot count for params (long/double occupy 2). */
  paramSlots: number;
  raw: string;
}

export function parseMethodDescriptor(desc: string): MethodDescriptor {
  if (!desc.startsWith("(")) throw new Error(`Bad method descriptor '${desc}'`);
  const pos = { i: 1 };
  const params: JvmType[] = [];
  let paramSlots = 0;
  while (desc[pos.i] !== ")") {
    const t = parseType(desc, pos);
    params.push(t);
    paramSlots += t.slots;
  }
  pos.i++; // ')'
  const returns = parseType(desc, pos);
  return { params, returns, paramSlots, raw: desc };
}

export function parseFieldDescriptor(desc: string): JvmType {
  const pos = { i: 0 };
  return parseType(desc, pos);
}

/** Number of JVM operand-stack slots a value of this type occupies (uniform model: always 1 for simulation except we keep JVM semantics for dup2 etc.). */
export function stackSlots(t: JvmType): number {
  return t.kind === "void" ? 0 : 1; // our translator spills each value into one 8-byte slot
}

/** True for reference types (objects and arrays). */
export function isRef(t: JvmType): boolean {
  return t.kind === "ref";
}

/** Internal class name for a ref type, or null for primitives. */
export function refClassName(t: JvmType): string | null {
  if (t.kind !== "ref") return null;
  if (t.raw.startsWith("[")) return t.raw;
  return t.className ?? null;
}

/** Human readable Java type for reports. */
export function humanType(t: JvmType): string {
  switch (t.kind) {
    case "byte": return "byte";
    case "char": return "char";
    case "short": return "short";
    case "int": return "int";
    case "boolean": return "boolean";
    case "long": return "long";
    case "float": return "float";
    case "double": return "double";
    case "void": return "void";
    case "ref": {
      if (t.raw.startsWith("[")) {
        let dims = 0;
        while (t.raw[dims] === "[") dims++;
        const inner = humanType(parseFieldDescriptor(t.raw.slice(dims)));
        return inner + "[]".repeat(dims);
      }
      return (t.className ?? "?").replace(/\//g, ".");
    }
  }
}

export function bytecodeMajorToJava(major: number): string {
  if (major <= 45) return "Java 1.1";
  if (major <= 49) return `Java 1.${major - 44}`;
  return `Java ${major - 44}`;
}
