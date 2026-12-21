// Per-method WebAssembly emission. See translator.ts for the model:
// JVM locals + operand stack spill into uniform 8-byte slots in linear
// memory; each basic block becomes a case in a pc-dispatch loop.

import {
  parseMethodDescriptor, parseFieldDescriptor, type JvmType,
} from "./descriptor";
import {
  cpRef, cpClassName, cpStringValue, u2At, i2At, i4At, ACC_STATIC,
  type ClassFile,
} from "./classfile";
import {
  OP, TRUNC_SAT, VT, uleb, alignUp, wasmTypeOf,
  CLASS_IDS, OUT_PTR, ERR_PTR, IN_PTR, SP_CELL, HEAP_CELL, EXC_CELL,
  basicBlocks, branchTarget, switchTargets, getLayout, findField,
  classIdOf, isAssignableTo, resolveMethodFrom, classifyExternalCall, classifyCtor,
  hostImportIndex, methodKey, simulateHeights, concatRecipeOf, PSEUDO_ID_MAP,
  type BuildArgs, type MethodEntry, type Emitter,
} from "./translator";

function isStaticMethod(e: MethodEntry): boolean {
  return e.method.name === "<clinit>" ? true : (e.method.access & ACC_STATIC) !== 0;
}

const ARRAY_TYPECODE_SIZE: Record<number, number> = { 4: 1, 5: 2, 6: 4, 7: 8, 8: 1, 9: 2, 10: 4, 11: 8 };

