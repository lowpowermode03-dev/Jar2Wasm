// Generates the sample JAR/ZIP packages used by the web UI demo flow and by
// the automated tests. Classes are hand-assembled (no javac required) and
// are verified against a real JVM when one is available during development
// (`npm run samples` only writes files; tests exercise them through the
// Jar2Wasm translator).
//
// Run: node scripts/make-samples.mjs
import { writeFileSync, mkdirSync } from "node:fs";
import { zipSync, strToU8 } from "fflate";

const enc = new TextEncoder();
const U2 = (n) => [(n >> 8) & 0xff, n & 0xff];
const U4 = (n) => [(n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
function u32be(n) { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n >>> 0); return [...b]; }
function i64be(n) { const b = new Uint8Array(8); new DataView(b.buffer).setBigInt64(0, BigInt(n)); return [...b]; }
function f32be(n) { const b = new Uint8Array(4); new DataView(b.buffer).setFloat32(0, n); return [...b]; }
function f64be(n) { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, n); return [...b]; }

class CP {
  constructor() { this.entries = []; this.index = new Map(); }
  add(key, bytes, extra = 0) {
    if (this.index.has(key)) return this.index.get(key);
    this.entries.push(bytes);
    const idx = this.entries.length;
    this.index.set(key, idx);
    for (let i = 0; i < extra; i++) this.entries.push(null);
    return idx;
  }
  utf8(s) { const b = enc.encode(s); return this.add(`u:${s}`, [1, ...U2(b.length), ...b]); }
  clazz(name) { return this.add(`c:${name}`, [7, ...U2(this.utf8(name))]); }
  string(s) { return this.add(`s:${s}`, [8, ...U2(this.utf8(s))]); }
  nat(n, d) { return this.add(`n:${n}:${d}`, [12, ...U2(this.utf8(n)), ...U2(this.utf8(d))]); }
  fieldref(o, n, d) { return this.add(`f:${o}.${n}:${d}`, [9, ...U2(this.clazz(o)), ...U2(this.nat(n, d))]); }
  methodref(o, n, d) { return this.add(`m:${o}.${n}:${d}`, [10, ...U2(this.clazz(o)), ...U2(this.nat(n, d))]); }
  imethodref(o, n, d) { return this.add(`im:${o}.${n}:${d}`, [11, ...U2(this.clazz(o)), ...U2(this.nat(n, d))]); }
  integer(v) { return this.add(`i:${v}`, [3, ...u32be(v | 0)]); }
  float(v) { return this.add(`fl:${v}`, [4, ...f32be(v)]); }
  long(v) { return this.add(`l:${v}`, [5, ...i64be(v)], 1); }
  double(v) { return this.add(`d:${v}`, [6, ...f64be(v)], 1); }
  methodType(d) { return this.add(`mt:${d}`, [16, ...U2(this.utf8(d))]); }
  handle(kind, refIdx) { return this.add(`h:${kind}:${refIdx}`, [15, kind, ...U2(refIdx)]); }
  indy(bootIdx, natIdx) { return this.add(`indy:${bootIdx}:${natIdx}`, [18, ...U2(bootIdx), ...U2(natIdx)]); }
  bytes() {
    const out = [...U2(this.entries.length + 1)];
    for (const e of this.entries) if (e) out.push(...e);
    return out;
  }
}

// Tiny assembler with labels and label-relative branches.
class Asm {
  constructor(cp) { this.cp = cp; this.code = []; this.labels = new Map(); this.fixups = []; }
  op(...bs) { this.code.push(...bs); return this; }
  at() { return this.code.length; }
  label(name) { this.labels.set(name, this.code.length); return this; }
  branch(opcode, target) {
    const off = this.code.length;
    this.fixups.push({ off, target, size: 2 });
    this.code.push(opcode, 0, 0);
    return this;
  }
  branch32(opcode, target) {
    const off = this.code.length;
    this.fixups.push({ off, target, size: 4 });
    this.code.push(opcode, 0, 0, 0, 0);
    return this;
  }
  // tableswitch with explicit cases: cases = [{value, label}], defaultLabel
  tableswitch(low, high, entries, defaultLabel) {
    const baseOff = this.code.length; // branch offsets are relative to the opcode
    this.code.push(0xaa);
    const pad = (4 - ((this.code.length) % 4)) % 4;
    for (let i = 0; i < pad; i++) this.code.push(0);
    const pushRel = (target) => {
      this.fixups.push({ off: this.code.length, target, size: 4, base: baseOff });
      this.code.push(0, 0, 0, 0);
    };
    pushRel(defaultLabel);
    this.code.push(...u32be(low), ...u32be(high));
    for (let v = low; v <= high; v++) pushRel(entries[v - low]);
    return this;
  }
  build() {
    for (const f of this.fixups) {
      const target = this.labels.get(f.target);
      if (target === undefined) throw new Error(`Unknown label ${f.target}`);
      const base = f.base ?? f.off;
      const rel = target - base;
      if (f.size === 2) {
        this.code[f.off + 1] = (rel >> 8) & 0xff;
        this.code[f.off + 2] = rel & 0xff;
      } else {
        this.code[f.off] = (rel >>> 24) & 0xff;
        this.code[f.off + 1] = (rel >> 16) & 0xff;
        this.code[f.off + 2] = (rel >> 8) & 0xff;
        this.code[f.off + 3] = rel & 0xff;
      }
    }
    return new Uint8Array(this.code);
  }
}

// opcode helpers bound to a CP + Asm
function opsFor(cp, a) {
  const idx2 = (i) => U2(i);
  return {
    getstaticOut: () => a.op(0xb2, ...idx2(cp.fieldref("java/lang/System", "out", "Ljava/io/PrintStream;"))),
    getstaticErr: () => a.op(0xb2, ...idx2(cp.fieldref("java/lang/System", "err", "Ljava/io/PrintStream;"))),
    printlnString: () => a.op(0xb6, ...idx2(cp.methodref("java/io/PrintStream", "println", "(Ljava/lang/String;)V"))),
    printlnInt: () => a.op(0xb6, ...idx2(cp.methodref("java/io/PrintStream", "println", "(I)V"))),
    printlnLong: () => a.op(0xb6, ...idx2(cp.methodref("java/io/PrintStream", "println", "(J)V"))),
    printlnDouble: () => a.op(0xb6, ...idx2(cp.methodref("java/io/PrintStream", "println", "(D)V"))),
    println0: () => a.op(0xb6, ...idx2(cp.methodref("java/io/PrintStream", "println", "()V"))),
    ldcString: (s) => {
      const i = cp.string(s);
      if (i < 256) a.op(0x12, i); else a.op(0x13, ...idx2(i));
    },
    ldcInt: (v) => { const i = cp.integer(v); a.op(0x13, ...idx2(i)); },
    ldcLong: (v) => a.op(0x14, ...idx2(cp.long(v))),
    ldcDouble: (v) => a.op(0x14, ...idx2(cp.double(v))),
    invokeStatic: (o, n, d) => a.op(0xb8, ...idx2(cp.methodref(o, n, d))),
    invokeSpecial: (o, n, d) => a.op(0xb7, ...idx2(cp.methodref(o, n, d))),
    invokeVirtual: (o, n, d) => a.op(0xb6, ...idx2(cp.methodref(o, n, d))),
    invokeInterface: (o, n, d, count) => a.op(0xb9, ...idx2(cp.imethodref(o, n, d)), count, 0),
    newObj: (o) => a.op(0xbb, ...idx2(cp.clazz(o))),
    getfield: (o, n, d) => a.op(0xb4, ...idx2(cp.fieldref(o, n, d))),
    putfield: (o, n, d) => a.op(0xb5, ...idx2(cp.fieldref(o, n, d))),
  };
}

const ACC_PUBLIC = 0x0001, ACC_STATIC = 0x0008, ACC_SUPER = 0x0020, ACC_ABSTRACT = 0x0400, ACC_NATIVE = 0x0100;


function stackMapTypeInfo(cp, t) {
  const prim = { B: 8, C: 4, D: 3, F: 2, I: 1, J: 4, S: 8, Z: 4 };
  // note: byte/short/boolean/char are represented as Integer (1) in stack maps per JVMS 4.7.4
  if (t === "I" || t === "B" || t === "C" || t === "S" || t === "Z") return [1];
  if (t === "J") return [4];
  if (t === "F") return [2];
  if (t === "D") return [3];
  if (t === "null") return [5];
  if (t === "top") return [0];
  if (t.startsWith("L")) return [7, ...U2(cp.clazz(t.slice(1, -1)))];
  if (t.startsWith("[")) return [7, ...U2(cp.clazz(t))];
  throw new Error(`bad stackmap type ${t}`);
}
function initialFrameLocals(className, m) {
  const locals = [];
  if ((m.access & ACC_STATIC) === 0) locals.push(`L${className};`);
  const desc = m.descriptor;
  let i = desc.indexOf("(") + 1;
  while (desc[i] !== ")") {
    if (desc[i] === "L") { const e = desc.indexOf(";", i); locals.push(desc.slice(i, e + 1)); i = e + 1; }
    else if (desc[i] === "[") { let j = i; while (desc[j] === "[") j++; if (desc[j] === "L") { const e = desc.indexOf(";", j); locals.push(desc.slice(i, e + 1)); i = e + 1; } else { locals.push(desc.slice(i, j + 1)); i = j + 1; } }
    else { locals.push(desc[i]); i++; if (desc[i - 1] === "J" || desc[i - 1] === "D") locals.push("top"); }
  }
  return locals;
}
function buildStackMap(cp, className, m) {
  cp.utf8("StackMapTable");
  const frames = [...m.stackMap].sort((x, y) => x.offset - y.offset);
  let prevLocals = initialFrameLocals(className, m);
  let prevOffset = -1;
  const out = [...U2(frames.length)];
  const eq = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  for (const f of frames) {
    const delta = f.offset - prevOffset - 1;
    prevOffset = f.offset;
    const stack = f.stack ?? [];
    const sameLocals = eq(f.locals, prevLocals);
    if (sameLocals && stack.length === 0) {
      if (delta < 64) out.push(delta);
      else out.push(247, ...U2(delta));
    } else if (sameLocals && stack.length === 1) {
      if (delta < 64) out.push(64 + delta);
      else out.push(248, ...U2(delta));
      out.push(...stackMapTypeInfo(cp, stack[0]));
    } else {
      out.push(255, ...U2(delta));
      out.push(...U2(f.locals.length));
      for (const t of f.locals) out.push(...stackMapTypeInfo(cp, t));
      out.push(...U2(stack.length));
      for (const t of stack) out.push(...stackMapTypeInfo(cp, t));
    }
    prevLocals = f.locals;
  }
  return out;
}

function buildClass({ cp: givenCp, name, superName = "java/lang/Object", major = 52, interfaces = [], fields = [], methods = [], bootstraps = [], access2 = null }) {
  const cp = givenCp ?? new CP();
  // Pre-register every CP entry the serializer below will reference, because
  // cp.bytes() must be written before those references (constant pool comes
  // first in the file).
  cp.clazz(name);
  if (superName) cp.clazz(superName);
  for (const i of interfaces) cp.clazz(i);
  for (const f of fields) {
    cp.utf8(f.name); cp.utf8(f.descriptor);
    if (f.constant !== undefined) {
      cp.utf8("ConstantValue");
      if (typeof f.constant === "string") cp.string(f.constant);
      else if (typeof f.constant === "bigint") cp.long(f.constant);
      else if (Number.isInteger(f.constant)) cp.integer(f.constant);
      else cp.double(f.constant);
    }
  }
  for (const m of methods) {
    cp.utf8(m.name); cp.utf8(m.descriptor); if (m.code) cp.utf8("Code");
    if (m.stackMap?.length) {
      cp.utf8("StackMapTable");
      for (const f of m.stackMap) {
        for (const t of [...(f.locals ?? []), ...(f.stack ?? [])]) {
          if (t.startsWith("L")) cp.clazz(t.slice(1, -1));
          else if (t.startsWith("[")) cp.clazz(t);
        }
      }
    }
  }
  if (bootstraps.length) cp.utf8("BootstrapMethods");
  // Pre-register everything methods reference is done inside builders before
  // calling buildClass with finished Asm instances; here we just serialize.
  const access = access2 ?? (ACC_PUBLIC | ACC_SUPER);
  const bytes = [];
  bytes.push(...u32be(0xcafebabe), ...U2(0), ...U2(major));
  bytes.push(...cp.bytes());
  bytes.push(...U2(access), ...U2(cp.clazz(name)), ...(superName ? U2(cp.clazz(superName)) : U2(0)));
  bytes.push(...U2(interfaces.length));
  for (const i of interfaces) bytes.push(...U2(cp.clazz(i)));
  bytes.push(...U2(fields.length));
  for (const f of fields) {
    bytes.push(...U2(f.access ?? 0x0001), ...U2(cp.utf8(f.name)), ...U2(cp.utf8(f.descriptor)));
    if (f.constant !== undefined) {
      // ConstantValue attribute
      let idx;
      if (typeof f.constant === "string") idx = cp.string(f.constant);
      else if (typeof f.constant === "bigint") idx = cp.long(f.constant);
      else if (Number.isInteger(f.constant)) idx = cp.integer(f.constant);
      else idx = cp.double(f.constant);
      bytes.push(...U2(1), ...U2(cp.utf8("ConstantValue")), ...u32be(2), ...U2(idx));
    } else {
      bytes.push(...U2(0));
    }
  }
  bytes.push(...U2(methods.length));
  for (const m of methods) {
    bytes.push(...U2(m.access), ...U2(cp.utf8(m.name)), ...U2(cp.utf8(m.descriptor)));
    if (m.code) {
      const smBytes = m.stackMap?.length ? buildStackMap(cp, name, m) : [];
      const attrLen = 2 + 2 + 4 + m.code.length + 2 + (m.exceptions?.length ?? 0) * 8 + 2 + (m.stackMap?.length ? (2 + 4 + smBytes.length) : 0);
      bytes.push(...U2(1), ...U2(cp.utf8("Code")), ...u32be(attrLen));
      bytes.push(...U2(m.maxStack), ...U2(m.maxLocals), ...u32be(m.code.length), ...m.code);
      bytes.push(...U2(m.exceptions?.length ?? 0));
      for (const e of m.exceptions ?? []) bytes.push(...U2(e.start), ...U2(e.end), ...U2(e.handler), ...U2(e.catchType));
      const extraAttrs = m.stackMap?.length ? 1 : 0;
      bytes.push(...U2(extraAttrs));
      if (m.stackMap?.length) {
        const sm = smBytes;
        bytes.push(...U2(cp.utf8("StackMapTable")), ...u32be(sm.length), ...sm);
      }
    } else {
      bytes.push(...U2(0));
    }
  }
  // class attributes: BootstrapMethods if any
  if (bootstraps.length) {
    bytes.push(...U2(1), ...U2(cp.utf8("BootstrapMethods")));
    const body = [...U2(bootstraps.length)];
    for (const bs of bootstraps) {
      body.push(...U2(bs.handle), ...U2(bs.args.length));
      for (const a of bs.args) body.push(...U2(a));
    }
    bytes.push(...u32be(body.length), ...body);
  } else {
    bytes.push(...U2(0));
  }
  return new Uint8Array(bytes);
}

function defaultCtor(cp, className) {
  const a = new Asm(cp);
  a.op(0x2a);
  a.op(0xb7, ...U2(cp.methodref("java/lang/Object", "<init>", "()V")));
  a.op(0xb1);
  return { name: "<init>", descriptor: "()V", access: ACC_PUBLIC, code: a.build(), maxStack: 1, maxLocals: 1 };
}

function jar(entries, manifestMain) {
  const files = {};
  const manifest = [
    "Manifest-Version: 1.0",
    "Created-By: Jar2Wasm sample builder",
    ...(manifestMain ? [`Main-Class: ${manifestMain}`] : []),
    "",
    "",
  ].join("\r\n");
  files["META-INF/MANIFEST.MF"] = strToU8(manifest);
  for (const [name, data] of Object.entries(entries)) files[name] = data;
  return zipSync(files);
}

mkdirSync("public/samples", { recursive: true });
const write = (name, data) => { writeFileSync(`public/samples/${name}`, data); console.log("wrote", name, data.length); };

// ---- 1. hello.jar -----------------------------------------------------------
{
  const cp = new CP();
  const a = new Asm(cp); const o = opsFor(cp, a);
  o.getstaticOut(); o.ldcString("Hello, World!"); o.printlnString();
  o.getstaticOut(); a.op(0x04); o.printlnInt(); // iconst_1
  o.getstaticOut(); o.println0();
  a.op(0xb1);
  const main = { name: "main", descriptor: "([Ljava/lang/String;)V", access: 0x0009, code: a.build(), maxStack: 2, maxLocals: 1 };
  const cls = buildClass({ cp, name: "HelloWorld", methods: [main, defaultCtor(cp, "HelloWorld")] });
  write("hello.jar", jar({ "HelloWorld.class": cls }, "HelloWorld"));
}

