// Class-file inspector data + bytecode instruction inventory.
//
// Turns a parsed ClassFile into a display-ready summary (members with decoded
// access flags, per-method instruction counts) and aggregates an
// opcode inventory across a package, calling out the instruction families
// the native translator refuses (monitors, jsr/ret, multianewarray) plus
// invokedynamic usage. This backs the "bytecode instruction analysis"
// panel: what the package contains vs what the selected backend accepts.

import type { ClassFile } from "./classfile";

export function accessWords(access: number): string[] {
  const words: string[] = [];
  if (access & 0x0001) words.push("public");
  if (access & 0x0002) words.push("private");
  if (access & 0x0004) words.push("protected");
  if (access & 0x0008) words.push("static");
  if (access & 0x0010) words.push("final");
  if (access & 0x0020) words.push("synchronized/super");
  if (access & 0x0040) words.push("volatile/bridge");
  if (access & 0x0080) words.push("transient/varargs");
  if (access & 0x0100) words.push("native");
  if (access & 0x0200) words.push("interface");
  if (access & 0x0400) words.push("abstract");
  if (access & 0x1000) words.push("synthetic");
  if (access & 0x2000) words.push("annotation");
  if (access & 0x4000) words.push("enum");
  return words;
}

export interface MethodSummary {
  name: string;
  descriptor: string;
  access: string;
  isStatic: boolean;
  isNative: boolean;
  isAbstract: boolean;
  hasCode: boolean;
  instructionCount: number;
}

export interface FieldSummary {
  name: string;
  descriptor: string;
  access: string;
}

export interface ClassSummary {
  name: string;
  superName: string | null;
  interfaces: string[];
  access: string;
  majorVersion: number;
  fields: FieldSummary[];
  methods: MethodSummary[];
  totalInstructions: number;
  exceptionHandlers: number;
  sourceFile: string | null;
}

export function summarizeClass(cf: ClassFile): ClassSummary {
  let total = 0;
  let handlers = 0;
  const methods: MethodSummary[] = cf.methods.map((m) => {
    total += m.instructions.length;
    handlers += m.exceptions.length;
    return {
      name: m.name,
      descriptor: m.descriptor,
      access: accessWords(m.access).join(" ") || "package-private",
      isStatic: (m.access & 0x0008) !== 0,
      isNative: (m.access & 0x0100) !== 0,
      isAbstract: (m.access & 0x0400) !== 0,
      hasCode: m.code !== null,
      instructionCount: m.instructions.length,
    };
  });
  return {
    name: cf.thisClass,
    superName: cf.superClass,
    interfaces: [...cf.interfaces],
    access: accessWords(cf.access).join(" ") || "package-private",
    majorVersion: cf.majorVersion,
    fields: cf.fields.map((f) => ({
      name: f.name,
      descriptor: f.descriptor,
      access: accessWords(f.access).join(" ") || "package-private",
    })),
    methods,
    totalInstructions: total,
    exceptionHandlers: handlers,
    sourceFile: cf.sourceFile,
  };
}

/** Opcodes the native translator refuses outright (coverage blockers). */
export const REFUSED_OPCODES = ["monitorenter", "monitorexit", "jsr", "ret", "multianewarray"] as const;

export interface InstructionInventory {
  totalInstructions: number;
  /** Top opcodes by frequency. */
  byOpcode: { opcode: string; count: number }[];
  /** Refused opcode families actually present, with affected classes. */
  refused: { opcode: string; count: number; classes: string[] }[];
  invokedynamicCount: number;
  nativeMethodCount: number;
}

export function instructionInventory(classes: Map<string, ClassFile>): InstructionInventory {
  const counts = new Map<string, number>();
  const refused = new Map<string, { count: number; classes: Set<string> }>();
  let total = 0;
  let indy = 0;
  let natives = 0;
  const refusedSet = new Set<string>(REFUSED_OPCODES);
  for (const [name, cf] of classes) {
    for (const m of cf.methods) {
      if ((m.access & 0x0100) !== 0) natives++;
      for (const ins of m.instructions) {
        total++;
        counts.set(ins.name, (counts.get(ins.name) ?? 0) + 1);
        if (ins.name === "invokedynamic") indy++;
        if (refusedSet.has(ins.name)) {
          let r = refused.get(ins.name);
          if (!r) { r = { count: 0, classes: new Set() }; refused.set(ins.name, r); }
          r.count++;
          r.classes.add(name);
        }
      }
    }
  }
  return {
    totalInstructions: total,
    byOpcode: [...counts.entries()]
      .map(([opcode, count]) => ({ opcode, count }))
      .sort((a, b) => b.count - a.count || a.opcode.localeCompare(b.opcode))
      .slice(0, 24),
    refused: [...refused.entries()]
      .map(([opcode, r]) => ({ opcode, count: r.count, classes: [...r.classes].sort().slice(0, 6) }))
      .sort((a, b) => b.count - a.count),
    invokedynamicCount: indy,
    nativeMethodCount: natives,
  };
}