export function emitFunction(args: BuildArgs, entry: MethodEntry): number[] {
  const { ctx, coverage, emitter: em } = args;
  const cf: ClassFile = ctx.classes.get(entry.owner)!;
  const method = entry.method;
  const md = parseMethodDescriptor(method.descriptor);
  const isStatic = isStaticMethod(entry);
  const isInstance = !isStatic;
  const hinfo = coverage.heights.get(entry.key) ?? simulateHeights(method, cf);
  const hInOf = (off: number) => {
    const v = hinfo.heightIn.get(off);
    if (v === undefined) throw new Error(`No stack height at ${off} in ${entry.key}`);
    return v;
  };
  const { blocks, blockIndexOfOffset } = basicBlocks(method);
  const N = blocks.length;

  const P = (isInstance ? 1 : 0) + md.params.length;
  em.L_fp = P; em.L_pc = P + 1; em.L_tmp = P + 2; em.L_tmp2 = P + 3; em.L_tmp3 = P + 4;
  const L_tmp4 = P + 5;
  em.L_ptr = P + 6; em.L_ptr2 = P + 7; em.L_cls = P + 8; em.L_ret = P + 9; em.L_tmpI32 = P + 10;
  em.L_throwPc = P + 11; em.L_exc = P + 12;

  const localsSlots = Math.max(method.maxLocals, md.paramSlots + (isInstance ? 1 : 0));
  const stackSlots = Math.max(method.maxStack, hinfo.maxHeight, 1);
  const frameBytes = alignUp((localsSlots + stackSlots) * 8, 8);

  em.code = [];
  const b = (...xs: number[]) => em.b(...xs);
  const raw = (xs: number[]) => em.raw(xs);
  // Operand-stack slots live above the locals area in the frame.
  const S0 = localsSlots;
  const loadI64 = (s: number) => em.loadSlotI64(S0 + s);
  const loadI32 = (s: number) => em.loadSlotI32(S0 + s);
  const loadF32 = (s: number) => em.loadSlotF32(S0 + s);
  const loadF64 = (s: number) => em.loadSlotF64(S0 + s);
  const loadLocalI64 = (idx: number) => em.loadSlotI64(idx);
  const slotAddrS = (k: number) => em.slotAddr(S0 + k);
  const loadTyped = (s: number, t: JvmType) => {
    if (t.kind === "long") loadI64(s);
    else if (t.kind === "float") loadF32(s);
    else if (t.kind === "double") loadF64(s);
    else loadI32(s);
  };
  const pushVal = (slot: number, emitValue: () => void) => {
    em.slotAddr(S0 + slot); emitValue(); em.storeHere();
  };
  const memBytes = () => { b(OP.memory_size, 0x00); em.i32c(65536); b(OP.i32_mul); };
  // ---- exception plumbing ---------------------------------------------------
  // Each block body is wrapped in a $pad block. Trap sites and athrow store
  // the exception pointer in EXC_CELL, record L_throwPc, and br to $pad; the
  // pad code emitted after each body dispatches to a matching handler or
  // propagates (returns with EXC_CELL set for the caller to pick up).
  let curIns = 0;
  const excPtr = (name: string) => {
    const ptr = args.excPtrOf.get(name);
    if (ptr === undefined) throw new Error(`Builtin exception ${name} not materialized`);
    return ptr;
  };
  const setExcCell = (name: string) => {
    em.i32c(EXC_CELL); em.i32c(excPtr(name)); b(OP.i32_store, 2, 0);
    em.i32c(curIns); em.localSet(em.L_throwPc);
  };
  // Raise a fabricated built-in exception and branch to $pad.
  // brDepth depends on blocks open at the call site (documented per site).
  const raiseBuiltin = (name: string, brDepth: number) => {
    setExcCell(name);
    b(OP.br); raw(uleb(brDepth));
  };
  const markThrowPc = (off: number) => {
    if (method.exceptions.length) { em.i32c(off); em.localSet(em.L_throwPc); }
  };
  // Best-effort stub call: raise UnsupportedOperationException via host.
  // Execution never continues past checkExc (the host always sets EXC_CELL),
  // hence the trailing unreachable for the validator.
  const emitStubCall = (message: string) => {
    const ptr = args.stringPtrOf.get(message);
    if (ptr === undefined) throw new Error(`Best-effort stub message not interned: ${message}`);
    markThrowPc(curIns);
    em.i32c(ptr);
    b(OP.call); raw(uleb(hostImportIndex("raiseUnsupported")));
    checkExc();
    b(OP.unreachable);
  };
  // After a wasm-to-wasm call: if the callee left a pending exception, go to $pad.
  const checkExc = () => {
    em.i32c(EXC_CELL); b(OP.i32_load, 2, 0);
    b(OP.if_, 0x40); b(OP.br, 1); b(OP.end); // if=0, $pad=1
  };

  const trapIfEqz = (localIdx: number) => {
    em.localGet(localIdx); b(OP.i32_eqz); b(OP.if_, 0x40);
    raiseBuiltin("java/lang/NullPointerException", 1); // if=0, $pad=1
    b(OP.end); // trap if null
  };
  const ensureEnd = (forStack: boolean) => {
    if (forStack) {
      // frames live in a dedicated region below the heap: hard limit, no grow
      b(OP.block, 0x40);
      em.localGet(em.L_ptr2); em.i32c(args.heapBase); b(OP.i32_le_u); b(OP.br_if, 0);
      b(OP.unreachable); b(OP.end);
      return;
    }
    b(OP.block, 0x40);
    em.localGet(em.L_ptr2); memBytes(); b(OP.i32_le_u); b(OP.br_if, 0);
    em.localGet(em.L_ptr2); memBytes(); b(OP.i32_sub);
    em.i32c(65535); b(OP.i32_add); em.i32c(16); b(OP.i32_shr_u); em.i32c(1); b(OP.i32_add);
    b(OP.memory_grow, 0x00); b(OP.drop);
    em.localGet(em.L_ptr2); memBytes(); b(OP.i32_le_u); b(OP.br_if, 0);
    b(OP.unreachable); b(OP.end);
  };
  const storeI32At = (localIdx: number, offset: number, emitValue: () => void) => {
    em.localGet(localIdx); emitValue(); b(OP.i32_store, 2); raw(uleb(offset));
  };
  /** Allocate with size expr (leaves i32 size on stack when called); ptr ends in L_ptr, classId stored. */
  const alloc = (emitSize: () => void, classId: number) => {
    em.i32c(HEAP_CELL); b(OP.i32_load, 2, 0); em.localSet(em.L_ptr);
    em.localGet(em.L_ptr); emitSize(); b(OP.i32_add); em.localSet(em.L_ptr2);
    ensureEnd(false);
    em.i32c(HEAP_CELL); em.localGet(em.L_ptr2); b(OP.i32_store, 2, 0);
    storeI32At(em.L_ptr, 0, () => em.i32c(classId));
  };
  const nullTrapFromSlot = (slot: number) => { loadI32(slot); em.localSet(em.L_ptr); trapIfEqz(em.L_ptr); };
  const boundsTrap = (idxSlot: number) => {
    loadI32(idxSlot); em.localSet(em.L_tmpI32);
    b(OP.block, 0x40);
    em.localGet(em.L_tmpI32);
    em.localGet(em.L_ptr); em.i32c(4); b(OP.i32_add); b(OP.i32_load, 2, 0);
    b(OP.i32_lt_u); b(OP.br_if, 0);
    raiseBuiltin("java/lang/ArrayIndexOutOfBoundsException", 1); // trap block=0, $pad=1
    b(OP.end); // exit trap block when in bounds
  };
  const elemAddr = (elemSize: number) => {
    em.localGet(em.L_ptr);
    em.localGet(em.L_tmpI32); em.i32c(elemSize); b(OP.i32_mul); em.i32c(12); b(OP.i32_add); b(OP.i32_add);
  };

  // ---- prologue -------------------------------------------------------------
  {
    em.i32c(SP_CELL); b(OP.i32_load, 2, 0); em.localSet(em.L_fp);
    em.localGet(em.L_fp); em.i32c(frameBytes); b(OP.i32_add); em.localSet(em.L_ptr2);
    ensureEnd(true);
    em.i32c(SP_CELL); em.localGet(em.L_ptr2); b(OP.i32_store, 2, 0);
    let widx = 0; let slot = 0;
    const copyParam = (t: JvmType, w: number, s: number) => {
      em.slotAddr(s); em.localGet(w);
      if (t.kind === "float") b(OP.f64_promote_f32, OP.i64_reinterpret_f64);
      else if (t.kind === "double") b(OP.i64_reinterpret_f64);
      else if (t.kind === "long") { /* raw */ }
      else if (t.kind === "ref") b(OP.i64_extend_i32_u);
      else b(OP.i64_extend_i32_s);
      em.storeHere();
    };
    if (isInstance) { copyParam({ kind: "ref", raw: "Ljava/lang/Object;", slots: 1, wasm: "i32" }, widx++, slot++); }
    for (const p of md.params) { copyParam(p, widx++, slot); slot += p.slots; }
  }

  // ---- class-check helpers --------------------------------------------------
  const idsAssignableTo = (target: string): number[] => {
    const out: number[] = [];
    for (const [name, id] of ctx.classIds) {
      if (name.startsWith("[")) continue;
      if (isAssignableTo(ctx, name, target)) out.push(id);
    }
    return out.sort((a, b) => a - b);
  };
  /** Emit expr (leaves i32 0/1) testing object in L_ptr against target type. */
  const emitClassCheck = (target: string) => {
    if (target.startsWith("[")) {
      // array classId == ARRAY && elem word matches
      em.localGet(em.L_ptr); b(OP.i32_load, 2, 0); em.i32c(CLASS_IDS.ARRAY); b(OP.i32_eq);
      // component
      let dims = 0; while (target[dims] === "[") dims++;
      const comp = target.slice(dims);
      if (dims === 1 && "BCDFIJSZ".includes(comp) && comp.length === 1) {
        const codes: Record<string, number> = { Z: 4, C: 5, F: 6, D: 7, B: 8, S: 9, I: 10, J: 11 };
        em.localGet(em.L_ptr); em.i32c(8); b(OP.i32_add); b(OP.i32_load, 2, 0); em.i32c(codes[comp]); b(OP.i32_eq);
        b(OP.i32_and);
      } else {
        // ref/nested arrays: marker match only (documented approximation)
      }
      return;
    }
    const ids = idsAssignableTo(target);
    if (ids.length === 0) { em.i32c(0); return; }
    let first = true;
    for (const id of ids) {
      em.localGet(em.L_ptr); b(OP.i32_load, 2, 0); em.i32c(id); b(OP.i32_eq);
      if (!first) b(OP.i32_or);
      first = false;
    }
  };

  // ---- dispatch --------------------------------------------------------------
  type DispatchAction =
    | { kind: "func"; funcIdx: number }
    | { kind: "import"; importName: string }
    | { kind: "inline"; id: string }
    | { kind: "stub"; message: string };
  interface Group { classIds: number[]; action: DispatchAction }

  const buildGroups = (declaring: string, name: string, desc: string): { groups: Group[]; fallback: DispatchAction | null } => {
    const groups = new Map<string, Group>();
    const addGroup = (classId: number, action: DispatchAction) => {
      const k = action.kind === "func" ? `f${action.funcIdx}` : action.kind === "import" ? `i${action.importName}` : action.kind === "stub" ? `s${action.message}` : `n${action.id}`;
      let g = groups.get(k);
      if (!g) { g = { classIds: [], action }; groups.set(k, g); }
      if (!g.classIds.includes(classId)) g.classIds.push(classId);
    };
    // JAR classes assignable to declaring
    for (const cname of [...ctx.classes.keys()].sort()) {
      if (!isAssignableTo(ctx, cname, declaring)) continue;
      const impl = resolveMethodFrom(ctx, cname, name, desc);
      if (impl) {
        const idx = args.tableIndexOf.get(impl.key);
        if (idx !== undefined) addGroup(classIdOf(ctx, cname), { kind: "func", funcIdx: idx });
      }
    }
    // Pseudo classes assignable to declaring
    for (const [pname, pid] of Object.entries(PSEUDO_ID_MAP)) {
      if (!isAssignableTo(ctx, pname, declaring)) continue;
      const plan = classifyExternalCall(pname, name, desc, "invokevirtual");
      if (plan.type === "host") addGroup(pid, { kind: "import", importName: plan.importName });
      else if (plan.type === "inline") addGroup(pid, { kind: "inline", id: plan.id });
      else if (plan.type === "noop") addGroup(pid, { kind: "inline", id: "noop" });
      else if (plan.type === "stub") addGroup(pid, { kind: "stub", message: plan.message });
    }
    // fallback
    let fallback: DispatchAction | null = null;
    const declImpl = resolveMethodFrom(ctx, declaring, name, desc);
    if (declImpl) {
      const idx = args.tableIndexOf.get(declImpl.key);
      if (idx !== undefined) fallback = { kind: "func", funcIdx: idx };
    }
    if (!fallback && declaring === "java/lang/Object") {
      if (name === "toString") fallback = { kind: "import", importName: "objToString" };
      else if (name === "hashCode") fallback = { kind: "import", importName: "objHashCode" };
      else if (name === "equals") fallback = { kind: "import", importName: "objEquals" };
    }
    if (!fallback) {
      const plan = classifyExternalCall(declaring, name, desc, "invokevirtual");
      if (plan.type === "host") fallback = { kind: "import", importName: plan.importName };
      else if (plan.type === "inline") fallback = { kind: "inline", id: plan.id };
      else if (plan.type === "noop") fallback = { kind: "inline", id: "noop" };
      else if (plan.type === "stub") fallback = { kind: "stub", message: plan.message };
    }
    return { groups: [...groups.values()], fallback };
  };

  // forward-declared for recursion (sbAppendObject / printlnObject)
  let emitDispatchImpl: (declaring: string, name: string, desc: string, recvSlot: number, md2: ReturnType<typeof parseMethodDescriptor>, mode: "slot" | "ret") => void = () => { throw new Error("dispatch impl missing"); };

  const emitInlineExpr = (id: string, firstSlot: number, md2: ReturnType<typeof parseMethodDescriptor>, _isStaticCtx: boolean) => {
    // leaves the (typed) result on the wasm stack; caller converts/stores.
    switch (id) {
      case "identity": loadI32(firstSlot); break;
      case "noop": break;
      case "identityHash": loadI32(firstSlot); break;
      case "equalsIdentity": loadI32(firstSlot); loadI32(firstSlot + 1); b(OP.i32_eq); break;
      case "stringLength": case "stringLengthOrSb": {
        // load bufPtr (offset4) then len (offset0); SB handled by separate group (sbLength)
        loadI32(firstSlot); b(OP.i32_load, 2, 4); b(OP.i32_load, 2, 0); break;
      }
      case "stringIsEmpty": loadI32(firstSlot); b(OP.i32_load, 2, 4); b(OP.i32_load, 2, 0); b(OP.i32_eqz); break;
      case "sbLength": loadI32(firstSlot); b(OP.i32_load, 2, 8); break;
      case "excMessage": loadI32(firstSlot); b(OP.i32_load, 2, 4); break;
      case "unboxI32": loadI32(firstSlot); b(OP.i32_load, 2, 8); break;
      case "unboxI64": loadI32(firstSlot); b(OP.i64_load, 3, 8); break;
      case "unboxF32": loadI32(firstSlot); b(OP.f32_load, 2, 8); break;
      case "unboxF64": loadI32(firstSlot); b(OP.f64_load, 3, 8); break;
      case "mathMaxI": case "mathMinI": {
        const cmpOp = id === "mathMaxI" ? OP.i32_gt_s : OP.i32_lt_s;
        loadI32(firstSlot); loadI32(firstSlot + 1); loadI32(firstSlot); loadI32(firstSlot + 1); b(cmpOp); b(OP.select); break;
      }
      case "mathAbsI": {
        // select(x, -x, x>=0)
        loadI32(firstSlot);
        loadI32(firstSlot); em.i32c(0); b(OP.i32_sub);
        loadI32(firstSlot); em.i32c(0); b(OP.i32_ge_s);
        b(OP.select);
        break;
      }
      case "mathMaxJ": case "mathMinJ": {
        const cmpOp = id === "mathMaxJ" ? OP.i64_gt_s : OP.i64_lt_s;
        loadI64(firstSlot); loadI64(firstSlot + 1); loadI64(firstSlot); loadI64(firstSlot + 1); b(cmpOp); b(OP.i32_wrap_i64, OP.select); break;
      }
      case "mathAbsJ": {
        // select(x, -x, x>=0)  (cond via NOT(x<0))
        loadI64(firstSlot);
        loadI64(firstSlot); em.i64c(0); b(OP.i64_sub);
        loadI64(firstSlot); em.i64c(0); b(OP.i64_lt_s, OP.i32_eqz);
        b(OP.select);
        break;
      }
      case "mathAbsF": loadF32(firstSlot); b(OP.f32_abs); break;
      case "mathAbsD": loadF64(firstSlot); b(OP.f64_abs); break;
      case "mathSqrtD": loadF64(firstSlot); b(OP.f64_sqrt); break;
      case "mathFloorD": loadF64(firstSlot); b(OP.f64_floor); break;
      case "mathCeilD": loadF64(firstSlot); b(OP.f64_ceil); break;
      case "mathRoundF": {
        loadF32(firstSlot); b(OP.f64_promote_f32); em.f64c(0.5); b(OP.f64_add, OP.f64_floor);
        raw(TRUNC_SAT.i32_f64_s); break;
      }
      case "mathRoundD": {
        loadF64(firstSlot); em.f64c(0.5); b(OP.f64_add, OP.f64_floor);
        raw(TRUNC_SAT.i64_f64_s); break;
      }
      case "charAtAny": {
        // receiver is String or StringBuilder: branch on classId in L_cls
        em.localGet(em.L_cls); em.i32c(CLASS_IDS.STRING); b(OP.i32_eq);
        b(OP.if_, 0x7f);
        loadI32(firstSlot); loadI32(firstSlot + 1); b(OP.call); raw(uleb(hostImportIndex("strCharAt")));
        b(OP.else_);
        loadI32(firstSlot); loadI32(firstSlot + 1); b(OP.call); raw(uleb(hostImportIndex("sbCharAt")));
        b(OP.end);
        break;
      }
      case "sbAppendObject": {
        // dispatch toString on arg (slot firstSlot+1) into L_ret, then sbAppendStr
        const argSlot = firstSlot + 1;
        emitDispatchImpl("java/lang/Object", "toString", "()Ljava/lang/String;", argSlot, parseMethodDescriptor("()Ljava/lang/String;"), "ret");
        loadI32(firstSlot); em.localGet(em.L_ret); b(OP.call); raw(uleb(hostImportIndex("sbAppendStr")));
        break;
      }
      default: throw new Error(`Unsupported inline id ${id}`);
    }
    void md2;
  };
  const cmpDiscard = 0;

  const convertResultToUniform = (t: JvmType) => {
    if (t.kind === "void") return;
    if (t.kind === "float") b(OP.f64_promote_f32, OP.i64_reinterpret_f64);
    else if (t.kind === "double") b(OP.i64_reinterpret_f64);
    else if (t.kind === "long") { /* raw */ }
    else b(OP.i64_extend_i32_s);
  };
  const loadArgsIntoStack = (slotStart: number, params: JvmType[]) => {
    params.forEach((p, i) => loadTyped(slotStart + i, p));
  };

  emitDispatchImpl = (declaring, name, desc, recvSlot, md2, mode) => {
    const { groups, fallback } = buildGroups(declaring, name, desc);
    const retT = md2.returns;
    const resultSlot = recvSlot;
    // null trap + classId
    loadI32(recvSlot); em.localSet(em.L_ptr); trapIfEqz(em.L_ptr);
    em.localGet(em.L_ptr); b(OP.i32_load, 2, 0); em.localSet(em.L_cls);
    const dispatchType = args.internType(
      ["i32", ...md2.params.map((p) => wasmTypeOf(p))],
      retT.kind === "void" ? [] : [wasmTypeOf(retT)]
    );
    const stubMsgPtr = (message: string): number => {
      const ptr = args.stringPtrOf.get(message);
      if (ptr === undefined) throw new Error(`Best-effort stub message not interned: ${message}`);
      return ptr;
    };
    const emitAction = (action: DispatchAction) => {
      if (action.kind === "stub") {
        markThrowPc(curIns);
        em.i32c(stubMsgPtr(action.message));
        b(OP.call); raw(uleb(hostImportIndex("raiseUnsupported")));
        checkExc();
        b(OP.unreachable);
        return;
      }
      if (mode === "slot" && retT.kind !== "void") slotAddrS(resultSlot);
      if (action.kind === "func") {
        loadI32(recvSlot);
        loadArgsIntoStack(recvSlot + 1, md2.params);
        em.i32c(action.funcIdx);
        b(OP.call_indirect); raw(uleb(dispatchType)); b(0x00);
      } else if (action.kind === "import") {
        loadI32(recvSlot);
        loadArgsIntoStack(recvSlot + 1, md2.params);
        b(OP.call); raw(uleb(hostImportIndex(action.importName)));
      } else {
        emitInlineExpr(action.id, recvSlot, md2, false);
      }
      if (retT.kind !== "void") {
        if (mode === "slot") { convertResultToUniform(retT); em.storeHere(); }
        else em.localSet(em.L_ret);
      }
    };
    b(OP.block, 0x40);
    for (const g of groups) {
      // if (cls in group) { action; br 1 }
      let first = true;
      for (const id of g.classIds) {
        em.localGet(em.L_cls); em.i32c(id); b(OP.i32_eq);
        if (!first) b(OP.i32_or);
        first = false;
      }
      b(OP.if_, 0x40);
      emitAction(g.action);
      b(OP.br, 1);
      b(OP.end);
    }
    if (fallback) emitAction(fallback);
    else { b(OP.unreachable); }
    b(OP.end);
  };

  // ---- print/println on PrintStream -----------------------------------------
  const STREAM_IMPORTS: Record<string, { out: string; err: string }> = {
    S: { out: "printlnString", err: "eprintlnString" },
    Sp: { out: "printString", err: "eprintString" },
    I: { out: "printlnInt", err: "eprintlnInt" },
    Ip: { out: "printInt", err: "eprintlnInt" },
    J: { out: "printlnLong", err: "eprintlnLong" },
    Jp: { out: "printLong", err: "eprintlnLong" },
    D: { out: "printlnDouble", err: "eprintlnDouble" },
    Dp: { out: "printDouble", err: "eprintlnDouble" },
    F: { out: "printlnFloat", err: "intToString" }, // err float via conversion handled specially below
    Fp: { out: "printFloat", err: "intToString" },
    Z: { out: "printlnBool", err: "intToString" },
    Zp: { out: "printBool", err: "intToString" },
    C: { out: "printlnChar", err: "intToString" },
    Cp: { out: "printChar", err: "intToString" },
    O: { out: "printlnString", err: "eprintlnString" },
    Op: { out: "printString", err: "eprintString" },
    "0": { out: "println0", err: "eprintln0" },
  };
  const nullStrPtr = args.stringPtrOf.get("null") ?? (() => { throw new Error("null string not interned"); })();

  const emitPrintStream = (recvSlot: number, argSlot: number, name: string, printMd: ReturnType<typeof parseMethodDescriptor>, desc: string) => {
    const newline = name === "println";
    loadI32(recvSlot); em.localSet(em.L_ptr); // receiver (out/err)
    const isErrCond = () => { em.localGet(em.L_ptr); em.i32c(ERR_PTR); b(OP.i32_eq); };
    const callForStream = (key: string) => {
      const spec = STREAM_IMPORTS[key];
      if (!spec) throw new Error(`PrintStream desc ${desc} unsupported`);
      isErrCond();
      b(OP.if_, 0x40);
      // err branch
      if (key === "F" || key === "Z" || key === "C") {
        loadTyped(argSlot, printMd.params[0]); b(OP.call); raw(uleb(hostImportIndex(key === "F" ? "floatToString" : key === "Z" ? "boolToString" : "charToString")));
        b(OP.call); raw(uleb(hostImportIndex("eprintlnString")));
      } else if (key === "Fp" || key === "Zp" || key === "Cp") {
        loadTyped(argSlot, printMd.params[0]); b(OP.call); raw(uleb(hostImportIndex(key === "Fp" ? "floatToString" : key === "Zp" ? "boolToString" : "charToString")));
        b(OP.call); raw(uleb(hostImportIndex("eprintString")));
      } else if (key === "0") {
        b(OP.call); raw(uleb(hostImportIndex("eprintln0")));
      } else {
        loadTyped(argSlot, printMd.params[0]); b(OP.call); raw(uleb(hostImportIndex(spec.err)));
      }
      b(OP.else_);
      if (key === "0") { b(OP.call); raw(uleb(hostImportIndex("println0"))); }
      else { loadTyped(argSlot, printMd.params[0]); b(OP.call); raw(uleb(hostImportIndex(spec.out))); }
      b(OP.end);
    };
    if (desc === "()V") { callForStream("0"); return; }
    if (desc === "(Ljava/lang/Object;)V") {
      // null -> "null"; else dispatch toString -> L_ret; then print string ptr from L_ret
      loadI32(argSlot); b(OP.i32_eqz);
      b(OP.if_, 0x40);
      isErrCond();
      b(OP.if_, 0x40);
      em.i32c(nullStrPtr); b(OP.call); raw(uleb(hostImportIndex(newline ? "eprintlnString" : "eprintString")));
      b(OP.else_);
      em.i32c(nullStrPtr); b(OP.call); raw(uleb(hostImportIndex(newline ? "printlnString" : "printString")));
      b(OP.end);
      b(OP.else_);
      emitDispatchImpl("java/lang/Object", "toString", "()Ljava/lang/String;", argSlot, parseMethodDescriptor("()Ljava/lang/String;"), "ret");
      isErrCond();
      b(OP.if_, 0x40);
      em.localGet(em.L_ret); b(OP.call); raw(uleb(hostImportIndex(newline ? "eprintlnString" : "eprintString")));
      b(OP.else_);
      em.localGet(em.L_ret); b(OP.call); raw(uleb(hostImportIndex(newline ? "printlnString" : "printString")));
      b(OP.end);
      b(OP.end);
      return;
    }
    const p0 = printMd.params[0];
    const typeChar = p0.kind === "ref" ? "S" : p0.raw;
    const key = typeChar + (newline ? "" : "p");
    callForStream(key);
  };

  // ---- shuffle helper ---------------------------------------------------------
  const shuffle = (h: number, window: number[], perm: number[]) => {
    const temps = [em.L_tmp, em.L_tmp2, em.L_tmp3, L_tmp4];
    window.forEach((_, i) => { loadI64(h - window.length + i); em.localSet(temps[i]); });
    perm.forEach((srcIdx, pos) => {
      slotAddrS(h - window.length + pos);
      em.localGet(temps[srcIdx]);
      em.storeHere();
    });
  };

  // Landing pad emitted after each block body (reached only via br to $pad):
  // if a pending exception exists, dispatch to the first matching handler for
  // this block's protected range, else restore EXC_CELL and propagate by
  // returning (callers check EXC_CELL after the call).
  const emitPadCode = (bi: number) => {
    const block = blocks[bi];
    const hs = method.exceptions.filter((ex) => ex.startPc <= block.start && block.start < ex.endPc);
    const loopDepth = N - 1 - bi; // depth of $loop from pad-code level
    em.i32c(EXC_CELL); b(OP.i32_load, 2, 0); em.localSet(em.L_exc);
    em.localGet(em.L_exc); b(OP.i32_eqz); b(OP.if_, 0x40);
    b(OP.else_);
    em.i32c(EXC_CELL); em.i32c(0); b(OP.i32_store, 2, 0); // clear while matching
    for (const hex of hs) {
      if (hex.catchType === 0) {
        em.i32c(1);
      } else {
        const targetName = cpClassName(cf, hex.catchType);
        const ids = idsAssignableTo(targetName);
        if (ids.length === 0) continue;
        let first = true;
        for (const id of ids) {
          em.localGet(em.L_exc); b(OP.i32_load, 2, 0); em.i32c(id); b(OP.i32_eq);
          if (!first) b(OP.i32_or);
          first = false;
        }
      }
      b(OP.if_, 0x40); // cond-if
      slotAddrS(0); em.localGet(em.L_exc); b(OP.i64_extend_i32_u); em.storeHere();
      em.i32c(blockOf(hex.handlerPc)); em.localSet(em.L_pc);
      b(OP.br); raw(uleb(loopDepth + 2)); // cond-if=0, else-if=1, loop at +2
      b(OP.end);
    }
    // No handler in this method: put the exception back and propagate.
    em.i32c(EXC_CELL); em.localGet(em.L_exc); b(OP.i32_store, 2, 0);
    em.i32c(SP_CELL); em.localGet(em.L_fp); b(OP.i32_store, 2, 0);
    if (md.returns.kind === "long") em.i64c(0);
    else if (md.returns.kind === "float") em.f32c(0);
    else if (md.returns.kind === "double") em.f64c(0);
    else em.i32c(0);
    b(OP.return_);
    b(OP.end); // else-if
  };

  // ---- skeleton -------------------------------------------------------------
  b(OP.block, 0x40);
  b(OP.loop, 0x40);
  for (let i = N - 1; i >= 0; i--) b(OP.block, 0x40);
  em.localGet(em.L_pc);
  {
    const targets: number[] = [];
    for (let i = 0; i < N; i++) targets.push(i);
    targets.push(N + 1);
    b(OP.br_table); raw(uleb(targets.length));
    for (const t of targets) raw(uleb(t));
    raw(uleb(N + 1));
  }
  // NOTE: each case block is closed just before its body below (classic
  // pc-dispatch loop): br_table to $ck lands right after end-$ck.

  const blockOf = (off: number) => {
    const idx = blockIndexOfOffset.get(off);
    if (idx === undefined) throw new Error(`Branch target ${off} not a block leader in ${entry.key}`);
    return idx;
  };

  for (let bi = 0; bi < N; bi++) {
    b(OP.end); // close case block $c{bi}; bodies of earlier cases sit outside it
    b(OP.block, 0x40); // $pad for this block (traps/athrow br here)
    const block = blocks[bi];
    const headDepthBase = N - bi; // +1 for $pad vs. pad-code level
    let nest = 0;
    const brHead = () => { b(OP.br); raw(uleb(headDepthBase + nest)); };
    const setPcBrHead = (targetOff: number) => { em.i32c(blockOf(targetOff)); em.localSet(em.L_pc); brHead(); };
    const fallNext = bi + 1 < N ? blocks[bi + 1].start : null;
    const fallthrough = () => { if (fallNext === null) { em.i32c(N + 5); em.localSet(em.L_pc); brHead(); } else setPcBrHead(fallNext); };
    const condJump = (emitCond: () => void, target: number) => {
      emitCond();
      b(OP.if_, 0x40); nest++;
      setPcBrHead(target);
      b(OP.end); nest--;
      fallthrough();
    };
    const S = { h: hInOf(block.start) };
    const h = () => S.h;
    // Backstop: a callee may have left a pending exception that an inline
    // check missed (e.g. via invokedynamic's toString dispatch).
    em.i32c(EXC_CELL); b(OP.i32_load, 2, 0);
    b(OP.if_, 0x40); b(OP.br, 1); b(OP.end); // if=0, $pad=1

    for (const ins of block.instrs) {
      curIns = ins.offset;
      const ops = ins.operands;
      const nm = ins.name;
      switch (nm) {
        case "nop": break;
        case "aconst_null": pushVal(h(), () => em.i64c(0)); S.h++; break;
        case "iconst_m1": pushVal(h(), () => em.i64c(-1)); S.h++; break;
        case "iconst_0": case "iconst_1": case "iconst_2": case "iconst_3": case "iconst_4": case "iconst_5":
          pushVal(h(), () => em.i64c(Number(nm.slice(-1)))); S.h++; break;
        case "lconst_0": pushVal(h(), () => em.i64c(0)); S.h++; break;
        case "lconst_1": pushVal(h(), () => em.i64c(1)); S.h++; break;
        case "fconst_0": pushVal(h(), () => { em.f32c(0); b(OP.f64_promote_f32, OP.i64_reinterpret_f64); }); S.h++; break;
        case "fconst_1": pushVal(h(), () => { em.f32c(1); b(OP.f64_promote_f32, OP.i64_reinterpret_f64); }); S.h++; break;
        case "fconst_2": pushVal(h(), () => { em.f32c(2); b(OP.f64_promote_f32, OP.i64_reinterpret_f64); }); S.h++; break;
        case "dconst_0": pushVal(h(), () => { em.f64c(0); b(OP.i64_reinterpret_f64); }); S.h++; break;
        case "dconst_1": pushVal(h(), () => { em.f64c(1); b(OP.i64_reinterpret_f64); }); S.h++; break;
        case "bipush": pushVal(h(), () => em.i64c((ops[0] << 24) >> 24)); S.h++; break;
        case "sipush": pushVal(h(), () => em.i64c(i2At(ops, 0))); S.h++; break;
        case "ldc": case "ldc_w": case "ldc2_w": {
          const idx = nm === "ldc" ? ops[0] : u2At(ops, 0);
          const e = cf.cp[idx];
          if (!e) throw new Error(`Bad ldc ${idx}`);
          if (e.tag === 3) pushVal(h(), () => em.i64c(e.value));
          else if (e.tag === 4) pushVal(h(), () => { em.f32c(e.value); b(OP.f64_promote_f32, OP.i64_reinterpret_f64); });
          else if (e.tag === 5) pushVal(h(), () => em.i64c(e.value));
          else if (e.tag === 6) pushVal(h(), () => { em.f64c(e.value); b(OP.i64_reinterpret_f64); });
          else if (e.tag === 8) {
            const ptr = args.stringPtrOf.get(cpStringValue(cf, idx));
            if (ptr === undefined) throw new Error("Uninterned string");
            pushVal(h(), () => { em.i32c(ptr); b(OP.i64_extend_i32_u); });
          } else throw new Error(`ldc tag ${e.tag} unsupported`);
          S.h++; break;
        }
        case "iload": case "lload": case "fload": case "dload": case "aload":
        case "iload_0": case "iload_1": case "iload_2": case "iload_3":
        case "lload_0": case "lload_1": case "lload_2": case "lload_3":
        case "fload_0": case "fload_1": case "fload_2": case "fload_3":
        case "dload_0": case "dload_1": case "dload_2": case "dload_3":
        case "aload_0": case "aload_1": case "aload_2": case "aload_3": {
          const idx = /_\d$/.test(nm) ? Number(nm.slice(-1)) : ops[0];
          pushVal(h(), () => loadLocalI64(idx)); S.h++; break;
        }
        case "istore": case "lstore": case "fstore": case "dstore": case "astore":
        case "istore_0": case "istore_1": case "istore_2": case "istore_3":
        case "lstore_0": case "lstore_1": case "lstore_2": case "lstore_3":
        case "fstore_0": case "fstore_1": case "fstore_2": case "fstore_3":
        case "dstore_0": case "dstore_1": case "dstore_2": case "dstore_3":
        case "astore_0": case "astore_1": case "astore_2": case "astore_3": {
          const idx = /_\d$/.test(nm) ? Number(nm.slice(-1)) : ops[0];
          em.slotAddr(idx); loadI64(h() - 1); em.storeHere(); S.h--; break;
        }
        case "iinc": {
          const idx = ops[0]; const amt = (ops[1] << 24) >> 24;
          em.slotAddr(idx); loadLocalI64(idx); em.i64c(amt); b(OP.i64_add); em.storeHere(); break;
        }
        case "wide": {
          const sub = ops[0];
          if (sub === 0x84) {
            const idx = u2At(ops, 1); const amt = i2At(ops, 3);
            em.slotAddr(idx); loadLocalI64(idx); em.i64c(amt); b(OP.i64_add); em.storeHere();
          } else if (sub >= 0x15 && sub <= 0x19) {
            pushVal(h(), () => loadLocalI64(u2At(ops, 1))); S.h++;
          } else if (sub >= 0x36 && sub <= 0x3a) {
            em.slotAddr(u2At(ops, 1)); loadI64(h() - 1); em.storeHere(); S.h--;
          } else throw new Error("wide unsupported");
          break;
        }
        case "pop": S.h--; break;
        case "pop2": S.h -= 2; break;
        case "dup": shuffle(h(), [0], [0, 0]); S.h++; break;
        case "dup_x1": shuffle(h(), [0, 1], [1, 0, 1]); S.h++; break;
        case "dup_x2": shuffle(h(), [0, 1, 2], [2, 0, 1, 2]); S.h++; break;
        case "dup2": shuffle(h(), [0, 1], [0, 1, 0, 1]); S.h += 2; break;
        case "dup2_x1": shuffle(h(), [0, 1, 2], [1, 2, 0, 1, 2]); S.h += 2; break;
        case "dup2_x2": shuffle(h(), [0, 1, 2, 3], [2, 3, 0, 1, 2, 3]); S.h += 2; break;
        case "swap": shuffle(h(), [0, 1], [1, 0]); break;
        case "idiv": case "irem": {
          // /0 -> ArithmeticException; INT_MIN/-1 wraps (Java) instead of trapping
          b(OP.block, 0x40);
          loadI32(h() - 1); b(OP.i32_eqz); b(OP.if_, 0x40);
          raiseBuiltin("java/lang/ArithmeticException", 2); // if=0, block=1, $pad=2
          b(OP.end); b(OP.end);
          b(OP.block, 0x40); // $ovf
          loadI32(h() - 1); em.i32c(-1); b(OP.i32_eq);
          loadI32(h() - 2); em.i32c(-2147483648); b(OP.i32_eq);
          b(OP.i32_and); b(OP.if_, 0x40);
          slotAddrS(h() - 2); em.i32c(nm === "idiv" ? -2147483648 : 0); b(OP.i64_extend_i32_s); em.storeHere();
          b(OP.br, 1); // -> $ovf
          b(OP.end);
          slotAddrS(h() - 2); loadI32(h() - 2); loadI32(h() - 1);
          b(nm === "idiv" ? OP.i32_div_s : OP.i32_rem_s);
          b(OP.i64_extend_i32_s); em.storeHere();
          b(OP.end);
          S.h--; break;
        }
        case "iadd": case "isub": case "imul":
        case "ishl": case "ishr": case "iushr": case "iand": case "ior": case "ixor": {
          const m: Record<string, number> = { iadd: OP.i32_add, isub: OP.i32_sub, imul: OP.i32_mul, ishl: OP.i32_shl, ishr: OP.i32_shr_s, iushr: OP.i32_shr_u, iand: OP.i32_and, ior: OP.i32_or, ixor: OP.i32_xor };
          slotAddrS(h() - 2); loadI32(h() - 2); loadI32(h() - 1); b(m[nm]); b(OP.i64_extend_i32_s); em.storeHere(); S.h--; break;
        }
        case "ldiv": case "lrem": {
          b(OP.block, 0x40);
          loadI64(h() - 1); b(OP.i64_eqz); b(OP.if_, 0x40);
          raiseBuiltin("java/lang/ArithmeticException", 2); // if=0, block=1, $pad=2
          b(OP.end); b(OP.end);
          b(OP.block, 0x40); // $ovf
          loadI64(h() - 1); em.i64c(-1n); b(OP.i64_eq);
          loadI64(h() - 2); em.i64c(-9223372036854775808n); b(OP.i64_eq);
          b(OP.i32_and); b(OP.if_, 0x40);
          slotAddrS(h() - 2); em.i64c(nm === "ldiv" ? -9223372036854775808n : 0n); em.storeHere();
          b(OP.br, 1); // -> $ovf
          b(OP.end);
          slotAddrS(h() - 2); loadI64(h() - 2); loadI64(h() - 1);
          b(nm === "ldiv" ? OP.i64_div_s : OP.i64_rem_s);
          em.storeHere();
          b(OP.end);
          S.h--; break;
        }
        case "ladd": case "lsub": case "lmul":
        case "lshl": case "lshr": case "lushr": case "land": case "lor": case "lxor": {
          const m: Record<string, number> = { ladd: OP.i64_add, lsub: OP.i64_sub, lmul: OP.i64_mul, lshl: OP.i64_shl, lshr: OP.i64_shr_s, lushr: OP.i64_shr_u, land: OP.i64_and, lor: OP.i64_or, lxor: OP.i64_xor };
          slotAddrS(h() - 2); loadI64(h() - 2); loadI64(h() - 1); b(m[nm]); em.storeHere(); S.h--; break;
        }
        case "fadd": case "fsub": case "fmul": case "fdiv": {
          const m: Record<string, number> = { fadd: OP.f32_add, fsub: OP.f32_sub, fmul: OP.f32_mul, fdiv: OP.f32_div };
          slotAddrS(h() - 2); loadF32(h() - 2); loadF32(h() - 1); b(m[nm]); b(OP.f64_promote_f32, OP.i64_reinterpret_f64); em.storeHere(); S.h--; break;
        }
        case "dadd": case "dsub": case "dmul": case "ddiv": {
          const m: Record<string, number> = { dadd: OP.f64_add, dsub: OP.f64_sub, dmul: OP.f64_mul, ddiv: OP.f64_div };
          slotAddrS(h() - 2); loadF64(h() - 2); loadF64(h() - 1); b(m[nm]); b(OP.i64_reinterpret_f64); em.storeHere(); S.h--; break;
        }
        case "frem": {
          // a - trunc(a/b)*b computed in f64 (operands are exact f32s promoted)
          loadF64(h() - 2); em.localSet(em.L_tmp); // bits of promoted a
          // store promoted b bits in tmp2: loadF32 -> promote -> reinterpret
          loadF32(h() - 1); b(OP.f64_promote_f32, OP.i64_reinterpret_f64); em.localSet(em.L_tmp2);
          slotAddrS(h() - 2);
          em.localGet(em.L_tmp); b(OP.f64_reinterpret_i64); // a
          em.localGet(em.L_tmp); b(OP.f64_reinterpret_i64);
          em.localGet(em.L_tmp2); b(OP.f64_reinterpret_i64);
          b(OP.f64_div, 0x9d /* f64.trunc */);
          // stack: addr, a, trunc(a/b)  -> need a - q*b:
          em.localGet(em.L_tmp2); b(OP.f64_reinterpret_i64);
          b(OP.f64_mul, OP.f64_sub, OP.f32_demote_f64, OP.f64_promote_f32, OP.i64_reinterpret_f64);
          em.storeHere(); S.h--; break;
        }
        case "drem": {
          loadI64(h() - 2); em.localSet(em.L_tmp);
          loadI64(h() - 1); em.localSet(em.L_tmp2);
          slotAddrS(h() - 2);
          em.localGet(em.L_tmp); b(OP.f64_reinterpret_i64);
          em.localGet(em.L_tmp); b(OP.f64_reinterpret_i64);
          em.localGet(em.L_tmp2); b(OP.f64_reinterpret_i64);
          b(OP.f64_div, 0x9d /* f64.trunc */);
          em.localGet(em.L_tmp2); b(OP.f64_reinterpret_i64);
          b(OP.f64_mul, OP.f64_sub, OP.i64_reinterpret_f64);
          em.storeHere(); S.h--; break;
        }
        case "ineg": slotAddrS(h() - 1); loadI32(h() - 1); em.i32c(-1); b(OP.i32_mul, OP.i64_extend_i32_s); em.storeHere(); break;
        case "lneg": slotAddrS(h() - 1); loadI64(h() - 1); em.i64c(-1); b(OP.i64_mul); em.storeHere(); break;
        case "fneg": slotAddrS(h() - 1); loadF32(h() - 1); b(OP.f32_neg, OP.f64_promote_f32, OP.i64_reinterpret_f64); em.storeHere(); break;
        case "dneg": slotAddrS(h() - 1); loadF64(h() - 1); b(OP.f64_neg, OP.i64_reinterpret_f64); em.storeHere(); break;
        case "i2l": slotAddrS(h() - 1); loadI32(h() - 1); b(OP.i64_extend_i32_s); em.storeHere(); break;
        case "i2f": slotAddrS(h() - 1); loadI32(h() - 1); b(OP.f32_convert_i32_s, OP.f64_promote_f32, OP.i64_reinterpret_f64); em.storeHere(); break;
        case "i2d": slotAddrS(h() - 1); loadI32(h() - 1); b(OP.f64_convert_i32_s, OP.i64_reinterpret_f64); em.storeHere(); break;
        case "l2i": slotAddrS(h() - 1); loadI64(h() - 1); b(OP.i32_wrap_i64, OP.i64_extend_i32_s); em.storeHere(); break;
        case "l2f": slotAddrS(h() - 1); loadI64(h() - 1); b(OP.f32_convert_i64_s, OP.f64_promote_f32, OP.i64_reinterpret_f64); em.storeHere(); break;
        case "l2d": slotAddrS(h() - 1); loadI64(h() - 1); b(OP.f64_convert_i64_s, OP.i64_reinterpret_f64); em.storeHere(); break;
        case "f2i": slotAddrS(h() - 1); loadF32(h() - 1); raw(TRUNC_SAT.i32_f32_s); b(OP.i64_extend_i32_s); em.storeHere(); break;
        case "f2l": slotAddrS(h() - 1); loadF32(h() - 1); raw(TRUNC_SAT.i64_f32_s); em.storeHere(); break;
        case "f2d": slotAddrS(h() - 1); loadF32(h() - 1); b(OP.f64_promote_f32, OP.i64_reinterpret_f64); em.storeHere(); break;
        case "d2i": slotAddrS(h() - 1); loadF64(h() - 1); raw(TRUNC_SAT.i32_f64_s); b(OP.i64_extend_i32_s); em.storeHere(); break;
        case "d2l": slotAddrS(h() - 1); loadF64(h() - 1); raw(TRUNC_SAT.i64_f64_s); em.storeHere(); break;
        case "d2f": slotAddrS(h() - 1); loadF64(h() - 1); b(OP.f32_demote_f64, OP.f64_promote_f32, OP.i64_reinterpret_f64); em.storeHere(); break;
        case "i2b": slotAddrS(h() - 1); loadI32(h() - 1); em.i32c(8); b(OP.i32_shl); em.i32c(24); b(OP.i32_shr_s, OP.i64_extend_i32_s); em.storeHere(); break;
        case "i2c": slotAddrS(h() - 1); loadI32(h() - 1); em.i32c(16); b(OP.i32_shl, OP.i32_shr_u, OP.i64_extend_i32_s); em.storeHere(); break;
        case "i2s": slotAddrS(h() - 1); loadI32(h() - 1); em.i32c(16); b(OP.i32_shl); em.i32c(16); b(OP.i32_shr_s, OP.i64_extend_i32_s); em.storeHere(); break;
        case "lcmp": {
          slotAddrS(h() - 2);
          loadI64(h() - 2); loadI64(h() - 1); b(OP.i64_gt_s, OP.i32_wrap_i64);
          loadI64(h() - 2); loadI64(h() - 1); b(OP.i64_lt_s, OP.i32_wrap_i64);
          b(OP.i32_sub, OP.i64_extend_i32_s); em.storeHere(); S.h--; break;
        }
        case "fcmpl": case "fcmpg": case "dcmpl": case "dcmpg": {
          const isF = nm.startsWith("f");
          const nanVal = nm.endsWith("g") ? 1 : -1;
          const loadV = (slot: number) => { if (isF) loadF32(slot); else loadF64(slot); };
          const cop = isF ? { eq: OP.f32_eq, ne: OP.f32_ne, lt: OP.f32_lt, gt: OP.f32_gt } : { eq: OP.f64_eq, ne: OP.f64_ne, lt: OP.f64_lt, gt: OP.f64_gt };
          loadI64(h() - 2); em.localSet(em.L_tmp);
          loadI64(h() - 1); em.localSet(em.L_tmp2);
          slotAddrS(h() - 2);
          em.i32c(nanVal);
          // gt - lt
          em.localGet(em.L_tmp); if (isF) b(OP.f64_reinterpret_i64, OP.f32_demote_f64); else b(OP.f64_reinterpret_i64);
          em.localGet(em.L_tmp2); if (isF) b(OP.f64_reinterpret_i64, OP.f32_demote_f64); else b(OP.f64_reinterpret_i64);
          b(cop.gt, OP.i32_wrap_i64);
          em.localGet(em.L_tmp); if (isF) b(OP.f64_reinterpret_i64, OP.f32_demote_f64); else b(OP.f64_reinterpret_i64);
          em.localGet(em.L_tmp2); if (isF) b(OP.f64_reinterpret_i64, OP.f32_demote_f64); else b(OP.f64_reinterpret_i64);
          b(cop.lt, OP.i32_wrap_i64);
          b(OP.i32_sub);
          // isnan = (a!=a)||(b!=b)
          em.localGet(em.L_tmp); if (isF) b(OP.f64_reinterpret_i64, OP.f32_demote_f64); else b(OP.f64_reinterpret_i64);
          em.localGet(em.L_tmp); if (isF) b(OP.f64_reinterpret_i64, OP.f32_demote_f64); else b(OP.f64_reinterpret_i64);
          b(cop.ne);
          em.localGet(em.L_tmp2); if (isF) b(OP.f64_reinterpret_i64, OP.f32_demote_f64); else b(OP.f64_reinterpret_i64);
          em.localGet(em.L_tmp2); if (isF) b(OP.f64_reinterpret_i64, OP.f32_demote_f64); else b(OP.f64_reinterpret_i64);
          b(cop.ne, OP.i32_or);
          b(OP.select, OP.i64_extend_i32_s);
          em.storeHere(); S.h--; break;
        }
        case "ifeq": case "ifne": case "iflt": case "ifge": case "ifgt": case "ifle": {
          const m: Record<string, number> = { ifeq: OP.i32_eqz, ifne: 0, iflt: 0, ifge: 0, ifgt: 0, ifle: 0 };
          condJump(() => {
            loadI32(h() - 1);
            if (nm === "ifeq") b(OP.i32_eqz);
            else if (nm === "ifne") b(OP.i32_eqz, OP.i32_eqz);
            else {
              // compare with 0: need x on stack twice -> tee via tmpI32
              em.localSet(em.L_tmpI32);
              em.localGet(em.L_tmpI32); em.i32c(0);
              const cm: Record<string, number> = { iflt: OP.i32_lt_s, ifge: OP.i32_ge_s, ifgt: OP.i32_gt_s, ifle: OP.i32_le_s };
              b(cm[nm]);
            }
          }, branchTarget(ins)!);
          break;
        }
        case "if_icmpeq": case "if_icmpne": case "if_icmplt": case "if_icmpge": case "if_icmpgt": case "if_icmple": {
          const m: Record<string, number> = { if_icmpeq: OP.i32_eq, if_icmpne: OP.i32_ne, if_icmplt: OP.i32_lt_s, if_icmpge: OP.i32_ge_s, if_icmpgt: OP.i32_gt_s, if_icmple: OP.i32_le_s };
          condJump(() => { loadI32(h() - 2); loadI32(h() - 1); b(m[nm]); }, branchTarget(ins)!);
          break;
        }
        case "if_acmpeq": case "if_acmpne": {
          condJump(() => { loadI32(h() - 2); loadI32(h() - 1); b(nm === "if_acmpeq" ? OP.i32_eq : OP.i32_ne); }, branchTarget(ins)!);
          break;
        }
        case "ifnull": condJump(() => { loadI32(h() - 1); b(OP.i32_eqz); }, branchTarget(ins)!); break;
        case "ifnonnull": condJump(() => { loadI32(h() - 1); b(OP.i32_eqz, OP.i32_eqz); }, branchTarget(ins)!); break;
        case "goto": case "goto_w": setPcBrHead(branchTarget(ins)!); break;
        case "tableswitch": case "lookupswitch": {
          loadI32(h() - 1); em.localSet(em.L_tmpI32);
          const targets = switchTargets(ins);
          const pad = (4 - ((ins.offset + 1) % 4)) % 4;
          const defOff = ins.offset + i4At(ops, pad);
          void defOff;
          interface Case { value: number; target: number }
          const cases: Case[] = [];
          if (nm === "tableswitch") {
            const low = i4At(ops, pad + 4); const high = i4At(ops, pad + 8);
            for (let v = low; v <= high; v++) cases.push({ value: v, target: ins.offset + i4At(ops, pad + 12 + (v - low) * 4) });
          } else {
            const np = i4At(ops, pad + 4);
            for (let i = 0; i < np; i++) cases.push({ value: i4At(ops, pad + 8 + i * 8), target: ins.offset + i4At(ops, pad + 12 + i * 8) });
          }
          void targets;
          const emitChain2 = (idx: number): void => {
            const c = cases[idx];
            em.localGet(em.L_tmpI32); em.i32c(c.value); b(OP.i32_eq);
            b(OP.if_, 0x40); nest++;
            setPcBrHead(c.target);
            b(OP.else_);
            if (idx + 1 < cases.length) emitChain2(idx + 1);
            else setPcBrHead(defOff);
            b(OP.end); nest--;
          };
          emitChain2(0);
          break;
        }
        case "iaload": case "laload": case "faload": case "daload": case "aaload":
        case "baload": case "caload": case "saload": {
          nullTrapFromSlot(h() - 2); boundsTrap(h() - 1);
          const spec: Record<string, { size: number; load: () => void }> = {
            iaload: { size: 4, load: () => { b(OP.i32_load, 2, 0); b(OP.i64_extend_i32_s); } },
            laload: { size: 8, load: () => { b(OP.i64_load, 3, 0); } },
            faload: { size: 4, load: () => { b(OP.f32_load, 2, 0, OP.f64_promote_f32, OP.i64_reinterpret_f64); } },
            daload: { size: 8, load: () => { b(OP.f64_load, 3, 0, OP.i64_reinterpret_f64); } },
            aaload: { size: 4, load: () => { b(OP.i32_load, 2, 0, OP.i64_extend_i32_s); } },
            baload: { size: 1, load: () => { b(OP.i32_load8_s, 0, 0, OP.i64_extend_i32_s); } },
            caload: { size: 2, load: () => { b(OP.i32_load16_u, 1, 0, OP.i64_extend_i32_s); } },
            saload: { size: 2, load: () => { b(OP.i32_load16_s, 1, 0, OP.i64_extend_i32_s); } },
          };
          const sp = spec[nm];
          slotAddrS(h() - 2); elemAddr(sp.size); sp.load(); em.storeHere(); S.h--; break;
        }
        case "iastore": case "lastore": case "fastore": case "dastore": case "aastore":
        case "bastore": case "castore": case "sastore": {
          nullTrapFromSlot(h() - 3); boundsTrap(h() - 2);
          const spec: Record<string, { size: number; store: () => void }> = {
            iastore: { size: 4, store: () => { loadI32(h() - 1); b(OP.i32_store, 2, 0); } },
            lastore: { size: 8, store: () => { loadI64(h() - 1); b(OP.i64_store, 3, 0); } },
            fastore: { size: 4, store: () => { loadF32(h() - 1); b(OP.f32_store, 2, 0); } },
            dastore: { size: 8, store: () => { loadF64(h() - 1); b(OP.f64_store, 3, 0); } },
            aastore: { size: 4, store: () => { loadI32(h() - 1); b(OP.i32_store, 2, 0); } },
            bastore: { size: 1, store: () => { loadI32(h() - 1); b(OP.i32_store8, 0, 0); } },
            castore: { size: 2, store: () => { loadI32(h() - 1); b(OP.i32_store16, 1, 0); } },
            sastore: { size: 2, store: () => { loadI32(h() - 1); b(OP.i32_store16, 1, 0); } },
          };
          const sp = spec[nm];
          elemAddr(sp.size); sp.store(); S.h -= 3; break;
        }
        case "arraylength": {
          nullTrapFromSlot(h() - 1);
          slotAddrS(h() - 1);
          em.localGet(em.L_ptr); em.i32c(4); b(OP.i32_add); b(OP.i32_load, 2, 0, OP.i64_extend_i32_s);
          em.storeHere(); break;
        }
        case "newarray": {
          const tc = ops[0];
          const elemSize = ARRAY_TYPECODE_SIZE[tc];
          if (elemSize === undefined) throw new Error(`Bad newarray typecode ${tc}`);
          loadI32(h() - 1); em.localSet(em.L_tmpI32);
          // negative length -> trap
          b(OP.block, 0x40); em.localGet(em.L_tmpI32); em.i32c(0); b(OP.i32_ge_s); b(OP.br_if, 0); raiseBuiltin("java/lang/NegativeArraySizeException", 1); b(OP.end);
          alloc(() => {
            em.i32c(12); em.localGet(em.L_tmpI32); em.i32c(elemSize); b(OP.i32_mul); b(OP.i32_add);
          }, CLASS_IDS.ARRAY);
          storeI32At(em.L_ptr, 4, () => em.localGet(em.L_tmpI32));
          storeI32At(em.L_ptr, 8, () => em.i32c(tc));
          pushVal(h() - 1, () => { em.localGet(em.L_ptr); b(OP.i64_extend_i32_u); });
          break;
        }
        case "anewarray": {
          const target = cpClassName(cf, u2At(ops, 0));
          const elemId = target.startsWith("[") ? CLASS_IDS.ARRAY : classIdOf(ctx, target);
          loadI32(h() - 1); em.localSet(em.L_tmpI32);
          b(OP.block, 0x40); em.localGet(em.L_tmpI32); em.i32c(0); b(OP.i32_ge_s); b(OP.br_if, 0); raiseBuiltin("java/lang/NegativeArraySizeException", 1); b(OP.end);
          alloc(() => {
            em.i32c(12); em.localGet(em.L_tmpI32); em.i32c(4); b(OP.i32_mul); b(OP.i32_add);
          }, CLASS_IDS.ARRAY);
          storeI32At(em.L_ptr, 4, () => em.localGet(em.L_tmpI32));
          storeI32At(em.L_ptr, 8, () => em.i32c(elemId));
          pushVal(h() - 1, () => { em.localGet(em.L_ptr); b(OP.i64_extend_i32_u); });
          break;
        }
        case "new": {
          const target = cpClassName(cf, u2At(ops, 0));
          const size = getLayout(ctx, target).instanceSize || 16;
          alloc(() => em.i32c(size), classIdOf(ctx, target));
          if (target === "java/lang/String") {
            storeI32At(em.L_ptr, 4, () => em.i32c(args.emptyBufPtr));
          }
          pushVal(h(), () => { em.localGet(em.L_ptr); b(OP.i64_extend_i32_u); }); S.h++; break;
        }
        case "getfield": case "putfield": {
          const ref = cpRef(cf, u2At(ops, 0));
          const holder = findField(ctx, ref.owner, ref.name, ref.descriptor, false);
          if (!holder) throw new Error(`Field not found ${ref.owner}.${ref.name}`);
          const t = holder.field.type; const off = holder.field.offset;
          if (nm === "getfield") {
            nullTrapFromSlot(h() - 1);
            slotAddrS(h() - 1);
            em.localGet(em.L_ptr); if (off) { em.i32c(off); b(OP.i32_add); }
            if (t.kind === "long") b(OP.i64_load, 3, 0);
            else if (t.kind === "float") b(OP.f32_load, 2, 0, OP.f64_promote_f32, OP.i64_reinterpret_f64);
            else if (t.kind === "double") b(OP.f64_load, 3, 0, OP.i64_reinterpret_f64);
            else b(OP.i32_load, 2, 0, OP.i64_extend_i32_s);
            em.storeHere();
          } else {
            nullTrapFromSlot(h() - 2);
            em.localGet(em.L_ptr); if (off) { em.i32c(off); b(OP.i32_add); }
            if (t.kind === "long") { loadI64(h() - 1); b(OP.i64_store, 3, 0); }
            else if (t.kind === "float") { loadF32(h() - 1); b(OP.f32_store, 2, 0); }
            else if (t.kind === "double") { loadF64(h() - 1); b(OP.f64_store, 3, 0); }
            else { loadI32(h() - 1); b(OP.i32_store, 2, 0); }
            S.h -= 2;
          }
          break;
        }
        case "getstatic": case "putstatic": {
          const ref = cpRef(cf, u2At(ops, 0));
          if (ref.owner === "java/lang/System" && (ref.name === "out" || ref.name === "err" || ref.name === "in")) {
            if (nm !== "getstatic") throw new Error("putstatic System unsupported");
            const ptr = ref.name === "out" ? OUT_PTR : ref.name === "err" ? ERR_PTR : IN_PTR;
            pushVal(h(), () => { em.i32c(ptr); b(OP.i64_extend_i32_u); }); S.h++; break;
          }
          const pseudoPtr = args.pseudoStaticPtrOf.get(`${ref.owner}.${ref.name}`);
          if (pseudoPtr !== undefined) {
            if (nm !== "getstatic") throw new Error(`putstatic on pseudo-constant ${ref.owner}.${ref.name} unsupported`);
            pushVal(h(), () => { em.i32c(pseudoPtr); b(OP.i64_extend_i32_u); }); S.h++; break;
          }
          const intConst = args.pseudoIntStatics.get(`${ref.owner}.${ref.name}`);
          if (intConst !== undefined) {
            if (nm !== "getstatic") throw new Error(`putstatic on pseudo-constant ${ref.owner}.${ref.name} unsupported`);
            pushVal(h(), () => { em.i32c(intConst); b(OP.i64_extend_i32_u); }); S.h++; break;
          }
          const addrInfo = args.staticAddrOf(ref.owner, ref.name, ref.descriptor);
          if (!addrInfo) throw new Error(`Static field not found ${ref.owner}.${ref.name}`);
          const t = parseFieldDescriptor(ref.descriptor);
          if (nm === "getstatic") {
            em.slotAddr(S0 + h());
            em.i32c(addrInfo.addr);
            if (t.kind === "long") b(OP.i64_load, 3, 0);
            else if (t.kind === "float") b(OP.f32_load, 2, 0, OP.f64_promote_f32, OP.i64_reinterpret_f64);
            else if (t.kind === "double") b(OP.f64_load, 3, 0, OP.i64_reinterpret_f64);
            else b(OP.i32_load, 2, 0, OP.i64_extend_i32_s);
            em.storeHere(); S.h++;
          } else {
            em.i32c(addrInfo.addr);
            if (t.kind === "long") { loadI64(h() - 1); b(OP.i64_store, 3, 0); }
            else if (t.kind === "float") { loadF32(h() - 1); b(OP.f32_store, 2, 0); }
            else if (t.kind === "double") { loadF64(h() - 1); b(OP.f64_store, 3, 0); }
            else { loadI32(h() - 1); b(OP.i32_store, 2, 0); }
            S.h--;
          }
          break;
        }
        case "instanceof": {
          const target = cpClassName(cf, u2At(ops, 0));
          loadI32(h() - 1); em.localSet(em.L_ptr);
          slotAddrS(h() - 1);
          // (ptr != 0) && check
          em.localGet(em.L_ptr); em.i32c(0); b(OP.i32_ne);
          emitClassCheck(target);
          b(OP.i32_and, OP.i64_extend_i32_s);
          em.storeHere(); break;
        }
        case "checkcast": {
          const target = cpClassName(cf, u2At(ops, 0));
          loadI32(h() - 1); em.localSet(em.L_ptr);
          b(OP.block, 0x40);
          em.localGet(em.L_ptr); b(OP.i32_eqz); b(OP.br_if, 0);
          emitClassCheck(target);
          b(OP.br_if, 0);
          raiseBuiltin("java/lang/ClassCastException", 1); // trap block=0, $pad=1
          b(OP.end);
          break;
        }
        case "invokestatic": case "invokespecial": case "invokevirtual": case "invokeinterface": {
          const ref = cpRef(cf, u2At(ops, 0));
          const callMd = parseMethodDescriptor(ref.descriptor);
          const isInstanceCall = nm !== "invokestatic";
          const pops = callMd.params.length + (isInstanceCall ? 1 : 0);
          const resultSlot = h() - pops;
          const pushes = callMd.returns.kind === "void" ? 0 : 1;
          const finishStore = (t: JvmType) => {
            if (t.kind === "void") return;
            convertResultToUniform(t); em.storeHere();
          };
          if (nm === "invokevirtual" || nm === "invokeinterface") {
            if (ref.owner === "java/io/PrintStream" || ref.owner === "java/lang/PrintStream") {
              emitPrintStream(resultSlot, resultSlot + 1, ref.name, callMd, ref.descriptor);
              S.h = resultSlot;
              break;
            }
            markThrowPc(ins.offset);
            emitDispatchImpl(ref.owner, ref.name, ref.descriptor, resultSlot, callMd, "slot");
            checkExc();
            S.h = resultSlot + pushes;
            break;
          }
          if (nm === "invokespecial" && ref.name === "<init>") {
            const cfT = ctx.classes.get(ref.owner);
            const exact = cfT?.methods.find((m) => m.name === "<init>" && m.descriptor === ref.descriptor);
            if (exact) {
              if (pushes) slotAddrS(resultSlot);
              loadI32(resultSlot);
              loadArgsIntoStack(resultSlot + 1, callMd.params);
              const idx = args.funcIndexOf.get(methodKey(ref.owner, "<init>", ref.descriptor));
              if (idx === undefined) throw new Error("ctor func missing");
              markThrowPc(ins.offset);
              b(OP.call); raw(uleb(idx));
              checkExc();
              finishStore(callMd.returns);
              S.h = resultSlot + pushes;
              break;
            }
            const plan = classifyCtor(ref.owner, ref.descriptor);
            if (plan.type === "noop") { S.h = resultSlot; break; }
            if (plan.type === "host") {
              loadI32(resultSlot);
              loadArgsIntoStack(resultSlot + 1, callMd.params);
              b(OP.call); raw(uleb(hostImportIndex(plan.importName)));
              checkExc();
              S.h = resultSlot;
              break;
            }
            if (plan.type === "stub") {
              emitStubCall(plan.message);
              S.h = resultSlot;
              break;
            }
            throw new Error(`Unsupported ctor ${ref.owner}${ref.descriptor}`);
          }
          if (nm === "invokespecial") {
            const impl = resolveMethodFrom(ctx, entry.owner, ref.name, ref.descriptor) ?? resolveMethodFrom(ctx, ref.owner, ref.name, ref.descriptor);
            if (!impl) throw new Error(`invokespecial unresolved ${ref.owner}.${ref.name}`);
            if (pushes) slotAddrS(resultSlot);
            loadI32(resultSlot);
            loadArgsIntoStack(resultSlot + 1, callMd.params);
            const idx = args.funcIndexOf.get(impl.key);
            if (idx === undefined) throw new Error("special func missing");
            markThrowPc(ins.offset);
            b(OP.call); raw(uleb(idx));
            checkExc();
            finishStore(callMd.returns);
            S.h = resultSlot + pushes;
            break;
          }
          // invokestatic
          {
            const local = resolveMethodFrom(ctx, ref.owner, ref.name, ref.descriptor);
            if (local && ctx.classes.has(local.owner)) {
              if (pushes) slotAddrS(resultSlot);
              loadArgsIntoStack(resultSlot, callMd.params);
              const idx = args.funcIndexOf.get(local.key);
              if (idx === undefined) throw new Error(`static func missing ${local.key}`);
              markThrowPc(ins.offset);
              b(OP.call); raw(uleb(idx));
              checkExc();
              finishStore(callMd.returns);
              S.h = resultSlot + pushes;
              break;
            }
            const plan = classifyExternalCall(ref.owner, ref.name, ref.descriptor, nm);
            if (plan.type === "host") {
              if (pushes) slotAddrS(resultSlot);
              loadArgsIntoStack(resultSlot, callMd.params);
              b(OP.call); raw(uleb(hostImportIndex(plan.importName)));
              checkExc();
              finishStore(callMd.returns);
            } else if (plan.type === "inline") {
              if (plan.id === "identity") { /* arg already in resultSlot */ }
              else {
                if (pushes) slotAddrS(resultSlot);
                emitInlineExpr(plan.id, resultSlot, callMd, true);
                finishStore(callMd.returns);
              }
            } else if (plan.type === "stub") {
              emitStubCall(plan.message);
            } else if (plan.type === "dispatch") {
              // e.g. SwingUtilities.invokeLater(rr): the single Runnable
              // argument sits at resultSlot, exactly where a receiver
              // would be for an instance call — dispatch run() on it
              // (synchronously; the EDT does not exist headlessly).
              markThrowPc(ins.offset);
              emitDispatchImpl(plan.declaring, plan.name, plan.descriptor, resultSlot, parseMethodDescriptor(plan.descriptor), "slot");
              checkExc();
            } else {
              throw new Error(`Unsupported static call ${ref.owner}.${ref.name}`);
            }
            S.h = resultSlot + pushes;
          }
          break;
        }
        case "invokedynamic": {
          markThrowPc(ins.offset);
          const idx = u2At(ops, 0);
          const e = cf.cp[idx];
          if (!e || e.tag !== 18) throw new Error("Bad invokedynamic");
          const boot = method.bootstrapMethods[e.bootstrapIndex];
          if (!boot) throw new Error("Missing bootstrap");
          const nat = (() => { const ee = cf.cp[e.natIndex]; return ee && ee.tag === 12 ? ee : null; })();
          if (!nat) throw new Error("Bad indy nat");
          const descStr = cpStringOf(cf, nat.descIndex);
          const callMd = parseMethodDescriptor(descStr);
          const template = concatRecipeOf(cf, boot);
          const parts = template.split("\u0001");
          const nargs = callMd.params.length;
          const argBase = h() - nargs;
          let started = false;
          const partStrPtr = (chunk: string) => args.stringPtrOf.get(chunk);
          const combineIntoAcc = () => {
            if (!started) { em.localGet(em.L_tmpI32); em.localSet(em.L_ptr); started = true; }
            else {
              em.localGet(em.L_ptr); em.localGet(em.L_tmpI32);
              b(OP.call); raw(uleb(hostImportIndex("strConcat")));
              em.localSet(em.L_ptr);
            }
          };
          const emitArgAsString = (ai: number) => {
            const p = callMd.params[ai];
            const slot = argBase + ai;
            if (p.kind === "ref") {
              if (p.raw === "Ljava/lang/String;" || p.raw === "Ljava/lang/CharSequence;") {
                loadI32(slot); em.localSet(em.L_tmpI32);
              } else {
                // general Object arg: dispatch toString() at runtime
                loadI32(slot); em.localSet(em.L_tmpI32);
                b(OP.block, 0x40);
                em.localGet(em.L_tmpI32); b(OP.i32_eqz); b(OP.br_if, 0);
                em.localGet(em.L_tmpI32); b(OP.i32_load, 2, 0); em.i32c(CLASS_IDS.STRING); b(OP.i32_eq); b(OP.br_if, 0);
                emitDispatchImpl("java/lang/Object", "toString", "()Ljava/lang/String;", slot, parseMethodDescriptor("()Ljava/lang/String;"), "ret");
                em.localGet(em.L_ret); em.localSet(em.L_tmpI32);
                b(OP.end);
              }
            } else {
              const hostName = p.kind === "long" ? "longToString" : p.kind === "float" ? "floatToString" : p.kind === "double" ? "doubleToString" : p.kind === "boolean" ? "boolToString" : p.kind === "char" ? "charToString" : "intToString";
              loadTyped(slot, p); b(OP.call); raw(uleb(hostImportIndex(hostName))); em.localSet(em.L_tmpI32);
            }
            combineIntoAcc();
          };
          for (let pi = 0; pi < parts.length; pi++) {
            const lit = parts[pi];
            if (lit) {
              const ptr = partStrPtr(lit);
              if (ptr === undefined) throw new Error("Uninterned concat chunk");
              em.i32c(ptr); em.localSet(em.L_tmpI32);
              combineIntoAcc();
            }
            if (pi < nargs) emitArgAsString(pi);
          }
          if (!started) { em.i32c(args.stringPtrOf.get("") ?? 1024); em.localSet(em.L_ptr); }
          checkExc();
          pushVal(argBase, () => { em.localGet(em.L_ptr); b(OP.i64_extend_i32_u); });
          S.h = argBase + 1;
          break;
        }
        case "ireturn": case "lreturn": case "freturn": case "dreturn": case "areturn": {
          const t = md.returns;
          loadTyped(h() - 1, t); em.localSet(em.L_ret);
          em.i32c(SP_CELL); em.localGet(em.L_fp); b(OP.i32_store, 2, 0);
          em.localGet(em.L_ret); b(OP.return_);
          break;
        }
        case "return": {
          em.i32c(SP_CELL); em.localGet(em.L_fp); b(OP.i32_store, 2, 0);
          b(OP.return_);
          break;
        }
        case "athrow": {
          loadI32(h() - 1); em.localSet(em.L_exc);
          em.localGet(em.L_exc); b(OP.if_, 0x40);
          em.i32c(EXC_CELL); em.localGet(em.L_exc); b(OP.i32_store, 2, 0);
          em.i32c(ins.offset); em.localSet(em.L_throwPc);
          b(OP.br, 1); // if=0, $pad=1
          b(OP.end);
          raiseBuiltin("java/lang/NullPointerException", 0); // $pad=0 at body level
          break;
        }
        case "monitorenter": case "monitorexit": {
          // Single-threaded execution: monitors never contend, so the
          // lock object is simply popped. (Reentrancy bookkeeping would
          // be unobservable without a second thread.)
          S.h -= 1;
          break;
        }
        case "jsr": case "jsr_w": case "ret":
          throw new Error(`Instruction ${nm} unexpectedly reached emitter (coverage should have blocked)`);
        default:
          throw new Error(`Unhandled instruction ${nm} in ${entry.key}`);
      }
    }
    // fallthrough if block didn't end with a jump/return (non-terminator end)
    const last = block.instrs[block.instrs.length - 1];
    const isTerminator = last && ["goto", "goto_w", "ifeq", "ifne", "iflt", "ifge", "ifgt", "ifle", "if_icmpeq", "if_icmpne", "if_icmplt", "if_icmpge", "if_icmpgt", "if_icmple", "if_acmpeq", "if_acmpne", "ifnull", "ifnonnull", "tableswitch", "lookupswitch", "ireturn", "lreturn", "freturn", "dreturn", "areturn", "return", "athrow"].includes(last.name);
    if (!isTerminator) fallthrough();
    b(OP.end); // $pad
    emitPadCode(bi);
  }

  b(OP.end); // loop
  b(OP.end); // exit block
  b(OP.unreachable);
  b(OP.end); // func

  // locals declaration
  const retWasm = md.returns.kind === "void" ? "i32" : wasmTypeOf(md.returns);
  const localDecls: number[][] = [
    [1, VT.i32], // fp
    [1, VT.i32], // pc
    [1, VT.i64], // tmp
    [1, VT.i64], // tmp2
    [1, VT.i64], // tmp3
    [1, VT.i64], // tmp4
    [1, VT.i32], // ptr
    [1, VT.i32], // ptr2
    [1, VT.i32], // cls
    [1, VT[retWasm]], // ret
    [1, VT.i32], // tmpI32
    [1, VT.i32], // throwPc
    [1, VT.i32], // exc
  ];
  const header = [...uleb(localDecls.length), ...localDecls.flatMap((d) => [...uleb(d[0]), d[1]])];
  return [...header, ...em.code.slice(0)];
}

function cpStringOf(cf: ClassFile, idx: number): string {
  const e = cf.cp[idx];
  if (!e || e.tag !== 1) throw new Error("not utf8");
  return e.value;
}