// ---- 2. loop.jar (sum + helper static + StringBuilder) ----------------------
{
  const cp = new CP();
  const a = new Asm(cp); const o = opsFor(cp, a);
  // sum=0 (local1), i=1 (local2)
  a.op(0x03, 0x3c); // iconst_0, istore_1
  a.op(0x04, 0x3d); // iconst_1, istore_2
  a.label("loop");
  a.op(0x1c); // iload_2
  a.op(0x10, 100); // bipush 100
  a.branch(0xa3, "done"); // if_icmpgt
  a.op(0x1b, 0x1c, 0x60, 0x3c); // iload_1 iload_2 iadd istore_1
  a.op(0x84, 2, 1); // iinc 2,1
  a.branch(0xa7, "loop"); // goto
  a.label("done");
  o.getstaticOut();
  a.op(0x1b); // iload_1
  a.op(0xb8, ...U2(cp.methodref("Sum", "twice", "(I)I")));
  o.printlnInt();
  // StringBuilder: new StringBuilder("sum=") append(sum) append("!") toString println
  o.getstaticOut();
  o.newObj("java/lang/StringBuilder");
  a.op(0x59); // dup
  o.ldcString("sum=");
  a.op(0xb7, ...U2(cp.methodref("java/lang/StringBuilder", "<init>", "(Ljava/lang/String;)V")));
  o.ldcString("!");
  // append("!") then toString on result — stack: sb, "!" after first append returns sb
  a.op(0xb6, ...U2(cp.methodref("java/lang/StringBuilder", "append", "(Ljava/lang/String;)Ljava/lang/StringBuilder;")));
  a.op(0xb6, ...U2(cp.methodref("java/lang/StringBuilder", "toString", "()Ljava/lang/String;")));
  o.printlnString();
  a.op(0xb1);
  const main = { name: "main", descriptor: "([Ljava/lang/String;)V", access: 0x0009, code: a.build(), maxStack: 5, maxLocals: 3,
    stackMap: [
      { offset: a.labels.get("loop"), locals: ["[Ljava/lang/String;", "I", "I"], stack: [] },
      { offset: a.labels.get("done"), locals: ["[Ljava/lang/String;", "I", "I"], stack: [] },
    ] };

  const b = new Asm(cp);
  b.op(0x1a, 0x1a, 0x60, 0xac); // iload_0 iload_0 iadd ireturn
  const twice = { name: "twice", descriptor: "(I)I", access: 0x0009, code: b.build(), maxStack: 2, maxLocals: 1 };

  const cls = buildClass({ cp, name: "Sum", methods: [main, twice, defaultCtor(cp, "Sum")] });
  write("loop.jar", jar({ "Sum.class": cls }, "Sum"));
}

// ---- 3. shapes.jar (inheritance + virtual dispatch + double field) ----------
{
  const cp = new CP();
  // Shape with default ctor
  const sa = new Asm(cp); const so = opsFor(cp, sa);
  sa.op(0x2a); sa.op(0xb7, ...U2(cp.methodref("java/lang/Object", "<init>", "()V"))); sa.op(0xb1);
  const shapeCtor = { name: "<init>", descriptor: "()V", access: ACC_PUBLIC, code: sa.build(), maxStack: 1, maxLocals: 1 };
  const shapeArea = { name: "area", descriptor: "()D", access: ACC_PUBLIC | ACC_ABSTRACT, code: null, maxStack: 0, maxLocals: 1 };
  const shapeCls = buildClass({ cp, name: "Shape", access2: 0x0421, methods: [shapeCtor, shapeArea] });
  cp.entries.length = 0; cp.index.clear();

  // Circle extends Shape, field radius:D, area()D = 3.141592653589793 * r * r
  const c1 = new Asm(cp); const co = opsFor(cp, c1);
  c1.op(0x2a); c1.op(0xb7, ...U2(cp.methodref("Shape", "<init>", "()V")));
  c1.op(0x2a, 0x27); // aload_0 dload_1
  co.putfield("Circle", "radius", "D");
  c1.op(0xb1);
  const circleCtor = { name: "<init>", descriptor: "(D)V", access: ACC_PUBLIC, code: c1.build(), maxStack: 3, maxLocals: 3 };

  const c2 = new Asm(cp); const co2 = opsFor(cp, c2);
  co2.ldcDouble(3.141592653589793);
  c2.op(0x2a); co2.getfield("Circle", "radius", "D");
  c2.op(0x6b); // dmul
  c2.op(0x2a); co2.getfield("Circle", "radius", "D");
  c2.op(0x6b, 0xaf); // dmul dreturn
  const area = { name: "area", descriptor: "()D", access: ACC_PUBLIC, code: c2.build(), maxStack: 4, maxLocals: 1 };

  const circleCls = buildClass({
    cp, name: "Circle", superName: "Shape",
    fields: [{ name: "radius", descriptor: "D", access: 0x0002 }],
    methods: [circleCtor, area],
  });
  cp.entries.length = 0; cp.index.clear();

  // Main2: Shape s = new Circle(2.0); println(s.area()); println(7/2) via idiv; arrays sum
  const m = new Asm(cp); const mo = opsFor(cp, m);
  mo.newObj("Circle");
  m.op(0x59);
  mo.ldcDouble(2.0);
  m.op(0xb7, ...U2(cp.methodref("Circle", "<init>", "(D)V")));
  m.op(0x4c); // astore_1
  mo.getstaticOut();
  m.op(0x2b); // aload_1
  m.op(0xb6, ...U2(cp.methodref("Shape", "area", "()D")));
  mo.printlnDouble();
  // int array: new int[5], a[0]=10 a[4]=32, println(a[0]+a[4])
  m.op(0x08); // iconst_5
  m.op(0xbc, 10); // newarray int
  m.op(0x4c); // astore_1 (reuse slot)
  m.op(0x2b, 0x03, 0x10, 10, 0x4f); // aload_1 iconst_0 bipush10 iastore
  m.op(0x2b, 0x07, 0x10, 32, 0x4f); // aload_1 iconst_4 bipush32 iastore
  mo.getstaticOut();
  m.op(0x2b, 0x03, 0x2e); // aload_1 iconst_0 iaload
  m.op(0x2b, 0x07, 0x2e, 0x60); // aload_1 iconst_4 iaload iadd
  mo.printlnInt();
  // tableswitch: switch(2) -> prints "two"
  m.op(0x05); // iconst_2
  m.tableswitch(0, 3, ["c0", "c1", "c2", "c3"], "cdef");
  m.label("c0"); mo.getstaticOut(); mo.ldcString("zero"); mo.printlnString(); m.branch(0xa7, "swend");
  m.label("c1"); mo.getstaticOut(); mo.ldcString("one"); mo.printlnString(); m.branch(0xa7, "swend");
  m.label("c2"); mo.getstaticOut(); mo.ldcString("two"); mo.printlnString(); m.branch(0xa7, "swend");
  m.label("c3"); mo.getstaticOut(); mo.ldcString("three"); mo.printlnString(); m.branch(0xa7, "swend");
  m.label("cdef"); mo.getstaticOut(); mo.ldcString("other"); mo.printlnString();
  m.label("swend");
  m.op(0xb1);
  const swLocals = ["[Ljava/lang/String;", "[I"];
  const main = { name: "main", descriptor: "([Ljava/lang/String;)V", access: 0x0009, code: m.build(), maxStack: 4, maxLocals: 2,
    stackMap: ["c0", "c1", "c2", "c3", "cdef", "swend"].map((l) => ({ offset: m.labels.get(l), locals: swLocals, stack: [] })) };
  const mainCls = buildClass({ cp, name: "Main2", methods: [main, defaultCtor(cp, "Main2")] });
  write("shapes.jar", jar({ "Shape.class": shapeCls, "Circle.class": circleCls, "Main2.class": mainCls }, "Main2"));
}

// ---- 4. concat.jar (invokedynamic StringConcatFactory, Java 21 bytecode) ----
{
  const cp = new CP();
  const a = new Asm(cp); const o = opsFor(cp, a);
  o.getstaticOut();
  o.ldcString("World");
  a.op(0x08); // iconst_5
  a.op(0x08); // iconst_5
  // invokedynamic makeConcatWithConstants: (String,int,int)String with recipe
  const recipe = "Hello \u0001, \u0001+\u0001=10";
  const mt = cp.methodType("(Ljava/lang/String;II)Ljava/lang/String;");
  const recipeIdx = cp.string(recipe);
  const nat = cp.nat("makeConcatWithConstants", "(Ljava/lang/String;II)Ljava/lang/String;");
  const indyIdx = cp.indy(0, nat);
  a.op(0xba, ...U2(indyIdx), 0, 0);
  o.printlnString();
  a.op(0xb1);
  const main = { name: "main", descriptor: "([Ljava/lang/String;)V", access: 0x0009, code: a.build(), maxStack: 4, maxLocals: 1 };
  const handleRef = cp.methodref(
    "java/lang/invoke/StringConcatFactory", "makeConcatWithConstants",
    "(Ljava/lang/invoke/MethodHandles$Lookup;Ljava/lang/String;Ljava/lang/invoke/MethodType;Ljava/lang/String;[Ljava/lang/Object;)Ljava/lang/invoke/CallSite;");
  const handle = cp.handle(6, handleRef);
  const cls = buildClass({
    cp, name: "Concat", major: 65,
    methods: [main, defaultCtor(cp, "Concat")],
    bootstraps: [{ handle, args: [recipeIdx] }],
  });
  write("concat.jar", jar({ "Concat.class": cls }, "Concat"));
}

// ---- 5. resources.jar ---------------------------------------------------------
{
  const cp = new CP();
  const a = new Asm(cp); const o = opsFor(cp, a);
  o.getstaticOut(); o.ldcString("App with resources"); o.printlnString();
  a.op(0xb1);
  const main = { name: "main", descriptor: "([Ljava/lang/String;)V", access: 0x0009, code: a.build(), maxStack: 2, maxLocals: 1 };
  const cls = buildClass({ cp, name: "ResApp", methods: [main, defaultCtor(cp, "ResApp")] });
  write("resources.jar", jar({
    "ResApp.class": cls,
    "data.txt": strToU8("port=8080\nname=demo\n"),
    "config/app.properties": strToU8("feature.enabled=true\n"),
  }, "ResApp"));
}

// ---- 6. native.jar (unsupported: native method + JNI library) ----------------
{
  const cp = new CP();
  const a = new Asm(cp); const o = opsFor(cp, a);
  o.getstaticOut(); o.ldcString("native demo"); o.printlnString();
  o.getstaticOut();
  a.op(0x04, 0x05); // iconst_1 iconst_2
  a.op(0xb8, ...U2(cp.methodref("NativeApp", "nativeSum", "(II)I")));
  o.printlnInt();
  a.op(0xb1);
  const main = { name: "main", descriptor: "([Ljava/lang/String;)V", access: 0x0009, code: a.build(), maxStack: 3, maxLocals: 1 };
  const nativeM = { name: "nativeSum", descriptor: "(II)I", access: ACC_PUBLIC | ACC_STATIC | ACC_NATIVE, code: null, maxStack: 0, maxLocals: 0 };
  const cls = buildClass({ cp, name: "NativeApp", methods: [main, nativeM, defaultCtor(cp, "NativeApp")] });
  write("native.jar", jar({ "NativeApp.class": cls, "libnative.so": new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0]) }, "NativeApp"));
}

// ---- 7. wasm-app.zip (existing WASM, strategy C) ------------------------------
// Minimal module: imports env.printlnString(i32); memory; data "Hello from existing WASM";
// exports run() which calls printlnString(8) and memory.
{
  const uleb = (n) => { const o = []; let v = n >>> 0; do { let by = v & 0x7f; v >>>= 7; if (v) by |= 0x80; o.push(by); } while (v); return o; };
  const vec = (items) => [...uleb(items.length), ...items.flat()];
  const section = (id, payload) => [id, ...uleb(payload.length), ...payload];
  const nameB = (s) => [...uleb(s.length), ...enc.encode(s)];
  const msg = enc.encode("Hello from existing WASM!");
  const typeSec = section(1, vec([[0x60, 1, 0x7f, 0], [0x60, 0, 0]]));
  const importSec = section(2, vec([[...nameB("env"), ...nameB("printlnString"), 0x00, 0x00]]));
  const funcSec = section(3, vec([[0x01]]));
  const memSec = section(5, vec([[0x00, 0x01]]));
  const expSec = section(7, vec([
    [...nameB("memory"), 0x02, 0x00],
    [...nameB("run"), 0x00, 0x01],
  ]));
  const dataSec = section(11, vec([[
    0x00, 0x41, 0x08, 0x0b, ...uleb(msg.length + 4),
    ...u32be(msg.length), ...msg,
  ]]));
  // run body: i32.const 8; call 0; end   (string layout: [len][bytes] at 8, ptr passed points at len — this sample's host expects object header; instead point at a fabricated header: use data at 0..7 header)
  const body = [0x00, 0x41, 0x00, 0x10, 0x00, 0x0b];
  const codeSec = section(10, vec([[...uleb(body.length), ...body]]));
  // data: at offset 0: classId=2 implied not needed since host reads bufPtr at +4 and len at buf.
  // Layout needed by Jar2Wasm host: obj=[classId][bufPtr]; buf=[len][bytes]. Place obj at 0, buf at 8.
  const dataSec2 = section(11, vec([
    [0x00, 0x41, 0x00, 0x0b, ...uleb(8), ...u32be(2), ...u32be(8)],
    [0x00, 0x41, 0x08, 0x0b, ...uleb(msg.length + 4), ...u32be(msg.length), ...msg],
  ]));
  void dataSec;
  const wasm = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...typeSec, ...importSec, ...funcSec, ...memSec, ...expSec, ...codeSec, ...dataSec2]);
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Wasm demo</title></head><body>
<pre id="console"></pre><script src="runtime/runtime.js"></script>
<script>
(async () => {
  const bytes = await (await fetch("app.wasm")).arrayBuffer();
  const hooks = { write: (t) => { document.getElementById("console").textContent += t; } };
  const { instance } = await window.Jar2WasmRuntime.instantiate(bytes, { hooks });
  instance.exports.run();
})();
</script></body></html>`;
  write("wasm-app.zip", zipSync({
    "index.html": strToU8(html),
    "app.wasm": wasm,
    "notes.txt": strToU8("Prebuilt WebAssembly demo (strategy C sample).\n"),
  }));
}

// ---- 8. project.zip (Maven source project, strategy D) -----------------------
{
  write("project.zip", zipSync({
    "pom.xml": strToU8(`<project><modelVersion>4.0.0</modelVersion><groupId>demo</groupId><artifactId>hello</artifactId><version>1.0</version>
<properties><maven.compiler.source>17</maven.compiler.source></properties>
<dependencies><dependency><groupId>com.google.guava</groupId><artifactId>guava</artifactId><version>32.1.2-jre</version></dependency></dependencies></project>`),
    "src/main/java/Hello.java": strToU8("public class Hello { public static void main(String[] a) { System.out.println(\"hi\"); } }\n"),
  }));
}

// ---- 9. invalid.jar (garbage bytes) -------------------------------------------
write("invalid.jar", strToU8("this is not a zip archive at all"));



// ---- 10. classlib.jar (TeaVM-inspired classlib surface) -----------------------
{
  const cp = new CP();
  const a = new Asm(cp); const o = opsFor(cp, a);
  const bipush = (v) => a.op(0x10, v & 0xff);
  const sipush = (v) => a.op(0x11, ...U2(v & 0xffff));
  const callS = (own, n, d) => a.op(0xb8, ...U2(cp.methodref(own, n, d)));
  const callV = (own, n, d) => a.op(0xb6, ...U2(cp.methodref(own, n, d)));
  const callSpec = (own, n, d) => a.op(0xb7, ...U2(cp.methodref(own, n, d)));
  const pBool = () => a.op(0xb6, ...U2(cp.methodref("java/io/PrintStream", "println", "(Z)V")));
  const PS = "java/lang/String", SBd = "java/lang/StringBuilder";

  o.getstaticOut(); o.ldcString("AbC"); callV(PS, "toLowerCase", "()Ljava/lang/String;"); o.printlnString();
  o.getstaticOut(); o.ldcString("AbC"); callV(PS, "toUpperCase", "()Ljava/lang/String;"); o.printlnString();
  o.getstaticOut(); o.ldcString("hello"); o.ldcString("ll"); callV(PS, "indexOf", "(Ljava/lang/String;)I"); o.printlnInt();
  o.getstaticOut(); o.ldcString("hello"); o.ldcString("l"); callV(PS, "lastIndexOf", "(Ljava/lang/String;)I"); o.printlnInt();
  o.getstaticOut(); o.ldcString("hello"); bipush(108); a.op(0x06); callV(PS, "indexOf", "(II)I"); o.printlnInt();
  o.getstaticOut(); o.ldcString("hello"); o.ldcString("HELLO"); callV(PS, "equalsIgnoreCase", "(Ljava/lang/String;)Z"); pBool();
  o.getstaticOut(); o.ldcString("a-b"); bipush(45); bipush(43); callV(PS, "replace", "(CC)Ljava/lang/String;"); o.printlnString();
  o.getstaticOut(); o.ldcString("hello"); o.ldcString("l"); o.ldcString("L"); callV(PS, "replace", "(Ljava/lang/CharSequence;Ljava/lang/CharSequence;)Ljava/lang/String;"); o.printlnString();
  o.getstaticOut(); o.ldcString("ab"); a.op(0x06); callV(PS, "repeat", "(I)Ljava/lang/String;"); o.printlnString();
  o.ldcString("a,b,c"); o.ldcString(","); callV(PS, "split", "(Ljava/lang/String;)[Ljava/lang/String;"); a.op(0x4c); // astore_1
  o.getstaticOut(); a.op(0x2b, 0xbe); o.printlnInt(); // aload_1 arraylength -> 3
  o.getstaticOut(); a.op(0x2b, 0x04, 0x32); o.printlnString(); // aload_1 iconst_1 aaload -> b
  o.getstaticOut(); o.ldcString("Test"); callV(PS, "toCharArray", "()[C"); a.op(0x05, 0x34); o.printlnInt(); // iconst_2 caload -> 115
  o.getstaticOut(); a.op(0x05, 0xbc, 0x05); a.op(0x59, 0x03, 0x10, 104, 0x55); a.op(0x59, 0x04, 0x10, 105, 0x55);
  callS(PS, "valueOf", "([C)Ljava/lang/String;"); o.printlnString(); // hi
  o.newObj(SBd); a.op(0x59); o.ldcString("xyz"); callSpec(SBd, "<init>", "(Ljava/lang/String;)V"); a.op(0x4c); // astore_1
  o.getstaticOut();
  a.op(0x2b); callV(SBd, "reverse", "()Ljava/lang/StringBuilder;");
  a.op(0x03, 0x04); callV(SBd, "delete", "(II)Ljava/lang/StringBuilder;");
  a.op(0x04); o.ldcString("A"); callV(SBd, "insert", "(ILjava/lang/String;)Ljava/lang/StringBuilder;");
  a.op(0x04, 0xbc, 0x05); a.op(0x59, 0x03, 0x10, 33, 0x55);
  callV(SBd, "append", "([C)Ljava/lang/StringBuilder;");
  callV(SBd, "toString", "()Ljava/lang/String;"); o.printlnString(); // yAx!
  o.getstaticOut(); a.op(0x2b, 0x04, 0x06); callV(SBd, "substring", "(II)Ljava/lang/String;"); o.printlnString(); // Ax
  a.op(0x2b, 0x05); callV(SBd, "setLength", "(I)V");
  o.getstaticOut(); a.op(0x2b); callV(SBd, "toString", "()Ljava/lang/String;"); o.printlnString(); // yA
  o.getstaticOut(); o.ldcDouble(0.0); callS("java/lang/Math", "sin", "(D)D"); o.printlnDouble();
  o.getstaticOut(); o.ldcDouble(0.0); callS("java/lang/Math", "cos", "(D)D"); o.printlnDouble();
  o.getstaticOut(); o.ldcDouble(2.0); callS("java/lang/Math", "sqrt", "(D)D"); o.printlnDouble();
  o.getstaticOut(); o.ldcDouble(1.0); o.ldcDouble(1.0); callS("java/lang/Math", "atan2", "(DD)D"); o.printlnDouble();
  o.getstaticOut(); o.ldcDouble(1.0); callS("java/lang/Math", "exp", "(D)D"); o.printlnDouble();
  o.getstaticOut(); bipush(-7); a.op(0x05); callS("java/lang/Math", "floorDiv", "(II)I"); o.printlnInt();
  o.getstaticOut(); bipush(-7); a.op(0x05); callS("java/lang/Math", "floorMod", "(II)I"); o.printlnInt();
  o.getstaticOut(); bipush(7); a.op(0x05); callS("java/lang/Math", "ceilDiv", "(II)I"); o.printlnInt();
  o.getstaticOut(); o.ldcDouble(2.5); callS("java/lang/Math", "rint", "(D)D"); o.printlnDouble();
  o.getstaticOut(); sipush(255); bipush(16); callS("java/lang/Integer", "toString", "(II)Ljava/lang/String;"); o.printlnString();
  o.getstaticOut(); sipush(255); callS("java/lang/Integer", "toHexString", "(I)Ljava/lang/String;"); o.printlnString();
  o.getstaticOut(); o.ldcString("ff"); bipush(16); callS("java/lang/Integer", "parseInt", "(Ljava/lang/String;I)I"); o.printlnInt();
  o.getstaticOut(); bipush(7); callS("java/lang/Integer", "bitCount", "(I)I"); o.printlnInt();
  o.getstaticOut(); bipush(-5); callS("java/lang/Integer", "signum", "(I)I"); o.printlnInt();
  o.getstaticOut(); bipush(16); callS("java/lang/Integer", "numberOfLeadingZeros", "(I)I"); o.printlnInt();
  o.getstaticOut(); bipush(16); callS("java/lang/Integer", "numberOfTrailingZeros", "(I)I"); o.printlnInt();
  o.getstaticOut(); o.ldcLong(255); bipush(16); callS("java/lang/Long", "toString", "(JI)Ljava/lang/String;"); o.printlnString();
  o.getstaticOut(); o.ldcString("101"); a.op(0x05); callS("java/lang/Long", "parseLong", "(Ljava/lang/String;I)J"); o.printlnLong();
  o.getstaticOut(); o.ldcLong(255); callS("java/lang/Long", "bitCount", "(J)I"); o.printlnInt();
  o.getstaticOut(); bipush(55); callS("java/lang/Character", "isDigit", "(C)Z"); pBool();
  o.getstaticOut(); bipush(120); callS("java/lang/Character", "isLetter", "(C)Z"); pBool();
  o.getstaticOut(); bipush(97); callS("java/lang/Character", "toUpperCase", "(C)C"); o.printlnInt();
  o.getstaticOut(); o.ldcString("2.5"); callS("java/lang/Float", "parseFloat", "(Ljava/lang/String;)F"); a.op(0x8d); o.printlnDouble();
  o.getstaticOut(); o.ldcString("true"); callS("java/lang/Boolean", "parseBoolean", "(Ljava/lang/String;)Z"); pBool();

  a.op(0xb1);
  const main = { name: "main", descriptor: "([Ljava/lang/String;)V", access: 0x0009, code: a.build(), maxStack: 6, maxLocals: 2 };
  const cls = buildClass({ cp, name: "ClassLibDemo", methods: [main, defaultCtor(cp, "ClassLibDemo")] });
  write("classlib.jar", jar({ "ClassLibDemo.class": cls }, "ClassLibDemo"));
}

// ---- 11. trycatch.jar (exception-handling subset; major 49 = no StackMapTable) -
{
  const cp = new CP();
  const bipush = (asm) => (v) => asm.op(0x10, v & 0xff);

  // static int div(int a, int b) { try { return a / b; } catch (ArithmeticException e) { return -1; } }
  const da = new Asm(cp);
  da.op(0x1a, 0x1b, 0x6c, 0xac); // iload_0 iload_1 idiv ireturn   (offsets 0..3)
  da.op(0x57, 0x02, 0xac);       // pop iconst_m1 ireturn          (handler at 4)
  const div = {
    name: "div", descriptor: "(II)I", access: 0x0009, code: da.build(),
    exceptions: [{ start: 0, end: 4, handler: 4, catchType: cp.clazz("java/lang/ArithmeticException") }],
    maxStack: 2, maxLocals: 2,
  };

  const b = new Asm(cp); const o = opsFor(cp, b); const bp = bipush(b);
  const exTable = [];
  // println(div(10, 2)) -> 5 ; println(div(1, 0)) -> -1 (caught inside div)
  o.getstaticOut(); bp(10); b.op(0x05); b.op(0xb8, ...U2(cp.methodref("TryCatch", "div", "(II)I"))); o.printlnInt();
  o.getstaticOut(); b.op(0x04, 0x03); b.op(0xb8, ...U2(cp.methodref("TryCatch", "div", "(II)I"))); o.printlnInt();
  // int[] a = new int[2]; (local 1)
  bp(2); b.op(0xbc, 0x0a); b.op(0x4c); // bipush 2 newarray int astore_1
  const t1s = b.at();
  b.op(0x2b); bp(5); bp(7); b.op(0x4f); // aload_1 bipush5 bipush7 iastore
  b.branch(0xa7, "after1"); // goto
  const h1 = b.at();
  b.op(0x57); // pop
  o.getstaticOut(); o.ldcString("caught-bounds"); o.printlnString();
  b.label("after1");
  exTable.push({ start: t1s, end: h1, handler: h1, catchType: cp.clazz("java/lang/ArrayIndexOutOfBoundsException") });
  // try { System.out.println(((String) null).length()); } catch (NullPointerException e) { println }
  const t2s = b.at();
  o.getstaticOut(); b.op(0x01); // aconst_null
  b.op(0xb6, ...U2(cp.methodref("java/lang/String", "length", "()I")));
  o.printlnInt();
  b.branch(0xa7, "after2");
  const h2 = b.at();
  b.op(0x57);
  o.getstaticOut(); o.ldcString("caught-npe"); o.printlnString();
  b.label("after2");
  exTable.push({ start: t2s, end: h2, handler: h2, catchType: cp.clazz("java/lang/NullPointerException") });
  // try { throw new RuntimeException(); } catch (Throwable e) { println(e.toString()); println(e.getMessage()); println("caught-rt"); }
  const t3s = b.at();
  o.newObj("java/lang/RuntimeException"); b.op(0x59); // dup
  b.op(0xb7, ...U2(cp.methodref("java/lang/RuntimeException", "<init>", "()V")));
  b.op(0xbf); // athrow (no fallthrough; handler is seeded from the table)
  const h3 = b.at();
  b.op(0x4d); // astore_2
  o.getstaticOut(); b.op(0x2c); // aload_2
  b.op(0xb6, ...U2(cp.methodref("java/lang/Throwable", "toString", "()Ljava/lang/String;")));
  o.printlnString();
  o.getstaticOut(); b.op(0x2c);
  b.op(0xb6, ...U2(cp.methodref("java/lang/Throwable", "getMessage", "()Ljava/lang/String;")));
  o.printlnString();
  o.getstaticOut(); o.ldcString("caught-rt"); o.printlnString();
  b.label("after3");
  exTable.push({ start: t3s, end: h3, handler: h3, catchType: cp.clazz("java/lang/RuntimeException") });
  o.getstaticOut(); o.ldcString("done"); o.printlnString();
  b.op(0xb1);
  const main = { name: "main", descriptor: "([Ljava/lang/String;)V", access: 0x0009, code: b.build(), exceptions: exTable, maxStack: 4, maxLocals: 3 };
  const cls = buildClass({ cp, name: "TryCatch", major: 49, methods: [main, div, defaultCtor(cp, "TryCatch")] });
  write("trycatch.jar", jar({ "TryCatch.class": cls }, "TryCatch"));
}
// ---- 12. collections.jar (TeaVM-level classlib surface; major 49) --------------
// One static helper per area: the pre-50 inference verifier merges register
// types method-wide, so each helper keeps its own locals.
{
  const cp = new CP();
  const AL = "java/util/ArrayList", LL = "java/util/LinkedList", HM = "java/util/HashMap";
  const HS = "java/util/HashSet", LHS = "java/util/LinkedHashSet", BI = "java/math/BigInteger";
  const BAOS = "java/io/ByteArrayOutputStream", BAIS = "java/io/ByteArrayInputStream";
  const SW = "java/io/StringWriter", SR = "java/io/StringReader", BR = "java/io/BufferedReader";
  const PW = "java/io/PrintWriter", OPT = "java/util/Optional", RND = "java/util/Random";
  const mk = (a) => {
    const o = opsFor(cp, a);
    const virt = (own, n, d) => o.invokeVirtual(own, n, d);
    const stat = (own, n, d) => o.invokeStatic(own, n, d);
    const spec = (own, n, d) => o.invokeSpecial(own, n, d);
    const iface = (own, n, d, c) => o.invokeInterface(own, n, d, c);
    const bipush = (v) => a.op(0x10, v & 0xff);
    const ipush = (v) => { if (v >= -1 && v <= 5) a.op(0x03 + v); else if (v >= -128 && v <= 127) bipush(v); else o.ldcInt(v); };
    const aload = (n) => { if (n <= 3) a.op(0x2a + n); else a.op(0x19, n); };
    const astore = (n) => { if (n <= 3) a.op(0x4b + n); else a.op(0x3a, n); };
    const pop = () => a.op(0x57);
    const boxInt = () => stat("java/lang/Integer", "valueOf", "(I)Ljava/lang/Integer;");
    const unbox = () => virt("java/lang/Integer", "intValue", "()I");
    const castInt = () => a.op(0xc0, ...U2(cp.clazz("java/lang/Integer")));
    const castStr = () => a.op(0xc0, ...U2(cp.clazz("java/lang/String")));
    const newInit = (c, d) => { o.newObj(c); a.op(0x59); spec(c, "<init>", d); };
    const getstatic = (own, n, d) => a.op(0xb2, ...U2(cp.fieldref(own, n, d)));
    const pObj = () => virt("java/io/PrintStream", "println", "(Ljava/lang/Object;)V");
    const pBool = () => virt("java/io/PrintStream", "println", "(Z)V");
    const addStr = (own, slot, str) => { aload(slot); o.ldcString(str); virt(own, "add", "(Ljava/lang/Object;)Z"); pop(); };
    const seededRandom = (slot, seed) => { o.newObj(RND); a.op(0x59); o.ldcLong(seed); spec(RND, "<init>", "(J)V"); astore(slot); };
    const makeInts = (slot, vals) => { ipush(vals.length); a.op(0xbc, 0x0a); astore(slot); vals.forEach((v, idx) => { aload(slot); ipush(idx); ipush(v); a.op(0x4f); }); };
    return { a, o, virt, stat, spec, iface, bipush, ipush, aload, astore, pop, boxInt, unbox, castInt, castStr, newInit, getstatic, pObj, pBool, addStr, seededRandom, makeInts };
  };
  const method = (name, build, maxLocals = 6, exceptions) => {
    const a = new Asm(cp); const h = mk(a);
    build(h);
    a.op(0xb1);
    return { name, descriptor: "()V", access: 0x0009, code: a.build(), exceptions, maxStack: 8, maxLocals };
  };

  const listDemo = (() => {
    const a = new Asm(cp); const h = mk(a); const { o } = h;
    h.newInit(AL, "()V"); h.astore(1);
    h.addStr(AL, 1, "banana"); h.addStr(AL, 1, "apple"); h.addStr(AL, 1, "cherry");
    o.getstaticOut(); h.aload(1); h.pObj();
    o.getstaticOut(); h.aload(1); h.virt(AL, "size", "()I"); o.printlnInt();
    o.getstaticOut(); h.aload(1); h.ipush(1); h.virt(AL, "get", "(I)Ljava/lang/Object;"); h.castStr(); o.printlnString();
    o.getstaticOut(); h.aload(1); o.ldcString("cherry"); h.virt(AL, "indexOf", "(Ljava/lang/Object;)I"); o.printlnInt();
    o.getstaticOut(); h.aload(1); o.ldcString("apple"); h.virt(AL, "contains", "(Ljava/lang/Object;)Z"); h.pBool();
    h.aload(1); h.stat("java/util/Collections", "sort", "(Ljava/util/List;)V");
    h.aload(1); h.ipush(0); o.ldcString("apricot"); h.virt(AL, "add", "(ILjava/lang/Object;)V");
    o.getstaticOut(); h.aload(1); h.pObj();
    h.newInit(AL, "()V"); h.astore(2);
    h.addStr(AL, 2, "apricot"); h.addStr(AL, 2, "apple"); h.addStr(AL, 2, "banana"); h.addStr(AL, 2, "cherry");
    o.getstaticOut(); h.aload(1); h.aload(2); h.virt(AL, "equals", "(Ljava/lang/Object;)Z"); h.pBool();
    o.getstaticOut(); h.aload(1); h.virt(AL, "hashCode", "()I"); o.printlnInt();
    h.aload(1); o.ldcString("banana"); h.virt(AL, "remove", "(Ljava/lang/Object;)Z"); h.pop();
    h.aload(1); h.virt(AL, "iterator", "()Ljava/util/Iterator;"); h.astore(3);
    const loopOff = a.at(); a.label("IterLoop");
    h.aload(3); h.iface("java/util/Iterator", "hasNext", "()Z", 1); a.branch(0x99, "IterDone");
    o.getstaticOut(); h.aload(3); h.iface("java/util/Iterator", "next", "()Ljava/lang/Object;", 1); h.castStr(); o.printlnString();
    a.branch(0xa7, "IterLoop");
    const doneOff = a.at(); a.label("IterDone");
    h.aload(1); h.virt(AL, "iterator", "()Ljava/util/Iterator;"); h.astore(3);
    h.aload(3); h.iface("java/util/Iterator", "next", "()Ljava/lang/Object;", 1); h.pop();
    h.aload(3); h.iface("java/util/Iterator", "remove", "()V", 1);
    o.getstaticOut(); h.aload(1); h.pObj();
    h.aload(1); h.ipush(1); h.virt(AL, "listIterator", "(I)Ljava/util/ListIterator;"); h.astore(4);
    o.getstaticOut(); h.aload(4); h.iface("java/util/ListIterator", "nextIndex", "()I", 1); o.printlnInt();
    o.getstaticOut(); h.aload(4); h.iface("java/util/ListIterator", "next", "()Ljava/lang/Object;", 1); h.castStr(); o.printlnString();
    o.getstaticOut(); h.aload(4); h.iface("java/util/ListIterator", "previousIndex", "()I", 1); o.printlnInt();
    h.aload(4); o.ldcString("fig"); h.iface("java/util/ListIterator", "set", "(Ljava/lang/Object;)V", 2);
    o.getstaticOut(); h.aload(1); h.pObj();
    o.getstaticOut(); h.aload(1); h.virt(AL, "toArray", "()[Ljava/lang/Object;"); h.stat("java/util/Arrays", "toString", "([Ljava/lang/Object;)Ljava/lang/String;"); o.printlnString();
    o.getstaticOut(); h.aload(1); h.ipush(0); h.ipush(1); h.virt(AL, "subList", "(II)Ljava/util/List;"); h.pObj();
    a.op(0xb1);
    const loopLocals = ["top", "Ljava/util/ArrayList;", "Ljava/util/ArrayList;", "Ljava/util/Iterator;"];
    return {
      name: "listDemo", descriptor: "()V", access: 0x0009, code: a.build(), maxStack: 8, maxLocals: 5,
      stackMap: [
        { offset: loopOff, locals: loopLocals, stack: [] },
        { offset: doneOff, locals: loopLocals, stack: [] },
      ],
    };
  })();

  const linkedDemo = method("linkedDemo", (h) => {
    const { o } = h;
    h.newInit(LL, "()V"); h.astore(1);
    h.aload(1); h.ipush(5); h.boxInt(); h.virt(LL, "addFirst", "(Ljava/lang/Object;)V");
    h.aload(1); h.ipush(9); h.boxInt(); h.virt(LL, "addLast", "(Ljava/lang/Object;)V");
    h.aload(1); h.ipush(7); h.boxInt(); h.virt(LL, "push", "(Ljava/lang/Object;)V");
    o.getstaticOut(); h.aload(1); h.pObj();
    o.getstaticOut(); h.aload(1); h.virt(LL, "pollLast", "()Ljava/lang/Object;"); h.castInt(); h.unbox(); o.printlnInt();
    o.getstaticOut(); h.aload(1); h.virt(LL, "pop", "()Ljava/lang/Object;"); h.castInt(); h.unbox(); o.printlnInt();
    o.getstaticOut(); h.aload(1); h.pObj();
  }, 2);

  const mapDemo = method("mapDemo", (h) => {
    const { a, o } = h;
    h.newInit(HM, "()V"); h.astore(1);
    const put = (k, v) => { h.aload(1); o.ldcString(k); h.ipush(v); h.boxInt(); h.virt(HM, "put", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;"); h.pop(); };
    put("one", 1); put("two", 2); put("three", 3);
    o.getstaticOut(); h.aload(1); o.ldcString("two"); h.virt(HM, "get", "(Ljava/lang/Object;)Ljava/lang/Object;"); h.castInt(); h.unbox(); o.printlnInt();
    o.getstaticOut(); h.aload(1); o.ldcString("three"); h.virt(HM, "containsKey", "(Ljava/lang/Object;)Z"); h.pBool();
    o.getstaticOut(); h.aload(1); h.ipush(3); h.boxInt(); h.virt(HM, "containsValue", "(Ljava/lang/Object;)Z"); h.pBool();
    o.getstaticOut(); h.aload(1); h.virt(HM, "size", "()I"); o.printlnInt();
    o.getstaticOut(); h.aload(1); o.ldcString("one"); h.virt(HM, "remove", "(Ljava/lang/Object;)Ljava/lang/Object;"); h.castInt(); h.unbox(); o.printlnInt();
    o.getstaticOut(); h.aload(1); h.virt(HM, "size", "()I"); o.printlnInt();
    o.getstaticOut(); h.aload(1); o.ldcString("missing"); h.ipush(9); h.boxInt(); h.virt(HM, "getOrDefault", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;"); h.castInt(); h.unbox(); o.printlnInt();
    o.getstaticOut(); h.aload(1); h.virt(HM, "keySet", "()Ljava/util/Set;"); h.iface("java/util/Set", "size", "()I", 1); o.printlnInt();
    o.getstaticOut(); h.aload(1); h.virt(HM, "entrySet", "()Ljava/util/Set;"); h.iface("java/util/Set", "size", "()I", 1); o.printlnInt();
    o.getstaticOut(); h.aload(1); h.virt(HM, "entrySet", "()Ljava/util/Set;");
    o.newObj("java/util/AbstractMap$SimpleEntry"); a.op(0x59); o.ldcString("two"); h.ipush(2); h.boxInt();
    h.spec("java/util/AbstractMap$SimpleEntry", "<init>", "(Ljava/lang/Object;Ljava/lang/Object;)V");
    h.iface("java/util/Set", "contains", "(Ljava/lang/Object;)Z", 2); h.pBool();
  }, 2);

  const setDemo = method("setDemo", (h) => {
    const { o } = h;
    h.newInit(HS, "()V"); h.astore(1);
    h.addStr(HS, 1, "delta"); h.addStr(HS, 1, "alpha");
    o.getstaticOut(); h.aload(1); h.virt(HS, "size", "()I"); o.printlnInt();
    o.getstaticOut(); h.aload(1); o.ldcString("alpha"); h.virt(HS, "contains", "(Ljava/lang/Object;)Z"); h.pBool();
    o.getstaticOut(); h.aload(1); o.ldcString("alpha"); h.virt(HS, "add", "(Ljava/lang/Object;)Z"); h.pBool();
    h.newInit(LHS, "()V"); h.astore(2);
    h.addStr(LHS, 2, "b"); h.addStr(LHS, 2, "a"); h.addStr(LHS, 2, "c");
    o.getstaticOut(); h.aload(2); h.pObj();
  }, 3);

  const arraysDemo = method("arraysDemo", (h) => {
    const { a, o } = h;
    h.ipush(2); a.op(0xbd, ...U2(cp.clazz("java/lang/String"))); h.astore(1);
    h.aload(1); h.ipush(0); o.ldcString("x"); a.op(0x53);
    h.aload(1); h.ipush(1); o.ldcString("y"); a.op(0x53);
    o.getstaticOut(); h.aload(1); h.stat("java/util/Arrays", "asList", "([Ljava/lang/Object;)Ljava/util/List;"); h.pObj();
    o.getstaticOut(); h.aload(1); h.stat("java/util/Arrays", "asList", "([Ljava/lang/Object;)Ljava/util/List;"); h.ipush(1); h.iface("java/util/List", "get", "(I)Ljava/lang/Object;", 2); h.castStr(); o.printlnString();
    h.makeInts(2, [3, 1, 2]);
    h.aload(2); h.stat("java/util/Arrays", "sort", "([I)V");
    o.getstaticOut(); h.aload(2); h.stat("java/util/Arrays", "toString", "([I)Ljava/lang/String;"); o.printlnString();
    h.makeInts(3, [1, 2, 3]);
    o.getstaticOut(); h.aload(2); h.aload(3); h.stat("java/util/Arrays", "equals", "([I[I)Z"); h.pBool();
    h.ipush(2); a.op(0xbd, ...U2(cp.clazz("java/lang/String"))); h.astore(1);
    h.aload(1); h.ipush(0); o.ldcString("pear"); a.op(0x53);
    h.aload(1); h.ipush(1); o.ldcString("fig"); a.op(0x53);
    h.aload(1); h.stat("java/util/Arrays", "sort", "([Ljava/lang/Object;)V");
    o.getstaticOut(); h.aload(1); h.stat("java/util/Arrays", "toString", "([Ljava/lang/Object;)Ljava/lang/String;"); o.printlnString();
  }, 4);

  const collDemo = method("collDemo", (h) => {
    const { o } = h;
    h.newInit(AL, "()V"); h.astore(1);
    h.addStr(AL, 1, "a"); h.addStr(AL, 1, "b"); h.addStr(AL, 1, "c");
    h.aload(1); h.stat("java/util/Collections", "reverse", "(Ljava/util/List;)V");
    o.getstaticOut(); h.aload(1); h.pObj();
    h.seededRandom(2, 42);
    h.aload(1); h.aload(2); h.stat("java/util/Collections", "shuffle", "(Ljava/util/List;Ljava/util/Random;)V");
    o.getstaticOut(); h.aload(1); h.pObj();
    o.getstaticOut(); h.stat("java/util/Collections", "emptyList", "()Ljava/util/List;"); h.iface("java/util/List", "size", "()I", 1); o.printlnInt();
    o.getstaticOut(); o.ldcString("only"); h.stat("java/util/Collections", "singletonList", "(Ljava/lang/Object;)Ljava/util/List;"); h.pObj();
  }, 3);

  const randomDemo = method("randomDemo", (h) => {
    const { a, o } = h;
    h.seededRandom(1, 42);
    o.getstaticOut(); h.aload(1); h.virt(RND, "nextInt", "()I"); o.printlnInt();
    o.getstaticOut(); h.aload(1); h.bipush(100); h.virt(RND, "nextInt", "(I)I"); o.printlnInt();
    o.getstaticOut(); h.aload(1); h.virt(RND, "nextLong", "()J"); o.printlnLong();
    o.getstaticOut(); h.aload(1); h.virt(RND, "nextBoolean", "()Z"); h.pBool();
    o.getstaticOut(); h.aload(1); h.virt(RND, "nextDouble", "()D"); o.printlnDouble();
    o.getstaticOut(); h.aload(1); h.virt(RND, "nextFloat", "()F"); a.op(0x8d); o.printlnDouble();
  }, 2);

  const tokenDemo = method("tokenDemo", (h) => {
    const { o } = h;
    const ST = "java/util/StringTokenizer";
    o.newObj(ST); h.a.op(0x59); o.ldcString("the quick  brown fox"); h.spec(ST, "<init>", "(Ljava/lang/String;)V"); h.astore(1);
    o.getstaticOut(); h.aload(1); h.virt(ST, "countTokens", "()I"); o.printlnInt();
    for (let i = 0; i < 4; i++) { o.getstaticOut(); h.aload(1); h.virt(ST, "nextToken", "()Ljava/lang/String;"); o.printlnString(); }
    o.newObj(ST); h.a.op(0x59); o.ldcString("a;b;;c"); o.ldcString(";"); h.spec(ST, "<init>", "(Ljava/lang/String;Ljava/lang/String;)V"); h.astore(1);
    for (let i = 0; i < 3; i++) { o.getstaticOut(); h.aload(1); h.virt(ST, "nextToken", "()Ljava/lang/String;"); o.printlnString(); }
    o.getstaticOut(); h.aload(1); h.virt(ST, "hasMoreTokens", "()Z"); h.pBool();
  }, 2);

  const bigintDemo = method("bigintDemo", (h) => {
    const { o } = h;
    o.newObj(BI); h.a.op(0x59); o.ldcString("123456789"); h.spec(BI, "<init>", "(Ljava/lang/String;)V"); h.astore(1);
    o.getstaticOut(); h.aload(1); h.getstatic(BI, "TEN", "Ljava/math/BigInteger;"); h.virt(BI, "add", "(Ljava/math/BigInteger;)Ljava/math/BigInteger;"); h.pObj();
    o.getstaticOut(); o.ldcLong(12); h.stat(BI, "valueOf", "(J)Ljava/math/BigInteger;"); h.ipush(3); h.virt(BI, "pow", "(I)Ljava/math/BigInteger;"); h.pObj();
    o.getstaticOut(); o.ldcLong(1); h.stat(BI, "valueOf", "(J)Ljava/math/BigInteger;"); h.bipush(20); h.virt(BI, "shiftLeft", "(I)Ljava/math/BigInteger;"); h.pObj();
    o.getstaticOut(); h.aload(1); o.ldcLong(3); h.stat(BI, "valueOf", "(J)Ljava/math/BigInteger;"); h.virt(BI, "divide", "(Ljava/math/BigInteger;)Ljava/math/BigInteger;"); h.pObj();
    o.getstaticOut(); h.aload(1); o.ldcLong(3); h.stat(BI, "valueOf", "(J)Ljava/math/BigInteger;"); h.virt(BI, "remainder", "(Ljava/math/BigInteger;)Ljava/math/BigInteger;"); h.pObj();
    o.getstaticOut(); h.aload(1); h.getstatic(BI, "ZERO", "Ljava/math/BigInteger;"); h.virt(BI, "compareTo", "(Ljava/math/BigInteger;)I"); o.printlnInt();
    o.getstaticOut(); h.aload(1); h.virt(BI, "signum", "()I"); o.printlnInt();
    o.getstaticOut(); h.aload(1); h.getstatic(BI, "TEN", "Ljava/math/BigInteger;"); h.virt(BI, "subtract", "(Ljava/math/BigInteger;)Ljava/math/BigInteger;"); h.pObj();
    o.getstaticOut(); h.aload(1); h.virt(BI, "intValue", "()I"); o.printlnInt();
  }, 2);

  const optionalDemo = method("optionalDemo", (h) => {
    const { a, o } = h;
    o.getstaticOut(); o.ldcString("x"); h.stat(OPT, "of", "(Ljava/lang/Object;)Ljava/util/Optional;"); h.virt(OPT, "get", "()Ljava/lang/Object;"); h.castStr(); o.printlnString();
    o.getstaticOut(); h.stat(OPT, "empty", "()Ljava/util/Optional;"); h.virt(OPT, "isPresent", "()Z"); h.pBool();
    o.getstaticOut(); a.op(0x01); h.stat(OPT, "ofNullable", "(Ljava/lang/Object;)Ljava/util/Optional;"); o.ldcString("def"); h.virt(OPT, "orElse", "(Ljava/lang/Object;)Ljava/lang/Object;"); h.castStr(); o.printlnString();
    o.getstaticOut(); o.ldcString("y"); h.stat(OPT, "of", "(Ljava/lang/Object;)Ljava/util/Optional;"); h.pObj();
    o.getstaticOut(); h.stat(OPT, "empty", "()Ljava/util/Optional;"); h.pObj();
  }, 1);

  const ioDemo = method("ioDemo", (h) => { // BAOS/BAIS part
    const { a, o } = h;
    h.newInit(BAOS, "()V"); h.astore(1);
    h.aload(1); h.bipush(104); h.virt(BAOS, "write", "(I)V");
    h.aload(1); h.bipush(105); h.virt(BAOS, "write", "(I)V");
    h.aload(1); o.ldcString("!"); h.virt("java/lang/String", "getBytes", "()[B"); h.virt(BAOS, "write", "([B)V");
    o.getstaticOut(); h.aload(1); h.virt(BAOS, "toString", "()Ljava/lang/String;"); o.printlnString();
    o.getstaticOut(); h.aload(1); h.virt(BAOS, "size", "()I"); o.printlnInt();
    o.getstaticOut(); h.aload(1); h.virt(BAOS, "toByteArray", "()[B"); a.op(0xbe); o.printlnInt();
    o.newObj(BAIS); a.op(0x59); h.aload(1); h.virt(BAOS, "toByteArray", "()[B"); h.spec(BAIS, "<init>", "([B)V"); h.astore(2);
    o.getstaticOut(); h.aload(2); h.virt(BAIS, "read", "()I"); o.printlnInt();
    h.bipush(2); a.op(0xbc, 0x08); h.astore(3);
    o.getstaticOut(); h.aload(2); h.aload(3); h.ipush(0); h.bipush(2); h.virt(BAIS, "read", "([BII)I"); o.printlnInt();
    o.getstaticOut(); h.aload(3); h.ipush(1); a.op(0x33); o.printlnInt();
    o.getstaticOut(); h.aload(2); h.virt(BAIS, "available", "()I"); o.printlnInt();
  }, 4);

  const ioDemo2 = method("ioDemo2", (h) => {
    const { a, o } = h;
    h.newInit(SW, "()V"); h.astore(1);
    h.aload(1); o.ldcString("ab"); h.virt(SW, "write", "(Ljava/lang/String;)V");
    h.aload(1); h.bipush(99); h.virt(SW, "write", "(I)V");
    o.getstaticOut(); h.aload(1); h.virt(SW, "toString", "()Ljava/lang/String;"); o.printlnString();
    h.newInit(SW, "()V"); h.astore(1);
    o.newObj(PW); a.op(0x59); h.aload(1); h.spec(PW, "<init>", "(Ljava/io/Writer;)V"); h.astore(2);
    h.aload(2); h.bipush(42); h.virt(PW, "print", "(I)V");
    h.aload(2); h.virt(PW, "println", "()V");
    h.aload(2); o.ldcString("line"); h.virt(PW, "println", "(Ljava/lang/String;)V");
    h.aload(2); h.virt(PW, "flush", "()V");
    o.getstaticOut(); h.aload(1); h.virt(SW, "toString", "()Ljava/lang/String;"); o.printlnString();
  }, 3);

  const ioDemo3 = method("ioDemo3", (h) => {
    const { a, o } = h;
    o.newObj(SR); a.op(0x59); o.ldcString("l1\nl2\n"); h.spec(SR, "<init>", "(Ljava/lang/String;)V"); h.astore(1);
    o.newObj(BR); a.op(0x59); h.aload(1); h.spec(BR, "<init>", "(Ljava/io/Reader;)V"); h.astore(2);
    o.getstaticOut(); h.aload(2); h.virt(BR, "readLine", "()Ljava/lang/String;"); o.printlnString();
    o.getstaticOut(); h.aload(2); h.virt(BR, "readLine", "()Ljava/lang/String;"); o.printlnString();
    o.getstaticOut(); h.aload(2); h.virt(BR, "read", "()I"); o.printlnInt();
    o.newObj(SR); a.op(0x59); o.ldcString("xy"); h.spec(SR, "<init>", "(Ljava/lang/String;)V"); h.astore(1);
    o.getstaticOut(); h.aload(1); h.virt(SR, "read", "()I"); o.printlnInt();
  }, 3);

  const miscDemo = (() => {
    const a = new Asm(cp); const h = mk(a); const { o } = h;
    const exTable = [];
    o.getstaticOut(); o.ldcString("héllo"); h.virt("java/lang/String", "getBytes", "()[B"); a.op(0xbe); o.printlnInt();
    o.getstaticOut(); h.ipush(5); h.boxInt(); h.ipush(5); h.boxInt(); h.virt("java/lang/Integer", "equals", "(Ljava/lang/Object;)Z"); h.pBool();
    o.getstaticOut(); h.ipush(5); h.boxInt(); h.virt("java/lang/Integer", "hashCode", "()I"); o.printlnInt();
    h.makeInts(1, [1, 2, 3]);
    h.ipush(3); a.op(0xbc, 0x0a); h.astore(2);
    h.aload(1); h.ipush(0); h.aload(2); h.ipush(0); h.ipush(3);
    h.stat("java/lang/System", "arraycopy", "(Ljava/lang/Object;ILjava/lang/Object;II)V");
    o.getstaticOut(); h.aload(2); h.stat("java/util/Arrays", "toString", "([I)Ljava/lang/String;"); o.printlnString();
    o.getstaticOut(); a.op(0x01); o.ldcString("dflt"); h.stat("java/util/Objects", "toString", "(Ljava/lang/Object;Ljava/lang/String;)Ljava/lang/String;"); o.printlnString();
    o.getstaticOut(); o.ldcString("keep"); h.stat("java/util/Objects", "requireNonNull", "(Ljava/lang/Object;)Ljava/lang/Object;"); h.castStr(); o.printlnString();

    const tNpe = a.at();
    a.op(0x01); h.stat("java/util/Objects", "requireNonNull", "(Ljava/lang/Object;)Ljava/lang/Object;"); h.pop();
    o.getstaticOut(); o.ldcString("no-throw-npe"); o.printlnString();
    a.branch(0xa7, "AfterNpe");
    const hNpe = a.at(); h.pop();
    o.getstaticOut(); o.ldcString("npe-caught"); o.printlnString();
    a.label("AfterNpe"); const afterNpeOff = a.at();
    exTable.push({ start: tNpe, end: hNpe, handler: hNpe, catchType: cp.clazz("java/lang/NullPointerException") });

    const tNse = a.at();
    h.stat("java/util/Collections", "emptyList", "()Ljava/util/List;"); h.iface("java/util/List", "iterator", "()Ljava/util/Iterator;", 1);
    h.iface("java/util/Iterator", "next", "()Ljava/lang/Object;", 1); h.pop();
    o.getstaticOut(); o.ldcString("no-throw-nse"); o.printlnString();
    a.branch(0xa7, "AfterNse");
    const hNse = a.at(); h.pop();
    o.getstaticOut(); o.ldcString("noelem-caught"); o.printlnString();
    a.label("AfterNse"); const afterNseOff = a.at();
    exTable.push({ start: tNse, end: hNse, handler: hNse, catchType: cp.clazz("java/util/NoSuchElementException") });

    const tAr = a.at();
    h.getstatic(BI, "ONE", "Ljava/math/BigInteger;"); o.ldcLong(0); h.stat(BI, "valueOf", "(J)Ljava/math/BigInteger;");
    h.virt(BI, "divide", "(Ljava/math/BigInteger;)Ljava/math/BigInteger;"); h.pop();
    o.getstaticOut(); o.ldcString("no-throw-ar"); o.printlnString();
    a.branch(0xa7, "AfterAr");
    const hAr = a.at(); h.pop();
    o.getstaticOut(); o.ldcString("arith-caught"); o.printlnString();
    a.label("AfterAr"); const afterArOff = a.at();
    exTable.push({ start: tAr, end: hAr, handler: hAr, catchType: cp.clazz("java/lang/ArithmeticException") });

    h.newInit(AL, "()V"); h.astore(3);
    h.aload(3); o.ldcString("a"); h.virt(AL, "add", "(Ljava/lang/Object;)Z"); h.pop();
    const tIo = a.at();
    h.aload(3); h.bipush(99); h.virt(AL, "get", "(I)Ljava/lang/Object;"); h.pop();
    o.getstaticOut(); o.ldcString("no-throw-io"); o.printlnString();
    a.branch(0xa7, "AfterIo");
    const hIo = a.at(); h.pop();
    o.getstaticOut(); o.ldcString("oob-caught"); o.printlnString();
    a.label("AfterIo"); const afterIoOff = a.at();
    exTable.push({ start: tIo, end: hIo, handler: hIo, catchType: cp.clazz("java/lang/IndexOutOfBoundsException") });

    a.op(0xb1);
    const L3 = ["top", "[I", "[I"];
    const L4 = ["top", "[I", "[I", "Ljava/util/ArrayList;"];
    return {
      name: "miscDemo", descriptor: "()V", access: 0x0009, code: a.build(), exceptions: exTable, maxStack: 8, maxLocals: 4,
      stackMap: [
        { offset: hNpe, locals: L3, stack: ["Ljava/lang/NullPointerException;"] },
        { offset: afterNpeOff, locals: L3, stack: [] },
        { offset: hNse, locals: L3, stack: ["Ljava/util/NoSuchElementException;"] },
        { offset: afterNseOff, locals: L3, stack: [] },
        { offset: hAr, locals: L3, stack: ["Ljava/lang/ArithmeticException;"] },
        { offset: afterArOff, locals: L3, stack: [] },
        { offset: hIo, locals: L4, stack: ["Ljava/lang/IndexOutOfBoundsException;"] },
        { offset: afterIoOff, locals: L4, stack: [] },
      ],
    };
  })();

  const ma = new Asm(cp);
  for (const n of ["listDemo", "linkedDemo", "mapDemo", "setDemo", "arraysDemo", "collDemo", "randomDemo", "tokenDemo", "bigintDemo", "optionalDemo", "ioDemo", "ioDemo2", "ioDemo3", "miscDemo"]) {
    ma.op(0xb8, ...U2(cp.methodref("CollectionsDemo", n, "()V")));
  }
  ma.op(0xb1);
  const main = { name: "main", descriptor: "([Ljava/lang/String;)V", access: 0x0009, code: ma.build(), maxStack: 1, maxLocals: 1 };
  const cls = buildClass({
    cp, name: "CollectionsDemo", major: 52,
    methods: [main, listDemo, linkedDemo, mapDemo, setDemo, arraysDemo, collDemo, randomDemo, tokenDemo, bigintDemo, optionalDemo, ioDemo, ioDemo2, ioDemo3, miscDemo, defaultCtor(cp, "CollectionsDemo")],
  });
  write("collections.jar", jar({ "CollectionsDemo.class": cls }, "CollectionsDemo"));
}

// ---- 13. maven-project.zip (Maven source project; detection demo) --------------
{
  const pom = `<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <parent>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-parent</artifactId>
    <version>3.2.0</version>
  </parent>
  <groupId>com.example</groupId>
  <artifactId>demo-app</artifactId>
  <version>1.2.0</version>
  <packaging>jar</packaging>
  <properties>
    <maven.compiler.release>17</maven.compiler.release>
  </properties>
  <dependencies>
    <dependency>
      <groupId>com.google.code.gson</groupId>
      <artifactId>gson</artifactId>
      <version>2.10.1</version>
    </dependency>
    <dependency>
      <groupId>org.slf4j</groupId>
      <artifactId>slf4j-api</artifactId>
      <version>2.0.9</version>
      <scope>runtime</scope>
    </dependency>
    <dependency>
      <groupId>org.junit.jupiter</groupId>
      <artifactId>junit-jupiter</artifactId>
      <version>5.10.0</version>
      <scope>test</scope>
    </dependency>
  </dependencies>
</project>
`;
  const appJava = `package com.example;

public class App {
    public static void main(String[] args) {
        System.out.println("demo");
    }
}
`;
  const stringsJava = `package com.example.util;

public final class Strings {
    private Strings() {}
    public static String shout(String s) { return s.toUpperCase(); }
}
`;
  const testJava = `package com.example;

import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.assertEquals;

class AppTest {
    @Test void testShout() { assertEquals("DEMO", com.example.util.Strings.shout("demo")); }
}
`;
  write("maven-project.zip", zipSync({
    "pom.xml": strToU8(pom),
    "src/main/java/com/example/App.java": strToU8(appJava),
    "src/main/java/com/example/util/Strings.java": strToU8(stringsJava),
    "src/main/resources/app.properties": strToU8("app.name=demo\napp.port=8080\n"),
    "src/test/java/com/example/AppTest.java": strToU8(testJava),
    "README.md": strToU8("# demo-app\n\nMaven sample project (sources only — compile with Maven, then convert the JAR).\n"),
  }));
}

// ---- 14. gradle-project.zip (Gradle multi-module source project) ----------------
{
  const settings = `rootProject.name = 'shop'

include ':core', ':app'
`;
  const rootBuild = `plugins {
    id 'java'
}

java {
    toolchain {
        languageVersion = JavaLanguageVersion.of(21)
    }
}

dependencies {
    implementation 'com.google.code.gson:gson:2.10.1'
    testImplementation 'org.junit.jupiter:junit-jupiter:5.10.0'
}
`;
  const coreJava = `package com.example.core;

public final class Core {
    private Core() {}
    public static int twice(int x) { return x * 2; }
}
`;
  const mainJava = `package com.example.app;

public class Main {
    public static void main(String[] args) {
        System.out.println(com.example.core.Core.twice(21));
    }
}
`;
  write("gradle-project.zip", zipSync({
    "settings.gradle": strToU8(settings),
    "build.gradle": strToU8(rootBuild),
    "gradle.properties": strToU8("org.gradle.jvmargs=-Xmx1g\n"),
    "core/src/main/java/com/example/core/Core.java": strToU8(coreJava),
    "app/src/main/java/com/example/app/Main.java": strToU8(mainJava),
    "app/src/main/resources/logback.xml": strToU8("<configuration/>\n"),
  }));
}

// ---- 15. nested.jar (JAR-in-JAR-in-JAR; recursive inspection demo) ---------------
{
  const tinyMain = (className, line) => {
    const cp = new CP();
    const a = new Asm(cp); const o = opsFor(cp, a);
    o.getstaticOut(); o.ldcString(line); o.printlnString();
    a.op(0xb1);
    const main = { name: "main", descriptor: "([Ljava/lang/String;)V", access: 0x0009, code: a.build(), maxStack: 2, maxLocals: 1 };
    return buildClass({ cp, name: className, methods: [main, defaultCtor(cp, className)] });
  };
  const deepJar = jar({ "DeepMain.class": tinyMain("DeepMain", "deep") }, "DeepMain");
  const innerJar = jar({
    "InnerMain.class": tinyMain("InnerMain", "inner"),
    "lib/deep.jar": deepJar,
  }, "InnerMain");
  const utilJar = jar({ "Util.class": tinyMain("Util", "util") }, null);
  write("nested.jar", jar({
    "OuterMain.class": tinyMain("OuterMain", "outer"),
    "lib/inner.jar": innerJar,
    "lib/util.jar": utilJar,
  }, "OuterMain"));
}

// ---- 16. apis.jar (uses java.time-adjacent/regex/serialization APIs; strategy D) --
{
  const cp = new CP();
  const a = new Asm(cp); const o = opsFor(cp, a);
  o.getstaticOut(); o.ldcString("apis demo"); o.printlnString();
  // System.out.println(new java.util.Date())
  o.getstaticOut();
  o.newObj("java/util/Date"); a.op(0x59);
  o.invokeSpecial("java/util/Date", "<init>", "()V");
  o.invokeVirtual("java/util/Date", "toString", "()Ljava/lang/String;");
  o.printlnString();
  // System.out.println(java.util.regex.Pattern.compile("a+").matcher("aaa").find())
  o.getstaticOut(); o.ldcString("a+");
  o.invokeStatic("java/util/regex/Pattern", "compile", "(Ljava/lang/String;)Ljava/util/regex/Pattern;");
  o.ldcString("aaa");
  o.invokeVirtual("java/util/regex/Pattern", "matcher", "(Ljava/lang/CharSequence;)Ljava/util/regex/Matcher;");
  o.invokeVirtual("java/util/regex/Matcher", "find", "()Z");
  o.invokeVirtual("java/io/PrintStream", "println", "(Z)V");
  // ObjectOutputStream oos = new ObjectOutputStream(new ByteArrayOutputStream()); oos.writeObject("x"); oos.close();
  o.newObj("java/io/ByteArrayOutputStream"); a.op(0x59);
  o.invokeSpecial("java/io/ByteArrayOutputStream", "<init>", "()V");
  a.op(0x4c); // astore_1
  o.newObj("java/io/ObjectOutputStream"); a.op(0x59);
  a.op(0x2b); // aload_1
  o.invokeSpecial("java/io/ObjectOutputStream", "<init>", "(Ljava/io/OutputStream;)V");
  a.op(0x4d); // astore_2
  a.op(0x2c); o.ldcString("x"); // aload_2 ldc "x"
  o.invokeVirtual("java/io/ObjectOutputStream", "writeObject", "(Ljava/lang/Object;)V");
  a.op(0x2c);
  o.invokeVirtual("java/io/ObjectOutputStream", "close", "()V");
  o.getstaticOut(); o.ldcString("done"); o.printlnString();
  a.op(0xb1);
  const main = { name: "main", descriptor: "([Ljava/lang/String;)V", access: 0x0009, code: a.build(), maxStack: 4, maxLocals: 3 };
  const cls = buildClass({ cp, name: "ApiDemo", methods: [main, defaultCtor(cp, "ApiDemo")] });
  write("apis.jar", jar({ "ApiDemo.class": cls }, "ApiDemo"));
}


// ---- 17. java15.jar (Java 5 / major 49: File family, URL, Point/Dimension, synchronized) --
// Locals stay in slots 0..3 (shortcut aload/astore only): the pre-50 type
// inference verifier rejects some generic-aload/astore patterns in
// hand-written bytecode, and slots are reused across disjoint lifetimes.
{
  const cp = new CP();
  const a = new Asm(cp); const o = opsFor(cp, a);
  const U2a = (n) => [(n >> 8) & 0xff, n & 0xff];
  const astore = (i) => { a.op(0x4b + i); }; // astore_0=0x4b .. astore_3=0x4e
  const aload = (i) => { a.op(0x2a + i); };  // aload_0=0x2a .. aload_3=0x2d
  const invokeS = (own, n, d) => o.invokeSpecial(own, n, d);
  const invokeV = (own, n, d) => o.invokeVirtual(own, n, d);
  const printStr = (s) => { o.getstaticOut(); o.ldcString(s); o.printlnString(); };
  const CLS = "Java15Demo";
  // slot map: 1=dir/fos/fis/raf/url/m(temp), 2=f/point/dim, 3=buf, then m in 3
  // --- main ---
  // File dir = new File("data"); println(dir.mkdirs());
  o.newObj("java/io/File"); a.op(0x59); o.ldcString("data"); invokeS("java/io/File", "<init>", "(Ljava/lang/String;)V"); astore(1);
  o.getstaticOut(); aload(1); invokeV("java/io/File", "mkdirs", "()Z");
  o.invokeVirtual("java/io/PrintStream", "println", "(Z)V");
  // File f = new File(dir, "note.txt"); println(f.getName()); println(f.getParent());
  o.newObj("java/io/File"); a.op(0x59); aload(1); o.ldcString("note.txt"); invokeS("java/io/File", "<init>", "(Ljava/io/File;Ljava/lang/String;)V"); astore(2);
  o.getstaticOut(); aload(2); invokeV("java/io/File", "getName", "()Ljava/lang/String;"); o.printlnString();
  o.getstaticOut(); aload(2); invokeV("java/io/File", "getParent", "()Ljava/lang/String;"); o.printlnString();
  // FileOutputStream fos = new FileOutputStream(f) [slot3]; write; close; println exists/length
  o.newObj("java/io/FileOutputStream"); a.op(0x59); aload(2); invokeS("java/io/FileOutputStream", "<init>", "(Ljava/io/File;)V"); astore(3);
  aload(3); o.ldcString("hello java15"); invokeV("java/lang/String", "getBytes", "()[B");
  invokeV("java/io/FileOutputStream", "write", "([B)V");
  aload(3); invokeV("java/io/FileOutputStream", "close", "()V");
  o.getstaticOut(); aload(2); invokeV("java/io/File", "exists", "()Z"); o.invokeVirtual("java/io/PrintStream", "println", "(Z)V");
  o.getstaticOut(); aload(2); invokeV("java/io/File", "length", "()J"); o.printlnLong();
  // FileInputStream fis = new FileInputStream(f) [slot2, f dead after]; byte[] buf slot3
  o.newObj("java/io/FileInputStream"); a.op(0x59); aload(2); invokeS("java/io/FileInputStream", "<init>", "(Ljava/io/File;)V"); astore(2);
  a.op(0x10, 12); a.op(0xbc, 8); astore(3); // bipush 12; newarray byte; buf
  o.getstaticOut(); aload(2); aload(3); a.op(0x03); a.op(0x10, 12);
  invokeV("java/io/FileInputStream", "read", "([BII)I"); o.printlnInt();
  o.getstaticOut(); o.newObj("java/lang/String"); a.op(0x59); aload(3);
  invokeS("java/lang/String", "<init>", "([B)V"); o.printlnString();
  aload(2); invokeV("java/io/FileInputStream", "close", "()V");
  // --- RandomAccessFile [slot1] ---
  o.newObj("java/io/RandomAccessFile"); a.op(0x59); o.ldcString("data/num.txt"); o.ldcString("rw");
  invokeS("java/io/RandomAccessFile", "<init>", "(Ljava/lang/String;Ljava/lang/String;)V"); astore(1);
  aload(1); o.ldcString("ABC"); invokeV("java/lang/String", "getBytes", "()[B");
  invokeV("java/io/RandomAccessFile", "write", "([B)V");
  aload(1); a.op(0x0a); // lconst_1
  invokeV("java/io/RandomAccessFile", "seek", "(J)V");
  o.getstaticOut(); aload(1); invokeV("java/io/RandomAccessFile", "read", "()I"); o.printlnInt();
  o.getstaticOut(); aload(1); invokeV("java/io/RandomAccessFile", "length", "()J"); o.printlnLong();
  o.getstaticOut(); aload(1); invokeV("java/io/RandomAccessFile", "getFilePointer", "()J"); o.printlnLong();
  aload(1); invokeV("java/io/RandomAccessFile", "close", "()V");
  printStr("raf-done");
  // --- URL [slot1] ---
  o.newObj("java/net/URL"); a.op(0x59); o.ldcString("https://User@Example.COM:443/a/../b?x=1#frag");
  invokeS("java/net/URL", "<init>", "(Ljava/lang/String;)V"); astore(1);
  const urlPrint = (meth, desc, isInt) => {
    o.getstaticOut(); aload(1); invokeV("java/net/URL", meth, desc);
    if (isInt) o.printlnInt(); else o.printlnString();
  };
  urlPrint("getProtocol", "()Ljava/lang/String;");
  urlPrint("getHost", "()Ljava/lang/String;");
  urlPrint("getPort", "()I", true);
  urlPrint("getPath", "()Ljava/lang/String;");
  urlPrint("getQuery", "()Ljava/lang/String;");
  urlPrint("getRef", "()Ljava/lang/String;");
  urlPrint("getAuthority", "()Ljava/lang/String;");
  urlPrint("getUserInfo", "()Ljava/lang/String;");
  urlPrint("toString", "()Ljava/lang/String;");
  o.getstaticOut(); aload(1);
  o.newObj("java/net/URL"); a.op(0x59); o.ldcString("https://User@Example.COM:443/b?x=1#other");
  invokeS("java/net/URL", "<init>", "(Ljava/lang/String;)V");
  invokeV("java/net/URL", "equals", "(Ljava/lang/Object;)Z");
  o.invokeVirtual("java/io/PrintStream", "println", "(Z)V");
  // --- Point [slot2] ---
  o.newObj("java/awt/Point"); a.op(0x59); a.op(0x06); a.op(0x07); // iconst_3 iconst_4
  invokeS("java/awt/Point", "<init>", "(II)V"); astore(2);
  aload(2); a.op(0x04); a.op(0x02); // iconst_1 iconst_m1
  invokeV("java/awt/Point", "translate", "(II)V");
  o.getstaticOut(); aload(2); invokeV("java/awt/Point", "toString", "()Ljava/lang/String;"); o.printlnString();
  o.getstaticOut(); aload(2); o.getfield("java/awt/Point", "x", "I"); o.printlnInt();
  o.getstaticOut(); aload(2); o.getfield("java/awt/Point", "y", "I"); o.printlnInt();
  // --- Dimension [slot2] ---
  o.newObj("java/awt/Dimension"); a.op(0x59); a.op(0x10, 10); a.op(0x10, 20); // bipush
  invokeS("java/awt/Dimension", "<init>", "(II)V"); astore(2);
  o.getstaticOut(); aload(2); o.getfield("java/awt/Dimension", "width", "I"); o.printlnInt();
  o.getstaticOut(); aload(2); o.getfield("java/awt/Dimension", "height", "I"); o.printlnInt();
  o.getstaticOut(); aload(2); invokeV("java/awt/Dimension", "getSize", "()Ljava/awt/Dimension;");
  invokeV("java/awt/Dimension", "toString", "()Ljava/lang/String;"); o.printlnString();
  // --- synchronized counter [m in slot3] ---
  o.newObj(CLS); a.op(0x59); invokeS(CLS, "<init>", "()V"); astore(3);
  aload(3); invokeV(CLS, "syncDemo", "()V");
  aload(3); invokeV(CLS, "syncDemo", "()V");
  o.getstaticOut(); a.op(0xb2, ...U2a(cp.fieldref(CLS, "counter", "I"))); o.printlnInt();
  printStr("done");
  a.op(0xb1);
  const main = { name: "main", descriptor: "([Ljava/lang/String;)V", access: 0x0009, code: a.build(), maxStack: 8, maxLocals: 4 };

  // syncDemo(): synchronized (this) { counter++; }
  const b = new Asm(cp);
  b.op(0x2a);            // aload_0
  b.op(0xc2);            // monitorenter
  b.op(0xb2, ...U2a(cp.fieldref(CLS, "counter", "I"))); // getstatic counter
  b.op(0x04);            // iconst_1
  b.op(0x60);            // iadd
  b.op(0xb3, ...U2a(cp.fieldref(CLS, "counter", "I"))); // putstatic counter
  b.op(0x2a);            // aload_0
  b.op(0xc3);            // monitorexit
  b.op(0xb1);            // return
  const syncDemo = { name: "syncDemo", descriptor: "()V", access: 0x0001, code: b.build(), maxStack: 2, maxLocals: 1 };

  const cls = buildClass({
    cp, name: CLS, major: 49,
    fields: [{ name: "counter", descriptor: "I", access: 0x0009 }],
    methods: [main, syncDemo, defaultCtor(cp, CLS)],
  });
  write("java15.jar", jar({ "Java15Demo.class": cls }, "Java15Demo"));
}

// ---- 18. netdemo.jar (networking values that need no I/O; major 49) -----------
// URL components, InetAddress/InetSocketAddress values, and URLConnection
// configuration state. No connect() happens, so output is deterministic in
// every host. (Live HTTP/socket behavior is covered by httpdemo/sockdemo
// fixtures driven against fake transports in tests/networking.test.ts.)
{
  const cp = new CP();
  const a = new Asm(cp); const o = opsFor(cp, a);
  const aload = (i) => { a.op(0x2a + i); };
  const astore = (i) => { a.op(0x4b + i); };
  const invokeS = (own, n, d) => o.invokeSpecial(own, n, d);
  const invokeV = (own, n, d) => o.invokeVirtual(own, n, d);
  const printStr = (s) => { o.getstaticOut(); o.ldcString(s); o.printlnString(); };
  const printCall = (slot, own, n, d, isInt) => {
    o.getstaticOut(); aload(slot); invokeV(own, n, d);
    if (isInt) o.printlnInt(); else if (d === "()Z") o.invokeVirtual("java/io/PrintStream", "println", "(Z)V"); else o.printlnString();
  };
  // URL u = new URL("https://example.com:8443/a/b?x=1#frag") [slot1]
  o.newObj("java/net/URL"); a.op(0x59); o.ldcString("https://example.com:8443/a/b?x=1#frag");
  invokeS("java/net/URL", "<init>", "(Ljava/lang/String;)V"); astore(1);
  printCall(1, "java/net/URL", "getProtocol", "()Ljava/lang/String;");
  printCall(1, "java/net/URL", "getHost", "()Ljava/lang/String;");
  printCall(1, "java/net/URL", "getPort", "()I", true);
  printCall(1, "java/net/URL", "getPath", "()Ljava/lang/String;");
  printCall(1, "java/net/URL", "getQuery", "()Ljava/lang/String;");
  printCall(1, "java/net/URL", "getRef", "()Ljava/lang/String;");
  // InetAddress a = InetAddress.getByName("localhost") [slot1]
  o.ldcString("localhost");
  o.invokeStatic("java/net/InetAddress", "getByName", "(Ljava/lang/String;)Ljava/net/InetAddress;");
  astore(1);
  printCall(1, "java/net/InetAddress", "getHostName", "()Ljava/lang/String;");
  printCall(1, "java/net/InetAddress", "getHostAddress", "()Ljava/lang/String;");
  printCall(1, "java/net/InetAddress", "toString", "()Ljava/lang/String;");
  // InetAddress b = InetAddress.getByName("93.184.216.34") [slot1]
  o.ldcString("93.184.216.34");
  o.invokeStatic("java/net/InetAddress", "getByName", "(Ljava/lang/String;)Ljava/net/InetAddress;");
  astore(1);
  printCall(1, "java/net/InetAddress", "getHostName", "()Ljava/lang/String;");
  printCall(1, "java/net/InetAddress", "getHostAddress", "()Ljava/lang/String;");
  printCall(1, "java/net/InetAddress", "toString", "()Ljava/lang/String;");
  // InetSocketAddress isa = new InetSocketAddress("example.com", 8080) [slot1]
  o.newObj("java/net/InetSocketAddress"); a.op(0x59); o.ldcString("example.com");
  a.op(0x11, 0x1f, 0x90); // sipush 8080
  invokeS("java/net/InetSocketAddress", "<init>", "(Ljava/lang/String;I)V"); astore(1);
  printCall(1, "java/net/InetSocketAddress", "getHostString", "()Ljava/lang/String;");
  printCall(1, "java/net/InetSocketAddress", "getPort", "()I", true);
  printCall(1, "java/net/InetSocketAddress", "toString", "()Ljava/lang/String;");
  // URLConnection c = new URL("http://127.0.0.1:9/x").openConnection() [slot2]
  o.newObj("java/net/URL"); a.op(0x59); o.ldcString("http://127.0.0.1:9/x");
  invokeS("java/net/URL", "<init>", "(Ljava/lang/String;)V");
  invokeV("java/net/URL", "openConnection", "()Ljava/net/URLConnection;");
  astore(2);
  printCall(2, "java/net/URLConnection", "getRequestMethod", "()Ljava/lang/String;");
  printCall(2, "java/net/URLConnection", "getDoOutput", "()Z");
  aload(2); a.op(0x04); invokeV("java/net/URLConnection", "setDoOutput", "(Z)V");
  printCall(2, "java/net/URLConnection", "getDoOutput", "()Z");
  o.getstaticOut(); aload(2); invokeV("java/net/URLConnection", "getURL", "()Ljava/net/URL;");
  invokeV("java/net/URL", "getProtocol", "()Ljava/lang/String;"); o.printlnString();
  // HttpURLConnection statics
  o.getstaticOut();
  o.invokeStatic("java/net/HttpURLConnection", "getInstanceFollowRedirects", "()Z");
  o.invokeVirtual("java/io/PrintStream", "println", "(Z)V");
  o.getstaticOut();
  a.op(0xb2, ...U2(cp.fieldref("java/net/HttpURLConnection", "HTTP_OK", "I")));
  o.printlnInt();
  printStr("done");
  a.op(0xb1);
  const main = { name: "main", descriptor: "([Ljava/lang/String;)V", access: 0x0009, code: a.build(), maxStack: 4, maxLocals: 4 };
  const cls = buildClass({ cp, name: "NetDemo", major: 49, methods: [main, defaultCtor(cp, "NetDemo")] });
  write("netdemo.jar", jar({ "NetDemo.class": cls }, "NetDemo"));
}

// ---- 19. httpdemo.jar (live HTTP over the sync-XHR bridge; major 49) ----------
// URL.openConnection -> setRequestProperty -> getInputStream/read ->
// getHeaderField/getContentLength. The transport is the host's synchronous
// XHR; tests drive it with a fake XMLHttpRequest serving canned responses.
// On HTTP >= 400 getInputStream raises FileNotFoundException (caught here).
{
  const cp = new CP();
  const a = new Asm(cp); const o = opsFor(cp, a);
  const aload = (i) => { a.op(0x2a + i); };
  const astore = (i) => { a.op(0x4b + i); };
  const invokeS = (own, n, d) => o.invokeSpecial(own, n, d);
  const invokeV = (own, n, d) => o.invokeVirtual(own, n, d);
  const exTable = [];
  const t0 = a.at();
  // URL u = new URL("http://127.0.0.1:8123/greet") [slot1]
  o.newObj("java/net/URL"); a.op(0x59); o.ldcString("http://127.0.0.1:8123/greet");
  invokeS("java/net/URL", "<init>", "(Ljava/lang/String;)V"); astore(1);
  // URLConnection c = u.openConnection() [slot2]
  aload(1); invokeV("java/net/URL", "openConnection", "()Ljava/net/URLConnection;"); astore(2);
  // c.setRequestProperty("X-Test", "yes")
  aload(2); o.ldcString("X-Test"); o.ldcString("yes");
  invokeV("java/net/URLConnection", "setRequestProperty", "(Ljava/lang/String;Ljava/lang/String;)V");
  // InputStream in = c.getInputStream() [slot3]
  aload(2); invokeV("java/net/URLConnection", "getInputStream", "()Ljava/io/InputStream;"); astore(3);
  // println(in.read()) x3
  for (let i = 0; i < 3; i++) {
    o.getstaticOut(); aload(3); invokeV("java/io/InputStream", "read", "()I"); o.printlnInt();
  }
  // println(c.getHeaderField("X-Reply")); println(c.getContentLength());
  o.getstaticOut(); aload(2); o.ldcString("X-Reply");
  invokeV("java/net/URLConnection", "getHeaderField", "(Ljava/lang/String;)Ljava/lang/String;"); o.printlnString();
  o.getstaticOut(); aload(2); invokeV("java/net/URLConnection", "getContentLength", "()I"); o.printlnInt();
  a.branch(0xa7, "httpAfter");
  const h1 = a.at();
  astore(3); // e
  o.getstaticOut(); o.ldcString("ERR"); o.printlnString();
  o.getstaticOut(); aload(3);
  invokeV("java/lang/Throwable", "getMessage", "()Ljava/lang/String;"); o.printlnString();
  a.label("httpAfter");
  exTable.push({ start: t0, end: h1, handler: h1, catchType: cp.clazz("java/lang/Exception") });
  o.getstaticOut(); o.ldcString("done"); o.printlnString();
  a.op(0xb1);
  const main = { name: "main", descriptor: "([Ljava/lang/String;)V", access: 0x0009, code: a.build(), exceptions: exTable, maxStack: 4, maxLocals: 4 };
  const cls = buildClass({ cp, name: "HttpDemo", major: 49, methods: [main, defaultCtor(cp, "HttpDemo")] });
  write("httpdemo.jar", jar({ "HttpDemo.class": cls }, "HttpDemo"));
}

// ---- 20. sockdemo.jar (raw TCP via the socket gateway; major 49) --------------
// new Socket(host, port) -> setSoTimeout -> getOutputStream/write('!') ->
// getInputStream/read x2 (the gateway's peer answers "pong") -> getPort ->
// isClosed/close/isClosed. With no gateway configured the constructor raises
// SocketException("no socket gateway configured..."), caught and printed.
{
  const cp = new CP();
  const a = new Asm(cp); const o = opsFor(cp, a);
  const aload = (i) => { a.op(0x2a + i); };
  const astore = (i) => { a.op(0x4b + i); };
  const invokeS = (own, n, d) => o.invokeSpecial(own, n, d);
  const invokeV = (own, n, d) => o.invokeVirtual(own, n, d);
  const printBoolCall = (slot, own, n, d) => {
    o.getstaticOut(); aload(slot); invokeV(own, n, d);
    o.invokeVirtual("java/io/PrintStream", "println", "(Z)V");
  };
  const exTable = [];
  const t0 = a.at();
  // Socket s = new Socket("127.0.0.1", 9123) [slot1]
  o.newObj("java/net/Socket"); a.op(0x59); o.ldcString("127.0.0.1"); a.op(0x11, 0x23, 0xa3); // sipush 9123
  invokeS("java/net/Socket", "<init>", "(Ljava/lang/String;I)V"); astore(1);
  // s.setSoTimeout(3000)
  aload(1); a.op(0x11, 0x0b, 0xb8); invokeV("java/net/Socket", "setSoTimeout", "(I)V");
  // OutputStream out = s.getOutputStream() [slot2]; out.write(33) // '!'
  aload(1); invokeV("java/net/Socket", "getOutputStream", "()Ljava/io/OutputStream;"); astore(2);
  aload(2); a.op(0x10, 33); invokeV("java/io/OutputStream", "write", "(I)V");
  // InputStream in = s.getInputStream() [slot3]
  aload(1); invokeV("java/net/Socket", "getInputStream", "()Ljava/io/InputStream;"); astore(3);
  o.getstaticOut(); aload(3); invokeV("java/io/InputStream", "read", "()I"); o.printlnInt();
  o.getstaticOut(); aload(3); invokeV("java/io/InputStream", "read", "()I"); o.printlnInt();
  // println(s.getPort()); println(s.isClosed()); s.close(); println(s.isClosed());
  o.getstaticOut(); aload(1); invokeV("java/net/Socket", "getPort", "()I"); o.printlnInt();
  printBoolCall(1, "java/net/Socket", "isClosed", "()Z");
  aload(1); invokeV("java/net/Socket", "close", "()V");
  printBoolCall(1, "java/net/Socket", "isClosed", "()Z");
  a.branch(0xa7, "sockAfter");
  const h1 = a.at();
  astore(3); // e
  o.getstaticOut(); o.ldcString("ERR"); o.printlnString();
  o.getstaticOut(); aload(3);
  invokeV("java/lang/Throwable", "getMessage", "()Ljava/lang/String;"); o.printlnString();
  a.label("sockAfter");
  exTable.push({ start: t0, end: h1, handler: h1, catchType: cp.clazz("java/lang/Exception") });
  o.getstaticOut(); o.ldcString("done"); o.printlnString();
  a.op(0xb1);
  const main = { name: "main", descriptor: "([Ljava/lang/String;)V", access: 0x0009, code: a.build(), exceptions: exTable, maxStack: 4, maxLocals: 4 };
  const cls = buildClass({ cp, name: "SockDemo", major: 49, methods: [main, defaultCtor(cp, "SockDemo")] });
  write("sockdemo.jar", jar({ "SockDemo.class": cls }, "SockDemo"));
}

// ---- 21. besteffort.jar (unsupported calls become labeled stubs; major 49) ----
// Strict coverage refuses this class (java.awt.Frame ctor and
// java.nio.file.Files.readAllBytes are not implemented). Best-effort mode
// converts anyway: each unsupported callsite throws
// UnsupportedOperationException with a labeled message, caught here.
{
  const cp = new CP();
  const a = new Asm(cp); const o = opsFor(cp, a);
  const aload = (i) => { a.op(0x2a + i); };
  const astore = (i) => { a.op(0x4b + i); };
  const invokeS = (own, n, d) => o.invokeSpecial(own, n, d);
  const exTable = [];
  // try { new java.awt.Frame(); } catch (UnsupportedOperationException e) { println("caught-stub"); println(e.getMessage()); }
  const t1 = a.at();
  o.newObj("java/awt/Frame"); a.op(0x59);
  invokeS("java/awt/Frame", "<init>", "()V");
  a.op(0x57); // pop the (never actually constructed) reference
  a.branch(0xa7, "beAfter1");
  const h1 = a.at();
  astore(1);
  o.getstaticOut(); o.ldcString("caught-stub"); o.printlnString();
  o.getstaticOut(); aload(1);
  o.invokeVirtual("java/lang/Throwable", "getMessage", "()Ljava/lang/String;"); o.printlnString();
  a.label("beAfter1");
  exTable.push({ start: t1, end: h1, handler: h1, catchType: cp.clazz("java/lang/UnsupportedOperationException") });
  // try { Files.readAllBytes(null); } catch (UnsupportedOperationException e) { println("caught-stub-2"); println(e.getMessage()); }
  const t2 = a.at();
  a.op(0x01); // aconst_null (Path)
  o.invokeStatic("java/nio/file/Files", "readAllBytes", "(Ljava/nio/file/Path;)[B");
  a.op(0x57); // pop result
  a.branch(0xa7, "beAfter2");
  const h2 = a.at();
  astore(1);
  o.getstaticOut(); o.ldcString("caught-stub-2"); o.printlnString();
  o.getstaticOut(); aload(1);
  o.invokeVirtual("java/lang/Throwable", "getMessage", "()Ljava/lang/String;"); o.printlnString();
  a.label("beAfter2");
  exTable.push({ start: t2, end: h2, handler: h2, catchType: cp.clazz("java/lang/UnsupportedOperationException") });
  o.getstaticOut(); o.ldcString("after-stub"); o.printlnString();
  o.getstaticOut(); o.ldcString("done"); o.printlnString();
  a.op(0xb1);
  const main = { name: "main", descriptor: "([Ljava/lang/String;)V", access: 0x0009, code: a.build(), exceptions: exTable, maxStack: 3, maxLocals: 3 };
  const cls = buildClass({ cp, name: "BestEffortDemo", major: 49, methods: [main, defaultCtor(cp, "BestEffortDemo")] });
  write("besteffort.jar", jar({ "BestEffortDemo.class": cls }, "BestEffortDemo"));
}

// ---- 22. entryfallback.jar (entry point without public modifier; major 49) ----
// The only main() here is package-private static. The JVM launcher would
// refuse it, but Jar2Wasm invokes the entry directly, so analysis should
// still detect it (public mains are preferred when present).
{
  const cp = new CP();
  const a = new Asm(cp); const o = opsFor(cp, a);
  o.getstaticOut(); o.ldcString("entry-fallback"); o.printlnString();
  a.op(0xb1);
  const main = { name: "main", descriptor: "([Ljava/lang/String;)V", access: 0x0008, code: a.build(), maxStack: 2, maxLocals: 1 };
  const cls = buildClass({ cp, name: "EntryAlpha", major: 49, methods: [main, defaultCtor(cp, "EntryAlpha")] });
  write("entryfallback.jar", jar({ "EntryAlpha.class": cls }, "EntryAlpha"));
}

// ---- 23. guisubset.jar (headless AWT/Swing subset; major 49) -----------------
// Oracle-safe subset: output must match a real JVM exactly (no display, no
// dialogs that would throw HeadlessException). MouseInfo/PointerInfo/Robot/
// JOptionPane dialogs live in headless.jar instead.
{
  const cp = new CP();
  const a = new Asm(cp); const o = opsFor(cp, a);
  const aload = (i) => { a.op(0x2a + i); };
  const astore = (i) => { a.op(0x4b + i); };
  const invokeS = (own, n, d) => o.invokeSpecial(own, n, d);
  const invokeV = (own, n, d) => o.invokeVirtual(own, n, d);
  const printStr = (s) => { o.getstaticOut(); o.ldcString(s); o.printlnString(); };
  const printInt = () => o.invokeVirtual("java/io/PrintStream", "println", "(I)V");
  const printBool = () => o.invokeVirtual("java/io/PrintStream", "println", "(Z)V");
  const printObj = () => o.invokeVirtual("java/io/PrintStream", "println", "(Ljava/lang/Object;)V");
  const printDbl = () => o.invokeVirtual("java/io/PrintStream", "println", "(D)V");
  const CLS = "GuiSubsetDemo";
  // --- BufferedImage: set/get RGB ---
  o.newObj("java/awt/image/BufferedImage"); a.op(0x59);
  a.op(0x07); a.op(0x06); a.op(0x05); // iconst_4, iconst_3, iconst_2 (TYPE_INT_ARGB)
  invokeS("java/awt/image/BufferedImage", "<init>", "(III)V"); astore(1);
  aload(1); a.op(0x04); a.op(0x04); o.ldcInt(0xff112233);
  invokeV("java/awt/image/BufferedImage", "setRGB", "(III)V");
  o.getstaticOut(); aload(1); a.op(0x04); a.op(0x04);
  invokeV("java/awt/image/BufferedImage", "getRGB", "(II)I");
  o.ldcInt(0xffffff); a.op(0x7e); printInt(); // iand -> 0x112233
  o.getstaticOut(); aload(1); invokeV("java/awt/image/BufferedImage", "getWidth", "()I"); printInt();
  o.getstaticOut(); aload(1); invokeV("java/awt/image/BufferedImage", "getHeight", "()I"); printInt();
  // --- Graphics drawing into the image ---
  aload(1); invokeV("java/awt/image/BufferedImage", "createGraphics", "()Ljava/awt/Graphics2D;"); astore(2);
  aload(2); o.newObj("java/awt/Color"); a.op(0x59); a.op(0x11, 0, 255); a.op(0x03); a.op(0x03);
  invokeS("java/awt/Color", "<init>", "(III)V");
  invokeV("java/awt/Graphics", "setColor", "(Ljava/awt/Color;)V");
  aload(2); a.op(0x03); a.op(0x03); a.op(0x05); a.op(0x05);
  invokeV("java/awt/Graphics", "fillRect", "(IIII)V");
  aload(2); a.op(0x03); a.op(0x05); a.op(0x06); a.op(0x05);
  invokeV("java/awt/Graphics", "drawLine", "(IIII)V");
  o.getstaticOut(); aload(1); a.op(0x03); a.op(0x03);
  invokeV("java/awt/image/BufferedImage", "getRGB", "(II)I");
  o.ldcInt(0xffffff); a.op(0x7e); printInt(); // 0xff0000
  o.getstaticOut(); aload(1); a.op(0x06); a.op(0x05);
  invokeV("java/awt/image/BufferedImage", "getRGB", "(II)I");
  o.ldcInt(0xffffff); a.op(0x7e); printInt(); // line end, also red
  aload(2); invokeV("java/awt/Graphics", "dispose", "()V");
  // --- Canvas component state ---
  o.newObj("java/awt/Canvas"); a.op(0x59); invokeS("java/awt/Canvas", "<init>", "()V"); astore(3);
  aload(3); a.op(0x10, 10); a.op(0x10, 20);
  invokeV("java/awt/Component", "setSize", "(II)V");
  o.getstaticOut(); aload(3); invokeV("java/awt/Component", "getWidth", "()I"); printInt();
  o.getstaticOut(); aload(3); invokeV("java/awt/Component", "getHeight", "()I"); printInt();
  aload(3); o.newObj("java/awt/Color"); a.op(0x59); a.op(0x03); a.op(0x11, 0, 255); a.op(0x03);
  invokeS("java/awt/Color", "<init>", "(III)V");
  invokeV("java/awt/Component", "setBackground", "(Ljava/awt/Color;)V");
  o.getstaticOut(); aload(3); invokeV("java/awt/Component", "getBackground", "()Ljava/awt/Color;");
  invokeV("java/awt/Color", "getGreen", "()I"); printInt();
  // --- Color values ---
  o.newObj("java/awt/Color"); a.op(0x59); a.op(0x11, 0, 255); a.op(0x03); a.op(0x03);
  invokeS("java/awt/Color", "<init>", "(III)V"); astore(1);
  o.getstaticOut(); aload(1); invokeV("java/awt/Color", "getRed", "()I"); printInt();
  o.getstaticOut(); aload(1);
  o.newObj("java/awt/Color"); a.op(0x59); a.op(0x11, 0, 255); a.op(0x03); a.op(0x03);
  invokeS("java/awt/Color", "<init>", "(III)V");
  invokeV("java/awt/Color", "equals", "(Ljava/lang/Object;)Z"); printBool();
  o.getstaticOut(); o.ldcString("#0000FF");
  o.invokeStatic("java/awt/Color", "decode", "(Ljava/lang/String;)Ljava/awt/Color;");
  invokeV("java/awt/Color", "getBlue", "()I"); printInt();
  // --- Rectangle ---
  o.newObj("java/awt/Rectangle"); a.op(0x59); a.op(0x04); a.op(0x05); a.op(0x06); a.op(0x07);
  invokeS("java/awt/Rectangle", "<init>", "(IIII)V"); astore(2);
  o.getstaticOut(); aload(2); o.getfield("java/awt/Rectangle", "width", "I"); printInt();
  o.getstaticOut(); aload(2); a.op(0x05); a.op(0x06);
  invokeV("java/awt/Rectangle", "contains", "(II)Z"); printBool();
  o.getstaticOut(); aload(2); invokeV("java/awt/Rectangle", "toString", "()Ljava/lang/String;"); o.printlnString();
  // --- Insets ---
  o.newObj("java/awt/Insets"); a.op(0x59); a.op(0x04); a.op(0x05); a.op(0x06); a.op(0x07);
  invokeS("java/awt/Insets", "<init>", "(IIII)V"); astore(3);
  o.getstaticOut(); aload(3); o.getfield("java/awt/Insets", "top", "I"); printInt();
  o.getstaticOut(); aload(3); invokeV("java/awt/Insets", "toString", "()Ljava/lang/String;"); o.printlnString();
  // --- AffineTransform ---
  o.newObj("java/awt/geom/AffineTransform"); a.op(0x59);
  invokeS("java/awt/geom/AffineTransform", "<init>", "()V"); astore(1);
  aload(1); o.ldcDouble(2.0); o.ldcDouble(3.0);
  invokeV("java/awt/geom/AffineTransform", "translate", "(DD)V");
  o.getstaticOut(); aload(1); invokeV("java/awt/geom/AffineTransform", "getTranslateX", "()D"); printDbl();
  aload(1); o.ldcDouble(2.0); o.ldcDouble(3.0);
  invokeV("java/awt/geom/AffineTransform", "scale", "(DD)V");
  o.getstaticOut(); aload(1); invokeV("java/awt/geom/AffineTransform", "getScaleX", "()D"); printDbl();
  o.getstaticOut(); aload(1); invokeV("java/awt/geom/AffineTransform", "getDeterminant", "()D"); printDbl();
  // --- BorderLayout constants + gaps ---
  o.getstaticOut(); a.op(0xb2, ...U2(cp.fieldref("java/awt/BorderLayout", "NORTH", "Ljava/lang/String;"))); o.printlnString();
  o.getstaticOut(); a.op(0xb2, ...U2(cp.fieldref("java/awt/BorderLayout", "CENTER", "Ljava/lang/String;"))); o.printlnString();
  o.newObj("java/awt/BorderLayout"); a.op(0x59); a.op(0x08); a.op(0x10, 7);
  invokeS("java/awt/BorderLayout", "<init>", "(II)V"); astore(2);
  o.getstaticOut(); aload(2); invokeV("java/awt/BorderLayout", "getHgap", "()I"); printInt();
  o.getstaticOut(); aload(2); invokeV("java/awt/BorderLayout", "getVgap", "()I"); printInt();
  // --- JOptionPane constants ---
  o.getstaticOut(); a.op(0xb2, ...U2(cp.fieldref("javax/swing/JOptionPane", "YES_NO_OPTION", "I"))); printInt();
  // --- JFileChooser + FileNameExtensionFilter ---
  o.newObj("javax/swing/JFileChooser"); a.op(0x59); invokeS("javax/swing/JFileChooser", "<init>", "()V"); astore(3);
  o.getstaticOut(); aload(3); invokeV("javax/swing/JFileChooser", "getSelectedFile", "()Ljava/io/File;"); printObj();
  aload(3); o.newObj("java/io/File"); a.op(0x59); o.ldcString("x.txt");
  invokeS("java/io/File", "<init>", "(Ljava/lang/String;)V");
  invokeV("javax/swing/JFileChooser", "setSelectedFile", "(Ljava/io/File;)V");
  o.getstaticOut(); aload(3); invokeV("javax/swing/JFileChooser", "getSelectedFile", "()Ljava/io/File;");
  invokeV("java/io/File", "getName", "()Ljava/lang/String;"); o.printlnString();
  o.newObj("javax/swing/filechooser/FileNameExtensionFilter"); a.op(0x59);
  o.ldcString("Text files"); a.op(0x04); a.op(0xbd, ...U2(cp.clazz("java/lang/String")));
  a.op(0x59); a.op(0x03); o.ldcString("txt"); a.op(0x53);
  invokeS("javax/swing/filechooser/FileNameExtensionFilter", "<init>", "(Ljava/lang/String;[Ljava/lang/String;)V"); astore(1);
  o.getstaticOut(); aload(1); o.newObj("java/io/File"); a.op(0x59); o.ldcString("a.txt");
  invokeS("java/io/File", "<init>", "(Ljava/lang/String;)V");
  invokeV("javax/swing/filechooser/FileNameExtensionFilter", "accept", "(Ljava/io/File;)Z"); printBool();
  o.getstaticOut(); aload(1); o.newObj("java/io/File"); a.op(0x59); o.ldcString("a.md");
  invokeS("java/io/File", "<init>", "(Ljava/lang/String;)V");
  invokeV("javax/swing/filechooser/FileNameExtensionFilter", "accept", "(Ljava/io/File;)Z"); printBool();
  o.getstaticOut(); aload(1); invokeV("javax/swing/filechooser/FileNameExtensionFilter", "getDescription", "()Ljava/lang/String;"); o.printlnString();
  // --- UIManager store (static methods) ---
  o.getstaticOut(); o.ldcString("k1"); o.ldcString("v1");
  o.invokeStatic("javax/swing/UIManager", "put", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;"); printObj();
  o.getstaticOut(); o.ldcString("k1");
  o.invokeStatic("javax/swing/UIManager", "get", "(Ljava/lang/Object;)Ljava/lang/Object;"); printObj();
  o.getstaticOut(); o.ldcString("k2"); a.op(0x10, 0x2a);
  o.invokeStatic("java/lang/Integer", "valueOf", "(I)Ljava/lang/Integer;");
  o.invokeStatic("javax/swing/UIManager", "put", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;"); a.op(0x57);
  o.getstaticOut(); o.ldcString("k2");
  o.invokeStatic("javax/swing/UIManager", "get", "(Ljava/lang/Object;)Ljava/lang/Object;"); printObj();
  printStr("gui-done");
  a.op(0xb1);
  const main = { name: "main", descriptor: "([Ljava/lang/String;)V", access: 0x0009, code: a.build(), maxStack: 8, maxLocals: 4 };
  const cls = buildClass({ cp, name: CLS, major: 49, methods: [main, defaultCtor(cp, CLS)] });
  write("guisubset.jar", jar({ [`${CLS}.class`]: cls }, CLS));
}

// ---- 24. serdemo.jar (Java serialization subset; major 49) -------------------
// Plain data class round-trip through real AC ED stream bytes, plus a raw
// writeInt/readInt pair. Output must match a real JVM (values + stream size).
{
  const cp = new CP();
  const a = new Asm(cp); const o = opsFor(cp, a);
  const aload = (i) => { a.op(0x2a + i); };
  const astore = (i) => { a.op(0x4b + i); };
  const invokeS = (own, n, d) => o.invokeSpecial(own, n, d);
  const invokeV = (own, n, d) => o.invokeVirtual(own, n, d);
  const printInt = () => o.invokeVirtual("java/io/PrintStream", "println", "(I)V");
  const printLong = () => o.invokeVirtual("java/io/PrintStream", "println", "(J)V");
  const printDbl = () => o.invokeVirtual("java/io/PrintStream", "println", "(D)V");
  const CLS = "SerDemo";
  const PT = "SerPoint";
  // BAOS slot1, OOS slot2, point slot3
  o.newObj("java/io/ByteArrayOutputStream"); a.op(0x59);
  invokeS("java/io/ByteArrayOutputStream", "<init>", "()V"); astore(1);
  o.newObj("java/io/ObjectOutputStream"); a.op(0x59); aload(1);
  invokeS("java/io/ObjectOutputStream", "<init>", "(Ljava/io/OutputStream;)V"); astore(2);
  o.newObj(PT); a.op(0x59); invokeS(PT, "<init>", "()V"); astore(3);
  aload(3); a.op(0x10, 42); o.putfield(PT, "x", "I");
  aload(3); o.ldcString("hello"); o.putfield(PT, "name", "Ljava/lang/String;");
  aload(3); o.ldcLong(1234567890123n); o.putfield(PT, "stamp", "J");
  aload(3); o.ldcDouble(2.5); o.putfield(PT, "ratio", "D");
  aload(3); a.op(0x10, 99); o.putfield(PT, "secret", "I");
  aload(2); aload(3); invokeV("java/io/ObjectOutputStream", "writeObject", "(Ljava/lang/Object;)V");
  aload(2); o.ldcInt(777); invokeV("java/io/ObjectOutputStream", "writeInt", "(I)V");
  aload(2); o.ldcString("str-val"); invokeV("java/io/ObjectOutputStream", "writeObject", "(Ljava/lang/Object;)V");
  aload(2); invokeV("java/io/ObjectOutputStream", "close", "()V");
  o.getstaticOut(); aload(1); invokeV("java/io/ByteArrayOutputStream", "size", "()I"); printInt();
  aload(1); invokeV("java/io/ByteArrayOutputStream", "toByteArray", "()[B"); astore(3);
  // print first four stream bytes (AC ED 00 05)
  for (let bi = 0; bi < 4; bi++) {
    o.getstaticOut(); aload(3); a.op(0x03 + bi); // iconst_0..iconst_3
    a.op(0x33); // baload
    a.op(0x11, 0, 255); a.op(0x7e); printInt(); // iand 0xff
  }
  // read back: BAIS slot1, OIS slot2, point slot3
  o.newObj("java/io/ByteArrayInputStream"); a.op(0x59); aload(3);
  invokeS("java/io/ByteArrayInputStream", "<init>", "([B)V"); astore(1);
  o.newObj("java/io/ObjectInputStream"); a.op(0x59); aload(1);
  invokeS("java/io/ObjectInputStream", "<init>", "(Ljava/io/InputStream;)V"); astore(2);
  o.getstaticOut(); aload(2); invokeV("java/io/ObjectInputStream", "readObject", "()Ljava/lang/Object;");
  a.op(0xc0, ...U2(cp.clazz(PT))); astore(3);
  o.getstaticOut(); aload(3); o.getfield(PT, "x", "I"); printInt();
  o.getstaticOut(); aload(3); o.getfield(PT, "name", "Ljava/lang/String;"); o.printlnString();
  o.getstaticOut(); aload(3); o.getfield(PT, "stamp", "J"); printLong();
  o.getstaticOut(); aload(3); o.getfield(PT, "ratio", "D"); printDbl();
  o.getstaticOut(); aload(3); o.getfield(PT, "secret", "I"); printInt();
  o.getstaticOut(); aload(2); invokeV("java/io/ObjectInputStream", "readInt", "()I"); printInt();
  o.getstaticOut(); aload(2); invokeV("java/io/ObjectInputStream", "readObject", "()Ljava/lang/Object;");
  a.op(0xc0, ...U2(cp.clazz("java/lang/String"))); o.printlnString();
  aload(2); invokeV("java/io/ObjectInputStream", "close", "()V");
  a.op(0xb1);
  const main = { name: "main", descriptor: "([Ljava/lang/String;)V", access: 0x0009, code: a.build(), maxStack: 4, maxLocals: 4 };
  const demo = buildClass({ cp, name: CLS, major: 49, methods: [main, defaultCtor(cp, CLS)] });
  const ptCp = new CP();
  const point = buildClass({
    cp: ptCp, name: PT, major: 49, interfaces: ["java/io/Serializable"],
    fields: [
      { name: "x", descriptor: "I", access: 0x0001 },
      { name: "name", descriptor: "Ljava/lang/String;", access: 0x0001 },
      { name: "stamp", descriptor: "J", access: 0x0001 },
      { name: "ratio", descriptor: "D", access: 0x0001 },
      { name: "secret", descriptor: "I", access: 0x0081 },
    ],
    methods: [defaultCtor(ptCp, PT)],
  });
  write("serdemo.jar", jar({ [`${CLS}.class`]: demo, [`${PT}.class`]: point }, CLS));
}

// ---- 25. headless.jar (device/dialog APIs with synthetic values; major 49) --
// These calls throw on a real headless JVM (HeadlessException/AWTException)
// and JOptionPane would block on a real display, so this fixture asserts the
// documented synthetic behavior of the headless runtime instead of JVM parity:
// MouseInfo reports 1 button and a pointer at (0,0) on device 0; Robot
// captures a blank image and black pixels; JOptionPane answers YES/empty;
// SwingUtilities.invokeLater runs the Runnable synchronously.
{
  const cp = new CP();
  const a = new Asm(cp); const o = opsFor(cp, a);
  const aload = (i) => { a.op(0x2a + i); };
  const astore = (i) => { a.op(0x4b + i); };
  const invokeS = (own, n, d) => o.invokeSpecial(own, n, d);
  const invokeV = (own, n, d) => o.invokeVirtual(own, n, d);
  const printInt = () => o.invokeVirtual("java/io/PrintStream", "println", "(I)V");
  const printBool = () => o.invokeVirtual("java/io/PrintStream", "println", "(Z)V");
  const CLS = "HeadlessDemo";
  // MouseInfo / PointerInfo
  o.getstaticOut(); o.invokeStatic("java/awt/MouseInfo", "getNumberOfButtons", "()I"); printInt();
  o.invokeStatic("java/awt/MouseInfo", "getPointerInfo", "()Ljava/awt/PointerInfo;"); astore(1);
  o.getstaticOut(); aload(1); invokeV("java/awt/PointerInfo", "getLocation", "()Ljava/awt/Point;");
  o.getfield("java/awt/Point", "x", "I"); printInt();
  o.getstaticOut(); aload(1); invokeV("java/awt/PointerInfo", "getDeviceNumber", "()I"); printInt();
  // Robot synthetic screen capture
  o.newObj("java/awt/Robot"); a.op(0x59); invokeS("java/awt/Robot", "<init>", "()V"); astore(2);
  aload(2); o.newObj("java/awt/Rectangle"); a.op(0x59);
  a.op(0x03); a.op(0x03); a.op(0x08); a.op(0x07);
  invokeS("java/awt/Rectangle", "<init>", "(IIII)V");
  invokeV("java/awt/Robot", "createScreenCapture", "(Ljava/awt/Rectangle;)Ljava/awt/image/BufferedImage;"); astore(3);
  o.getstaticOut(); aload(3); invokeV("java/awt/image/BufferedImage", "getWidth", "()I"); printInt();
  o.getstaticOut(); aload(2); a.op(0x06); a.op(0x06);
  invokeV("java/awt/Robot", "getPixelColor", "(II)Ljava/awt/Color;");
  invokeV("java/awt/Color", "getRed", "()I"); printInt();
  // JOptionPane headless defaults
  a.op(0x01); o.ldcString("hi");
  o.invokeStatic("javax/swing/JOptionPane", "showMessageDialog", "(Ljava/awt/Component;Ljava/lang/Object;)V");
  o.getstaticOut(); a.op(0x01); o.ldcString("q");
  o.invokeStatic("javax/swing/JOptionPane", "showConfirmDialog", "(Ljava/awt/Component;Ljava/lang/Object;)I"); printInt();
  o.getstaticOut(); a.op(0x01); o.ldcString("name");
  o.invokeStatic("javax/swing/JOptionPane", "showInputDialog", "(Ljava/awt/Component;Ljava/lang/Object;)Ljava/lang/String;"); o.printlnString();
  o.getstaticOut(); o.ldcString("after-input"); o.printlnString();
  // SwingUtilities: synchronous invokeLater + EDT flag
  o.newObj("Task"); a.op(0x59); invokeS("Task", "<init>", "()V");
  o.invokeStatic("javax/swing/SwingUtilities", "invokeLater", "(Ljava/lang/Runnable;)V");
  o.getstaticOut(); o.invokeStatic("javax/swing/SwingUtilities", "isEventDispatchThread", "()Z"); printBool();
  a.op(0xb1);
  const mainCode = a.build();
  const main = { name: "main", descriptor: "([Ljava/lang/String;)V", access: 0x0009, code: mainCode, maxStack: 8, maxLocals: 4 };
  const demo = buildClass({ cp, name: CLS, major: 49, methods: [main, defaultCtor(cp, CLS)] });
  // Task implements Runnable
  const tCp = new CP();
  const ta = new Asm(tCp); const to = opsFor(tCp, ta);
  to.getstaticOut(); to.ldcString("task-ran"); to.printlnString(); ta.op(0xb1);
  const run = { name: "run", descriptor: "()V", access: 0x0001, code: ta.build(), maxStack: 2, maxLocals: 1 };
  const task = buildClass({ cp: tCp, name: "Task", major: 49, interfaces: ["java/lang/Runnable"], methods: [run, defaultCtor(tCp, "Task")] });
  write("headless.jar", jar({ [`${CLS}.class`]: demo, "Task.class": task }, CLS));
}

// ---- 26. serread.jar (read real JVM serialization bytes; major 49) --------
// The byte array below is the exact 121-byte stream a real JVM produces for
// the serdemo object graph (captured from OpenJDK). Reading it back proves
// the ObjectInputStream subset consumes genuine JVM output, including the
// JVM field ordering (primitives by name, then objects) and TC_BLOCKDATA
// primitive records.
{
  const ORACLE_BYTES = [172,237,0,5,115,114,0,8,83,101,114,80,111,105,110,116,246,89,152,33,118,140,232,203,2,0,4,68,0,5,114,97,116,105,111,74,0,5,115,116,97,109,112,73,0,1,120,76,0,4,110,97,109,101,116,0,18,76,106,97,118,97,47,108,97,110,103,47,83,116,114,105,110,103,59,120,112,64,4,0,0,0,0,0,0,0,0,1,31,113,251,4,203,0,0,0,42,116,0,5,104,101,108,108,111,119,4,0,0,3,9,116,0,7,115,116,114,45,118,97,108];
  const cp = new CP();
  const a = new Asm(cp); const o = opsFor(cp, a);
  const aload = (i) => { a.op(0x2a + i); };
  const astore = (i) => { a.op(0x4b + i); };
  const invokeS = (own, n, d) => o.invokeSpecial(own, n, d);
  const invokeV = (own, n, d) => o.invokeVirtual(own, n, d);
  const pushInt = (v) => {
    if (v === 0) a.op(0x03); else if (v === 1) a.op(0x04); else if (v === 2) a.op(0x05);
    else if (v === 3) a.op(0x06); else if (v === 4) a.op(0x07); else if (v === 5) a.op(0x08);
    else if (v >= -128 && v <= 127) a.op(0x10, v);
    else if (v >= -32768 && v <= 32767) a.op(0x11, (v >> 8) & 0xff, v & 0xff);
    else o.ldcInt(v);
  };
  const CLS = "SerRead";
  const PT = "SerPoint";
  pushInt(ORACLE_BYTES.length); a.op(0xbc, 8); astore(3); // byte[121]
  ORACLE_BYTES.forEach((b, idx) => { aload(3); pushInt(idx); pushInt(b); a.op(0x54); }); // bastore
  o.newObj("java/io/ByteArrayInputStream"); a.op(0x59); aload(3);
  invokeS("java/io/ByteArrayInputStream", "<init>", "([B)V"); astore(1);
  o.newObj("java/io/ObjectInputStream"); a.op(0x59); aload(1);
  invokeS("java/io/ObjectInputStream", "<init>", "(Ljava/io/InputStream;)V"); astore(2);
  o.getstaticOut(); aload(2); invokeV("java/io/ObjectInputStream", "readObject", "()Ljava/lang/Object;");
  a.op(0xc0, ...U2(cp.clazz(PT))); astore(3);
  const printInt = () => o.invokeVirtual("java/io/PrintStream", "println", "(I)V");
  o.getstaticOut(); aload(3); o.getfield(PT, "x", "I"); printInt();
  o.getstaticOut(); aload(3); o.getfield(PT, "name", "Ljava/lang/String;"); o.printlnString();
  o.getstaticOut(); aload(3); o.getfield(PT, "stamp", "J"); o.invokeVirtual("java/io/PrintStream", "println", "(J)V");
  o.getstaticOut(); aload(3); o.getfield(PT, "ratio", "D"); o.invokeVirtual("java/io/PrintStream", "println", "(D)V");
  o.getstaticOut(); aload(3); o.getfield(PT, "secret", "I"); printInt();
  o.getstaticOut(); aload(2); invokeV("java/io/ObjectInputStream", "readInt", "()I"); printInt();
  o.getstaticOut(); aload(2); invokeV("java/io/ObjectInputStream", "readObject", "()Ljava/lang/Object;");
  a.op(0xc0, ...U2(cp.clazz("java/lang/String"))); o.printlnString();
  a.op(0xb1);
  const main = { name: "main", descriptor: "([Ljava/lang/String;)V", access: 0x0009, code: a.build(), maxStack: 4, maxLocals: 4 };
  const demo = buildClass({ cp, name: CLS, major: 49, methods: [main, defaultCtor(cp, CLS)] });
  const ptCp = new CP();
  const point = buildClass({
    cp: ptCp, name: PT, major: 49, interfaces: ["java/io/Serializable"],
    fields: [
      { name: "x", descriptor: "I", access: 0x0001 },
      { name: "name", descriptor: "Ljava/lang/String;", access: 0x0001 },
      { name: "stamp", descriptor: "J", access: 0x0001 },
      { name: "ratio", descriptor: "D", access: 0x0001 },
      { name: "secret", descriptor: "I", access: 0x0081 },
    ],
    methods: [defaultCtor(ptCp, PT)],
  });
  write("serread.jar", jar({ [`${CLS}.class`]: demo, [`${PT}.class`]: point }, CLS));
}
