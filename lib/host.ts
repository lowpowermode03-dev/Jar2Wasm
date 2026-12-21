// Host function implementations for the generated WASM modules.
// These are the "env.*" imports the translator emits. The same logic is
// shipped to users as runtime/runtime.js (see runtimeTemplate.ts); a test
// verifies both paths produce identical output.

export interface HostHooks {
  write: (text: string, isErr: boolean) => void;
}

export interface HostOptions {
  classNames?: string[]; // index -> internal class name (for Object.toString)
  serialMeta?: Record<string, { super: string | null; size: number; fields: { name: string; tc: string; off: number; transient: boolean }[] }>;
}

const CID = {
  OBJECT: 1, STRING: 2, STRING_BUILDER: 3, INTEGER: 4, LONG: 5, FLOAT: 6, DOUBLE: 7,
  BOOLEAN: 11, CHARACTER: 12, BYTE: 13, SHORT: 14, THROWABLE: 15, ARRAY: -1,
  ARRAYLIST: 25, LINKEDLIST: 26, HASHMAP: 27, LINKEDHASHMAP: 28, HASHSET: 29, LINKEDHASHSET: 30,
  RANDOM: 31, STRING_TOKENIZER: 32, OPTIONAL: 33, ARRAYLIST_ITR: 34, ARRAYLIST_LISTITR: 35,
  POINT: 62, DIMENSION: 63, BUFFERED_IMAGE: 78, CANVAS: 79, GRAPHICS: 80,
  POINTER_INFO: 82, ROBOT: 83, JOPTION_PANE: 84, BORDER_LAYOUT: 86,
  JFILE_CHOOSER: 87, FN_FILTER: 88, COLOR: 90, OBJECT_OUTPUT_STREAM: 92,
  OBJECT_INPUT_STREAM: 93, INSETS: 94, RECTANGLE: 95, AFFINE_TRANSFORM: 96,
  SIMPLE_ENTRY: 36, HASHMAP_KEYITER: 37, HASHMAP_VALITER: 38, HASHMAP_ENTRYITER: 39,
  HASHMAP_KEYSET: 40, HASHMAP_VALUES: 41, HASHMAP_ENTRYSET: 42, LINKEDLIST_ITR: 43,
  ARRAYS_ARRAYLIST: 44, BAOS: 45, BAIS: 46, STRING_WRITER: 47, STRING_READER: 48,
  BUFFERED_READER: 49, PRINT_WRITER: 50, BIGINTEGER: 51,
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
  const serialMeta = options.serialMeta ?? {};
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
      case CID.ARRAYLIST: case CID.LINKEDLIST: case CID.ARRAYS_ARRAYLIST:
      case CID.HASHSET: case CID.LINKEDHASHSET: case CID.HASHMAP_KEYSET: case CID.HASHMAP_VALUES:
      case CID.HASHMAP_ENTRYSET: case CID.HASHMAP: case CID.LINKEDHASHMAP:
      case CID.OPTIONAL: case CID.BIGINTEGER: case CID.SIMPLE_ENTRY:
        return allocStringFromJs(renderObj(ptr, 0, new Set<number>()));
      default: {
        const th = throwableLabel(ptr);
        if (th !== null) return allocStringFromJs(th);
        const name = classNames[cid];
        const label = name ? name.replace(/\//g, ".") : "java.lang.Object";
        return allocStringFromJs(`${label}@${(ptr >>> 0).toString(16)}`);
      }
    }
  }

  // --- TeaVM-level classlib: host-backed object state ----------------------
  // Collection/IO objects carry only a WASM header (classId); their logical
  // contents live in this side table keyed by pointer. The WASM heap is
  // bump-allocated and never reused, so pointers stay valid for the whole run.
  // Keep in sync with lib/runtimeTemplate.ts and lib/translator.ts.
  const EXC_CELL_ADDR = 32;
  const HK = new Map<number, any>();
  const idByName = new Map<string, number>();
  classNames.forEach((n, i) => { if (n) idByName.set(n, i); });

  function st(ptr: number, init: () => any): any {
    let v = HK.get(ptr);
    if (v === undefined) { v = init(); HK.set(ptr, v); }
    return v;
  }
  // ---- in-memory VFS backing java.io.File* -------------------------------
  // Files live in a per-host (per-run) map: writes are immediately visible
  // to reads in the same execution, directories are tracked explicitly.
  // Nothing touches the real disk or browser storage; paths are normalized
  // against "/" (a documented simplification of getPath()).
  const vfsFiles = new Map<string, Uint8Array>();
  const vfsDirs = new Set<string>(["/"]);
  const vfsTimes = new Map<string, number>();
  function vfsNorm(p: string): string {
    const parts: string[] = [];
    for (const seg of p.replace(/\\/g, "/").split("/")) {
      if (seg === "" || seg === ".") continue;
      if (seg === "..") { parts.pop(); continue; }
      parts.push(seg);
    }
    return parts.join("/");
  }
  function vfsAbs(p: string): string {
    const n = vfsNorm(p);
    return n === "" ? "/" : "/" + n;
  }
  // Display path: java.io.File preserves the form it was constructed with
  // (relative stays relative in getPath()/getParent()/toString()), while the
  // VFS key is always absolute. Both are stored on the record.
  function vfsDisp(p: string): string {
    if (p === "") return "";
    const q = p.replace(/\\/g, "/");
    const absolute = q.startsWith("/");
    const out: string[] = [];
    for (const seg of q.split("/")) {
      if (seg === "" || seg === ".") continue;
      if (seg === "..") {
        if (out.length > 0 && out[out.length - 1] !== "..") out.pop();
        else if (!absolute) out.push("..");
        continue;
      }
      out.push(seg);
    }
    const joined = out.join("/");
    if (absolute) return joined === "" ? "/" : "/" + joined;
    return joined === "" ? "." : joined;
  }
  function dispParent(disp: string): string | null {
    if (disp === "/" || disp === "") return null;
    const i = disp.lastIndexOf("/");
    if (i < 0) return null;
    return i === 0 ? "/" : disp.slice(0, i);
  }
  function dispBase(disp: string): string {
    if (disp === "/" || disp === "") return "";
    return disp.slice(disp.lastIndexOf("/") + 1);
  }
  function fileDisp(recv: number): string {
    const r = fileRecOf(recv) as { path: string; disp?: string };
    return r.disp ?? r.path;
  }
  function vfsParent(abs: string): string | null {
    if (abs === "/") return null;
    const i = abs.lastIndexOf("/");
    return i <= 0 ? "/" : abs.slice(0, i);
  }
  function vfsBaseName(abs: string): string {
    return abs === "/" ? "" : abs.slice(abs.lastIndexOf("/") + 1);
  }
  function vfsTouch(abs: string): void { vfsTimes.set(abs, Date.now()); }
  function vfsReadAll(abs: string): Uint8Array { return vfsFiles.get(abs) ?? new Uint8Array(0); }
  function vfsWriteAt(abs: string, pos: number, bytes: Uint8Array): void {
    let cur = vfsFiles.get(abs) ?? new Uint8Array(0);
    const end = pos + bytes.length;
    if (cur.length < end) { const nxt = new Uint8Array(end); nxt.set(cur); cur = nxt; }
    cur.set(bytes, pos);
    vfsFiles.set(abs, cur);
    vfsTouch(abs);
  }
  function rafOpen(recv: number, abs: string, mode: string): void {
    const s = HK.get(recv) as { writable: boolean; closed: boolean };
    if (mode === "r") {
      s.writable = false;
      if (!vfsFiles.has(abs)) { raiseExc("java/io/FileNotFoundException"); s.closed = true; }
      return;
    }
    if (mode === "rw" || mode === "rws" || mode === "rwds") {
      s.writable = true;
      const parent = vfsParent(abs);
      if (vfsDirs.has(abs) || (parent !== null && !vfsDirs.has(parent))) {
        raiseExc("java/io/FileNotFoundException"); s.closed = true; return;
      }
      if (!vfsFiles.has(abs)) vfsFiles.set(abs, new Uint8Array(0));
      vfsTouch(abs);
      return;
    }
    raiseExc("java/lang/IllegalArgumentException");
    s.closed = true;
  }
  function vfsEnsureDir(abs: string): void {
    let cur = "";
    for (const seg of abs.split("/").filter(Boolean)) { cur += "/" + seg; vfsDirs.add(cur); }
  }
  function fileRecOf(recv: number): { kind: string; path: string } {
    return st(recv, () => ({ kind: "file", path: "/" }));
  }
  function fileAlloc(pathAbs: string, disp?: string): number {
    const p = allocObj(idByName.get("java/io/File") ?? 57, 16);
    HK.set(p, { kind: "file", path: pathAbs, disp: disp ?? pathAbs });
    return p;
  }
  function streamBytesOf(recv: number): Uint8Array {
    const s = HK.get(recv);
    if (!s) return new Uint8Array(0);
    if (s.kind === "bais") return s.bytes as Uint8Array;
    if (s.kind === "fis") return vfsReadAll(s.path as string);
    if (s.kind === "sockin") { sockEnsureData(recv); return sockRecOf(s.sock as number).inbox; }
    return new Uint8Array(0);
  }
  function streamReadBytes(recv: number, arr: number, off: number, len: number): number {
    const s = st(recv, () => ({ kind: "fis", path: "/", pos: 0, closed: false }));
    if (s.closed) { raiseExc("java/io/IOException"); return -1; }
    const data = streamBytesOf(recv);
    if ((len | 0) === 0) return 0;
    if (s.pos >= data.length) return -1;
    const n = Math.min(len | 0, data.length - s.pos);
    for (let i = 0; i < n; i++) dv().setInt8(arr + 12 + (off | 0) + i, data[s.pos + i]);
    s.pos += n;
    return n;
  }
  function streamWriteBytes(recv: number, bytes: Uint8Array, off: number, len: number): void {
    const s = st(recv, () => ({ kind: "fos", path: "/", pos: 0, closed: false }));
    if (s.closed) { raiseExc("java/io/IOException"); return; }
    const chunk = bytes.subarray(off | 0, (off | 0) + (len | 0));
    if (s.kind === "baos") { for (const b of chunk) (s.bytes as number[]).push(b); return; }
    if (s.kind === "sockout") {
      const srec = sockRecOf(s.sock as number);
      if (!srec.session) { raiseExcMsg("java/net/SocketException", "socket is not connected"); return; }
      for (const b of chunk) srec.outbox.push(b);
      sockFlush(s.sock as number);
      return;
    }
    if (s.kind === "httpout") {
      const c = connRecOf(s.conn as number);
      for (const b of chunk) c.bodyOut.push(b);
      return;
    }
    if (s.kind !== "fos") return;
    vfsWriteAt(s.path as string, s.pos as number, chunk);
    s.pos = (s.pos as number) + chunk.length;
  }
  function fosOpen(abs: string, append: boolean): boolean {
    const parent = vfsParent(abs);
    if (vfsDirs.has(abs) || (parent !== null && !vfsDirs.has(parent))) {
      raiseExc("java/io/FileNotFoundException");
      return false;
    }
    if (!append || !vfsFiles.has(abs)) vfsFiles.set(abs, append ? vfsReadAll(abs) : new Uint8Array(0));
    vfsTouch(abs);
    return true;
  }
  function fisOpen(abs: string): boolean {
    if (!vfsFiles.has(abs)) { raiseExc("java/io/FileNotFoundException"); return false; }
    return true;
  }
  // ---- java.net.URL value semantics --------------------------------------
  interface UrlRec { kind: string; protocol: string; authority: string; userInfo: string | null; host: string; port: number; hasAuthority: boolean; path: string; query: string | null; ref: string | null }
  function urlResolveDots(path: string): string {
    const leading = path.startsWith("/");
    const out: string[] = [];
    for (const seg of path.split("/")) {
      if (seg === "" || seg === ".") continue;
      if (seg === "..") { out.pop(); continue; }
      out.push(seg);
    }
    return (leading ? "/" : "") + out.join("/") + (path.endsWith("/") && out.length > 0 ? "/" : "");
  }
  function urlParse(specIn: string, base: UrlRec | null): UrlRec {
    let spec = specIn;
    let ref: string | null = null;
    const hash = spec.indexOf("#");
    if (hash >= 0) { ref = spec.slice(hash + 1) || null; spec = spec.slice(0, hash); }
    const sm = /^([a-zA-Z][a-zA-Z0-9+.-]*):([\s\S]*)$/.exec(spec);
    const looksScheme = !!sm && (!base || sm[1].toLowerCase() !== base.protocol.toLowerCase() || sm[2].startsWith("//"));
    let protocol = "", authority = "", userInfo: string | null = null, host = "", port = -1, hasAuthority = false;
    let rest = spec;
    if (looksScheme && sm) {
      protocol = sm[1].toLowerCase();
      rest = sm[2];
    } else if (base) {
      protocol = base.protocol; authority = base.authority; userInfo = base.userInfo;
      host = base.host; port = base.port; hasAuthority = base.hasAuthority;
    }
    if (rest.startsWith("//")) {
      hasAuthority = true;
      const after = rest.slice(2);
      let end = after.length;
      for (const ch of ["/", "?", "#"]) { const ix = after.indexOf(ch); if (ix >= 0 && ix < end) end = ix; }
      authority = after.slice(0, end);
      rest = after.slice(end);
      const at = authority.lastIndexOf("@");
      let hostPort = authority;
      if (at >= 0) { userInfo = authority.slice(0, at); hostPort = authority.slice(at + 1); }
      const colon = hostPort.lastIndexOf(":");
      if (colon >= 0 && /^\d+$/.test(hostPort.slice(colon + 1))) {
        host = hostPort.slice(0, colon); port = Number(hostPort.slice(colon + 1));
      } else { host = hostPort; port = -1; }
    }
    let query: string | null = null;
    const q = rest.indexOf("?");
    let pathPart = rest;
    if (q >= 0) { query = rest.slice(q + 1); pathPart = rest.slice(0, q); }
    let path = pathPart;
    if (!looksScheme && base && !rest.startsWith("//")) {
      if (pathPart === "") {
        path = base.path;
        if (query === null) query = base.query;
      } else if (!pathPart.startsWith("/")) {
        const bp = base.path || "";
        const cut = bp.lastIndexOf("/");
        path = (cut >= 0 ? bp.slice(0, cut + 1) : "") + pathPart;
      }
      path = urlResolveDots(path);
    }
    return { kind: "url", protocol, authority, userInfo, host, port, hasAuthority, path, query, ref };
  }
  function urlDefaultPort(protocol: string): number {
    switch (protocol) {
      case "http": return 80;
      case "https": return 443;
      case "ftp": return 21;
      case "gopher": return 70;
      default: return -1;
    }
  }
  function urlExternal(r: UrlRec): string {
    let s = r.protocol + ":";
    if (r.hasAuthority) s += "//" + r.authority;
    s += r.path;
    if (r.query !== null) s += "?" + r.query;
    if (r.ref !== null) s += "#" + r.ref;
    return s;
  }
  function urlKey(r: UrlRec): string {
    const port = r.port >= 0 ? r.port : urlDefaultPort(r.protocol);
    const auth = r.hasAuthority
      ? "//" + (r.userInfo !== null ? r.userInfo + "@" : "") + r.host.toLowerCase() + ":" + port
      : "";
    return r.protocol.toLowerCase() + ":" + auth + r.path + (r.query !== null ? "?" + r.query : "");
  }
  function urlRecOf(recv: number): UrlRec {
    return st(recv, () => ({ kind: "url", protocol: "", authority: "", userInfo: null, host: "", port: -1, hasAuthority: false, path: "", query: null, ref: null })) as UrlRec;
  }
  function javaStringHash(s: string): number {
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (31 * h + s.charCodeAt(i)) | 0;
    return h;
  }

  // ---- networking bridge: synchronous HTTP + socket gateway ----------------
  // Browsers give Java no blocking network primitives: fetch/WebSocket are
  // async and their callbacks cannot fire while the single-threaded WASM
  // run() executes. Synchronous XMLHttpRequest is the one blocking transport
  // left (deprecated but functional on the main thread), so HTTP goes over
  // it directly, and raw sockets go over a tiny long-poll gateway the user
  // runs next to their TCP server (gateway/socket-gateway.mjs). CORS rules
  // of the hosting page apply to HTTP exactly as they would to fetch().
  function raiseExcMsg(name: string, msg: string): void {
    const cid = idByName.get(name) ?? 15;
    const p = allocObj(cid, 16);
    writeI32(p + 4, allocStringFromJs(msg));
    writeI32(EXC_CELL_ADDR, p);
  }
  function syncXhr(method: string, url: string, headers: Array<[string, string]>, body: Uint8Array | null, timeoutMs: number): { status: number; statusText: string; headersText: string; body: Uint8Array } | null {
    const XHR = (globalThis as any).XMLHttpRequest;
    if (typeof XHR !== "function") return null;
    try {
      const xhr = new XHR();
      xhr.open(method, url, false);
      xhr.responseType = "arraybuffer";
      for (const [k, v] of headers) { try { xhr.setRequestHeader(k, v); } catch { /* forbidden header name */ } }
      if (timeoutMs > 0) { try { xhr.timeout = timeoutMs; } catch { /* noop */ } }
      xhr.send(body ?? null);
      const resp = xhr.response;
      let bytes: Uint8Array;
      try { bytes = new Uint8Array(resp as ArrayBuffer); } catch { bytes = new Uint8Array(0); }
      let headersText = "";
      try { headersText = xhr.getAllResponseHeaders() ?? ""; } catch { headersText = ""; }
      return { status: xhr.status | 0, statusText: String(xhr.statusText ?? ""), headersText, body: bytes };
    } catch {
      return null;
    }
  }
  function parseHeaderBlock(text: string): Map<string, string> {
    const map = new Map<string, string>();
    for (const line of text.split(/\r?\n/)) {
      const i = line.indexOf(":");
      if (i <= 0) continue;
      const k = line.slice(0, i).trim().toLowerCase();
      const v = line.slice(i + 1).trim();
      const prev = map.get(k);
      map.set(k, prev === undefined ? v : prev + ", " + v);
    }
    return map;
  }
  function b64encode(bytes: Uint8Array): string {
    let s = "";
    const CH = 0x8000;
    for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode(...bytes.subarray(i, i + CH));
    return btoa(s);
  }
  function b64decode(text: string): Uint8Array {
    const bin = atob(text);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function gatewayToken(): string {
    try {
      const t = (globalThis as any).__JAR2WASM_SOCKET_GATEWAY_TOKEN__;
      return typeof t === "string" ? t : "";
    } catch { return ""; }
  }
  function syncJson(method: string, url: string, obj: unknown, timeoutMs: number): { status: number; json: any } | null {
    const hasBody = obj !== undefined;
    const body = hasBody ? new TextEncoder().encode(JSON.stringify(obj)) : null;
    const hdrs: Array<[string, string]> = hasBody ? [["Content-Type", "application/json"], ["Accept", "application/json"]] : [["Accept", "application/json"]];
    const tok = gatewayToken();
    if (tok) hdrs.push(["X-Jar2Wasm-Gateway-Token", tok]);
    const res = syncXhr(method, url, hdrs, body, timeoutMs);
    if (!res) return null;
    let json: any = null;
    try { json = JSON.parse(new TextDecoder().decode(res.body)); } catch { json = null; }
    return { status: res.status, json };
  }
  function gatewayBase(): string {
    try {
      const g = (globalThis as any).__JAR2WASM_SOCKET_GATEWAY__;
      return typeof g === "string" ? g.replace(/\/+$/, "") : "";
    } catch { return ""; }
  }
  function allocBais(bytes: Uint8Array): number {
    const p = allocObj(idByName.get("java/io/ByteArrayInputStream") ?? 18, 16);
    HK.set(p, { kind: "bais", bytes, pos: 0, closed: false });
    return p;
  }
  function allocUrlFromExt(ext: string): number {
    const p = allocObj(idByName.get("java/net/URL") ?? 61, 16);
    HK.set(p, urlParse(ext, null));
    return p;
  }
  // --- URLConnection / HttpURLConnection state ---
  interface ConnRec {
    kind: string; urlExt: string; method: string; headers: Array<[string, string]>;
    doOutput: boolean; doInput: boolean; useCaches: boolean; bodyOut: number[];
    connected: boolean; status: number; statusText: string;
    respHeaders: Map<string, string>; respBody: Uint8Array; errorBody: Uint8Array | null;
    connectTimeout: number; readTimeout: number;
  }
  function freshConnRec(urlExt: string): ConnRec {
    return { kind: "urlconn", urlExt, method: "GET", headers: [], doOutput: false, doInput: true, useCaches: true, bodyOut: [], connected: false, status: 0, statusText: "", respHeaders: new Map(), respBody: new Uint8Array(0), errorBody: null, connectTimeout: 0, readTimeout: 0 };
  }
  function connRecOf(recv: number): ConnRec {
    return st(recv, () => freshConnRec("")) as ConnRec;
  }
  function connConnectImpl(recv: number): void {
    const s = connRecOf(recv);
    if (s.connected) return;
    const headers: Array<[string, string]> = [...s.headers];
    let body: Uint8Array | null = null;
    if (s.doOutput) {
      body = Uint8Array.from(s.bodyOut);
      if (!headers.some((h) => h[0].toLowerCase() === "content-type")) headers.push(["Content-Type", "application/octet-stream"]);
    }
    const res = syncXhr(s.method, s.urlExt, headers, body, Math.max(s.connectTimeout, s.readTimeout));
    if (!res || res.status === 0) { raiseExcMsg("java/net/ConnectException", `failed to connect to ${s.urlExt}`); return; }
    s.status = res.status;
    s.statusText = res.statusText;
    s.respHeaders = parseHeaderBlock(res.headersText);
    if (res.status >= 400) { s.errorBody = res.body; s.respBody = new Uint8Array(0); }
    else s.respBody = res.body;
    s.connected = true;
  }
  // --- Socket state + gateway client ---
  interface SockRec {
    kind: string; host: string; port: number; session: string | null;
    inbox: Uint8Array; outbox: number[]; closed: boolean; connected: boolean;
    shutdownIn: boolean; shutdownOut: boolean; soTimeout: number;
  }
  function freshSockRec(): SockRec {
    return { kind: "socket", host: "", port: 0, session: null, inbox: new Uint8Array(0), outbox: [], closed: false, connected: false, shutdownIn: false, shutdownOut: false, soTimeout: 0 };
  }
  function sockRecOf(recv: number): SockRec {
    return st(recv, () => freshSockRec()) as SockRec;
  }
  function sockConnectImpl(recv: number, host: string, port: number): void {
    const s = sockRecOf(recv);
    s.host = host; s.port = port | 0;
    const gw = gatewayBase();
    if (gw === "") {
      raiseExcMsg("java/net/SocketException", "no socket gateway configured: raw TCP cannot run in a browser tab; the Jar2Wasm app supplies a free hosted gateway by default (Config -> Networking) — or run gateway/socket-gateway.mjs locally and set __JAR2WASM_SOCKET_GATEWAY__");
      return;
    }
    const res = syncJson("POST", gw + "/connect", { host, port: s.port }, 15000);
    if (res && res.status === 401) {
      raiseExcMsg("java/net/SocketException", "socket gateway rejected the configured token (HTTP 401); check Config -> Networking -> Socket gateway token");
      return;
    }
    if (!res || res.status !== 200 || !res.json || typeof res.json.session !== "string") {
      raiseExcMsg("java/net/ConnectException", `gateway could not connect to ${host}:${s.port}`);
      return;
    }
    s.session = res.json.session;
    s.connected = true;
  }
  function sockFlush(recv: number): void {
    const s = sockRecOf(recv);
    if (!s.session || s.outbox.length === 0) return;
    const data = b64encode(Uint8Array.from(s.outbox));
    s.outbox = [];
    const res = syncJson("POST", gatewayBase() + "/send", { session: s.session, data }, 15000);
    if (!res || res.status !== 200) raiseExcMsg("java/net/SocketException", "socket gateway send failed");
  }
  function sockPollRound(s: SockRec, waitMs: number): boolean {
    if (!s.session) return false;
    const gw = gatewayBase();
    const res = syncJson("GET", `${gw}/recv?session=${encodeURIComponent(s.session)}&timeout=${waitMs}`, undefined, 0);
    if (!res || res.status !== 200 || !res.json) { s.closed = true; return false; }
    if (typeof res.json.data === "string" && res.json.data.length > 0) {
      const chunk = b64decode(res.json.data);
      const merged = new Uint8Array(s.inbox.length + chunk.length);
      merged.set(s.inbox); merged.set(chunk, s.inbox.length);
      s.inbox = merged;
    }
    if (res.json.closed) s.closed = true;
    return true;
  }
  function sockEnsureData(streamRecv: number): void {
    const stRec = HK.get(streamRecv);
    if (!stRec || stRec.kind !== "sockin") return;
    const s = sockRecOf(stRec.sock as number);
    const start = Date.now();
    while ((stRec.pos as number) >= s.inbox.length) {
      if (s.closed || s.session === null || s.shutdownIn) break;
      const timeout = s.soTimeout | 0;
      let waitMs = 25000;
      if (timeout > 0) {
        const remaining = timeout - (Date.now() - start);
        if (remaining <= 0) { raiseExcMsg("java/net/SocketTimeoutException", "read timed out"); break; }
        waitMs = Math.min(waitMs, remaining);
      }
      if (!sockPollRound(s, waitMs)) break;
    }
  }
  function isIpv4Literal(h: string): boolean {
    const parts = h.split(".");
    if (parts.length !== 4) return false;
    return parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255);
  }
  function resolveHostAddr(host: string): string {
    if (isIpv4Literal(host)) return host;
    if (host.toLowerCase() === "localhost") return "127.0.0.1";
    return host; // no DNS in the browser runtime; hostname passes through
  }
  function inetAlloc(host: string, addr: string): number {
    const p = allocObj(idByName.get("java/net/InetAddress") ?? 72, 16);
    HK.set(p, { kind: "inet", host, addr });
    return p;
  }
  function inetRecOf(recv: number): { kind: string; host: string; addr: string } {
    return st(recv, () => ({ kind: "inet", host: "", addr: "" }));
  }
  function isaAlloc(host: string, addr: string, port: number): number {
    const p = allocObj(idByName.get("java/net/InetSocketAddress") ?? 73, 16);
    HK.set(p, { kind: "isa", host, addr, port });
    return p;
  }
  function isaRecOf(recv: number): { kind: string; host: string; addr: string; port: number } {
    return st(recv, () => ({ kind: "isa", host: "", addr: "", port: 0 }));
  }

  // ---- headless AWT/Swing subset -------------------------------------------
  // Geometry value classes (Point/Dimension/Rectangle/Insets/Color/
  // BorderLayout/PointerInfo/AffineTransform) keep fields in guest memory at
  // the translator's PSEUDO_FIELDS offsets, so guest field access and host
  // arithmetic agree. Pixel buffers, graphics state, component trees and
  // dialog/chooser state live in host side records keyed by pointer.
  function cidOf(name: any, fb: any): any { const v = idByName.get(name); return v === undefined ? fb : v; }
  function allocPoint(x: any, y: any): any {
    const p = allocObj(cidOf("java/awt/Point", 62), 16);
    writeI32(p + 8, x | 0); writeI32(p + 12, y | 0);
    return p;
  }
  function allocDimension(w: any, h: any): any {
    const p = allocObj(cidOf("java/awt/Dimension", 63), 16);
    writeI32(p + 8, w | 0); writeI32(p + 12, h | 0);
    return p;
  }
  function allocRectangle(x: any, y: any, w: any, h: any): any {
    const p = allocObj(cidOf("java/awt/Rectangle", 95), 24);
    writeI32(p + 8, x | 0); writeI32(p + 12, y | 0); writeI32(p + 16, w | 0); writeI32(p + 20, h | 0);
    return p;
  }
  function rectFields(p: any): any { return [readI32(p + 8), readI32(p + 12), readI32(p + 16), readI32(p + 20)]; }
  function allocInsets(t: any, l: any, b: any, r: any): any {
    const p = allocObj(cidOf("java/awt/Insets", 94), 24);
    writeI32(p + 8, t | 0); writeI32(p + 12, l | 0); writeI32(p + 16, b | 0); writeI32(p + 20, r | 0);
    return p;
  }
  function allocColor(argb: any): any {
    const p = allocObj(cidOf("java/awt/Color", 90), 16);
    writeI32(p + 8, argb | 0);
    return p;
  }
  function colorValue(p: any): any { return p === 0 ? 0xff000000 : readI32(p + 8) | 0; }
  function allocShell(name: any, fb: any): any { return allocObj(cidOf(name, fb), 16); }
  function allocIntArray(vals: any): any {
    const p = alloc(12 + vals.length * 4);
    writeI32(p, CID.ARRAY); writeI32(p + 4, vals.length); writeI32(p + 8, 10);
    for (let i = 0; i < vals.length; i++) writeI32(p + 12 + i * 4, vals[i] | 0);
    return p;
  }
  function allocFloatArray(vals: any): any {
    const p = alloc(12 + vals.length * 4);
    writeI32(p, CID.ARRAY); writeI32(p + 4, vals.length); writeI32(p + 8, 6);
    const d = dv();
    for (let i = 0; i < vals.length; i++) d.setFloat32(p + 12 + i * 4, vals[i], true);
    return p;
  }
  function readIntArray(p: any): any {
    const out: any[] = [];
    if (p === 0) return out;
    const len = readI32(p + 4);
    for (let i = 0; i < len; i++) out.push(readI32(p + 12 + i * 4));
    return out;
  }
  function readStringArray(p: any): any {
    const out: any[] = [];
    if (p === 0) return out;
    const len = readI32(p + 4);
    for (let i = 0; i < len; i++) { const e = readI32(p + 12 + i * 4); out.push(e === 0 ? null : readString(e)); }
    return out;
  }
  function colorComp255(v: any, label: any): any {
    const x = v | 0;
    if (x < 0 || x > 255) { raiseExcMsg("java/lang/IllegalArgumentException", "Color parameter outside of the range: " + label); return 0; }
    return x;
  }
  function cf255(v: any): any { return Math.min(255, Math.max(0, Math.floor(v * 255 + 0.5))); }
  function hsbToRgb(h: any, s: any, b: any): any {
    let hh = h - Math.floor(h);
    const i = Math.floor(hh * 6) % 6;
    const f = hh * 6 - Math.floor(hh * 6);
    const p = b * (1 - s), q = b * (1 - s * f), t = b * (1 - s * (1 - f));
    let r = 0, g = 0, bl = 0;
    if (i === 0) { r = b; g = t; bl = p; }
    else if (i === 1) { r = q; g = b; bl = p; }
    else if (i === 2) { r = p; g = b; bl = t; }
    else if (i === 3) { r = p; g = q; bl = b; }
    else if (i === 4) { r = t; g = p; bl = b; }
    else { r = b; g = p; bl = q; }
    return (0xff000000 | (cf255(r) << 16) | (cf255(g) << 8) | cf255(bl)) | 0;
  }
  function rgbToHsb(r: any, g: any, b: any): any {
    const min = Math.min(r, g, b), max = Math.max(r, g, b);
    const delta = max - min;
    let h = 0;
    if (delta !== 0) {
      if (max === r) h = ((g - b) / delta) % 6;
      else if (max === g) h = (b - r) / delta + 2;
      else h = (r - g) / delta + 4;
      h *= 60; if (h < 0) h += 360;
    }
    const s = max === 0 ? 0 : delta / max;
    return [h / 360, s, max / 255];
  }
  const NAMED_COLORS: any = {
    black: 0xff000000, blue: 0xff0000ff, cyan: 0xff00ffff, darkgray: 0xff404040,
    gray: 0xff808080, grey: 0xff808080, green: 0xff00ff00, lightgray: 0xffc0c0c0,
    magenta: 0xffff00ff, orange: 0xffffc800, pink: 0xffffafaf, red: 0xffff0000,
    white: 0xffffffff, yellow: 0xffffff00,
  };
  function colorFromName(name: any): any {
    if (name === null || name === undefined) return null;
    const key = String(name).toLowerCase();
    return Object.prototype.hasOwnProperty.call(NAMED_COLORS, key) ? NAMED_COLORS[key] | 0 : null;
  }
  // ---- java.awt.image.BufferedImage ---------------------------------------
  function biStateOf(recv: any): any { return st(recv, () => ({ kind: "bufimg", w: 0, h: 0, type: 0, px: new Int32Array(0) })); }
  function biSetup(recv: any, w: any, h: any, type: any): any {
    const ww = w | 0, hh = h | 0;
    if (ww <= 0 || hh <= 0) { raiseExcMsg("java/lang/IllegalArgumentException", "width and height must be > 0"); return; }
    let t = type | 0; if (t < 0 || t > 13) t = 0;
    HK.set(recv, { kind: "bufimg", w: ww, h: hh, type: t, px: new Int32Array(ww * hh) });
  }
  function biIndex(s: any, x: any, y: any): any {
    if (x < 0 || y < 0 || x >= s.w || y >= s.h) { raiseExc("java/lang/ArrayIndexOutOfBoundsException"); return -1; }
    return y * s.w + x;
  }
  function biNewImage(w: any, h: any, type: any): any {
    const p = allocObj(cidOf("java/awt/image/BufferedImage", 78), 16);
    biSetup(p, w, h, type);
    return p;
  }
  // ---- java.awt.Graphics ---------------------------------------------------
  function gfxStateOf(recv: any): any {
    return st(recv, () => ({ kind: "gfx", img: 0, argb: 0xff000000, colorPtr: 0, xor: 0, font: 0, clip: null, tx: 0, ty: 0, stroke: 0, xform: 0, hints: new Map() }));
  }
  function gfxNew(img: any): any {
    const p = allocObj(cidOf("java/awt/Graphics", 80), 16);
    const s = gfxStateOf(p);
    s.img = img || 0;
    const bs = img ? HK.get(img) : null;
    if (bs && bs.kind === "bufimg") s.clip = { x: 0, y: 0, w: bs.w, h: bs.h };
    return p;
  }
  function gfxPlot(s: any, x: any, y: any, argb: any): any {
    if (!s.img) return;
    const bs = HK.get(s.img);
    if (!bs || bs.kind !== "bufimg") return;
    const xx = (x | 0) + s.tx, yy = (y | 0) + s.ty;
    if (xx < 0 || yy < 0 || xx >= bs.w || yy >= bs.h) return;
    if (s.clip && (xx < s.clip.x || yy < s.clip.y || xx >= s.clip.x + s.clip.w || yy >= s.clip.y + s.clip.h)) return;
    const i = yy * bs.w + xx;
    bs.px[i] = (s.xor ? (bs.px[i] ^ s.xor) : argb) | 0;
  }
  function gfxLineImpl(s: any, x0: any, y0: any, x1: any, y1: any, argb: any): any {
    let ax = x0 | 0, ay = y0 | 0; const bx = x1 | 0, by = y1 | 0;
    const dx = Math.abs(bx - ax), dy = -Math.abs(by - ay);
    const sx = ax < bx ? 1 : -1, sy = ay < by ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      gfxPlot(s, ax, ay, argb);
      if (ax === bx && ay === by) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; ax += sx; }
      if (e2 <= dx) { err += dx; ay += sy; }
    }
  }
  function gfxFillRectImpl(s: any, x: any, y: any, w: any, h: any, argb: any): any {
    for (let yy = y | 0; yy < (y | 0) + (h | 0); yy++) for (let xx = x | 0; xx < (x | 0) + (w | 0); xx++) gfxPlot(s, xx, yy, argb);
  }
  function gfxRectImpl(s: any, x: any, y: any, w: any, h: any, argb: any): any {
    if ((w | 0) < 0 || (h | 0) < 0) return;
    const x0 = x | 0, y0 = y | 0, x1 = x0 + (w | 0), y1 = y0 + (h | 0);
    for (let xx = x0; xx <= x1; xx++) { gfxPlot(s, xx, y0, argb); gfxPlot(s, xx, y1, argb); }
    for (let yy = y0; yy <= y1; yy++) { gfxPlot(s, x0, yy, argb); gfxPlot(s, x1, yy, argb); }
  }
  function gfxOvalFillImpl(s: any, x: any, y: any, w: any, h: any, argb: any): any {
    const ww = w | 0, hh = h | 0;
    if (ww <= 0 || hh <= 0) return;
    const cx = (x | 0) + ww / 2, cy = (y | 0) + hh / 2;
    const rx = ww / 2, ry = hh / 2;
    for (let yy = y | 0; yy < (y | 0) + hh; yy++) {
      for (let xx = x | 0; xx < (x | 0) + ww; xx++) {
        const nx = (xx + 0.5 - cx) / rx, ny = (yy + 0.5 - cy) / ry;
        if (nx * nx + ny * ny <= 1) gfxPlot(s, xx, yy, argb);
      }
    }
  }
  function gfxOvalImpl(s: any, x: any, y: any, w: any, h: any, argb: any): any {
    const ww = w | 0, hh = h | 0;
    if (ww < 0 || hh < 0) return;
    const cx = (x | 0) + ww / 2, cy = (y | 0) + hh / 2;
    const rx = ww / 2, ry = hh / 2;
    const steps = Math.max(16, (ww + hh) * 2);
    for (let i = 0; i <= steps; i++) {
      const t = (i / steps) * Math.PI * 2;
      gfxPlot(s, Math.round(cx + rx * Math.cos(t) - 0.5), Math.round(cy + ry * Math.sin(t) - 0.5), argb);
    }
  }
  function gfxArcImpl(s: any, x: any, y: any, w: any, h: any, start: any, extent: any, argb: any, fill: any): any {
    const ww = w | 0, hh = h | 0;
    if (ww <= 0 || hh <= 0) return;
    const cx = (x | 0) + ww / 2, cy = (y | 0) + hh / 2;
    const rx = ww / 2, ry = hh / 2;
    const a0 = (start | 0) * Math.PI / 180, ae = (extent | 0) * Math.PI / 180;
    if (fill) {
      for (let yy = y | 0; yy < (y | 0) + hh; yy++) {
        for (let xx = x | 0; xx < (x | 0) + ww; xx++) {
          const nx = (xx + 0.5 - cx) / rx, ny = (yy + 0.5 - cy) / ry;
          if (nx * nx + ny * ny > 1) continue;
          let ang = Math.atan2(cy - (yy + 0.5), (xx + 0.5) - cx);
          let rel = ang - a0;
          while (rel < 0) rel += Math.PI * 2;
          while (rel >= Math.PI * 2) rel -= Math.PI * 2;
          const ext = ae >= 0 ? ae : ae + Math.PI * 2;
          if (rel <= ext) gfxPlot(s, xx, yy, argb);
        }
      }
    } else {
      const steps = Math.max(8, Math.floor(Math.abs(ae) * Math.max(ww, hh)));
      for (let i = 0; i <= steps; i++) {
        const t = a0 + (ae * i) / steps;
        gfxPlot(s, Math.round(cx + rx * Math.cos(t) - 0.5), Math.round(cy - ry * Math.sin(t) - 0.5), argb);
      }
    }
  }
  function gfxPolygonImpl(s: any, pts: any, argb: any, fill: any): any {
    if (!pts || pts.length === 0) return;
    if (!fill) {
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        gfxLineImpl(s, a[0], a[1], b[0], b[1], argb);
      }
      return;
    }
    let ymin = pts[0][1], ymax = pts[0][1];
    for (const p of pts) { ymin = Math.min(ymin, p[1]); ymax = Math.max(ymax, p[1]); }
    for (let y = ymin; y <= ymax; y++) {
      const xs = [];
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        if (a[1] === b[1]) continue;
        const ylo = Math.min(a[1], b[1]), yhi = Math.max(a[1], b[1]);
        if (y < ylo || y >= yhi) continue;
        xs.push(a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
      }
      xs.sort((p: any, q: any) => p - q);
      for (let i = 0; i + 1 < xs.length; i += 2) {
        const x0 = Math.ceil(xs[i]), x1 = Math.floor(xs[i + 1]);
        for (let xx = x0; xx <= x1; xx++) gfxPlot(s, xx, y, argb);
      }
    }
  }
  function gfxBlitImpl(s: any, src: any, dx: any, dy: any, dw: any, dh: any, sx: any, sy: any, sw: any, sh: any): any {
    const ss = HK.get(src);
    if (!ss || ss.kind !== "bufimg") return 0;
    const dwd = dw | 0, dhd = dh | 0;
    if (dwd <= 0 || dhd <= 0) return 1;
    for (let yy = 0; yy < dhd; yy++) {
      const srcY = (sy | 0) + Math.floor((yy * (sh | 0)) / dhd);
      if (srcY < 0 || srcY >= ss.h) continue;
      for (let xx = 0; xx < dwd; xx++) {
        const srcX = (sx | 0) + Math.floor((xx * (sw | 0)) / dwd);
        if (srcX < 0 || srcX >= ss.w) continue;
        gfxPlot(s, (dx | 0) + xx, (dy | 0) + yy, ss.px[srcY * ss.w + srcX] | 0);
      }
    }
    return 1;
  }
  function gfxDrawImageImpl(recv: any, img: any, rest: any): any {
    const s = gfxStateOf(recv);
    const ss = HK.get(img);
    if (!ss || ss.kind !== "bufimg") return 0;
    const n = rest.length;
    if (n === 3 || n === 4) return gfxBlitImpl(s, img, rest[0], rest[1], ss.w, ss.h, 0, 0, ss.w, ss.h);
    if (n === 5 || n === 6) return gfxBlitImpl(s, img, rest[0], rest[1], rest[2], rest[3], 0, 0, ss.w, ss.h);
    if (n === 9 || n === 10) return gfxBlitImpl(s, img, rest[0], rest[1], (rest[2] | 0) - (rest[0] | 0), (rest[3] | 0) - (rest[1] | 0), rest[4], rest[5], (rest[6] | 0) - (rest[4] | 0), (rest[7] | 0) - (rest[5] | 0));
    return 0;
  }
  // ---- java.awt.Component / Container / Canvas -----------------------------
  function compStateOf(recv: any): any {
    return st(recv, () => ({ kind: "comp", x: 0, y: 0, w: 0, h: 0, bg: 0, fg: 0, font: 0, visible: true, enabled: true, focusable: true, name: "", parent: 0, children: [], layout: 0, gc: 0, treelock: 0, orientation: 0 }));
  }
  // ---- MouseInfo / PointerInfo / Robot -------------------------------------
  function ptrInfoNew(pt: any, dev: any): any {
    const p = allocObj(cidOf("java/awt/PointerInfo", 82), 16);
    writeI32(p + 8, pt | 0); writeI32(p + 12, dev | 0);
    return p;
  }
  function robotStateOf(recv: any): any { return st(recv, () => ({ kind: "robot", autoDelay: 0, autoWait: true })); }
  // ---- javax.swing.JOptionPane ---------------------------------------------
  function optPaneStateOf(recv: any): any {
    return st(recv, () => ({ kind: "optpane", message: 0, value: 0, options: 0, initial: 0, messageType: 1, optionType: 0 }));
  }
  // ---- javax.swing.UIManager ------------------------------------------------
  const uiMgrValues: any = new Map();
  let uiDefaultsObj: any = 0;
  let uiLafObj: any = 0;
  const uiLafInfos: any = [];
  function uiMgrKey(keyPtr: any): any {
    if (keyPtr === 0) return "";
    return readI32(keyPtr) === CID.STRING ? readString(keyPtr) : String(keyPtr);
  }
  function uiMgrStored(keyPtr: any): any {
    const v = uiMgrValues.get(uiMgrKey(keyPtr));
    return v === undefined ? 0 : v;
  }
  function uiMgrUnboxI32(v: any): any {
    if (v === 0) return 0;
    const cid = readI32(v);
    if (cid === CID.INTEGER || cid === CID.BYTE || cid === CID.SHORT || cid === CID.CHARACTER) return readI32(v + 8) | 0;
    if (cid === CID.LONG) return Number(dv().getBigInt64(v + 8, true) & 0xffffffffn) | 0;
    return 0;
  }
  function uiMgrUnboxBool(v: any): any {
    if (v === 0) return 0;
    return readI32(v) === CID.BOOLEAN ? (readI32(v + 8) !== 0 ? 1 : 0) : 0;
  }
  function uiMgrLafInfos(): any {
    if (uiLafInfos.length === 0) {
      const defs = [
        ["Metal", "javax.swing.plaf.metal.MetalLookAndFeel"],
        ["Nimbus", "javax.swing.plaf.nimbus.NimbusLookAndFeel"],
      ];
      for (const d of defs) {
        const p = allocObj(CID.OBJECT, 16);
        HK.set(p, { kind: "lafinfo", name: d[0], cls: d[1] });
        uiLafInfos.push(p);
      }
    }
    return uiLafInfos;
  }
  // ---- javax.swing.JFileChooser ---------------------------------------------
  function chooserStateOf(recv: any): any {
    return st(recv, () => ({ kind: "chooser", selectedFile: 0, currentDir: 0, filter: 0, mode: 0, multi: false, title: "", dialogType: 0, accessory: 0, view: 0 }));
  }
  function chooserDefaultFile(): any { return fileAlloc(vfsAbs(""), ""); }
  function chooserDefaultDir(): any { return fileAlloc("/", "/"); }
  // ---- javax.swing.filechooser.FileNameExtensionFilter ----------------------
  function fnfStateOf(recv: any): any { return st(recv, () => ({ kind: "fnfilter", exts: [], desc: "" })); }
  function fnfDefaultDesc(exts: any): any {
    const parts = [];
    for (const e of exts) parts.push("*." + e);
    return parts.join(", ");
  }
  function fnfMake(extsPtr: any, descPtr: any): any {
    const p = allocObj(cidOf("javax/swing/filechooser/FileNameExtensionFilter", 88), 16);
    const s = fnfStateOf(p);
    const raw = readStringArray(extsPtr);
    s.exts = [];
    for (const e of raw) if (e !== null) s.exts.push(String(e).toLowerCase());
    s.desc = descPtr ? readString(descPtr) : fnfDefaultDesc(s.exts);
    return p;
  }
  // ---- java.awt.geom.AffineTransform ----------------------------------------
  function affineRead(p: any): any {
    const d = dv();
    const out = [];
    for (let i = 0; i < 6; i++) out.push(d.getFloat64(p + 8 + i * 8, true));
    return out;
  }
  function affineWrite(p: any, m: any): any {
    const d = dv();
    for (let i = 0; i < 6; i++) d.setFloat64(p + 8 + i * 8, m[i], true);
  }
  function affineIdentityM(): any { return [1, 0, 0, 0, 1, 0]; }
  function affineAlloc(m: any): any {
    const p = allocObj(cidOf("java/awt/geom/AffineTransform", 96), 56);
    affineWrite(p, m);
    return p;
  }
  function affineMul(a: any, b: any): any {
    return [
      a[0] * b[0] + a[1] * b[3], a[0] * b[1] + a[1] * b[4], a[0] * b[2] + a[1] * b[5] + a[2],
      a[3] * b[0] + a[4] * b[3], a[3] * b[1] + a[4] * b[4], a[3] * b[2] + a[4] * b[5] + a[5],
    ];
  }
  function affineRotM(theta: any): any {
    const c = Math.cos(theta), s = Math.sin(theta);
    return [c, s, 0, -s, c, 0];
  }
  function affineInverseM(m: any): any {
    const det = m[0] * m[4] - m[1] * m[3];
    if (det === 0) return null;
    const id = 1 / det;
    return [
      m[4] * id, -m[1] * id, (m[1] * m[5] - m[4] * m[2]) * id,
      -m[3] * id, m[0] * id, (m[2] * m[3] - m[0] * m[5]) * id,
    ];
  }
  // ---- Java serialization subset (ObjectOutputStream/ObjectInputStream) ----
  // Implements the Java stream protocol (AC ED 00 05, TC_OBJECT/CLASSDESC/
  // STRING/LONGSTRING/ARRAY/NULL/REFERENCE handles) over the runtime's
  // existing stream records. Field layouts come from the translator's
  // serialMeta (own fields per class + super link); the host flattens
  // hierarchies superclass-first exactly like nested classdescs. Boxed
  // types and BigInteger are synthesized. Custom writeObject/readObject/
  // readResolve hooks and enums are NOT honored (documented subset).
  function mutf8Encode(s: any): any {
    const out = [];
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c >= 0x0001 && c <= 0x007f) out.push(c);
      else if (c <= 0x07ff) { out.push(0xc0 | ((c >> 6) & 0x1f)); out.push(0x80 | (c & 0x3f)); }
      else { out.push(0xe0 | ((c >> 12) & 0x0f)); out.push(0x80 | ((c >> 6) & 0x3f)); out.push(0x80 | (c & 0x3f)); }
    }
    return out;
  }
  function mutf8Decode(bytes: any): any {
    let s = "";
    let i = 0;
    while (i < bytes.length) {
      const b = bytes[i] & 0xff;
      if (b < 0x80) { s += String.fromCharCode(b); i++; }
      else if ((b & 0xe0) === 0xc0 && i + 1 < bytes.length) { s += String.fromCharCode(((b & 0x1f) << 6) | (bytes[i + 1] & 0x3f)); i += 2; }
      else if (i + 2 < bytes.length) { s += String.fromCharCode(((b & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f)); i += 3; }
      else break;
    }
    return s;
  }
  function serFieldTc(desc: any): any { const c = String(desc).charAt(0); return c === "L" ? "L" : c === "[" ? "[" : c; }
  function serU2(rec: any, v: any): any { rec.outBuf.push((v >> 8) & 0xff, v & 0xff); }
  function serU4(rec: any, v: any): any { rec.outBuf.push((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff); }
  function serU8(rec: any, v: any): any {
    let x = BigInt(v);
    const tmp = [0, 0, 0, 0, 0, 0, 0, 0];
    for (let i = 7; i >= 0; i--) { tmp[i] = Number(x & 0xffn); x >>= 8n; }
    for (let i = 0; i < 8; i++) rec.outBuf.push(tmp[i]);
  }
  function serWriteUtfRaw(rec: any, s: any): any {
    const b = mutf8Encode(s);
    serU2(rec, b.length);
    for (const x of b) rec.outBuf.push(x);
  }
  function oosStateOf(recv: any): any {
    return st(recv, () => ({ kind: "oos", out: 0, outBuf: [], primBuf: [], handles: new Map(), descHandles: new Map(), typeStrHandles: new Map(), nextHandle: 0x7e0000, started: false, closed: false }));
  }
  function oosHeader(rec: any): any {
    if (!rec.started) { rec.outBuf.push(0xac, 0xed, 0x00, 0x05); rec.started = true; }
  }
  function oosDrain(rec: any): any {
    if (rec.outBuf.length === 0) return;
    streamWriteBytes(rec.out, new Uint8Array(rec.outBuf), 0, rec.outBuf.length);
    rec.outBuf.length = 0;
  }
  function serWriteTypeString(rec: any, typeStr: any): any {
    const cached = rec.typeStrHandles.get(typeStr);
    if (cached !== undefined) { rec.outBuf.push(0x71); serU4(rec, cached); return; }
    rec.typeStrHandles.set(typeStr, rec.nextHandle++);
    rec.outBuf.push(0x74);
    serWriteUtfRaw(rec, typeStr);
  }
  function serWriteClassDesc(rec: any, name: any, fieldsOverride: any): any {
    const cached = rec.descHandles.get(name);
    if (cached !== undefined) { rec.outBuf.push(0x71); serU4(rec, cached); return; }
    const meta = serialMeta[name];
    const fields = fieldsOverride || (meta ? meta.fields.filter((f: any) => !f.transient && f.name !== "serialVersionUID") : []);
    rec.descHandles.set(name, rec.nextHandle++);
    rec.outBuf.push(0x72);
    serWriteUtfRaw(rec, name.replace(/\//g, "."));
    serU8(rec, 0n);
    rec.outBuf.push(0x02);
    serU2(rec, fields.length);
    for (const f of fields) {
      const tc = f.tc.length === 1 ? f.tc : serFieldTc(f.tc);
      rec.outBuf.push(tc.charCodeAt(0));
      serWriteUtfRaw(rec, f.name);
      if (tc === "L" || tc === "[") serWriteTypeString(rec, f.tc);
    }
    rec.outBuf.push(0x78);
    const sup = !fieldsOverride && meta ? meta.super : null;
    if (sup && serialMeta[sup]) serWriteClassDesc(rec, sup, null);
    else rec.outBuf.push(0x70);
  }
  function serBoxedField(cid: any): any {
    if (cid === CID.INTEGER) return { name: "java/lang/Integer", fields: [{ name: "value", tc: "I" }] };
    if (cid === CID.LONG) return { name: "java/lang/Long", fields: [{ name: "value", tc: "J" }] };
    if (cid === CID.FLOAT) return { name: "java/lang/Float", fields: [{ name: "value", tc: "F" }] };
    if (cid === CID.DOUBLE) return { name: "java/lang/Double", fields: [{ name: "value", tc: "D" }] };
    if (cid === CID.BOOLEAN) return { name: "java/lang/Boolean", fields: [{ name: "value", tc: "Z" }] };
    if (cid === CID.CHARACTER) return { name: "java/lang/Character", fields: [{ name: "value", tc: "C" }] };
    if (cid === CID.BYTE) return { name: "java/lang/Byte", fields: [{ name: "value", tc: "B" }] };
    if (cid === CID.SHORT) return { name: "java/lang/Short", fields: [{ name: "value", tc: "S" }] };
    return null;
  }
  function serWritePrimFromMem(rec: any, ptr: any, off: any, tc: any): any {
    const d = dv();
    if (tc === "Z") rec.outBuf.push(readI32(ptr + off) !== 0 ? 1 : 0);
    else if (tc === "B") rec.outBuf.push(d.getInt8(ptr + off) & 0xff);
    else if (tc === "C") serU2(rec, readI32(ptr + off) & 0xffff);
    else if (tc === "S") serU2(rec, d.getInt16(ptr + off, true) & 0xffff);
    else if (tc === "I") serU4(rec, readI32(ptr + off) >>> 0);
    else if (tc === "J") serU8(rec, dv().getBigInt64(ptr + off, true));
    else if (tc === "F") serU4(rec, dv().getUint32(ptr + off, true));
    else if (tc === "D") serU8(rec, dv().getBigUint64(ptr + off, true));
  }
  function serWritePrimToMem(ptr: any, off: any, tc: any, v: any): any {
    const d = dv();
    if (tc === "Z") writeI32(ptr + off, v !== 0 ? 1 : 0);
    else if (tc === "B" || tc === "C" || tc === "S" || tc === "I") writeI32(ptr + off, v | 0);
    else if (tc === "J") dv().setBigInt64(ptr + off, BigInt(v), true);
    else if (tc === "F") dv().setFloat32(ptr + off, v, true);
    else if (tc === "D") dv().setFloat64(ptr + off, v, true);
  }
  function serArrayClassName(ptr: any): any {
    const tc = readI32(ptr + 8);
    if (tc === 4) return "[Z";
    if (tc === 5) return "[C";
    if (tc === 6) return "[F";
    if (tc === 7) return "[D";
    if (tc === 8) return "[B";
    if (tc === 9) return "[S";
    if (tc === 10) return "[I";
    if (tc === 11) return "[J";
    if (tc === -1) {
      const len = readI32(ptr + 4);
      if (len > 0) { const e = readI32(ptr + 12); if (e !== 0 && readI32(e) === CID.ARRAY) return "[" + serArrayClassName(e); }
      return "[[Ljava.lang.Object;";
    }
    const elemName = classNames[tc];
    if (!elemName) return "[Ljava.lang.Object;";
    return "[L" + elemName.replace(/\//g, ".") + ";";
  }
  function serWriteArray(rec: any, ptr: any): any {
    rec.outBuf.push(0x75);
    serWriteClassDesc(rec, serArrayClassName(ptr), []);
    rec.handles.set(ptr, rec.nextHandle++);
    const len = readI32(ptr + 4);
    serU4(rec, len >>> 0);
    const tc = readI32(ptr + 8);
    if (tc === 4) { for (let i = 0; i < len; i++) rec.outBuf.push(dv().getUint8(ptr + 12 + i) & 1); }
    else if (tc === 5) { for (let i = 0; i < len; i++) serU2(rec, dv().getUint16(ptr + 12 + i * 2, true)); }
    else if (tc === 6) { for (let i = 0; i < len; i++) serU4(rec, dv().getUint32(ptr + 12 + i * 4, true)); }
    else if (tc === 7) { for (let i = 0; i < len; i++) serU8(rec, dv().getBigUint64(ptr + 12 + i * 8, true)); }
    else if (tc === 8) { for (let i = 0; i < len; i++) rec.outBuf.push(dv().getUint8(ptr + 12 + i)); }
    else if (tc === 9) { for (let i = 0; i < len; i++) serU2(rec, dv().getUint16(ptr + 12 + i * 2, true)); }
    else if (tc === 10) { for (let i = 0; i < len; i++) serU4(rec, readI32(ptr + 12 + i * 4) >>> 0); }
    else if (tc === 11) { for (let i = 0; i < len; i++) serU8(rec, dv().getBigInt64(ptr + 12 + i * 8, true)); }
    else { for (let i = 0; i < len; i++) serWriteValue(rec, readI32(ptr + 12 + i * 4)); }
  }
  function serWriteStringValue(rec: any, ptr: any): any {
    const s = readString(ptr);
    const b = mutf8Encode(s);
    rec.handles.set(ptr, rec.nextHandle++);
    if (b.length <= 65535) { rec.outBuf.push(0x74); serU2(rec, b.length); }
    else { rec.outBuf.push(0x7c); serU8(rec, BigInt(b.length)); }
    for (const x of b) rec.outBuf.push(x);
  }
  function serWriteValue(rec: any, ptr: any): any {
    if (ptr === 0) { rec.outBuf.push(0x70); return; }
    const cid = readI32(ptr);
    if (cid === CID.STRING) {
      const existing = rec.handles.get(ptr);
      if (existing !== undefined) { rec.outBuf.push(0x71); serU4(rec, existing); return; }
      serWriteStringValue(rec, ptr);
      return;
    }
    const existing = rec.handles.get(ptr);
    if (existing !== undefined) { rec.outBuf.push(0x71); serU4(rec, existing); return; }
    if (cid === CID.ARRAY) { serWriteArray(rec, ptr); return; }
    const boxed = serBoxedField(cid);
    const isBig = cid === cidOf("java/math/BigInteger", 51);
    const name = classNames[cid];
    const meta = name ? serialMeta[name] : undefined;
    const isObj = name === "java/lang/Object";
    if (!boxed && !isBig && !meta && !isObj) {
      raiseExcMsg("java/lang/UnsupportedOperationException", "Serialization of " + (name ? name.replace(/\//g, ".") : "unknown class") + " is not supported by this runtime");
      return;
    }
    rec.outBuf.push(0x73);
    if (boxed) serWriteClassDesc(rec, boxed.name, boxed.fields);
    else if (isBig) serWriteClassDesc(rec, name, [{ name: "signum", tc: "I" }, { name: "mag", tc: "[I" }]);
    else if (isObj) serWriteClassDesc(rec, name, []);
    else serWriteClassDesc(rec, name, null);
    rec.handles.set(ptr, rec.nextHandle++);
    if (boxed) { serWritePrimFromMem(rec, ptr, 8, boxed.fields[0].tc); return; }
    if (isBig) {
      const stt = HK.get(ptr);
      const v = stt && stt.kind === "bigint" ? stt.v : 0n;
      const signum = v < 0n ? -1 : v > 0n ? 1 : 0;
      serU4(rec, signum >>> 0);
      const mag: any[] = [];
      if (v !== 0n) { let a = v < 0n ? -v : v; while (a > 0n) { mag.unshift(Number(a & 0xffffffffn) | 0); a >>= 32n; } }
      serWriteValue(rec, allocIntArray(mag));
      return;
    }
    if (isObj) return;
    const chain: any[] = [];
    let cur: any = name;
    const guard = new Set();
    while (cur && serialMeta[cur] && !guard.has(cur)) { guard.add(cur); chain.unshift(cur); cur = serialMeta[cur].super; }
    for (const cn of chain) {
      for (const f of serialMeta[cn].fields) {
        if (f.transient || f.name === "serialVersionUID") continue;
        const tc = f.tc.length === 1 ? f.tc : serFieldTc(f.tc);
        if (tc === "L" || tc === "[") serWriteValue(rec, readI32(ptr + f.off));
        else serWritePrimFromMem(rec, ptr, f.off, tc);
      }
    }
  }
  function oisStateOf(recv: any): any {
    return st(recv, () => ({ kind: "ois", in: 0, buf: null, pos: 0, primBuf: null, primPos: 0, handlesArr: [], descs: new Map(), headerOk: false, hitEof: false, closed: false, markPos: 0 }));
  }
  function oisFill(rec: any): any {
    if (rec.buf !== null) return;
    const u = HK.get(rec.in);
    if (!u) { rec.buf = new Uint8Array(0); return; }
    const data = streamBytesOf(rec.in);
    const start = u.pos ? u.pos : 0;
    rec.buf = new Uint8Array(data.slice(start));
    u.pos = data.length;
  }
  function oisByte(rec: any): any {
    if (rec.pos >= rec.buf.length) { rec.hitEof = true; return -1; }
    return rec.buf[rec.pos++];
  }
  function oisBytes(rec: any, n: any): any {
    const out = rec.buf.subarray(rec.pos, rec.pos + n);
    rec.pos += out.length;
    if (out.length < n) rec.hitEof = true;
    return out;
  }
  function oisU2(rec: any): any { const a = oisByte(rec), b = oisByte(rec); return ((a & 0xff) << 8) | (b & 0xff); }
  function oisU4(rec: any): any { return ((oisByte(rec) & 0xff) * 0x1000000 + (oisByte(rec) & 0xff) * 0x10000 + (oisByte(rec) & 0xff) * 0x100 + (oisByte(rec) & 0xff)) >>> 0; }
  function oisU8(rec: any): any {
    let x = 0n;
    for (let i = 0; i < 8; i++) x = (x << 8n) | BigInt(oisByte(rec) & 0xff);
    return x;
  }
  function oisEnsureHeader(rec: any): any {
    if (rec.headerOk) return true;
    oisFill(rec);
    rec.headerOk = true;
    rec.markPos = 4;
    if (rec.buf.length < 4) { rec.hitEof = true; return false; }
    const m0 = rec.buf[0], m1 = rec.buf[1], m2 = rec.buf[2], m3 = rec.buf[3];
    rec.pos = 4;
    if (m0 === 0xac && m1 === 0xed && m2 === 0x00 && m3 === 0x05) return true;
    const hx = (v: any) => (v < 16 ? "0" : "") + v.toString(16).toUpperCase();
    raiseExcMsg("java/io/StreamCorruptedException", "invalid stream header: " + hx(m0) + hx(m1) + hx(m2) + hx(m3));
    return false;
  }
  function oisRegister(rec: any, ptr: any): any { rec.handlesArr.push(ptr); return 0x7e0000 + rec.handlesArr.length - 1; }
  function oisReadPrim(rec: any, tc: any): any {
    if (tc === "Z") return oisByte(rec) !== 0 ? 1 : 0;
    if (tc === "B") { const b = oisByte(rec) & 0xff; return b >= 128 ? b - 256 : b; }
    if (tc === "C") return oisU2(rec);
    if (tc === "S") { const v = oisU2(rec); return v >= 0x8000 ? v - 0x10000 : v; }
    if (tc === "I") return oisU4(rec) | 0;
    if (tc === "J") { const x = oisU8(rec); return x >= 0x8000000000000000n ? x - 0x10000000000000000n : x; }
    if (tc === "F") { const t = new DataView(new ArrayBuffer(4)); t.setUint32(0, oisU4(rec) >>> 0, false); return t.getFloat32(0, false); }
    if (tc === "D") { const t = new DataView(new ArrayBuffer(8)); t.setBigUint64(0, oisU8(rec), false); return t.getFloat64(0, false); }
    return 0;
  }
  // Top-level primitive reads consume TC_BLOCKDATA records first (real JVM
  // ObjectOutputStream buffers primitive writes into block-data records);
  // raw bytes are accepted as a fallback for our own older streams.
  function oisPrimByte(rec: any): any {
    if (rec.primBuf && rec.primPos < rec.primBuf.length) return rec.primBuf[rec.primPos++];
    const b = oisByte(rec);
    if (b < 0) return -1;
    if (b === 0x77) {
      const n = oisByte(rec) & 0xff;
      rec.primBuf = oisBytes(rec, n);
      rec.primPos = 0;
      return oisPrimByte(rec);
    }
    if (b === 0x7a) {
      const n = oisU4(rec) >>> 0;
      rec.primBuf = oisBytes(rec, n);
      rec.primPos = 0;
      return oisPrimByte(rec);
    }
    return b;
  }
  function oisReadPrimTop(rec: any, tc: any): any {
    const byte = (): any => oisPrimByte(rec);
    const u2 = (): any => ((byte() & 0xff) << 8) | (byte() & 0xff);
    const u4 = (): any => ((byte() & 0xff) * 0x1000000 + (byte() & 0xff) * 0x10000 + (byte() & 0xff) * 0x100 + (byte() & 0xff)) >>> 0;
    const u8 = (): any => { let x = 0n; for (let i = 0; i < 8; i++) x = (x << 8n) | BigInt(byte() & 0xff); return x; };
    if (tc === "Z") return byte() !== 0 ? 1 : 0;
    if (tc === "B") { const b = byte() & 0xff; return b >= 128 ? b - 256 : b; }
    if (tc === "C") return u2();
    if (tc === "S") { const v = u2(); return v >= 0x8000 ? v - 0x10000 : v; }
    if (tc === "I") return u4() | 0;
    if (tc === "J") { const x = u8(); return x >= 0x8000000000000000n ? x - 0x10000000000000000n : x; }
    if (tc === "F") { const t = new DataView(new ArrayBuffer(4)); t.setUint32(0, u4() >>> 0, false); return t.getFloat32(0, false); }
    if (tc === "D") { const t = new DataView(new ArrayBuffer(8)); t.setBigUint64(0, u8(), false); return t.getFloat64(0, false); }
    return 0;
  }
  function oisReadClassDesc(rec: any): any {
    const tc = oisByte(rec);
    if (tc === 0x70) return null;
    if (tc === 0x71) {
      const h = oisU4(rec);
      const d = rec.descs.get(h);
      if (!d) { raiseExcMsg("java/io/StreamCorruptedException", "reference to invalid classdesc"); return { name: "", fields: [], super: null }; }
      return d;
    }
    if (tc !== 0x72) {
      raiseExcMsg("java/io/StreamCorruptedException", "invalid classdesc type code: " + tc.toString(16).toUpperCase());
      return { name: "", fields: [], super: null };
    }
    const desc: any = { name: "", fields: [], super: null };
    const handle = 0x7e0000 + rec.handlesArr.length;
    rec.handlesArr.push(desc);
    rec.descs.set(handle, desc);
    const nlen = oisU2(rec);
    desc.name = mutf8Decode(oisBytes(rec, nlen)).replace(/\./g, "/");
    oisBytes(rec, 8);
    oisByte(rec);
    const fc = oisU2(rec);
    for (let i = 0; i < fc; i++) {
      const ftc = String.fromCharCode(oisByte(rec) & 0xff);
      const flen = oisU2(rec);
      const fname = mutf8Decode(oisBytes(rec, flen));
      let ftype: any = null;
      if (ftc === "L" || ftc === "[") {
        const tp = oisReadValue(rec);
        ftype = tp === 0 ? null : readString(tp);
      }
      desc.fields.push({ tc: ftc, name: fname, type: ftype });
    }
    let b = oisByte(rec);
    while (b === 0x77) { const bl = oisByte(rec); oisBytes(rec, bl); b = oisByte(rec); }
    if (b !== 0x78) raiseExcMsg("java/io/StreamCorruptedException", "unexpected block data in classdesc");
    desc.super = oisReadClassDesc(rec);
    return desc;
  }
  function serMetaFields(name: any): any {
    const chain: any[] = [];
    let cur: any = name;
    const guard = new Set();
    while (cur && serialMeta[cur] && !guard.has(cur)) { guard.add(cur); chain.unshift(cur); cur = serialMeta[cur].super; }
    const out: any[] = [];
    for (const cn of chain) {
      for (const f of serialMeta[cn].fields) {
        if (!f.transient && f.name !== "serialVersionUID") out.push(f);
      }
    }
    return out;
  }
  function oisReadObjectValue(rec: any): any {
    const desc = oisReadClassDesc(rec);
    if (!desc || !desc.name) return 0;
    const flat: any[] = [];
    const collect = (d: any, depth: any): any => { if (!d || depth > 100) return; collect(d.super, depth + 1); for (const f of d.fields) flat.push(f); };
    collect(desc, 0);
    const cidKnown = idByName.get(desc.name);
    const meta = serialMeta[desc.name];
    const size = meta ? meta.size : 16;
    const inst = allocObj(cidKnown === undefined ? CID.OBJECT : cidKnown, size);
    oisRegister(rec, inst);
    const values: any[] = [];
    for (const f of flat) {
      if (f.tc === "L" || f.tc === "[") values.push(oisReadValue(rec));
      else values.push(oisReadPrim(rec, f.tc));
    }
    if (rec.hitEof) { raiseExc("java/io/EOFException"); return inst; }
    if (desc.name === "java/math/BigInteger") {
      let signum = 0;
      let magPtr = 0;
      for (let i = 0; i < flat.length; i++) {
        if (flat[i].name === "signum") signum = values[i] | 0;
        else if (flat[i].name === "mag") magPtr = values[i];
      }
      let v = 0n;
      if (magPtr !== 0) {
        const limbs = readIntArray(magPtr);
        for (const limb of limbs) v = (v << 32n) | BigInt(limb >>> 0);
      }
      if (signum < 0) v = -v;
      HK.set(inst, { kind: "bigint", v: v });
      return inst;
    }
    if (!meta || cidKnown === undefined) return inst;
    const mflat = serMetaFields(desc.name);
    const used = new Array(mflat.length).fill(false);
    for (let i = 0; i < flat.length; i++) {
      const sf = flat[i];
      for (let j = 0; j < mflat.length; j++) {
        if (used[j]) continue;
        const mf = mflat[j];
        if (mf.name !== sf.name) continue;
        if (serFieldTc(mf.tc) !== sf.tc) continue;
        used[j] = true;
        if (sf.tc === "L" || sf.tc === "[") writeI32(inst + mf.off, values[i] | 0);
        else serWritePrimToMem(inst, mf.off, sf.tc, values[i]);
        break;
      }
    }
    return inst;
  }
  function oisReadArray(rec: any): any {
    const desc = oisReadClassDesc(rec);
    const len = oisU4(rec) >>> 0;
    const arrName = desc && desc.name ? desc.name : "[Ljava.lang.Object;";
    const elem = arrName.charAt(0) === "[" ? arrName.slice(1) : "";
    const primTcMap: any = { B: 8, Z: 4, C: 5, F: 6, D: 7, S: 9, I: 10, J: 11 };
    if (elem.length === 1 && Object.prototype.hasOwnProperty.call(primTcMap, elem)) {
      const strideMap: any = { B: 1, Z: 1, C: 2, F: 4, D: 8, S: 2, I: 4, J: 8 };
      const stride = strideMap[elem];
      const p = alloc(12 + len * stride);
      writeI32(p, CID.ARRAY); writeI32(p + 4, len); writeI32(p + 8, primTcMap[elem]);
      oisRegister(rec, p);
      for (let i = 0; i < len; i++) {
        const v = oisReadPrim(rec, elem);
        const base = p + 12 + i * stride;
        if (elem === "Z" || elem === "B") dv().setInt8(base, v | 0);
        else if (elem === "C" || elem === "S") dv().setInt16(base, v | 0, true);
        else if (elem === "I") writeI32(base, v | 0);
        else if (elem === "J") dv().setBigInt64(base, BigInt(v), true);
        else if (elem === "F") dv().setFloat32(base, v, true);
        else if (elem === "D") dv().setFloat64(base, v, true);
      }
      return p;
    }
    let elemCid = CID.OBJECT;
    if (elem.charAt(0) === "[") elemCid = CID.ARRAY;
    else if (elem.charAt(0) === "L") {
      const internal = elem.slice(1, elem.length - 1);
      const found = idByName.get(internal);
      if (found !== undefined) elemCid = found;
    }
    const p2 = alloc(12 + len * 4);
    writeI32(p2, CID.ARRAY); writeI32(p2 + 4, len); writeI32(p2 + 8, elemCid);
    oisRegister(rec, p2);
    for (let i = 0; i < len; i++) writeI32(p2 + 12 + i * 4, oisReadValue(rec) | 0);
    return p2;
  }
  function oisReadValue(rec: any): any {
    const tc0 = oisByte(rec);
    if (tc0 === 0x77 || tc0 === 0x7a) {
      const n = tc0 === 0x77 ? (oisByte(rec) & 0xff) : (oisU4(rec) >>> 0);
      rec.primBuf = oisBytes(rec, n);
      rec.primPos = 0;
      return oisReadValue(rec);
    }
    const tc = tc0;
    if (tc === 0x70) return 0;
    if (tc === 0x71) {
      const h = oisU4(rec);
      const idx = h - 0x7e0000;
      if (idx < 0 || idx >= rec.handlesArr.length) { raiseExcMsg("java/io/StreamCorruptedException", "reference to invalid handle"); return 0; }
      const v = rec.handlesArr[idx];
      return typeof v === "number" ? v : 0;
    }
    if (tc === 0x74) {
      const len = oisU2(rec);
      const s = mutf8Decode(oisBytes(rec, len));
      const p = allocStringFromJs(s);
      oisRegister(rec, p);
      return p;
    }
    if (tc === 0x7c) {
      const len = Number(oisU8(rec));
      const s = mutf8Decode(oisBytes(rec, len));
      const p = allocStringFromJs(s);
      oisRegister(rec, p);
      return p;
    }
    if (tc === 0x73) return oisReadObjectValue(rec);
    if (tc === 0x75) return oisReadArray(rec);
    if (tc === 0x79) {
      rec.handlesArr = [];
      rec.descs = new Map();
      return oisReadValue(rec);
    }
    if (tc === 0x77) { const bl = oisByte(rec); oisBytes(rec, bl); return oisReadValue(rec); }
    if (tc === 0x76) { oisReadClassDesc(rec); return 0; }
    if (tc === 0x7e) { oisReadClassDesc(rec); oisReadValue(rec); return 0; }
    if (rec.hitEof) { raiseExc("java/io/EOFException"); return 0; }
    raiseExcMsg("java/io/StreamCorruptedException", "invalid type code: " + (tc < 0 ? "-1" : tc.toString(16).toUpperCase()));
    return 0;
  }
  // ---- BufferedImage methods ------------------------------------------------
  function bufImgInit(recv: any, w: any, h: any, type: any): any { biSetup(recv, w, h, type); }
  function bufImgInitType(recv: any, w: any, h: any, type: any): any { biSetup(recv, w, h, type); }
  function bufImgInitCM(recv: any, w: any, h: any, type: any, cm: any): any { biSetup(recv, w, h, type); }
  function bufImgGetWidth(recv: any): any { return biStateOf(recv).w; }
  function bufImgGetHeight(recv: any): any { return biStateOf(recv).h; }
  function bufImgGetWidthObs(recv: any, obs: any): any { return biStateOf(recv).w; }
  function bufImgGetHeightObs(recv: any, obs: any): any { return biStateOf(recv).h; }
  function bufImgGetType(recv: any): any { return biStateOf(recv).type; }
  function bufImgGetRGB(recv: any, x: any, y: any): any {
    const s = biStateOf(recv);
    const i = biIndex(s, x | 0, y | 0);
    return i < 0 ? 0 : s.px[i] | 0;
  }
  function bufImgSetRGB(recv: any, x: any, y: any, rgb: any): any {
    const s = biStateOf(recv);
    const i = biIndex(s, x | 0, y | 0);
    if (i >= 0) s.px[i] = rgb | 0;
  }
  function bufImgGetRGBArr(recv: any, x: any, y: any, w: any, h: any, arr: any, off: any): any {
    const s = biStateOf(recv);
    const pixels = readIntArray(arr);
    for (let row = 0; row < (h | 0); row++) {
      for (let col = 0; col < (w | 0); col++) {
        const i = biIndex(s, (x | 0) + col, (y | 0) + row);
        const dst = (off | 0) + row * (w | 0) + col;
        if (dst >= 0 && dst < pixels.length) pixels[dst] = i < 0 ? 0 : s.px[i] | 0;
      }
    }
    for (let i = 0; i < pixels.length; i++) writeI32(arr + 12 + i * 4, pixels[i] | 0);
    return arr;
  }
  function bufImgSetRGBArr(recv: any, x: any, y: any, w: any, h: any, arr: any, off: any): any {
    const s = biStateOf(recv);
    const pixels = readIntArray(arr);
    for (let row = 0; row < (h | 0); row++) {
      for (let col = 0; col < (w | 0); col++) {
        const src = (off | 0) + row * (w | 0) + col;
        const i = biIndex(s, (x | 0) + col, (y | 0) + row);
        if (i >= 0 && src >= 0 && src < pixels.length) s.px[i] = pixels[src] | 0;
      }
    }
  }
  function bufImgGetGraphics(recv: any): any { return gfxNew(recv); }
  function bufImgGetRaster(recv: any): any { return allocShell("java/awt/image/WritableRaster", CID.OBJECT); }
  function bufImgGetColorModel(recv: any): any { return allocShell("java/awt/image/ColorModel", CID.OBJECT); }
  function bufImgGetData(recv: any): any { return allocShell("java/awt/image/WritableRaster", CID.OBJECT); }
  function bufImgGetDataRect(recv: any, r: any): any { return allocShell("java/awt/image/WritableRaster", CID.OBJECT); }
  function bufImgFlush(recv: any): any { return; }
  function bufImgGetSource(recv: any): any { return allocShell("java/awt/image/ImageProducer", CID.OBJECT); }
  function bufImgGetPropNames(recv: any): any { return 0; }
  function bufImgGetProp(recv: any, name: any, obs: any): any { return 0; }
  function bufImgIsAlphaPremult(recv: any): any { const t = biStateOf(recv).type; return t === 3 || t === 7 ? 1 : 0; }
  function bufImgScale(recv: any, w: any, h: any, hints: any, obs: any): any { return recv; }
  function bufImgPrepare(recv: any, obs: any): any { return 1; }
  // ---- Canvas / Component / Container methods -------------------------------
  function canvasGetGraphics(recv: any): any { return gfxNew(0); }
  function canvasPaint(recv: any, g: any): any { return; }
  function compGetWidth(recv: any): any { return compStateOf(recv).w; }
  function compGetHeight(recv: any): any { return compStateOf(recv).h; }
  function compGetSize(recv: any): any { const s = compStateOf(recv); return allocDimension(s.w, s.h); }
  function compGetPreferredSize(recv: any): any { const s = compStateOf(recv); return allocDimension(s.w, s.h); }
  function compGetMinimumSize(recv: any): any { const s = compStateOf(recv); return allocDimension(s.w, s.h); }
  function compGetLocation(recv: any): any { const s = compStateOf(recv); return allocPoint(s.x, s.y); }
  function compGetBackground(recv: any): any { return compStateOf(recv).bg; }
  function compGetForeground(recv: any): any { return compStateOf(recv).fg; }
  function compSetSizeWH(recv: any, w: any, h: any): any { const s = compStateOf(recv); s.w = w | 0; s.h = h | 0; }
  function compSetSizeDim(recv: any, d: any): any { const s = compStateOf(recv); if (d !== 0) { s.w = readI32(d + 8); s.h = readI32(d + 12); } }
  function compSetLocationXY(recv: any, x: any, y: any): any { const s = compStateOf(recv); s.x = x | 0; s.y = y | 0; }
  function compSetLocationPt(recv: any, p: any): any { const s = compStateOf(recv); if (p !== 0) { s.x = readI32(p + 8); s.y = readI32(p + 12); } }
  function compSetBoundsXYWH(recv: any, x: any, y: any, w: any, h: any): any { const s = compStateOf(recv); s.x = x | 0; s.y = y | 0; s.w = w | 0; s.h = h | 0; }
  function compSetBoundsRect(recv: any, r: any): any {
    const s = compStateOf(recv);
    if (r !== 0) { s.x = readI32(r + 8); s.y = readI32(r + 12); s.w = readI32(r + 16); s.h = readI32(r + 20); }
  }
  function compGetX(recv: any): any { return compStateOf(recv).x; }
  function compGetY(recv: any): any { return compStateOf(recv).y; }
  function compSetBackground(recv: any, c: any): any { compStateOf(recv).bg = c | 0; }
  function compSetForeground(recv: any, c: any): any { compStateOf(recv).fg = c | 0; }
  function compSetVisible(recv: any, v: any): any { compStateOf(recv).visible = v !== 0; }
  function compIsVisible(recv: any): any { return compStateOf(recv).visible ? 1 : 0; }
  function compIsShowing(recv: any): any {
    let cur = recv;
    let guard = 0;
    while (cur !== 0 && guard++ < 1000) {
      const s = compStateOf(cur);
      if (!s.visible) return 0;
      cur = s.parent;
    }
    return compStateOf(recv).visible ? 1 : 0;
  }
  function compGetBounds(recv: any): any { const s = compStateOf(recv); return allocRectangle(s.x, s.y, s.w, s.h); }
  function compGetParent(recv: any): any { return compStateOf(recv).parent; }
  function compGetGraphicsConfiguration(recv: any): any { return allocShell("java/awt/GraphicsConfiguration", 80); }
  function compRepaint(recv: any): any { return; }
  function compRepaintJ(recv: any, t: any): any { return; }
  function compRepaintJArgs(recv: any, t: any, x: any, y: any, w: any, h: any): any { return; }
  function compRepaintArgs(recv: any, x: any, y: any, w: any, h: any): any { return; }
  function compRepaintRect(recv: any, r: any): any { return; }
  function compValidate(recv: any): any { return; }
  function compInvalidate(recv: any): any { return; }
  function compRequestFocus(recv: any): any { return; }
  function compRequestFocusW(recv: any): any { return 1; }
  function compGetName(recv: any): any { return allocStringFromJs(compStateOf(recv).name); }
  function compSetName(recv: any, n: any): any { const nm: any = n === 0 ? null : readString(n); compStateOf(recv).name = nm; }
  function compIsEnabled(recv: any): any { return compStateOf(recv).enabled ? 1 : 0; }
  function compSetEnabled(recv: any, v: any): any { compStateOf(recv).enabled = v !== 0; }
  function compIsFocusable(recv: any): any { return compStateOf(recv).focusable ? 1 : 0; }
  function compSetFocusable(recv: any, v: any): any { compStateOf(recv).focusable = v !== 0; }
  function compGetFont(recv: any): any { return compStateOf(recv).font; }
  function compSetFont(recv: any, f: any): any { compStateOf(recv).font = f | 0; }
  function compGetTreeLock(recv: any): any { const s = compStateOf(recv); if (!s.treelock) s.treelock = allocShell("java/lang/Object", CID.OBJECT); return s.treelock; }
  function compGetToolkit(recv: any): any { return allocShell("java/awt/Toolkit", CID.OBJECT); }
  function compGetComponentOrientation(recv: any): any { return allocShell("java/awt/Component$Orientation", CID.OBJECT); }
  function compGetInsets(recv: any): any { return allocInsets(0, 0, 0, 0); }
  function compToString(recv: any): any {
    const cid = readI32(recv);
    const name = classNames[cid];
    const label = name ? name.replace(/\//g, ".") : "java.lang.Object";
    return allocStringFromJs(label + "[x=" + compStateOf(recv).x + ",y=" + compStateOf(recv).y + ",width=" + compStateOf(recv).w + ",height=" + compStateOf(recv).h + "]@" + (recv >>> 0).toString(16));
  }
  function contAdd(recv: any, c: any): any {
    const s = compStateOf(recv);
    if (c !== 0) { s.children.push(c); compStateOf(c).parent = recv; }
    return c;
  }
  function contAddIdx(recv: any, c: any, idx: any): any {
    const s = compStateOf(recv);
    if (c !== 0) {
      let i = idx | 0;
      if (i < 0) i = 0;
      if (i > s.children.length) i = s.children.length;
      s.children.splice(i, 0, c);
      compStateOf(c).parent = recv;
    }
    return c;
  }
  function contAddConstr(recv: any, a: any, b: any): any {
    const child = a !== 0 && readI32(a) === CID.STRING ? b : a;
    return contAdd(recv, child);
  }
  function contRemove(recv: any, c: any): any {
    const s = compStateOf(recv);
    const i = s.children.indexOf(c);
    if (i >= 0) { s.children.splice(i, 1); if (c !== 0) compStateOf(c).parent = 0; }
  }
  function contRemoveAll(recv: any): any {
    const s = compStateOf(recv);
    for (const c of s.children) if (c !== 0) compStateOf(c).parent = 0;
    s.children = [];
  }
  function contGetComponentCount(recv: any): any { return compStateOf(recv).children.length; }
  function contGetComponent(recv: any, i: any): any {
    const s = compStateOf(recv);
    if ((i | 0) < 0 || (i | 0) >= s.children.length) { raiseExc("java/lang/ArrayIndexOutOfBoundsException"); return 0; }
    return s.children[i | 0];
  }
  function contGetComponents(recv: any): any { return allocRefArray(compStateOf(recv).children.slice()); }
  function contDoLayout(recv: any): any { return; }
  function contGetLayout(recv: any): any { return compStateOf(recv).layout; }
  function contSetLayout(recv: any, m: any): any { compStateOf(recv).layout = m | 0; }
  function contIsAncestorOf(recv: any, c: any): any {
    let cur = c;
    let guard = 0;
    while (cur !== 0 && guard++ < 1000) {
      cur = compStateOf(cur).parent;
      if (cur === recv) return 1;
    }
    return 0;
  }
  // ---- Graphics methods -------------------------------------------------------
  function gfxDrawLine(recv: any, x0: any, y0: any, x1: any, y1: any): any { const s = gfxStateOf(recv); gfxLineImpl(s, x0 | 0, y0 | 0, x1 | 0, y1 | 0, s.argb); }
  function gfxDrawRect(recv: any, x: any, y: any, w: any, h: any): any { const s = gfxStateOf(recv); gfxRectImpl(s, x, y, w, h, s.argb); }
  function gfxFillRect(recv: any, x: any, y: any, w: any, h: any): any { const s = gfxStateOf(recv); gfxFillRectImpl(s, x, y, w, h, s.argb); }
  function gfxClearRect(recv: any, x: any, y: any, w: any, h: any): any { const s = gfxStateOf(recv); gfxFillRectImpl(s, x, y, w, h, 0); }
  function gfxDrawOval(recv: any, x: any, y: any, w: any, h: any): any { const s = gfxStateOf(recv); gfxOvalImpl(s, x, y, w, h, s.argb); }
  function gfxFillOval(recv: any, x: any, y: any, w: any, h: any): any { const s = gfxStateOf(recv); gfxOvalFillImpl(s, x, y, w, h, s.argb); }
  function gfxDrawArc(recv: any, x: any, y: any, w: any, h: any, start: any, extent: any): any { const s = gfxStateOf(recv); gfxArcImpl(s, x, y, w, h, start, extent, s.argb, false); }
  function gfxFillArc(recv: any, x: any, y: any, w: any, h: any, start: any, extent: any): any { const s = gfxStateOf(recv); gfxArcImpl(s, x, y, w, h, start, extent, s.argb, true); }
  function gfxDrawString(recv: any, str: any, x: any, y: any): any { return; }
  function gfxDrawStringF(recv: any, str: any, x: any, y: any): any { return; }
  function gfxFillPolygon(recv: any, xs: any, ys: any, n: any): any {
    const s = gfxStateOf(recv);
    const xa = readIntArray(xs), ya = readIntArray(ys);
    const pts: any[] = [];
    for (let i = 0; i < Math.min(n | 0, xa.length, ya.length); i++) pts.push([xa[i], ya[i]]);
    gfxPolygonImpl(s, pts, s.argb, true);
  }
  function gfxDrawPolygon(recv: any, xs: any, ys: any, n: any): any {
    const s = gfxStateOf(recv);
    const xa = readIntArray(xs), ya = readIntArray(ys);
    const pts: any[] = [];
    for (let i = 0; i < Math.min(n | 0, xa.length, ya.length); i++) pts.push([xa[i], ya[i]]);
    gfxPolygonImpl(s, pts, s.argb, false);
  }
  function gfxDrawPolygonObj(recv: any, p: any): any { return; }
  function gfxFillPolygonObj(recv: any, p: any): any { return; }
  function gfxCopyArea(recv: any, x: any, y: any, w: any, h: any, dx: any, dy: any): any {
    const s = gfxStateOf(recv);
    if (!s.img) return;
    const bs = HK.get(s.img);
    if (!bs || bs.kind !== "bufimg") return;
    const cw = w | 0, ch = h | 0;
    const tmp: any[] = [];
    for (let yy = 0; yy < ch; yy++) { tmp.push([]); for (let xx = 0; xx < cw; xx++) { const sx = (x | 0) + xx, sy = (y | 0) + yy; tmp[yy].push(sx >= 0 && sy >= 0 && sx < bs.w && sy < bs.h ? bs.px[sy * bs.w + sx] | 0 : 0); } }
    for (let yy = 0; yy < ch; yy++) for (let xx = 0; xx < cw; xx++) gfxPlot(s, (x | 0) + xx + (dx | 0), (y | 0) + yy + (dy | 0), tmp[yy][xx]);
  }
  function gfxSetColor(recv: any, c: any): any {
    const s = gfxStateOf(recv);
    if (c === 0) { raiseExc("java/lang/NullPointerException"); return; }
    s.colorPtr = c;
    s.argb = readI32(c + 8) | 0;
    s.xor = 0;
  }
  function gfxGetColor(recv: any): any {
    const s = gfxStateOf(recv);
    if (!s.colorPtr) s.colorPtr = allocColor(s.argb);
    return s.colorPtr;
  }
  function gfxSetPaintMode(recv: any): any { gfxStateOf(recv).xor = 0; }
  function gfxSetXORMode(recv: any, c: any): any { const s = gfxStateOf(recv); s.xor = c === 0 ? 0 : readI32(c + 8) | 0; }
  function gfxSetFont(recv: any, f: any): any { gfxStateOf(recv).font = f | 0; }
  function gfxGetFont(recv: any): any { const s = gfxStateOf(recv); if (!s.font) s.font = allocShell("java/awt/Font", CID.OBJECT); return s.font; }
  function gfxGetClipBounds(recv: any): any {
    const s = gfxStateOf(recv);
    if (s.clip) return allocRectangle(s.clip.x, s.clip.y, s.clip.w, s.clip.h);
    const bs = s.img ? HK.get(s.img) : null;
    if (bs && bs.kind === "bufimg") return allocRectangle(0, 0, bs.w, bs.h);
    return allocRectangle(0, 0, 0, 0);
  }
  function gfxGetClip(recv: any): any { return gfxGetClipBounds(recv); }
  function gfxClipIntersect(s: any, x: any, y: any, w: any, h: any): any {
    const r = { x: x | 0, y: y | 0, w: w | 0, h: h | 0 };
    if (!s.clip) { s.clip = r; return; }
    const x0 = Math.max(s.clip.x, r.x), y0 = Math.max(s.clip.y, r.y);
    const x1 = Math.min(s.clip.x + s.clip.w, r.x + r.w), y1 = Math.min(s.clip.y + s.clip.h, r.y + r.h);
    s.clip = { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
  }
  function gfxClipRect(recv: any, x: any, y: any, w: any, h: any): any { gfxClipIntersect(gfxStateOf(recv), x, y, w, h); }
  function gfxSetClipXYWH(recv: any, x: any, y: any, w: any, h: any): any { gfxStateOf(recv).clip = { x: x | 0, y: y | 0, w: w | 0, h: h | 0 }; }
  function gfxSetClipShape(recv: any, shape: any): any { gfxStateOf(recv).clip = null; }
  function gfxTranslate(recv: any, x: any, y: any): any { const s = gfxStateOf(recv); s.tx += x | 0; s.ty += y | 0; }
  function gfxCreate(recv: any): any {
    const s = gfxStateOf(recv);
    const p = gfxNew(s.img);
    const ns = gfxStateOf(p);
    ns.argb = s.argb; ns.colorPtr = s.colorPtr; ns.xor = s.xor; ns.font = s.font;
    ns.clip = s.clip ? { x: s.clip.x, y: s.clip.y, w: s.clip.w, h: s.clip.h } : null;
    ns.tx = s.tx; ns.ty = s.ty;
    return p;
  }
  function gfxCreateXYWH(recv: any, x: any, y: any, w: any, h: any): any {
    const p = gfxCreate(recv);
    gfxClipIntersect(gfxStateOf(p), x, y, w, h);
    return p;
  }
  function gfxDispose(recv: any): any { return; }
  function gfxFinalize(recv: any): any { return; }
  function gfxGetTransform(recv: any): any { const s = gfxStateOf(recv); return s.xform ? s.xform : allocShell("java/awt/geom/AffineTransform", 96); }
  function gfxSetTransform(recv: any, t: any): any { gfxStateOf(recv).xform = t | 0; }
  function gfxGetStroke(recv: any): any { return gfxStateOf(recv).stroke; }
  function gfxSetStroke(recv: any, st: any): any { gfxStateOf(recv).stroke = st | 0; }
  function gfxSetRenderingHint(recv: any, k: any, v: any): any { gfxStateOf(recv).hints.set(k, v); }
  function gfxGetRenderingHint(recv: any, k: any): any { const v = gfxStateOf(recv).hints.get(k); return v === undefined ? 0 : v; }
  function gfxDrawImage5(recv: any, img: any, x: any, y: any, obs: any): any { return gfxDrawImageImpl(recv, img, [x, y, obs]); }
  function gfxDrawImage6(recv: any, img: any, x: any, y: any, c: any, obs: any): any { return gfxDrawImageImpl(recv, img, [x, y, c, obs]); }
  function gfxDrawImage7(recv: any, img: any, x: any, y: any, w: any, h: any, obs: any): any { return gfxDrawImageImpl(recv, img, [x, y, w, h, obs]); }
  function gfxDrawImage8(recv: any, img: any, x: any, y: any, w: any, h: any, c: any, obs: any): any { return gfxDrawImageImpl(recv, img, [x, y, w, h, c, obs]); }
  function gfxDrawImage9(recv: any, img: any, a: any, b: any, c: any, d: any, e: any, f: any, obs: any): any { return gfxDrawImageImpl(recv, img, [a, b, c, d, e, f, obs]); }
  function gfxDrawImage10(recv: any, img: any, a: any, b: any, c: any, d: any, e: any, f: any, g: any, obs: any): any { return gfxDrawImageImpl(recv, img, [a, b, c, d, e, f, g, obs]); }
  function gfxDrawImage11(recv: any, img: any, a: any, b: any, c: any, d: any, e: any, f: any, g: any, h: any, obs: any): any { return gfxDrawImageImpl(recv, img, [a, b, c, d, e, f, g, h, obs]); }
  function gfxDrawImage12(recv: any, img: any, a: any, b: any, c: any, d: any, e: any, f: any, g: any, h: any, col: any, obs: any): any { return gfxDrawImageImpl(recv, img, [a, b, c, d, e, f, g, h, col, obs]); }
  function gfxDrawImageObs(recv: any, img: any, x: any, y: any, obs: any): any { return gfxDrawImageImpl(recv, img, [x, y, obs]); }
  function gfxDrawRenderedImage(recv: any, img: any, t: any): any { return; }
  function gfxDrawRenderedImageObs(recv: any, img: any, t: any, obs: any): any { return img !== 0 && readI32(img) === cidOf("java/awt/image/BufferedImage", 78) ? 1 : 0; }
  function gfxRotate(recv: any, a: any): any { return; }
  function gfxRotateXY(recv: any, a: any, x: any, y: any): any { return; }
  function gfxScale(recv: any, x: any, y: any): any { return; }
  function gfxShear(recv: any, x: any, y: any): any { return; }
  function gfxTransform(recv: any, t: any): any { const s = gfxStateOf(recv); if (t !== 0) s.xform = t; }
  function gfxSetComposite(recv: any, c: any): any { return; }
  function gfxSetPaint(recv: any, p: any): any { return; }
  function gfxFillShape(recv: any, sh: any): any { return; }
  function gfxDrawShape(recv: any, sh: any): any { return; }
  // ---- MouseInfo / PointerInfo / Robot methods ------------------------------
  function mouseInfoGetPtrInfo(): any { return ptrInfoNew(allocPoint(0, 0), 0); }
  function mouseInfoGetNumButtons(): any { return 1; }
  function mouseInfoGetNumberOfButtons(): any { return 1; }
  function ptrInfoInit(recv: any, pt: any, dev: any): any { writeI32(recv + 8, pt | 0); writeI32(recv + 12, dev | 0); }
  function ptrInfoGetPoint(recv: any): any { const p = readI32(recv + 8); return p === 0 ? allocPoint(0, 0) : p; }
  function ptrInfoGetDeviceNumber(recv: any): any { return readI32(recv + 12); }
  function robotInit(recv: any): any { robotStateOf(recv); }
  function robotInitGC(recv: any, gc: any): any { robotStateOf(recv); }
  function robotCreateScreenCapture(recv: any, r: any): any {
    const f = r === 0 ? [0, 0, 0, 0] : rectFields(r);
    return biNewImage(Math.max(1, f[2] | 0), Math.max(1, f[3] | 0), 2);
  }
  function robotGetPixelColor(recv: any, x: any, y: any): any { return allocColor(0xff000000); }
  function robotMouseMove(recv: any, x: any, y: any): any { return; }
  function robotMousePress(recv: any, b: any): any { return; }
  function robotMouseRelease(recv: any, b: any): any { return; }
  function robotMouseWheel(recv: any, n: any): any { return; }
  function robotKeyPress(recv: any, c: any): any { return; }
  function robotKeyRelease(recv: any, c: any): any { return; }
  function robotDelay(recv: any, ms: any): any { return; }
  function robotIsAutoDelay(recv: any): any { return robotStateOf(recv).autoDelay > 0 ? 1 : 0; }
  function robotSetAutoDelay(recv: any, ms: any): any { robotStateOf(recv).autoDelay = ms | 0; }
  function robotSetAutoWaitForIdle(recv: any, v: any): any { robotStateOf(recv).autoWait = v !== 0; }
  function robotWaitForIdle(recv: any): any { return; }
  function robotGetAutoDelay(recv: any): any { return robotStateOf(recv).autoDelay; }
  function robotGetAutoWaitForIdle(recv: any): any { return robotStateOf(recv).autoWait ? 1 : 0; }
  // ---- JOptionPane methods --------------------------------------------------
  function optPaneInit(recv: any): any { optPaneStateOf(recv); }
  function optPaneInitMsg(recv: any, m: any): any { optPaneStateOf(recv).message = m | 0; }
  function optPaneInitMsgType(recv: any, m: any, t: any): any { const s = optPaneStateOf(recv); s.message = m | 0; s.messageType = t | 0; }
  function optPaneInitMsgTypeT(recv: any, m: any, title: any, t: any): any { const s = optPaneStateOf(recv); s.message = m | 0; s.messageType = t | 0; }
  function optPaneInitFull(recv: any, m: any, title: any, t1: any, t2: any, icon: any, opts: any): any {
    const s = optPaneStateOf(recv);
    s.message = m | 0; s.messageType = t1 | 0; s.optionType = t2 | 0; s.options = opts | 0;
  }
  function optPaneShowMsg(parent: any, m: any): any { return; }
  function optPaneShowMsg4(parent: any, m: any, title: any, t: any): any { return; }
  function optPaneShowMsgIcon(parent: any, m: any, title: any, t: any, icon: any): any { return; }
  function optPaneShowMsgOpt(parent: any, m: any, title: any, t: any, opts: any, init: any): any { return; }
  function optPaneShowConfirm(parent: any, m: any): any { return 0; }
  function optPaneShowConfirmIO(parent: any, m: any, title: any, t: any): any { return 0; }
  function optPaneShowConfirmIOOpt(parent: any, m: any, title: any, t: any, ot: any): any { return 0; }
  function optPaneShowConfirmIOOptT(parent: any, m: any, title: any, t: any, ot: any, opts: any): any { return 0; }
  function optPaneShowInput(parent: any, m: any): any { return allocStringFromJs(""); }
  function optPaneShowInputSel(parent: any, m: any, x: any): any { return allocStringFromJs(""); }
  function optPaneShowInput4(parent: any, m: any, title: any, t: any): any { return allocStringFromJs(""); }
  function optPaneShowInputOpt(parent: any, m: any, opts: any, title: any, t: any): any { return allocStringFromJs(""); }
  function optPaneShowInputOptObj(parent: any, m: any, opts: any, title: any, t: any, init: any): any { return allocStringFromJs(""); }
  function optPaneShowOption(parent: any, m: any, title: any, t1: any, t2: any, icon: any, opts: any, init: any): any { return 0; }
  function optPaneCreateDialog(parent: any, title: any): any { return allocShell("javax/swing/JDialog", CID.OBJECT); }
  function optPaneCreateDialogT(parent: any, title: any, x: any, y: any): any { return allocShell("javax/swing/JDialog", CID.OBJECT); }
  function optPaneGetValue(recv: any): any { return optPaneStateOf(recv).value; }
  function optPaneGetOptions(recv: any): any { return optPaneStateOf(recv).options; }
  function optPaneGetInitialValue(recv: any): any { return optPaneStateOf(recv).initial; }
  function optPaneSetValue(recv: any, v: any): any { optPaneStateOf(recv).value = v | 0; }
  function optPaneSetOptions(recv: any, o: any): any { optPaneStateOf(recv).options = o | 0; }
  function optPaneSetInitialValue(recv: any, v: any): any { optPaneStateOf(recv).initial = v | 0; }
  function optPaneGetMessage(recv: any): any { return optPaneStateOf(recv).message; }
  function optPaneSetMessage(recv: any, m: any): any { optPaneStateOf(recv).message = m | 0; }
  function optPaneGetMessageType(recv: any): any { return optPaneStateOf(recv).messageType; }
  function optPaneSetMessageType(recv: any, t: any): any { optPaneStateOf(recv).messageType = t | 0; }
  function optPaneGetOptionType(recv: any): any { return optPaneStateOf(recv).optionType; }
  function optPaneSetOptionType(recv: any, t: any): any { optPaneStateOf(recv).optionType = t | 0; }
  // ---- UIManager methods ------------------------------------------------------
  function uiMgrGet(k: any): any { return uiMgrStored(k); }
  function uiMgrGet2(k: any, loc: any): any { return uiMgrStored(k); }
  function uiMgrGetBoolean(k: any): any { return uiMgrUnboxBool(uiMgrStored(k)); }
  function uiMgrGetBoolean2(k: any, loc: any): any { return uiMgrUnboxBool(uiMgrStored(k)); }
  function uiMgrGetInt(k: any): any { return uiMgrUnboxI32(uiMgrStored(k)); }
  function uiMgrGetInt2(k: any, loc: any): any { return uiMgrUnboxI32(uiMgrStored(k)); }
  function uiMgrGetString(k: any): any { return uiMgrStored(k); }
  function uiMgrGetString2(k: any, loc: any): any { return uiMgrStored(k); }
  function uiMgrGetColor(k: any): any { return uiMgrStored(k); }
  function uiMgrGetColor2(k: any, loc: any): any { return uiMgrStored(k); }
  function uiMgrGetFont(k: any): any { return uiMgrStored(k); }
  function uiMgrGetFont2(k: any, loc: any): any { return uiMgrStored(k); }
  function uiMgrGetIcon(k: any): any { return uiMgrStored(k); }
  function uiMgrGetIcon2(k: any, loc: any): any { return uiMgrStored(k); }
  function uiMgrGetBorder(k: any): any { return uiMgrStored(k); }
  function uiMgrGetBorder2(k: any, loc: any): any { return uiMgrStored(k); }
  function uiMgrPut(k: any, v: any): any {
    const key = uiMgrKey(k);
    const prev = uiMgrValues.get(key);
    if (v === 0) uiMgrValues.delete(key);
    else uiMgrValues.set(key, v);
    return prev === undefined ? 0 : prev;
  }
  function uiMgrGetDefaults(): any {
    if (!uiDefaultsObj) uiDefaultsObj = allocShell("javax/swing/UIDefaults", CID.OBJECT);
    return uiDefaultsObj;
  }
  function uiMgrGetInstalledLookAndFeels(): any { return allocRefArray(uiMgrLafInfos().slice()); }
  function uiMgrGetLookAndFeel(): any {
    if (!uiLafObj) uiLafObj = allocShell("javax/swing/LookAndFeel", CID.OBJECT);
    return uiLafObj;
  }
  function uiMgrSetLookAndFeelS(n: any): any { return; }
  function uiMgrSetLookAndFeelC(f: any): any { return; }
  function uiMgrGetSystemLookAndFeelClassName(): any { return allocStringFromJs("javax.swing.plaf.metal.MetalLookAndFeel"); }
  function uiMgrGetCrossPlatformLookAndFeelClassName(): any { return allocStringFromJs("javax.swing.plaf.metal.MetalLookAndFeel"); }
  function lafInfoGetName(recv: any): any { const s = HK.get(recv); return allocStringFromJs(s && s.kind === "lafinfo" ? s.name : ""); }
  function lafInfoGetClassName(recv: any): any { const s = HK.get(recv); return allocStringFromJs(s && s.kind === "lafinfo" ? s.cls : ""); }
  // ---- BorderLayout methods (fields hgap@+8, vgap@+12 in guest memory) -------
  function borderLayoutInit(recv: any, h: any, v: any): any { writeI32(recv + 8, h | 0); writeI32(recv + 12, v | 0); }
  function borderLayoutInit0(recv: any): any { writeI32(recv + 8, 0); writeI32(recv + 12, 0); }
  function borderLayoutGetHgap(recv: any): any { return readI32(recv + 8); }
  function borderLayoutGetVgap(recv: any): any { return readI32(recv + 12); }
  function borderLayoutSetHgap(recv: any, h: any): any { writeI32(recv + 8, h | 0); }
  function borderLayoutSetVgap(recv: any, v: any): any { writeI32(recv + 12, v | 0); }
  function borderLayoutToString(recv: any): any { return allocStringFromJs("java.awt.BorderLayout[hgap=" + readI32(recv + 8) + ",vgap=" + readI32(recv + 12) + "]"); }
  function blAdd(recv: any, c: any, constraint: any): any {
    const s = st(recv, () => ({ kind: "borderlayout", cons: new Map() }));
    if (!s.cons) s.cons = new Map();
    s.cons.set(c, constraint);
  }
  function blMinSize(recv: any, cont: any): any { return allocDimension(0, 0); }
  function blPrefSize(recv: any, cont: any): any { return allocDimension(0, 0); }
  // ---- JFileChooser methods ---------------------------------------------------
  function chooserInit(recv: any): any { chooserStateOf(recv); }
  function chooserInitPath(recv: any, p: any): any {
    const s = chooserStateOf(recv);
    if (p !== 0) s.currentDir = fileAlloc(vfsAbs(readString(p)), readString(p));
  }
  function chooserInitFile(recv: any, f: any): any { if (f !== 0) chooserStateOf(recv).currentDir = f; }
  function chooserInitView(recv: any, v: any): any { chooserStateOf(recv).view = v | 0; }
  function chooserShowOpenDialog(recv: any, parent: any): any { return 0; }
  function chooserShowSaveDialog(recv: any, parent: any): any { return 0; }
  function chooserShowDialog(recv: any, parent: any, title: any): any { return 0; }
  function chooserGetSelectedFile(recv: any): any {
    const s = chooserStateOf(recv);
    return s.selectedFile | 0;
  }
  function chooserSetSelectedFile(recv: any, f: any): any { chooserStateOf(recv).selectedFile = f | 0; }
  function chooserGetSelectedFiles(recv: any): any { return allocRefArray([chooserGetSelectedFile(recv)]); }
  function chooserSetSelectedFiles(recv: any, arr: any): any {
    const s = chooserStateOf(recv);
    if (arr === 0 || readI32(arr + 4) === 0) { s.selectedFile = 0; return; }
    s.selectedFile = readI32(arr + 12);
  }
  function chooserGetCurrentDirectory(recv: any): any {
    const s = chooserStateOf(recv);
    if (!s.currentDir) s.currentDir = chooserDefaultDir();
    return s.currentDir;
  }
  function chooserSetCurrentDirectory(recv: any, f: any): any { chooserStateOf(recv).currentDir = f | 0; }
  function chooserGetFileFilter(recv: any): any { return chooserStateOf(recv).filter; }
  function chooserSetFileFilter(recv: any, f: any): any { chooserStateOf(recv).filter = f | 0; }
  function chooserGetFileSelectionMode(recv: any): any { return chooserStateOf(recv).mode; }
  function chooserSetFileSelectionMode(recv: any, m: any): any { chooserStateOf(recv).mode = m | 0; }
  function chooserIsMultiSelectionEnabled(recv: any): any { return chooserStateOf(recv).multi ? 1 : 0; }
  function chooserSetMultiSelectionEnabled(recv: any, v: any): any { chooserStateOf(recv).multi = v !== 0; }
  function chooserGetDialogTitle(recv: any): any { return allocStringFromJs(chooserStateOf(recv).title); }
  function chooserSetDialogTitle(recv: any, t: any): any { chooserStateOf(recv).title = t === 0 ? "" : readString(t); }
  function chooserGetDialogType(recv: any): any { return chooserStateOf(recv).dialogType; }
  function chooserSetDialogType(recv: any, t: any): any { chooserStateOf(recv).dialogType = t | 0; }
  function chooserApproveSelection(recv: any): any { return; }
  function chooserCancelSelection(recv: any): any { return; }
  function chooserRescanCurrentDirectory(recv: any): any { return; }
  function chooserSetFileView(recv: any, v: any): any { chooserStateOf(recv).view = v | 0; }
  function chooserGetFileView(recv: any): any { return chooserStateOf(recv).view; }
  function chooserEnsuredSelectedFileIsValid(recv: any): any { return 1; }
  function chooserGetAccessory(recv: any): any { return chooserStateOf(recv).accessory; }
  function chooserSetAccessory(recv: any, a: any): any { chooserStateOf(recv).accessory = a | 0; }
  function chooserGetUI(recv: any): any { return 0; }
  function chooserGetUIClassID(recv: any): any { return allocStringFromJs("FileChooserUI"); }
  function chooserGetAcceptAll(recv: any): any { return fnfMake(0, allocStringFromJs("All Files")); }
  // ---- FileNameExtensionFilter methods -----------------------------------------
  function fnFilterInit(recv: any, exts: any): any {
    const s = fnfStateOf(recv);
    const raw = readStringArray(exts);
    s.exts = [];
    for (const e of raw) if (e !== null) s.exts.push(String(e).toLowerCase());
    s.desc = fnfDefaultDesc(s.exts);
  }
  function fnFilterInitDesc(recv: any, desc: any, exts: any): any {
    const s = fnfStateOf(recv);
    const raw = readStringArray(exts);
    s.exts = [];
    for (const e of raw) if (e !== null) s.exts.push(String(e).toLowerCase());
    s.desc = desc === 0 ? fnfDefaultDesc(s.exts) : readString(desc);
  }
  function fnFilterAccept(recv: any, f: any): any {
    const s = fnfStateOf(recv);
    if (f === 0) return 0;
    const rec = fileRecOf(f);
    if (vfsDirs.has(rec.path)) return 1;
    if (!s.exts || s.exts.length === 0) return 1;
    const name = dispBase(fileDisp(f));
    const dot = name.lastIndexOf(".");
    if (dot < 0) return 0;
    const ext = name.slice(dot + 1).toLowerCase();
    return s.exts.indexOf(ext) >= 0 ? 1 : 0;
  }
  function fnFilterGetDescription(recv: any): any { return allocStringFromJs(fnfStateOf(recv).desc); }
  function fnFilterGetExtensions(recv: any): any { return allocStringArrayFromJs(fnfStateOf(recv).exts.slice()); }
  function fnFilterSetExtensions(recv: any, exts: any): any {
    const s = fnfStateOf(recv);
    const raw = readStringArray(exts);
    s.exts = [];
    for (const e of raw) if (e !== null) s.exts.push(String(e).toLowerCase());
  }
  function fnFilterSetDescription(recv: any, d: any): any { fnfStateOf(recv).desc = d === 0 ? "" : readString(d); }
  // ---- SwingUtilities methods ---------------------------------------------------
  function swingIsEventDispatchThread(): any { return 1; }
  function swingValueOfBool(v: any): any { return allocStringFromJs(v !== 0 ? "true" : "false"); }
  function swingConvertPointXY(comp: any, x: any, y: any, sin: any): any { return allocPoint(x | 0, y | 0); }
  function swingIdentityPoint1st(a: any, b: any): any { return a; }
  function swingIdentityPoint2nd(a: any, b: any): any { return b; }
  function swingGetWindowAncestor(c: any): any { return 0; }
  // ---- Color methods (value@+8 in guest memory) --------------------------------
  function colorInit(recv: any, rgb: any): any { writeI32(recv + 8, ((0xff000000 | (rgb & 0xffffff)) | 0)); }
  function colorInitRGB(recv: any, r: any, g: any, b: any): any {
    const rr = colorComp255(r, String(r | 0)), gg = colorComp255(g, String(g | 0)), bb = colorComp255(b, String(b | 0));
    writeI32(recv + 8, (0xff000000 | (rr << 16) | (gg << 8) | bb) | 0);
  }
  function colorInitRGBA(recv: any, r: any, g: any, b: any, a: any): any {
    const rr = colorComp255(r, String(r | 0)), gg = colorComp255(g, String(g | 0)), bb = colorComp255(b, String(b | 0)), aa = colorComp255(a, String(a | 0));
    writeI32(recv + 8, ((aa << 24) | (rr << 16) | (gg << 8) | bb) | 0);
  }
  function colorInitF(recv: any, r: any, g: any, b: any): any {
    writeI32(recv + 8, (0xff000000 | (cf255(r) << 16) | (cf255(g) << 8) | cf255(b)) | 0);
  }
  function colorInitF4(recv: any, r: any, g: any, b: any, a: any): any {
    writeI32(recv + 8, ((cf255(a) << 24) | (cf255(r) << 16) | (cf255(g) << 8) | cf255(b)) | 0);
  }
  function colorInitHSB4(recv: any, h: any, s: any, b: any, a: any): any {
    const v = hsbToRgb(h, s, b);
    const aa = colorComp255(a, String(a | 0));
    writeI32(recv + 8, (((aa << 24) | (v & 0xffffff)) | 0));
  }
  function colorInitHex(recv: any, rgb: any, hasAlpha: any): any {
    writeI32(recv + 8, (hasAlpha !== 0 ? rgb | 0 : (0xff000000 | (rgb & 0xffffff)) | 0));
  }
  function colorGetRGB(recv: any): any { return readI32(recv + 8) | 0; }
  function colorGetRed(recv: any): any { return (readI32(recv + 8) >> 16) & 0xff; }
  function colorGetGreen(recv: any): any { return (readI32(recv + 8) >> 8) & 0xff; }
  function colorGetBlue(recv: any): any { return readI32(recv + 8) & 0xff; }
  function colorGetAlpha(recv: any): any { return (readI32(recv + 8) >>> 24) & 0xff; }
  function colorBrighter(recv: any): any {
    const v = readI32(recv + 8) | 0;
    let r = (v >> 16) & 0xff, g = (v >> 8) & 0xff, b = v & 0xff;
    const a = (v >>> 24) & 0xff;
    if (r === 0 && g === 0 && b === 0) { r = 3; g = 3; b = 3; }
    else {
      if (r > 0 && r < 3) r = 3;
      if (g > 0 && g < 3) g = 3;
      if (b > 0 && b < 3) b = 3;
      r = Math.min(255, Math.floor(r / 0.7));
      g = Math.min(255, Math.floor(g / 0.7));
      b = Math.min(255, Math.floor(b / 0.7));
    }
    return allocColor(((a << 24) | (r << 16) | (g << 8) | b) | 0);
  }
  function colorDarker(recv: any): any {
    const v = readI32(recv + 8) | 0;
    const r = Math.floor(((v >> 16) & 0xff) * 0.7), g = Math.floor(((v >> 8) & 0xff) * 0.7), b = Math.floor((v & 0xff) * 0.7);
    const a = (v >>> 24) & 0xff;
    return allocColor(((a << 24) | (r << 16) | (g << 8) | b) | 0);
  }
  function colorEquals(recv: any, o: any): any {
    if (o === 0) return 0;
    if (readI32(o) !== cidOf("java/awt/Color", 90)) return 0;
    return readI32(recv + 8) === readI32(o + 8) ? 1 : 0;
  }
  function colorHashCode(recv: any): any { return readI32(recv + 8) | 0; }
  function colorToString(recv: any): any {
    return allocStringFromJs("java.awt.Color[r=" + colorGetRed(recv) + ",g=" + colorGetGreen(recv) + ",b=" + colorGetBlue(recv) + "]");
  }
  function colorGetHSBColor(h: any, s: any, b: any): any { return allocColor(hsbToRgb(h, s, b)); }
  function colorHSBtoRGB(h: any, s: any, b: any): any { return hsbToRgb(h, s, b) | 0; }
  function colorDecode(strPtr: any): any {
    const str = strPtr === 0 ? "" : readString(strPtr);
    const named = colorFromName(str);
    if (named !== null) return allocColor(named);
    let t = str.trim();
    let radix = 10;
    if (t.startsWith("#")) { radix = 16; t = t.slice(1); }
    else if (t.startsWith("0x") || t.startsWith("0X")) { radix = 16; t = t.slice(2); }
    else if (t.startsWith("0") && t.length > 1) { radix = 8; }
    const parsed = parseInt(t, radix);
    if (Number.isNaN(parsed)) {
      raiseExcMsg("java/lang/NumberFormatException", "For input string: \"" + str + "\"");
      return allocColor(0xff000000);
    }
    return allocColor((parsed | 0) | (radix === 10 && (parsed >>> 24) === 0 ? 0xff000000 : 0));
  }
  function colorGetColor(namePtr: any): any {
    const v = colorFromName(namePtr === 0 ? null : readString(namePtr));
    return v === null ? 0 : allocColor(v);
  }
  function colorGetColorDef(namePtr: any, def: any): any {
    const v = colorFromName(namePtr === 0 ? null : readString(namePtr));
    return v === null ? def : allocColor(v);
  }
  function colorGetColorSpace(recv: any): any { return allocShell("java/awt/color/ColorSpace", CID.OBJECT); }
  function colorGetTransparency(recv: any): any {
    const a = colorGetAlpha(recv);
    return a === 255 ? 1 : a === 0 ? 2 : 3;
  }
  function colorComponents4(recv: any): any {
    const v = readI32(recv + 8) | 0;
    return [((v >> 16) & 0xff) / 255, ((v >> 8) & 0xff) / 255, (v & 0xff) / 255, ((v >>> 24) & 0xff) / 255];
  }
  function colorFillFloats(recv: any, arr: any): any {
    const comps = colorComponents4(recv);
    if (arr === 0) return allocFloatArray(comps);
    const len = readI32(arr + 4);
    const d = dv();
    for (let i = 0; i < Math.min(4, len); i++) d.setFloat32(arr + 12 + i * 4, comps[i], true);
    return arr;
  }
  function colorGetComponents(recv: any, cs: any): any { return allocFloatArray(colorComponents4(recv)); }
  function colorGetRGBComponents(recv: any): any { return allocFloatArray(colorComponents4(recv)); }
  function colorGetRGBColorComponents(recv: any, arr: any): any { return colorFillFloats(recv, arr); }
  function colorGetRGBColorComponentsCS(recv: any, cs: any, arr: any): any { return colorFillFloats(recv, arr); }
  function colorRGBtoHSB(r: any, g: any, b: any, arr: any): any {
    const rr = colorComp255(r, String(r | 0)), gg = colorComp255(g, String(g | 0)), bb = colorComp255(b, String(b | 0));
    const hsb = rgbToHsb(rr, gg, bb);
    if (arr === 0) return allocFloatArray(hsb);
    const len = readI32(arr + 4);
    const d = dv();
    for (let i = 0; i < Math.min(3, len); i++) d.setFloat32(arr + 12 + i * 4, hsb[i], true);
    return arr;
  }
  // ---- Rectangle methods --------------------------------------------------------
  function rectInit(recv: any): any { writeI32(recv + 8, 0); writeI32(recv + 12, 0); writeI32(recv + 16, 0); writeI32(recv + 20, 0); }
  function rectInit4(recv: any, x: any, y: any, w: any, h: any): any { writeI32(recv + 8, x | 0); writeI32(recv + 12, y | 0); writeI32(recv + 16, w | 0); writeI32(recv + 20, h | 0); }
  function rectInitRect(recv: any, r: any): any { if (r !== 0) { const f = rectFields(r); rectInit4(recv, f[0], f[1], f[2], f[3]); } }
  function rectInitPD(recv: any, p: any, d: any): any {
    const px = p === 0 ? 0 : readI32(p + 8), py = p === 0 ? 0 : readI32(p + 12);
    const dw = d === 0 ? 0 : readI32(d + 8), dh = d === 0 ? 0 : readI32(d + 12);
    rectInit4(recv, px, py, dw, dh);
  }
  function rectInitPt(recv: any, p: any): any {
    const px = p === 0 ? 0 : readI32(p + 8), py = p === 0 ? 0 : readI32(p + 12);
    rectInit4(recv, px, py, 0, 0);
  }
  function rectInitDim(recv: any, d: any): any {
    const dw = d === 0 ? 0 : readI32(d + 8), dh = d === 0 ? 0 : readI32(d + 12);
    rectInit4(recv, 0, 0, dw, dh);
  }
  function rectToString(recv: any): any {
    const f = rectFields(recv);
    return allocStringFromJs("java.awt.Rectangle[x=" + f[0] + ",y=" + f[1] + ",width=" + f[2] + ",height=" + f[3] + "]");
  }
  function rectEquals(recv: any, o: any): any {
    if (o === 0 || readI32(o) !== cidOf("java/awt/Rectangle", 95)) return 0;
    const a = rectFields(recv), b = rectFields(o);
    return a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3] ? 1 : 0;
  }
  function rectHashCode(recv: any): any {
    const f = rectFields(recv);
    let h = f[0] | 0;
    h = (31 * h + f[1]) | 0;
    h = (31 * h + f[2]) | 0;
    h = (31 * h + f[3]) | 0;
    return h;
  }
  function rectGetSize(recv: any): any { const f = rectFields(recv); return allocDimension(f[2], f[3]); }
  function rectGetLocation(recv: any): any { const f = rectFields(recv); return allocPoint(f[0], f[1]); }
  function rectGetBounds(recv: any): any { const f = rectFields(recv); return allocRectangle(f[0], f[1], f[2], f[3]); }
  function rectGetCenterPoint(recv: any): any { const f = rectFields(recv); return allocPoint(f[0] + (f[2] / 2) | 0, f[1] + (f[3] / 2) | 0); }
  function rectSetBounds4(recv: any, x: any, y: any, w: any, h: any): any { rectInit4(recv, x, y, w, h); }
  function rectSetBoundsRect(recv: any, r: any): any { if (r !== 0) { const f = rectFields(r); rectInit4(recv, f[0], f[1], f[2], f[3]); } }
  function rectSetLocationXY(recv: any, x: any, y: any): any { writeI32(recv + 8, x | 0); writeI32(recv + 12, y | 0); }
  function rectSetLocationPt(recv: any, p: any): any { if (p !== 0) { writeI32(recv + 8, readI32(p + 8)); writeI32(recv + 12, readI32(p + 12)); } }
  function rectSetSizeWH(recv: any, w: any, h: any): any { writeI32(recv + 16, w | 0); writeI32(recv + 20, h | 0); }
  function rectSetSizeDim(recv: any, d: any): any { if (d !== 0) { writeI32(recv + 16, readI32(d + 8)); writeI32(recv + 20, readI32(d + 12)); } }
  function rectTranslate(recv: any, dx: any, dy: any): any { writeI32(recv + 8, (readI32(recv + 8) + (dx | 0)) | 0); writeI32(recv + 12, (readI32(recv + 12) + (dy | 0)) | 0); }
  function rectGrow(recv: any, h: any, v: any): any {
    writeI32(recv + 8, (readI32(recv + 8) - (h | 0)) | 0);
    writeI32(recv + 12, (readI32(recv + 12) - (v | 0)) | 0);
    writeI32(recv + 16, (readI32(recv + 16) + 2 * (h | 0)) | 0);
    writeI32(recv + 20, (readI32(recv + 20) + 2 * (v | 0)) | 0);
  }
  function rectContainsXY(recv: any, x: any, y: any): any {
    const f = rectFields(recv);
    return f[2] > 0 && f[3] > 0 && (x | 0) >= f[0] && (y | 0) >= f[1] && (x | 0) < f[0] + f[2] && (y | 0) < f[1] + f[3] ? 1 : 0;
  }
  function rectContainsPt(recv: any, p: any): any { if (p === 0) return 0; return rectContainsXY(recv, readI32(p + 8), readI32(p + 12)); }
  function rectContainsRect(recv: any, r: any): any {
    if (r === 0) return 0;
    const a = rectFields(recv), b = rectFields(r);
    return a[2] > 0 && a[3] > 0 && b[2] >= 0 && b[3] >= 0 && b[0] >= a[0] && b[1] >= a[1] && b[0] + b[2] <= a[0] + a[2] && b[1] + b[3] <= a[1] + a[3] ? 1 : 0;
  }
  function rectIntersects(recv: any, r: any): any {
    if (r === 0) return 0;
    const a = rectFields(recv), b = rectFields(r);
    return a[2] > 0 && a[3] > 0 && b[2] > 0 && b[3] > 0 && a[0] + a[2] > b[0] && a[1] + a[3] > b[1] && a[0] < b[0] + b[2] && a[1] < b[1] + b[3] ? 1 : 0;
  }
  function rectUnion(recv: any, r: any): any {
    if (r === 0) return;
    const a = rectFields(recv), b = rectFields(r);
    const x0 = Math.min(a[0], b[0]), y0 = Math.min(a[1], b[1]);
    const x1 = Math.max(a[0] + a[2], b[0] + b[2]), y1 = Math.max(a[1] + a[3], b[1] + b[3]);
    rectInit4(recv, x0, y0, x1 - x0, y1 - y0);
  }
  function rectIntersection(recv: any, r: any): any {
    if (r === 0) return;
    const a = rectFields(recv), b = rectFields(r);
    const x0 = Math.max(a[0], b[0]), y0 = Math.max(a[1], b[1]);
    const x1 = Math.min(a[0] + a[2], b[0] + b[2]), y1 = Math.min(a[1] + a[3], b[1] + b[3]);
    rectInit4(recv, x0, y0, x1 - x0, y1 - y0);
  }
  function rectAddPt(recv: any, p: any): any {
    if (p === 0) return;
    const a = rectFields(recv);
    const px = readI32(p + 8), py = readI32(p + 12);
    const x0 = Math.min(a[0], px), y0 = Math.min(a[1], py);
    const x1 = Math.max(a[0] + a[2], px), y1 = Math.max(a[1] + a[3], py);
    rectInit4(recv, x0, y0, x1 - x0, y1 - y0);
  }
  function rectAddRect(recv: any, r: any): any { rectUnion(recv, r); }
  function rectIsEmpty(recv: any): any { const f = rectFields(recv); return f[2] <= 0 || f[3] <= 0 ? 1 : 0; }
  function rectGetX(recv: any): any { return readI32(recv + 8); }
  function rectGetY(recv: any): any { return readI32(recv + 12); }
  function rectGetWidthD(recv: any): any { return readI32(recv + 16); }
  function rectGetHeightD(recv: any): any { return readI32(recv + 20); }
  function rectGetMinX(recv: any): any { return readI32(recv + 8); }
  function rectGetMinY(recv: any): any { return readI32(recv + 12); }
  function rectGetMaxX(recv: any): any { return readI32(recv + 8) + readI32(recv + 16); }
  function rectGetMaxY(recv: any): any { return readI32(recv + 12) + readI32(recv + 20); }
  function rectGetCenterX(recv: any): any { return readI32(recv + 8) + readI32(recv + 16) / 2; }
  function rectGetCenterY(recv: any): any { return readI32(recv + 12) + readI32(recv + 20) / 2; }
  function rectSetRectD(recv: any, x: any, y: any, w: any, h: any): any { rectInit4(recv, x | 0, y | 0, w | 0, h | 0); }
  function rectSetRectR2D(recv: any, r: any): any {
    if (r !== 0 && readI32(r) === cidOf("java/awt/Rectangle", 95)) { const f = rectFields(r); rectInit4(recv, f[0], f[1], f[2], f[3]); }
  }
  function rectContainsDD(recv: any, x: any, y: any): any {
    const f = rectFields(recv);
    return f[2] > 0 && f[3] > 0 && x >= f[0] && y >= f[1] && x < f[0] + f[2] && y < f[1] + f[3] ? 1 : 0;
  }
  function rectOutOfBounds(recv: any, p: any): any { return rectContainsPt(recv, p) ? 0 : 1; }
  // ---- Insets methods -----------------------------------------------------------
  function insetsInit4(recv: any, t: any, l: any, b: any, r: any): any { writeI32(recv + 8, t | 0); writeI32(recv + 12, l | 0); writeI32(recv + 16, b | 0); writeI32(recv + 20, r | 0); }
  function insetsInit0(recv: any): any { writeI32(recv + 8, 0); writeI32(recv + 12, 0); writeI32(recv + 16, 0); writeI32(recv + 20, 0); }
  function insetsToString(recv: any): any {
    return allocStringFromJs("java.awt.Insets[top=" + readI32(recv + 8) + ",left=" + readI32(recv + 12) + ",bottom=" + readI32(recv + 16) + ",right=" + readI32(recv + 20) + "]");
  }
  function insetsClone(recv: any): any { return allocInsets(readI32(recv + 8), readI32(recv + 12), readI32(recv + 16), readI32(recv + 20)); }
  // ---- Icon methods -------------------------------------------------------------
  function iconGetWidth(recv: any): any { return 0; }
  function iconGetHeight(recv: any): any { return 0; }
  function iconPaint(recv: any, c: any, g: any, x: any, y: any): any { return; }
  // ---- AffineTransform methods ---------------------------------------------------
  function affineInit(recv: any): any { affineWrite(recv, affineIdentityM()); }
  function affineInit6D(recv: any, a: any, b: any, c: any, d: any, e: any, f: any): any { affineWrite(recv, [a, b, c, d, e, f]); }
  function affineInit4F(recv: any, a: any, b: any, c: any, d: any): any { affineWrite(recv, [a, b, 0, c, d, 0]); }
  function affineInit2D(recv: any, x: any, y: any): any { affineWrite(recv, [1, 0, x, 0, 1, y]); }
  function affineInit2F(recv: any, x: any, y: any): any { affineWrite(recv, [1, 0, x, 0, 1, y]); }
  function affineSetIdentity(recv: any): any { affineWrite(recv, affineIdentityM()); }
  function affineSetToScale(recv: any, x: any, y: any): any { affineWrite(recv, [x, 0, 0, 0, y, 0]); }
  function affineSetToScaleF(recv: any, x: any, y: any): any { affineWrite(recv, [x, 0, 0, 0, y, 0]); }
  function affineSetToTranslation(recv: any, x: any, y: any): any { affineWrite(recv, [1, 0, x, 0, 1, y]); }
  function affineSetToTranslationF(recv: any, x: any, y: any): any { affineWrite(recv, [1, 0, x, 0, 1, y]); }
  function affineSetToRotation(recv: any, t: any): any { affineWrite(recv, affineRotM(t)); }
  function affineSetToRotationXY(recv: any, t: any, x: any, y: any): any {
    const r = affineRotM(t);
    r[2] = x - (r[0] * x + r[1] * y);
    r[5] = y - (r[3] * x + r[4] * y);
    affineWrite(recv, r);
  }
  function affineSetToShear(recv: any, x: any, y: any): any { affineWrite(recv, [1, y, 0, x, 1, 0]); }
  function affineRotate(recv: any, t: any): any { affineWrite(recv, affineMul(affineRead(recv), affineRotM(t))); }
  function affineRotateXY(recv: any, t: any, x: any, y: any): any {
    const r = affineRotM(t);
    r[2] = x - (r[0] * x + r[1] * y);
    r[5] = y - (r[3] * x + r[4] * y);
    affineWrite(recv, affineMul(affineRead(recv), r));
  }
  function affineScale(recv: any, x: any, y: any): any { affineWrite(recv, affineMul(affineRead(recv), [x, 0, 0, 0, y, 0])); }
  function affineShear(recv: any, x: any, y: any): any { affineWrite(recv, affineMul(affineRead(recv), [1, y, 0, x, 1, 0])); }
  function affineTranslate(recv: any, x: any, y: any): any { affineWrite(recv, affineMul(affineRead(recv), [1, 0, x, 0, 1, y])); }
  function affineTranslateF(recv: any, x: any, y: any): any { affineWrite(recv, affineMul(affineRead(recv), [1, 0, x, 0, 1, y])); }
  function affineConcatenate(recv: any, o: any): any { affineWrite(recv, affineMul(affineRead(recv), affineRead(o))); }
  function affinePremultiply(recv: any, o: any): any { affineWrite(recv, affineMul(affineRead(o), affineRead(recv))); }
  function affineCreateConcatenation(recv: any, o: any): any { return affineAlloc(affineMul(affineRead(recv), affineRead(o))); }
  function affineInverse(recv: any): any {
    const inv = affineInverseM(affineRead(recv));
    if (!inv) { raiseExcMsg("java/awt/NoninvertibleTransformException", ""); return affineAlloc(affineIdentityM()); }
    return affineAlloc(inv);
  }
  function affineCreateInverse(recv: any): any { return affineInverse(recv); }
  function affineDeterminant(recv: any): any { const m = affineRead(recv); return m[0] * m[4] - m[1] * m[3]; }
  function affineGetScaleX(recv: any): any { return affineRead(recv)[0]; }
  function affineGetScaleY(recv: any): any { return affineRead(recv)[4]; }
  function affineGetShearX(recv: any): any { return affineRead(recv)[3]; }
  function affineGetShearY(recv: any): any { return affineRead(recv)[1]; }
  function affineGetTranslateX(recv: any): any { return affineRead(recv)[2]; }
  function affineGetTranslateY(recv: any): any { return affineRead(recv)[5]; }
  function affineCreateTranslationD(x: any, y: any): any { return affineAlloc([1, 0, x, 0, 1, y]); }
  function affineCreateTranslationF(x: any, y: any): any { return affineAlloc([1, 0, x, 0, 1, y]); }
  function affineCreateRotationD(t: any): any { return affineAlloc(affineRotM(t)); }
  function affineCreateRotationXY(t: any, x: any, y: any): any {
    const r = affineRotM(t);
    r[2] = x - (r[0] * x + r[1] * y);
    r[5] = y - (r[3] * x + r[4] * y);
    return affineAlloc(r);
  }
  function affineCreateScale(x: any, y: any): any { return affineAlloc([x, 0, 0, 0, y, 0]); }
  function affineCreateShear(x: any, y: any): any { return affineAlloc([1, y, 0, x, 1, 0]); }
  function affineClone(recv: any): any { return affineAlloc(affineRead(recv)); }
  function affineToString(recv: any): any {
    const m = affineRead(recv);
    return allocStringFromJs("AffineTransform[[" + javaDoubleToString(m[0]) + ", " + javaDoubleToString(m[1]) + ", " + javaDoubleToString(m[2]) + "], [" + javaDoubleToString(m[3]) + ", " + javaDoubleToString(m[4]) + ", " + javaDoubleToString(m[5]) + "]]");
  }
  function affineIsIdentity(recv: any): any {
    const m = affineRead(recv);
    return m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 0 && m[4] === 1 && m[5] === 0 ? 1 : 0;
  }
  // ---- ObjectOutputStream / ObjectInputStream public API --------------------
  function oosPrimSwap(rec: any): any { const s = rec.outBuf; rec.outBuf = rec.primBuf; return s; }
  function oosPrimUnswap(rec: any, s: any): any { rec.outBuf = s; }
  function oosFlushPrim(rec: any): any {
    const pb = rec.primBuf;
    if (!pb || pb.length === 0) return;
    if (pb.length <= 255) {
      rec.outBuf.push(0x77, pb.length);
      for (const b of pb) rec.outBuf.push(b);
    } else {
      rec.outBuf.push(0x7a);
      serU4(rec, pb.length >>> 0);
      for (const b of pb) rec.outBuf.push(b);
    }
    pb.length = 0;
  }
  function oosInit(recv: any, out: any): any {
    HK.set(recv, { kind: "oos", out: out | 0, outBuf: [], primBuf: [], handles: new Map(), descHandles: new Map(), typeStrHandles: new Map(), nextHandle: 0x7e0000, started: false, closed: false });
    if (out === 0) raiseExc("java/lang/NullPointerException");
  }
  function oosGuard(recv: any): any {
    const rec = oosStateOf(recv);
    if (rec.closed) { raiseExcMsg("java/io/IOException", "stream closed"); return null; }
    oosHeader(rec);
    return rec;
  }
  function oosWriteObject(recv: any, obj: any): any {
    const rec = oosGuard(recv);
    if (!rec) return;
    oosFlushPrim(rec);
    serWriteValue(rec, obj);
    oosDrain(rec);
  }
  function oosWriteInt(recv: any, v: any): any { const rec = oosGuard(recv); if (!rec) return; const sv = oosPrimSwap(rec); serU4(rec, v >>> 0); oosPrimUnswap(rec, sv); }
  function oosWriteLong(recv: any, v: any): any { const rec = oosGuard(recv); if (!rec) return; const sv = oosPrimSwap(rec); serU8(rec, BigInt(v)); oosPrimUnswap(rec, sv); }
  function oosWriteDouble(recv: any, v: any): any {
    const rec = oosGuard(recv); if (!rec) return;
    const t = new DataView(new ArrayBuffer(8)); t.setFloat64(0, v, true);
    const sv = oosPrimSwap(rec); serU8(rec, t.getBigUint64(0, true)); oosPrimUnswap(rec, sv);
  }
  function oosWriteFloat(recv: any, v: any): any {
    const rec = oosGuard(recv); if (!rec) return;
    const t = new DataView(new ArrayBuffer(4)); t.setFloat32(0, v, true);
    const sv = oosPrimSwap(rec); serU4(rec, t.getUint32(0, true)); oosPrimUnswap(rec, sv);
  }
  function oosWriteBoolean(recv: any, v: any): any { const rec = oosGuard(recv); if (!rec) return; const sv = oosPrimSwap(rec); rec.outBuf.push(v !== 0 ? 1 : 0); oosPrimUnswap(rec, sv); }
  function oosWriteByte(recv: any, v: any): any { const rec = oosGuard(recv); if (!rec) return; const sv = oosPrimSwap(rec); rec.outBuf.push(v & 0xff); oosPrimUnswap(rec, sv); }
  function oosWriteChar(recv: any, v: any): any { const rec = oosGuard(recv); if (!rec) return; const sv = oosPrimSwap(rec); serU2(rec, v & 0xffff); oosPrimUnswap(rec, sv); }
  function oosWriteShort(recv: any, v: any): any { const rec = oosGuard(recv); if (!rec) return; const sv = oosPrimSwap(rec); serU2(rec, v & 0xffff); oosPrimUnswap(rec, sv); }
  function oosWrite(recv: any, b: any): any { const rec = oosGuard(recv); if (!rec) return; const sv = oosPrimSwap(rec); rec.outBuf.push(b & 0xff); oosPrimUnswap(rec, sv); }
  function oosWriteArr(recv: any, arr: any): any { const rec = oosGuard(recv); if (!rec) return; const bytes = readByteArray(arr); const sv = oosPrimSwap(rec); for (const x of bytes) rec.outBuf.push(x); oosPrimUnswap(rec, sv); }
  function oosWriteBytes(recv: any, arr: any, off: any, len: any): any {
    const rec = oosGuard(recv); if (!rec) return;
    const bytes = readByteArray(arr);
    if ((off | 0) < 0 || (len | 0) < 0 || (off | 0) + (len | 0) > bytes.length) { raiseExc("java/lang/ArrayIndexOutOfBoundsException"); return; }
    const sv = oosPrimSwap(rec);
    for (let i = 0; i < (len | 0); i++) rec.outBuf.push(bytes[(off | 0) + i]);
    oosPrimUnswap(rec, sv);
  }
  function oosWriteUTF(recv: any, str: any): any {
    const rec = oosGuard(recv); if (!rec) return;
    const b = mutf8Encode(str === 0 ? "" : readString(str));
    if (b.length > 65535) { raiseExcMsg("java/io/UTFDataFormatException", "encoded string too long: " + b.length + " bytes"); return; }
    const sv = oosPrimSwap(rec);
    serU2(rec, b.length);
    for (const x of b) rec.outBuf.push(x);
    oosPrimUnswap(rec, sv);
  }
  function oosWriteChars(recv: any, str: any): any {
    const rec = oosGuard(recv); if (!rec) return;
    const s = str === 0 ? "" : readString(str);
    const sv = oosPrimSwap(rec);
    for (let i = 0; i < s.length; i++) serU2(rec, s.charCodeAt(i) & 0xffff);
    oosPrimUnswap(rec, sv);
  }
  function oosWriteBytesStr(recv: any, str: any): any {
    const rec = oosGuard(recv); if (!rec) return;
    const s = str === 0 ? "" : readString(str);
    const sv = oosPrimSwap(rec);
    for (let i = 0; i < s.length; i++) rec.outBuf.push(s.charCodeAt(i) & 0xff);
    oosPrimUnswap(rec, sv);
  }
  function oosFlush(recv: any): any { const rec = oosGuard(recv); if (!rec) return; oosFlushPrim(rec); oosDrain(rec); }
  function oosClose(recv: any): any {
    const rec = oosStateOf(recv);
    if (rec.closed) return;
    oosHeader(rec);
    oosFlushPrim(rec);
    oosDrain(rec);
    rec.closed = true;
    const u = HK.get(rec.out);
    if (u) u.closed = true;
  }
  function oosReset(recv: any): any {
    const rec = oosGuard(recv); if (!rec) return;
    oosFlushPrim(rec);
    rec.outBuf.push(0x79);
    rec.handles = new Map();
    rec.descHandles = new Map();
    rec.typeStrHandles = new Map();
    rec.nextHandle = 0x7e0000;
    oosDrain(rec);
  }
  function oisInit(recv: any, inp: any): any {
    HK.set(recv, { kind: "ois", in: inp | 0, buf: null, pos: 0, primBuf: null, primPos: 0, handlesArr: [], descs: new Map(), headerOk: false, hitEof: false, closed: false, markPos: 0 });
    if (inp === 0) raiseExc("java/lang/NullPointerException");
  }
  function oisPrim(recv: any, tc: any): any {
    const rec = oisStateOf(recv);
    if (rec.closed) { raiseExcMsg("java/io/IOException", "stream closed"); return 0; }
    if (!oisEnsureHeader(rec)) { if (rec.hitEof) raiseExc("java/io/EOFException"); return 0; }
    const v = oisReadPrimTop(rec, tc);
    if (rec.hitEof) { raiseExc("java/io/EOFException"); return 0; }
    return v;
  }
  function oisReadObject(recv: any): any {
    const rec = oisStateOf(recv);
    if (rec.closed) { raiseExcMsg("java/io/IOException", "stream closed"); return 0; }
    if (!oisEnsureHeader(rec)) { if (rec.hitEof) raiseExc("java/io/EOFException"); return 0; }
    if (rec.pos >= rec.buf.length) { raiseExc("java/io/EOFException"); return 0; }
    return oisReadValue(rec);
  }
  function oisReadInt(recv: any): any { return oisPrim(recv, "I") | 0; }
  function oisReadLong(recv: any): any { return BigInt(oisPrim(recv, "J")); }
  function oisReadDouble(recv: any): any { return oisPrim(recv, "D"); }
  function oisReadFloat(recv: any): any { return oisPrim(recv, "F"); }
  function oisReadBoolean(recv: any): any { return oisPrim(recv, "Z") !== 0 ? 1 : 0; }
  function oisReadByte(recv: any): any { return oisPrim(recv, "B") | 0; }
  function oisReadUnsignedByte(recv: any): any { return oisPrim(recv, "B") & 0xff; }
  function oisReadChar(recv: any): any { return oisPrim(recv, "C") & 0xffff; }
  function oisReadShort(recv: any): any { return oisPrim(recv, "S") | 0; }
  function oisReadUnsignedShort(recv: any): any { return oisPrim(recv, "S") & 0xffff; }
  function oisRead(recv: any): any {
    const rec = oisStateOf(recv);
    if (rec.closed) { raiseExcMsg("java/io/IOException", "stream closed"); return -1; }
    if (!oisEnsureHeader(rec)) return -1;
    const b = oisPrimByte(rec);
    return b < 0 ? -1 : b;
  }
  function oisFillGuest(rec: any, recv: any, arr: any, off: any, len: any): any {
    const u8 = new Uint8Array(getMemory().buffer);
    let n = 0;
    while (n < (len | 0)) {
      const b = oisPrimByte(rec);
      if (b < 0) break;
      u8[arr + 12 + (off | 0) + n] = b;
      n++;
    }
    return n;
  }
  function oisReadBytes(recv: any, arr: any, off: any, len: any): any {
    const rec = oisStateOf(recv);
    if (rec.closed) { raiseExcMsg("java/io/IOException", "stream closed"); return -1; }
    if (!oisEnsureHeader(rec)) return -1;
    const arrLen = readI32(arr + 4);
    if ((off | 0) < 0 || (len | 0) < 0 || (off | 0) + (len | 0) > arrLen) { raiseExc("java/lang/IndexOutOfBoundsException"); return -1; }
    if ((len | 0) === 0) return 0;
    if (rec.pos >= rec.buf.length) return -1;
    return oisFillGuest(rec, recv, arr, off, len);
  }
  function oisReadArr(recv: any, arr: any): any { return oisReadBytes(recv, arr, 0, readI32(arr + 4)); }
  function oisReadFully(recv: any, arr: any): any { oisReadFully3(recv, arr, 0, readI32(arr + 4)); }
  function oisReadFully3(recv: any, arr: any, off: any, len: any): any {
    const rec = oisStateOf(recv);
    if (rec.closed) { raiseExcMsg("java/io/IOException", "stream closed"); return; }
    if (!oisEnsureHeader(rec)) { raiseExc("java/io/EOFException"); return; }
    const arrLen = readI32(arr + 4);
    if ((off | 0) < 0 || (len | 0) < 0 || (off | 0) + (len | 0) > arrLen) { raiseExc("java/lang/IndexOutOfBoundsException"); return; }
    const n = oisFillGuest(rec, recv, arr, off, len);
    if (n < (len | 0)) raiseExc("java/io/EOFException");
  }
  function oisReadUTF(recv: any): any {
    const rec = oisStateOf(recv);
    if (rec.closed) { raiseExcMsg("java/io/IOException", "stream closed"); return allocStringFromJs(""); }
    if (!oisEnsureHeader(rec)) { if (rec.hitEof) raiseExc("java/io/EOFException"); return allocStringFromJs(""); }
    const len = oisU2(rec);
    const s = mutf8Decode(oisBytes(rec, len));
    if (rec.hitEof) raiseExc("java/io/EOFException");
    return allocStringFromJs(s);
  }
  function oisAvailable(recv: any): any {
    const rec = oisStateOf(recv);
    if (!oisEnsureHeader(rec)) return 0;
    const primLeft = rec.primBuf ? Math.max(0, rec.primBuf.length - rec.primPos) : 0;
    return Math.max(0, rec.buf.length - rec.pos) + primLeft;
  }
  function oisClose(recv: any): any { const rec = oisStateOf(recv); rec.closed = true; }
  function oisSkip(recv: any, n: any): any {
    const rec = oisStateOf(recv);
    if (!oisEnsureHeader(rec)) return 0n;
    let want = Number(n);
    if (!(want > 0)) want = 0;
    let k = 0;
    while (k < want && oisPrimByte(rec) >= 0) k++;
    return BigInt(k);
  }
  function oisMark(recv: any, limit: any): any {
    const rec = oisStateOf(recv);
    if (!oisEnsureHeader(rec)) { rec.markPos = 0; return; }
    rec.markPos = rec.pos;
  }
  function oisResetMark(recv: any): any {
    const rec = oisStateOf(recv);
    if (oisEnsureHeader(rec)) { rec.pos = rec.markPos; rec.primBuf = null; rec.primPos = 0; }
  }
  function oisMarkSupported(recv: any): any { return 1; }
  function allocObj(cid: number, size = 16): number {
    const p = alloc(size);
    writeI32(p, cid);
    writeI32(p + 4, 0);
    return p;
  }
  // Stage a catchable Java exception for the WASM landing pad (EXC_CELL).
  function raiseExc(name: string): void {
    const cid = idByName.get(name) ?? 15;
    const p = allocObj(cid, 16);
    writeI32(EXC_CELL_ADDR, p);
  }
  function isListState(s: any): boolean { return !!s && (s.kind === "list" || s.kind === "arrlist"); }
  function listItems(ptr: number): number[] {
    const s = HK.get(ptr);
    if (s && s.kind === "arrlist") {
      const len = readI32(s.arr + 4);
      const out: number[] = [];
      for (let i = 0; i < len; i++) out.push(readI32(s.arr + 12 + i * 4));
      return out;
    }
    return st(ptr, () => ({ kind: "list", items: [] as number[] })).items;
  }
  function mapState(ptr: number): any {
    return st(ptr, () => ({ kind: "map", m: new Map<string, { k: number; v: number }>() }));
  }
  function setState(ptr: number): any {
    return st(ptr, () => ({ kind: "set", m: new Map<string, number>() }));
  }
  function entryPtr(mapPtr: number, k: number, v: number): number {
    const p = allocObj(CID.SIMPLE_ENTRY, 16);
    HK.set(p, { kind: "entry", k, v, map: mapPtr });
    return p;
  }
  function setItemsOf(ptr: number, s: any): number[] {
    if (s.kind === "set") return [...s.m.values()];
    if (s.kind === "setview") {
      const pm = mapState(s.parent).m as Map<string, { k: number; v: number }>;
      if (s.mode === "keys") return [...pm.values()].map((e) => e.k);
      if (s.mode === "values") return [...pm.values()].map((e) => e.v);
      return [...pm.values()].map((e) => entryPtr(s.parent, e.k, e.v));
    }
    return [];
  }
  function collItems(ptr: number): number[] {
    const s = HK.get(ptr);
    if (!s) return listItems(ptr);
    if (isListState(s)) return listItems(ptr);
    if (s.kind === "set" || s.kind === "setview") return setItemsOf(ptr, s);
    if (s.kind === "map") return [...s.m.values()].map((e: any) => e.k);
    return [];
  }
  function encodeKey(ptr: number): string {
    if (ptr === 0) return "n";
    const cid = readI32(ptr);
    switch (cid) {
      case CID.STRING: return "s:" + readString(ptr);
      case CID.INTEGER: return "i:" + readI32(ptr + 8);
      case CID.BYTE: return "y:" + dv().getInt8(ptr + 8);
      case CID.SHORT: return "h:" + dv().getInt16(ptr + 8, true);
      case CID.LONG: return "l:" + dv().getBigInt64(ptr + 8, true).toString();
      case CID.BOOLEAN: return "b:" + (readI32(ptr + 8) !== 0 ? 1 : 0);
      case CID.CHARACTER: return "c:" + (readI32(ptr + 8) & 0xffff);
      case CID.FLOAT: return "f:" + dv().getUint32(ptr + 8, true).toString(16);
      case CID.DOUBLE: return "d:" + dv().getBigUint64(ptr + 8, true).toString(16);
      default: return "o:" + ptr;
    }
  }
  function objEq(a: number, b: number, depth: number): boolean {
    if (a === b) return true;
    if (a === 0 || b === 0 || depth > 64) return false;
    const ca = readI32(a);
    const cb = readI32(b);
    if (ca === CID.STRING && cb === CID.STRING) return readString(a) === readString(b);
    if (ca !== cb) return false;
    switch (ca) {
      case CID.INTEGER: case CID.BYTE: case CID.SHORT: case CID.BOOLEAN: case CID.CHARACTER:
        return readI32(a + 8) === readI32(b + 8);
      case CID.LONG: return dv().getBigInt64(a + 8, true) === dv().getBigInt64(b + 8, true);
      case CID.FLOAT: return dv().getUint32(a + 8, true) === dv().getUint32(b + 8, true);
      case CID.DOUBLE: return dv().getBigUint64(a + 8, true) === dv().getBigUint64(b + 8, true);
    }
    const sa = HK.get(a);
    const sb = HK.get(b);
    if (!sa || !sb) return false;
    if (isListState(sa) && isListState(sb)) {
      const ia = listItems(a);
      const ib = listItems(b);
      return ia.length === ib.length && ia.every((x, i) => objEq(x, ib[i], depth + 1));
    }
    if (sa.kind === "map" && sb.kind === "map") {
      if (sa.m.size !== sb.m.size) return false;
      for (const [k, e] of sa.m) {
        const o = sb.m.get(k);
        if (!o || !objEq(e.v, o.v, depth + 1)) return false;
      }
      return true;
    }
    if ((sa.kind === "set" || sa.kind === "setview") && (sb.kind === "set" || sb.kind === "setview")) {
      const ia = setItemsOf(a, sa);
      const ib = setItemsOf(b, sb);
      return ia.length === ib.length && ia.every((x) => ib.some((y) => objEq(x, y, depth + 1)));
    }
    if (sa.kind === "entry" && sb.kind === "entry") return objEq(sa.k, sb.k, depth + 1) && objEq(sa.v, sb.v, depth + 1);
    if (sa.kind === "optional" && sb.kind === "optional") return objEq(sa.v, sb.v, depth + 1);
    if (sa.kind === "bigint" && sb.kind === "bigint") return sa.v === sb.v;
    return false;
  }
  function objHash(ptr: number, depth: number): number {
    if (ptr === 0 || depth > 64) return 0;
    const cid = readI32(ptr);
    switch (cid) {
      case CID.STRING: { const s = readString(ptr); let h = 0; for (let i = 0; i < s.length; i++) h = (31 * h + s.charCodeAt(i)) | 0; return h; }
      case CID.INTEGER: case CID.BYTE: case CID.SHORT: case CID.CHARACTER: return readI32(ptr + 8) | 0;
      case CID.BOOLEAN: return readI32(ptr + 8) !== 0 ? 1231 : 1237;
      case CID.LONG: { const v = dv().getBigInt64(ptr + 8, true); return Number((v ^ (v >> 32n)) & 0xffffffffn) | 0; }
      case CID.FLOAT: return dv().getUint32(ptr + 8, true) | 0;
      case CID.DOUBLE: { const bits = dv().getBigUint64(ptr + 8, true); return Number((bits ^ (bits >> 32n)) & 0xffffffffn) | 0; }
    }
    const s = HK.get(ptr);
    if (s) {
      if (isListState(s)) { let h = 1; for (const x of listItems(ptr)) h = (31 * h + objHash(x, depth + 1)) | 0; return h; }
      if (s.kind === "map") { let h = 0; for (const e of s.m.values()) h = (h + (objHash(e.k, depth + 1) ^ objHash(e.v, depth + 1))) | 0; return h; }
      if (s.kind === "set" || s.kind === "setview") { let h = 0; for (const x of setItemsOf(ptr, s)) h = (h + objHash(x, depth + 1)) | 0; return h; }
      if (s.kind === "entry") return (objHash(s.k, depth + 1) ^ objHash(s.v, depth + 1)) | 0;
      if (s.kind === "optional") return s.v === 0 ? 0 : objHash(s.v, depth + 1);
      if (s.kind === "bigint") {
        const v: bigint = s.v;
        const mag = v < 0n ? -v : v;
        let h = 0n;
        let x = mag;
        while (x !== 0n) { h ^= x & 0xffffffffn; x >>= 32n; }
        const r = Number(h & 0xffffffffn) | 0;
        return v < 0n ? -r : r;
      }
    }
    return ptr | 0; // identity hash (matches the emitter's identityHash)
  }
  function renderObj(ptr: number, depth: number, seen: Set<number>): string {
    if (ptr === 0) return "null";
    if (seen.has(ptr)) return "(this Collection)";
    const cid = readI32(ptr);
    switch (cid) {
      case CID.STRING: return readString(ptr);
      case CID.INTEGER: return String(readI32(ptr + 8));
      case CID.LONG: return dv().getBigInt64(ptr + 8, true).toString();
      case CID.FLOAT: return javaFloatToString(dv().getFloat32(ptr + 8, true));
      case CID.DOUBLE: return javaDoubleToString(dv().getFloat64(ptr + 8, true));
      case CID.BOOLEAN: return readI32(ptr + 8) !== 0 ? "true" : "false";
      case CID.CHARACTER: return String.fromCharCode(readI32(ptr + 8) & 0xffff);
      case CID.BYTE: return String(dv().getInt8(ptr + 8));
      case CID.SHORT: return String(dv().getInt16(ptr + 8, true));
    }
    const s = HK.get(ptr);
    if (s) {
      seen.add(ptr);
      try {
        if (isListState(s) || s.kind === "set" || s.kind === "setview") {
          const items = isListState(s) ? listItems(ptr) : setItemsOf(ptr, s);
          return "[" + items.map((x) => renderObj(x, depth + 1, seen)).join(", ") + "]";
        }
        if (s.kind === "map") {
          const parts: string[] = [];
          for (const e of s.m.values()) parts.push(renderObj(e.k, depth + 1, seen) + "=" + renderObj(e.v, depth + 1, seen));
          return "{" + parts.join(", ") + "}";
        }
        if (s.kind === "entry") return renderObj(s.k, depth + 1, seen) + "=" + renderObj(s.v, depth + 1, seen);
        if (s.kind === "optional") return s.v === 0 ? "Optional.empty" : "Optional[" + renderObj(s.v, depth + 1, seen) + "]";
        if (s.kind === "bigint") return s.v.toString();
        if (s.kind === "baos") return dec.decode(new Uint8Array(s.bytes));
      } finally { seen.delete(ptr); }
    }
    const th = throwableLabel(ptr);
    if (th !== null) return th;
    const name = classNames[cid];
    return `${name ? name.replace(/\//g, ".") : "java.lang.Object"}@${(ptr >>> 0).toString(16)}`;
  }
  function allocRefArray(items: number[]): number {
    const p = alloc(12 + items.length * 4);
    writeI32(p, CID.ARRAY);
    writeI32(p + 4, items.length);
    writeI32(p + 8, CID.OBJECT);
    for (let i = 0; i < items.length; i++) writeI32(p + 12 + i * 4, items[i]);
    return p;
  }
  function allocByteArrayFromJs(bytes: Uint8Array | number[]): number {
    const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const p = alloc(12 + arr.length);
    writeI32(p, CID.ARRAY);
    writeI32(p + 4, arr.length);
    writeI32(p + 8, 8); // typecode 8 = byte (JVM newarray code)
    new Uint8Array(getMemory().buffer, p + 12, arr.length).set(arr);
    return p;
  }
  function readByteArray(ptr: number): Uint8Array {
    const len = readI32(ptr + 4);
    return new Uint8Array(getMemory().buffer, ptr + 12, len).slice();
  }
  function checkIndex(idx: number, len: number): boolean {
    if (idx < 0 || idx >= len) { raiseExc("java/lang/IndexOutOfBoundsException"); return true; }
    return false;
  }
  function naturalCompare(a: number, b: number): number {
    if (a === b) return 0;
    const ca = readI32(a);
    const cb = readI32(b);
    if (ca === CID.STRING && cb === CID.STRING) {
      const x = readString(a); const y = readString(b);
      return x < y ? -1 : x > y ? 1 : 0;
    }
    if (ca !== cb) throw new Error("ClassCastException: incomparable types in natural ordering");
    const cmpN = (x: number, y: number) => (x < y ? -1 : x > y ? 1 : 0);
    switch (ca) {
      case CID.INTEGER: case CID.BYTE: case CID.SHORT: case CID.CHARACTER:
        return cmpN(readI32(a + 8) | 0, readI32(b + 8) | 0) * (ca === CID.CHARACTER ? 1 : 1);
      case CID.BOOLEAN: return cmpN(readI32(a + 8) !== 0 ? 1 : 0, readI32(b + 8) !== 0 ? 1 : 0);
      case CID.LONG: { const x = dv().getBigInt64(a + 8, true); const y = dv().getBigInt64(b + 8, true); return x < y ? -1 : x > y ? 1 : 0; }
      case CID.FLOAT: { const x = dv().getFloat32(a + 8, true); const y = dv().getFloat32(b + 8, true); return x !== x ? (y !== y ? 0 : 1) : y !== y ? -1 : cmpN(x, y); }
      case CID.DOUBLE: { const x = dv().getFloat64(a + 8, true); const y = dv().getFloat64(b + 8, true); return x !== x ? (y !== y ? 0 : 1) : y !== y ? -1 : cmpN(x, y); }
    }
    const sa = HK.get(a);
    const sb = HK.get(b);
    if (sa && sb && sa.kind === "bigint" && sb.kind === "bigint") return sa.v < sb.v ? -1 : sa.v > sb.v ? 1 : 0;
    throw new Error("ClassCastException: incomparable types in natural ordering");
  }
  function sortPtrs(items: number[]): number[] { return items.slice().sort(naturalCompare); }
  function newIter(cid: number, state: any): number {
    const p = allocObj(cid, 16);
    HK.set(p, state);
    return p;
  }
  function iterCidForList(recv: number, listIter: boolean): number {
    const cid = readI32(recv);
    if (cid === CID.LINKEDLIST) return CID.LINKEDLIST_ITR;
    return listIter ? CID.ARRAYLIST_LISTITR : CID.ARRAYLIST_ITR;
  }
  function snapshotIter(recv: number, items: number[], cid: number): number {
    return newIter(cid, { kind: "iter", items: items.slice(), idx: 0, parent: recv, lastIdx: -1, lastItem: 0 });
  }
  // java.util.Random: exact JDK 48-bit LCG.
  const RND_MULT = 0x5deece66dn;
  const RND_ADD = 0xbn;
  const RND_MASK = (1n << 48n) - 1n;
  function rndState(ptr: number): any { return st(ptr, () => ({ kind: "random", seed: BigInt(Date.now()) & RND_MASK })); }
  function rndNext(s: any, bits: number): number {
    s.seed = (s.seed * RND_MULT + RND_ADD) & RND_MASK;
    return Number(s.seed >> BigInt(48 - bits));
  }
  function rndNextIntBound(s: any, bound: number): number {
    if ((bound & -bound) === bound) return Number((BigInt(bound) * BigInt(rndNext(s, 31))) >> 31n);
    let bits = 0;
    let val = 0;
    do { bits = rndNext(s, 31); val = bits % bound; } while ((((bits - val + (bound - 1)) | 0) < 0));
    return val;
  }
  function tokenize(str: string, delims: string | null, retDelims: boolean): string[] {
    const isD = delims === null ? (c: string) => c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f" : (c: string) => delims.includes(c);
    const out: string[] = [];
    let i = 0;
    while (i < str.length) {
      const c = str[i];
      if (isD(c)) { if (retDelims) out.push(c); i++; continue; }
      let j = i;
      while (j < str.length && !isD(str[j])) j++;
      out.push(str.slice(i, j));
      i = j;
    }
    return out;
  }
  function bigintOf(ptr: number): any {
    return st(ptr, () => ({ kind: "bigint", v: dv().getBigInt64(ptr + 8, true) }));
  }
  function biVal(ptr: number): bigint { return bigintOf(ptr).v as bigint; }
  function newBigInt(v: bigint): number {
    const p = allocObj(CID.BIGINTEGER, 16);
    HK.set(p, { kind: "bigint", v });
    return p;
  }
  function readerDrain(ptr: number): string {
    const s = HK.get(ptr);
    if (!s) return "";
    if (s.kind === "sreader") { const r = s.str.slice(s.pos); s.pos = s.str.length; return r; }
    if (s.kind === "breader") { breaderFill(s); const r = s.buf.slice(s.pos); s.pos = s.buf.length; return r; }
    return "";
  }
  function breaderFill(s: any): void {
    if (s.eof) return;
    s.buf += readerDrain(s.src);
    s.eof = true;
  }
  let emptyListPtr = 0;
  function viewIteratorImpl(recv: number): number {
    const s = HK.get(recv);
    if (!s || s.kind !== "setview") return snapshotIter(recv, [], CID.HASHMAP_KEYITER);
    const pm = mapState(s.parent).m as Map<string, { k: number; v: number }>;
    if (s.mode === "values") return snapshotIter(recv, [...pm.values()].map((e) => e.v), CID.HASHMAP_VALITER);
    if (s.mode === "entries") return snapshotIter(recv, [...pm.values()].map((e) => entryPtr(s.parent, e.k, e.v)), CID.HASHMAP_ENTRYITER);
    return snapshotIter(recv, [...pm.values()].map((e) => e.k), CID.HASHMAP_KEYITER);
  }
  function viewContainsImpl(recv: number, obj: number): number {
    const s = HK.get(recv);
    if (!s || s.kind !== "setview") return 0;
    const pm = mapState(s.parent).m as Map<string, { k: number; v: number }>;
    if (s.mode === "keys") return pm.has(encodeKey(obj)) ? 1 : 0;
    if (s.mode === "values") { for (const e of pm.values()) if (objEq(e.v, obj, 0)) return 1; return 0; }
    const es = HK.get(obj);
    if (es && es.kind === "entry") { const cur = pm.get(encodeKey(es.k)); return cur && objEq(cur.v, es.v, 0) ? 1 : 0; }
    return 0;
  }
  function pwText(recv: number, text: string, newline: boolean): void {
    const s = HK.get(recv);
    if (!s || s.kind !== "pwriter") return;
    const t = newline ? text + "\n" : text;
    if (s.mode === "stream") hooks.write(t, s.target === 16);
    else {
      let ws = HK.get(s.target);
      if (!ws) ws = st(s.target, () => ({ kind: "swriter", text: "" }));
      if (ws && ws.kind === "swriter") ws.text += t;
      else if (ws && ws.kind === "pwriter") pwText(s.target, t, false);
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
    // --- TeaVM-level classlib (keep in sync with runtimeTemplate.ts) ---
    objEquals: (a: number, b: number) => (objEq(a | 0, b | 0, 0) ? 1 : 0),
    objHashCode: (a: number) => objHash(a | 0, 0),
    longHashCode: (v: bigint) => Number((v ^ (v >> 32n)) & 0xffffffffn) | 0,
    boolHashCode: (v: number) => (v !== 0 ? 1231 : 1237),
    doubleHashCode: (v: number) => { const buf = new ArrayBuffer(8); new DataView(buf).setFloat64(0, v, true); const bits = new DataView(buf).getBigUint64(0, true); return Number((bits ^ (bits >> 32n)) & 0xffffffffn) | 0; },
    floatHashCode: (v: number) => { const buf = new ArrayBuffer(4); new DataView(buf).setFloat32(0, v, true); return new DataView(buf).getUint32(0, true) | 0; },
    systemArraycopy: (src: number, soff: number, dst: number, doff: number, len: number) => {
      const sizes: Record<number, number> = { 4: 1, 5: 2, 6: 4, 7: 8, 8: 1, 9: 2, 10: 4, 11: 8 };
      const word = readI32(src + 8);
      const esz = sizes[readI32(src)] === undefined ? 4 : (sizes[word] ?? 4);
      const slen = readI32(src + 4);
      const dlen = readI32(dst + 4);
      if (soff < 0 || doff < 0 || len < 0 || soff + len > slen || doff + len > dlen) {
        raiseExc("java/lang/ArrayIndexOutOfBoundsException");
        return;
      }
      new Uint8Array(getMemory().buffer, dst + 12 + doff * esz, len * esz).set(new Uint8Array(getMemory().buffer, src + 12 + soff * esz, len * esz));
    },
    systemCurrentTimeMillis: () => BigInt(Date.now()),
    systemNanoTime: () => BigInt(Math.round(performance.now() * 1e6)),
    strGetBytes: (a: number) => allocByteArrayFromJs(enc.encode(readString(a))),
    // lists
    listInit: () => {},
    listInitCap: () => {},
    listInitColl: (recv: number, coll: number) => { listItems(recv).push(...collItems(coll)); },
    listAdd: (recv: number, obj: number) => {
      const s = HK.get(recv);
      if (s && s.kind === "arrlist") { raiseExc("java/lang/UnsupportedOperationException"); return 0; }
      listItems(recv).push(obj | 0);
      return 1;
    },
    listAddAt: (recv: number, idx: number, obj: number) => {
      const s = HK.get(recv);
      const items = listItems(recv);
      if (idx < 0 || idx > items.length) { checkIndex(idx, items.length + 1); return; }
      if (s && s.kind === "arrlist") { raiseExc("java/lang/UnsupportedOperationException"); return; }
      items.splice(idx | 0, 0, obj | 0); // insert at idx
    },
    listAddFirst: (recv: number, obj: number) => { listItems(recv).unshift(obj | 0); },
    listAddLast: (recv: number, obj: number) => { listItems(recv).push(obj | 0); },
    listGet: (recv: number, idx: number) => {
      const items = listItems(recv);
      if (checkIndex(idx | 0, items.length)) return 0;
      return items[idx | 0];
    },
    listGetFirst: (recv: number) => {
      const items = listItems(recv);
      if (items.length === 0) { raiseExc("java/util/NoSuchElementException"); return 0; }
      return items[0];
    },
    listGetLast: (recv: number) => {
      const items = listItems(recv);
      if (items.length === 0) { raiseExc("java/util/NoSuchElementException"); return 0; }
      return items[items.length - 1];
    },
    listSet: (recv: number, idx: number, obj: number) => {
      const s = HK.get(recv);
      if (s && s.kind === "arrlist") {
        const len = readI32(s.arr + 4);
        if (checkIndex(idx | 0, len)) return 0;
        const prev = readI32(s.arr + 12 + (idx | 0) * 4);
        writeI32(s.arr + 12 + (idx | 0) * 4, obj | 0);
        return prev;
      }
      const items = listItems(recv);
      if (checkIndex(idx | 0, items.length)) return 0;
      const prev = items[idx | 0];
      items[idx | 0] = obj | 0;
      return prev;
    },
    listRemoveAt: (recv: number, idx: number) => {
      const s = HK.get(recv);
      if (s && s.kind === "arrlist") { raiseExc("java/lang/UnsupportedOperationException"); return 0; }
      const items = listItems(recv);
      if (checkIndex(idx | 0, items.length)) return 0;
      return items.splice(idx | 0, 1)[0];
    },
    listRemoveObj: (recv: number, obj: number) => {
      const s = HK.get(recv);
      if (s && s.kind === "arrlist") { raiseExc("java/lang/UnsupportedOperationException"); return 0; }
      const items = listItems(recv);
      const i = items.findIndex((x) => objEq(x, obj | 0, 0));
      if (i < 0) return 0;
      items.splice(i, 1);
      return 1;
    },
    listRemoveFirst: (recv: number) => {
      const items = listItems(recv);
      return items.length === 0 ? 0 : items.shift()!;
    },
    listRemoveLast: (recv: number) => {
      const items = listItems(recv);
      return items.length === 0 ? 0 : items.pop()!;
    },
    listSize: (recv: number) => listItems(recv).length,
    listIsEmpty: (recv: number) => (listItems(recv).length === 0 ? 1 : 0),
    listContains: (recv: number, obj: number) => (listItems(recv).some((x) => objEq(x, obj | 0, 0)) ? 1 : 0),
    listIndexOf: (recv: number, obj: number) => listItems(recv).findIndex((x) => objEq(x, obj | 0, 0)),
    listLastIndexOf: (recv: number, obj: number) => {
      const items = listItems(recv);
      for (let i = items.length - 1; i >= 0; i--) if (objEq(items[i], obj | 0, 0)) return i;
      return -1;
    },
    listClear: (recv: number) => {
      const s = HK.get(recv);
      if (s && s.kind === "arrlist") { raiseExc("java/lang/UnsupportedOperationException"); return; }
      listItems(recv).length = 0;
    },
    listEnsure: () => {},
    listTrim: () => {},
    listToArray: (recv: number) => allocRefArray(listItems(recv).slice()),
    collToArrayInto: (recv: number, arr: number) => {
      const items = collItems(recv);
      if (arr === 0 || readI32(arr + 4) < items.length) return allocRefArray(items.slice());
      for (let i = 0; i < items.length; i++) writeI32(arr + 12 + i * 4, items[i]);
      if (readI32(arr + 4) > items.length) writeI32(arr + 12 + items.length * 4, 0);
      return arr;
    },
    listIterator: (recv: number) => snapshotIter(recv, listItems(recv), iterCidForList(recv, false)),
    listListIterator: (recv: number) => newIter(iterCidForList(recv, true), { kind: "listiter", list: recv, idx: 0, last: -1 }),
    listListIteratorIdx: (recv: number, idx: number) => {
      if (checkIndex(idx | 0, listItems(recv).length + 1) && (idx | 0) !== listItems(recv).length) { /* staged */ }
      return newIter(iterCidForList(recv, true), { kind: "listiter", list: recv, idx: idx | 0, last: -1 });
    },
    listSubList: (recv: number, from: number, to: number) => {
      const items = listItems(recv);
      if ((from | 0) < 0 || (to | 0) > items.length || (from | 0) > (to | 0)) { raiseExc("java/lang/IndexOutOfBoundsException"); return 0; }
      const p = allocObj(CID.ARRAYLIST, 16);
      HK.set(p, { kind: "list", items: items.slice(from | 0, to | 0) });
      return p;
    },
    iterableIterator: (recv: number) => {
      const s = HK.get(recv);
      if (s && s.kind === "set") return snapshotIter(recv, setItemsOf(recv, s), CID.HASHMAP_KEYITER);
      if (s && s.kind === "setview") return viewIteratorImpl(recv);
      if (s && s.kind === "map") return snapshotIter(recv, [...s.m.values()].map((e: any) => e.k), CID.HASHMAP_KEYITER);
      return snapshotIter(recv, listItems(recv), iterCidForList(recv, false));
    },
    // iterators
    iterHasNext: (recv: number) => {
      const s = HK.get(recv);
      if (!s) return 0;
      if (s.kind === "listiter") return s.idx < listItems(s.list).length ? 1 : 0;
      if (s.kind === "iter") return s.idx < s.items.length ? 1 : 0;
      return 0;
    },
    iterNext: (recv: number) => {
      const s = HK.get(recv);
      if (s && s.kind === "listiter") {
        const items = listItems(s.list);
        if (s.idx >= items.length) { raiseExc("java/util/NoSuchElementException"); return 0; }
        s.last = s.idx;
        return items[s.idx++];
      }
      if (s && s.kind === "iter") {
        if (s.idx >= s.items.length) { raiseExc("java/util/NoSuchElementException"); return 0; }
        s.lastIdx = s.idx;
        s.lastItem = s.items[s.idx];
        return s.items[s.idx++];
      }
      raiseExc("java/util/NoSuchElementException");
      return 0;
    },
    iterRemove: (recv: number) => {
      const s = HK.get(recv);
      if (!s) return;
      if (s.kind === "listiter") {
        if (s.last < 0) { raiseExc("java/lang/IllegalStateException"); return; }
        const ps = HK.get(s.list);
        if (ps && ps.kind === "arrlist") { raiseExc("java/lang/UnsupportedOperationException"); return; }
        listItems(s.list).splice(s.last, 1);
        s.idx = s.last;
        s.last = -1;
        return;
      }
      if (s.kind === "iter") {
        if (s.lastIdx < 0) { raiseExc("java/lang/IllegalStateException"); return; }
        const ps = HK.get(s.parent);
        if (ps) {
          if (ps.kind === "list") {
            const i = listItems(s.parent).indexOf(s.lastItem);
            if (i >= 0) listItems(s.parent).splice(i, 1);
          } else if (ps.kind === "set") {
            ps.m.delete(encodeKey(s.lastItem));
          } else if (ps.kind === "map") {
            const ls = HK.get(s.lastItem);
            const keyPtr = ls && ls.kind === "entry" ? ls.k : s.lastItem;
            ps.m.delete(encodeKey(keyPtr));
          }
        }
        s.items.splice(s.lastIdx, 1);
        s.idx = s.lastIdx;
        s.lastIdx = -1;
      }
    },
    iterHasPrev: (recv: number) => {
      const s = HK.get(recv);
      return s && s.kind === "listiter" && s.idx > 0 ? 1 : 0;
    },
    iterPrev: (recv: number) => {
      const s = HK.get(recv);
      if (!s || s.kind !== "listiter" || s.idx <= 0) { raiseExc("java/util/NoSuchElementException"); return 0; }
      s.idx--;
      s.last = s.idx;
      return listItems(s.list)[s.idx];
    },
    iterNextIndex: (recv: number) => {
      const s = HK.get(recv);
      return s && s.kind === "listiter" ? s.idx : 0;
    },
    iterPrevIndex: (recv: number) => {
      const s = HK.get(recv);
      return s && s.kind === "listiter" ? s.idx - 1 : -1;
    },
    iterSet: (recv: number, obj: number) => {
      const s = HK.get(recv);
      if (!s || s.kind !== "listiter" || s.last < 0) { raiseExc("java/lang/IllegalStateException"); return; }
      const ps = HK.get(s.list);
      if (ps && ps.kind === "arrlist") { writeI32(ps.arr + 12 + s.last * 4, obj | 0); return; }
      listItems(s.list)[s.last] = obj | 0;
    },
    iterAdd: (recv: number, obj: number) => {
      const s = HK.get(recv);
      if (!s || s.kind !== "listiter") { raiseExc("java/lang/IllegalStateException"); return; }
      const ps = HK.get(s.list);
      if (ps && ps.kind === "arrlist") { raiseExc("java/lang/UnsupportedOperationException"); return; }
      listItems(s.list).splice(s.idx, 0, obj | 0);
      s.idx++;
      s.last = -1;
    },
    // maps
    mapInit: () => {},
    mapInitCap: () => {},
    mapInitColl: (recv: number, other: number) => {
      const os = HK.get(other);
      if (os && os.kind === "map") for (const e of os.m.values()) mapState(recv).m.set(encodeKey(e.k), { k: e.k, v: e.v });
    },
    mapPut: (recv: number, k: number, v: number) => {
      const m = mapState(recv).m as Map<string, { k: number; v: number }>;
      const key = encodeKey(k | 0);
      const prev = m.get(key);
      m.set(key, { k: k | 0, v: v | 0 });
      return prev ? prev.v : 0;
    },
    mapGet: (recv: number, k: number) => {
      const e = mapState(recv).m.get(encodeKey(k | 0));
      return e ? e.v : 0;
    },
    mapGetOrDefault: (recv: number, k: number, def: number) => {
      const e = mapState(recv).m.get(encodeKey(k | 0));
      return e ? e.v : def | 0;
    },
    mapContainsKey: (recv: number, k: number) => (mapState(recv).m.has(encodeKey(k | 0)) ? 1 : 0),
    mapContainsValue: (recv: number, v: number) => {
      for (const e of mapState(recv).m.values()) if (objEq(e.v, v | 0, 0)) return 1;
      return 0;
    },
    mapRemove: (recv: number, k: number) => {
      const m = mapState(recv).m as Map<string, { k: number; v: number }>;
      const key = encodeKey(k | 0);
      const prev = m.get(key);
      if (prev) m.delete(key);
      return prev ? prev.v : 0;
    },
    mapSize: (recv: number) => mapState(recv).m.size,
    mapIsEmpty: (recv: number) => (mapState(recv).m.size === 0 ? 1 : 0),
    mapClear: (recv: number) => { mapState(recv).m.clear(); },
    mapPutAll: (recv: number, other: number) => {
      const os = HK.get(other);
      if (os && os.kind === "map") for (const e of os.m.values()) mapState(recv).m.set(encodeKey(e.k), { k: e.k, v: e.v });
    },
    mapKeySet: (recv: number) => { const p = allocObj(CID.HASHMAP_KEYSET, 16); HK.set(p, { kind: "setview", parent: recv, mode: "keys" }); return p; },
    mapValues: (recv: number) => { const p = allocObj(CID.HASHMAP_VALUES, 16); HK.set(p, { kind: "setview", parent: recv, mode: "values" }); return p; },
    mapEntrySet: (recv: number) => { const p = allocObj(CID.HASHMAP_ENTRYSET, 16); HK.set(p, { kind: "setview", parent: recv, mode: "entries" }); return p; },
    // sets + views
    setInit: () => {},
    setInitColl: (recv: number, coll: number) => { for (const x of collItems(coll)) setState(recv).m.set(encodeKey(x), x); },
    setAdd: (recv: number, obj: number) => {
      const m = setState(recv).m as Map<string, number>;
      const key = encodeKey(obj | 0);
      const had = m.has(key);
      if (!had) m.set(key, obj | 0);
      return had ? 0 : 1;
    },
    setContains: (recv: number, obj: number) => {
      const s = HK.get(recv);
      if (s && s.kind === "setview") return viewContainsImpl(recv, obj | 0);
      return setState(recv).m.has(encodeKey(obj | 0)) ? 1 : 0;
    },
    setRemoveElem: (recv: number, obj: number) => {
      const s = HK.get(recv);
      if (s && s.kind === "setview") {
        const pm = mapState(s.parent).m as Map<string, { k: number; v: number }>;
        if (s.mode === "keys") return pm.delete(encodeKey(obj | 0)) ? 1 : 0;
        if (s.mode === "values") { for (const [k, e] of pm) if (objEq(e.v, obj | 0, 0)) { pm.delete(k); return 1; } return 0; }
        const es = HK.get(obj | 0);
        if (es && es.kind === "entry") { const cur = pm.get(encodeKey(es.k)); if (cur && objEq(cur.v, es.v, 0)) { pm.delete(encodeKey(es.k)); return 1; } }
        return 0;
      }
      return setState(recv).m.delete(encodeKey(obj | 0)) ? 1 : 0;
    },
    setSize: (recv: number) => {
      const s = HK.get(recv);
      if (s && s.kind === "setview") return mapState(s.parent).m.size;
      return setState(recv).m.size;
    },
    setIsEmpty: (recv: number) => {
      const s = HK.get(recv);
      const n = s && s.kind === "setview" ? mapState(s.parent).m.size : setState(recv).m.size;
      return n === 0 ? 1 : 0;
    },
    setClear: (recv: number) => { setState(recv).m.clear(); },
    setIterator: (recv: number) => snapshotIter(recv, setItemsOf(recv, setState(recv)), CID.HASHMAP_KEYITER),
    setToArray: (recv: number) => allocRefArray(setItemsOf(recv, HK.get(recv) ?? setState(recv)).slice()),
    viewIterator: (recv: number) => viewIteratorImpl(recv),
    viewContains: (recv: number, obj: number) => viewContainsImpl(recv, obj | 0),
    viewClear: (recv: number) => {
      const s = HK.get(recv);
      if (s && s.kind === "setview") mapState(s.parent).m.clear();
    },
    // entries
    entryGetKey: (recv: number) => { const s = HK.get(recv); return s && s.kind === "entry" ? s.k : 0; },
    entryGetValue: (recv: number) => { const s = HK.get(recv); return s && s.kind === "entry" ? s.v : 0; },
    entrySetValue: (recv: number, v: number) => {
      const s = HK.get(recv);
      if (!s || s.kind !== "entry") return 0;
      const prev = s.v;
      s.v = v | 0;
      if (s.map !== 0) {
        const m = mapState(s.map).m as Map<string, { k: number; v: number }>;
        const e = m.get(encodeKey(s.k));
        if (e) e.v = v | 0;
      }
      return prev;
    },
    entryInit: (recv: number, k: number, v: number) => { HK.set(recv, { kind: "entry", k: k | 0, v: v | 0, map: 0 }); },
    entryNew: (k: number, v: number) => entryPtr(0, k | 0, v | 0),
    // arrays / collections / objects utilities
    arraysAsList: (arr: number) => { const p = allocObj(CID.ARRAYS_ARRAYLIST, 16); HK.set(p, { kind: "arrlist", arr: arr | 0 }); return p; },
    arraysSortIntArray: (arr: number) => {
      const len = readI32(arr + 4);
      const vals: number[] = [];
      for (let i = 0; i < len; i++) vals.push(readI32(arr + 12 + i * 4));
      vals.sort((x, y) => x - y);
      for (let i = 0; i < len; i++) writeI32(arr + 12 + i * 4, vals[i]);
    },
    arraysSortLongArray: (arr: number) => {
      const len = readI32(arr + 4);
      const vals: bigint[] = [];
      for (let i = 0; i < len; i++) vals.push(dv().getBigInt64(arr + 12 + i * 8, true));
      vals.sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
      for (let i = 0; i < len; i++) dv().setBigInt64(arr + 12 + i * 8, vals[i], true);
    },
    arraysSortDoubleArray: (arr: number) => {
      const len = readI32(arr + 4);
      const vals: number[] = [];
      for (let i = 0; i < len; i++) vals.push(dv().getFloat64(arr + 12 + i * 8, true));
      const cmp = (x: number, y: number) => (x !== x ? (y !== y ? 0 : 1) : y !== y ? -1 : x < y ? -1 : x > y ? 1 : 0);
      vals.sort(cmp);
      for (let i = 0; i < len; i++) dv().setFloat64(arr + 12 + i * 8, vals[i], true);
    },
    arraysSortFloatArray: (arr: number) => {
      const len = readI32(arr + 4);
      const vals: number[] = [];
      for (let i = 0; i < len; i++) vals.push(dv().getFloat32(arr + 12 + i * 4, true));
      const cmp = (x: number, y: number) => (x !== x ? (y !== y ? 0 : 1) : y !== y ? -1 : x < y ? -1 : x > y ? 1 : 0);
      vals.sort(cmp);
      for (let i = 0; i < len; i++) dv().setFloat32(arr + 12 + i * 4, vals[i], true);
    },
    arraysSortObjArray: (arr: number) => {
      const len = readI32(arr + 4);
      const items: number[] = [];
      for (let i = 0; i < len; i++) items.push(readI32(arr + 12 + i * 4));
      const sorted = sortPtrs(items);
      for (let i = 0; i < len; i++) writeI32(arr + 12 + i * 4, sorted[i]);
    },
    arraysToStringInt: (arr: number) => {
      if (arr === 0) return allocStringFromJs("null");
      const len = readI32(arr + 4);
      const parts: string[] = [];
      for (let i = 0; i < len; i++) parts.push(String(readI32(arr + 12 + i * 4)));
      return allocStringFromJs("[" + parts.join(", ") + "]");
    },
    arraysToStringLong: (arr: number) => {
      if (arr === 0) return allocStringFromJs("null");
      const len = readI32(arr + 4);
      const parts: string[] = [];
      for (let i = 0; i < len; i++) parts.push(dv().getBigInt64(arr + 12 + i * 8, true).toString());
      return allocStringFromJs("[" + parts.join(", ") + "]");
    },
    arraysToStringDouble: (arr: number) => {
      if (arr === 0) return allocStringFromJs("null");
      const len = readI32(arr + 4);
      const parts: string[] = [];
      for (let i = 0; i < len; i++) parts.push(javaDoubleToString(dv().getFloat64(arr + 12 + i * 8, true)));
      return allocStringFromJs("[" + parts.join(", ") + "]");
    },
    arraysToStringFloat: (arr: number) => {
      if (arr === 0) return allocStringFromJs("null");
      const len = readI32(arr + 4);
      const parts: string[] = [];
      for (let i = 0; i < len; i++) parts.push(javaFloatToString(dv().getFloat32(arr + 12 + i * 4, true)));
      return allocStringFromJs("[" + parts.join(", ") + "]");
    },
    arraysToStringObj: (arr: number) => {
      if (arr === 0) return allocStringFromJs("null");
      const len = readI32(arr + 4);
      const parts: string[] = [];
      for (let i = 0; i < len; i++) parts.push(renderObj(readI32(arr + 12 + i * 4), 0, new Set<number>()));
      return allocStringFromJs("[" + parts.join(", ") + "]");
    },
    arraysEqualsInt: (a: number, b: number) => {
      if (a === b) return 1;
      if (a === 0 || b === 0) return 0;
      const la = readI32(a + 4);
      if (la !== readI32(b + 4)) return 0;
      for (let i = 0; i < la; i++) if (readI32(a + 12 + i * 4) !== readI32(b + 12 + i * 4)) return 0;
      return 1;
    },
    arraysEqualsObj: (a: number, b: number) => {
      if (a === b) return 1;
      if (a === 0 || b === 0) return 0;
      const la = readI32(a + 4);
      if (la !== readI32(b + 4)) return 0;
      for (let i = 0; i < la; i++) if (!objEq(readI32(a + 12 + i * 4), readI32(b + 12 + i * 4), 0)) return 0;
      return 1;
    },
    collSortList: (recv: number) => {
      const s = HK.get(recv);
      const sorted = sortPtrs(listItems(recv));
      if (s && s.kind === "arrlist") { for (let i = 0; i < sorted.length; i++) writeI32(s.arr + 12 + i * 4, sorted[i]); }
      else { const items = listItems(recv); items.length = 0; items.push(...sorted); }
    },
    collReverseList: (recv: number) => {
      const s = HK.get(recv);
      if (s && s.kind === "arrlist") {
        const items = listItems(recv).reverse();
        for (let i = 0; i < items.length; i++) writeI32(s.arr + 12 + i * 4, items[i]);
      } else listItems(recv).reverse();
    },
    collShuffle: (recv: number, rnd: number) => {
      const s = HK.get(rnd);
      const items = listItems(recv);
      const idxs = (bound: number) => (s && s.kind === "random" ? rndNextIntBound(s, bound) : Math.floor(Math.random() * bound));
      for (let i = items.length; i > 1; i--) {
        const j = idxs(i);
        const t = items[i - 1]; items[i - 1] = items[j]; items[j] = t;
      }
    },
    collShuffleOwn: (recv: number) => {
      const items = listItems(recv);
      for (let i = items.length; i > 1; i--) {
        const j = Math.floor(Math.random() * i);
        const t = items[i - 1]; items[i - 1] = items[j]; items[j] = t;
      }
    },
    collEmptyList: () => {
      if (emptyListPtr === 0) { emptyListPtr = allocObj(CID.ARRAYLIST, 16); HK.set(emptyListPtr, { kind: "list", items: [] }); }
      return emptyListPtr;
    },
    collSingletonList: (obj: number) => { const p = allocObj(CID.ARRAYLIST, 16); HK.set(p, { kind: "list", items: [obj | 0] }); return p; },
    objectsRequireNonNull: (obj: number) => {
      if (obj === 0) { raiseExc("java/lang/NullPointerException"); return 0; }
      return obj;
    },
    objectsToStringDef: (obj: number, def: number) => (obj === 0 ? def | 0 : objToString(obj)),
    objectsHashArray: (arr: number) => {
      if (arr === 0) { raiseExc("java/lang/NullPointerException"); return 0; }
      const len = readI32(arr + 4);
      let h = 1;
      for (let i = 0; i < len; i++) h = (31 * h + objHash(readI32(arr + 12 + i * 4), 0)) | 0;
      return h;
    },
    // random
    randomInit0: (recv: number) => { HK.set(recv, { kind: "random", seed: (BigInt(Date.now()) ^ 0x5deece66dn) & RND_MASK }); },
    randomInitSeed: (recv: number, seed: bigint) => { HK.set(recv, { kind: "random", seed: (seed ^ RND_MULT) & RND_MASK }); },
    randomNextInt: (recv: number) => rndNext(rndState(recv), 32) | 0,
    randomNextIntBound: (recv: number, bound: number) => {
      if ((bound | 0) <= 0) { raiseExc("java/lang/IllegalArgumentException"); return 0; }
      return rndNextIntBound(rndState(recv), bound | 0);
    },
    randomNextLong: (recv: number) => {
      const s = rndState(recv);
      const hi = rndNext(s, 32);
      const lo = rndNext(s, 32);
      let v = (BigInt(hi) << 32n) + BigInt(lo);
      if (v >= 1n << 63n) v -= 1n << 64n;
      return v;
    },
    randomNextDouble: (recv: number) => {
      const s = rndState(recv);
      return Number((BigInt(rndNext(s, 26)) << 27n) + BigInt(rndNext(s, 27))) / 9007199254740992;
    },
    randomNextFloat: (recv: number) => Math.fround(rndNext(rndState(recv), 24) / 16777216),
    randomNextBoolean: (recv: number) => (rndNext(rndState(recv), 1) !== 0 ? 1 : 0),
    randomNextBytes: (recv: number, arr: number) => {
      const s = rndState(recv);
      const len = readI32(arr + 4);
      let i = 0;
      while (i < len) {
        let rnd = rndNext(s, 32);
        for (let n = Math.min(len - i, 4); n > 0; n--) {
          dv().setInt8(arr + 12 + i, rnd & 0xff);
          rnd >>= 8;
          i++;
        }
      }
    },
    // string tokenizer
    tokenizerInit: (recv: number, str: number) => { HK.set(recv, { kind: "tokenizer", tokens: tokenize(readString(str), null, false), idx: 0 }); },
    tokenizerInitDelims: (recv: number, str: number, delims: number) => { HK.set(recv, { kind: "tokenizer", tokens: tokenize(readString(str), readString(delims), false), idx: 0 }); },
    tokenizerInitDelimsRet: (recv: number, str: number, delims: number, ret: number) => { HK.set(recv, { kind: "tokenizer", tokens: tokenize(readString(str), readString(delims), ret !== 0), idx: 0 }); },
    tokenizerHasMore: (recv: number) => { const s = HK.get(recv); return s && s.idx < s.tokens.length ? 1 : 0; },
    tokenizerNext: (recv: number) => {
      const s = HK.get(recv);
      if (!s || s.idx >= s.tokens.length) { raiseExc("java/util/NoSuchElementException"); return 0; }
      return allocStringFromJs(s.tokens[s.idx++]);
    },
    tokenizerNextDelims: (recv: number) => {
      const s = HK.get(recv);
      if (!s || s.idx >= s.tokens.length) { raiseExc("java/util/NoSuchElementException"); return 0; }
      return allocStringFromJs(s.tokens[s.idx++]);
    },
    tokenizerCount: (recv: number) => { const s = HK.get(recv); return s ? s.tokens.length - s.idx : 0; },
    // optional
    optionalOf: (v: number) => {
      if (v === 0) { raiseExc("java/lang/NullPointerException"); const p = allocObj(CID.OPTIONAL, 16); HK.set(p, { kind: "optional", v: 0 }); return p; }
      const p = allocObj(CID.OPTIONAL, 16); HK.set(p, { kind: "optional", v: v | 0 }); return p;
    },
    optionalOfNullable: (v: number) => { const p = allocObj(CID.OPTIONAL, 16); HK.set(p, { kind: "optional", v: v | 0 }); return p; },
    optionalEmpty: () => { const p = allocObj(CID.OPTIONAL, 16); HK.set(p, { kind: "optional", v: 0 }); return p; },
    optionalIsPresent: (recv: number) => { const s = HK.get(recv); return s && s.v !== 0 ? 1 : 0; },
    optionalGet: (recv: number) => {
      const s = HK.get(recv);
      if (!s || s.v === 0) { raiseExc("java/util/NoSuchElementException"); return 0; }
      return s.v;
    },
    optionalOrElse: (recv: number, other: number) => { const s = HK.get(recv); return s && s.v !== 0 ? s.v : other | 0; },
    // big integer
    bigintInitStr: (recv: number, str: number) => {
      const txt = readString(str).trim();
      HK.set(recv, { kind: "bigint", v: BigInt(txt) });
    },
    bigintInitLong: (recv: number, v: bigint) => { HK.set(recv, { kind: "bigint", v }); },
    bigintValueOf: (v: bigint) => newBigInt(v),
    bigintAdd: (a: number, b: number) => newBigInt(biVal(a) + biVal(b)),
    bigintSub: (a: number, b: number) => newBigInt(biVal(a) - biVal(b)),
    bigintMul: (a: number, b: number) => newBigInt(biVal(a) * biVal(b)),
    bigintDiv: (a: number, b: number) => {
      const d = biVal(b);
      if (d === 0n) { raiseExc("java/lang/ArithmeticException"); return newBigInt(0n); }
      return newBigInt(biVal(a) / d);
    },
    bigintRem: (a: number, b: number) => {
      const d = biVal(b);
      if (d === 0n) { raiseExc("java/lang/ArithmeticException"); return newBigInt(0n); }
      return newBigInt(biVal(a) % d);
    },
    bigintNegate: (a: number) => newBigInt(-biVal(a)),
    bigintAbs: (a: number) => { const v = biVal(a); return newBigInt(v < 0n ? -v : v); },
    bigintCompare: (a: number, b: number) => { const x = biVal(a); const y = biVal(b); return x < y ? -1 : x > y ? 1 : 0; },
    bigintSignum: (a: number) => { const v = biVal(a); return v > 0n ? 1 : v < 0n ? -1 : 0; },
    bigintToString: (a: number) => allocStringFromJs(biVal(a).toString()),
    bigintIntValue: (a: number) => { let x = biVal(a) & 0xffffffffn; if (x >= 0x80000000n) x -= 0x100000000n; return Number(x) | 0; },
    bigintLongValue: (a: number) => { let x = biVal(a) & 0xffffffffffffffffn; if (x >= 1n << 63n) x -= 1n << 64n; return x; },
    bigintPow: (a: number, e: number) => {
      if ((e | 0) < 0) { raiseExc("java/lang/ArithmeticException"); return newBigInt(0n); }
      return newBigInt(biVal(a) ** BigInt(e | 0));
    },
    bigintShiftLeft: (a: number, n: number) => newBigInt(biVal(a) << BigInt(n | 0)),
    bigintShiftRight: (a: number, n: number) => newBigInt(biVal(a) >> BigInt(n | 0)),
    // io: byte-array streams
    baosInit: (recv: number) => { st(recv, () => ({ kind: "baos", bytes: [] as number[] })); },
    baosInitCap: (recv: number) => { st(recv, () => ({ kind: "baos", bytes: [] as number[] })); },
    baosWriteInt: (recv: number, b: number) => { st(recv, () => ({ kind: "baos", bytes: [] as number[] })).bytes.push(b & 0xff); },
    baosWriteBytes: (recv: number, arr: number) => {
      const s = st(recv, () => ({ kind: "baos", bytes: [] as number[] }));
      for (const x of readByteArray(arr)) s.bytes.push(x);
    },
    baosWriteBytesOff: (recv: number, arr: number, off: number, len: number) => {
      const s = st(recv, () => ({ kind: "baos", bytes: [] as number[] }));
      const bytes = readByteArray(arr);
      if ((off | 0) < 0 || (len | 0) < 0 || (off | 0) + (len | 0) > bytes.length) { raiseExc("java/lang/ArrayIndexOutOfBoundsException"); return; }
      for (let i = 0; i < (len | 0); i++) s.bytes.push(bytes[(off | 0) + i]);
    },
    baosToArray: (recv: number) => allocByteArrayFromJs(st(recv, () => ({ kind: "baos", bytes: [] as number[] })).bytes),
    baosSize: (recv: number) => st(recv, () => ({ kind: "baos", bytes: [] as number[] })).bytes.length,
    baosToString: (recv: number) => allocStringFromJs(dec.decode(new Uint8Array(st(recv, () => ({ kind: "baos", bytes: [] as number[] })).bytes))),
    baosReset: (recv: number) => { st(recv, () => ({ kind: "baos", bytes: [] as number[] })).bytes.length = 0; },
    baisInit: (recv: number, arr: number) => { HK.set(recv, { kind: "bais", bytes: [...readByteArray(arr)], pos: 0 }); },
    baisInitOff: (recv: number, arr: number, off: number, len: number) => {
      const bytes = readByteArray(arr);
      if ((off | 0) < 0 || (len | 0) < 0 || (off | 0) + (len | 0) > bytes.length) { raiseExc("java/lang/ArrayIndexOutOfBoundsException"); HK.set(recv, { kind: "bais", bytes: [], pos: 0 }); return; }
      HK.set(recv, { kind: "bais", bytes: [...bytes], pos: off | 0 });
    },
    baisRead: (recv: number) => {
      const s = st(recv, () => ({ kind: "bais", bytes: [] as number[], pos: 0 }));
      return s.pos < s.bytes.length ? s.bytes[s.pos++] : -1;
    },
    baisReadBytes: (recv: number, arr: number, off: number, len: number) => {
      const s = st(recv, () => ({ kind: "bais", bytes: [] as number[], pos: 0 }));
      if ((len | 0) === 0) return 0;
      if (s.pos >= s.bytes.length) return -1;
      const n = Math.min(len | 0, s.bytes.length - s.pos);
      for (let i = 0; i < n; i++) dv().setInt8(arr + 12 + (off | 0) + i, s.bytes[s.pos + i]);
      s.pos += n;
      return n;
    },
    baisAvailable: (recv: number) => {
      const s = st(recv, () => ({ kind: "bais", bytes: [] as number[], pos: 0 }));
      return s.bytes.length - s.pos;
    },
    baisSkip: (recv: number, n: bigint) => {
      const s = st(recv, () => ({ kind: "bais", bytes: [] as number[], pos: 0 }));
      const skip = Math.min(Number(n), s.bytes.length - s.pos);
      s.pos += Math.max(0, skip);
      return BigInt(Math.max(0, skip));
    },
    // io: readers/writers
    sreaderInit: (recv: number, str: number) => { HK.set(recv, { kind: "sreader", str: readString(str), pos: 0 }); },
    sreaderRead: (recv: number) => {
      const s = st(recv, () => ({ kind: "sreader", str: "", pos: 0 }));
      return s.pos < s.str.length ? s.str.charCodeAt(s.pos++) : -1;
    },
    sreaderReadChars: (recv: number, arr: number, off: number, len: number) => {
      const s = st(recv, () => ({ kind: "sreader", str: "", pos: 0 }));
      if ((len | 0) === 0) return 0;
      if (s.pos >= s.str.length) return -1;
      const n = Math.min(len | 0, s.str.length - s.pos);
      for (let i = 0; i < n; i++) dv().setUint16(arr + 12 + ((off | 0) + i) * 2, s.str.charCodeAt(s.pos + i), true);
      s.pos += n;
      return n;
    },
    sreaderReady: () => 1,
    swriterInit: () => {},
    swriterWriteStr: (recv: number, str: number) => { st(recv, () => ({ kind: "swriter", text: "" })).text += readString(str); },
    swriterWriteInt: (recv: number, c: number) => { st(recv, () => ({ kind: "swriter", text: "" })).text += String.fromCharCode(c & 0xffff); },
    swriterWriteChars: (recv: number, arr: number, off: number, len: number) => {
      const s = st(recv, () => ({ kind: "swriter", text: "" }));
      for (let i = 0; i < (len | 0); i++) s.text += String.fromCharCode(dv().getUint16(arr + 12 + ((off | 0) + i) * 2, true));
    },
    swriterWriteFullArray: (recv: number, arr: number) => {
      const s = st(recv, () => ({ kind: "swriter", text: "" }));
      const len = readI32(arr + 4);
      for (let i = 0; i < len; i++) s.text += String.fromCharCode(dv().getUint16(arr + 12 + i * 2, true));
    },
    swriterString: (recv: number) => allocStringFromJs(st(recv, () => ({ kind: "swriter", text: "" })).text),
    swriterGetBuffer: (recv: number) => {
      const p = allocObj(CID.STRING_BUILDER, 32);
      sbWrite(p, st(recv, () => ({ kind: "swriter", text: "" })).text);
      return p;
    },
    // --- java.io.File family (in-memory VFS) ---
    fileInitPath: (recv: number, pathPtr: number) => {
      const d = vfsDisp(readString(pathPtr));
      HK.set(recv, { kind: "file", path: vfsAbs(d), disp: d });
    },
    fileInitParentChild: (recv: number, parentPtr: number, childPtr: number) => {
      const parent = readString(parentPtr);
      const child = readString(childPtr);
      const joined = child.startsWith("/") || child.startsWith("\\") ? child : parent === "" ? child : parent + "/" + child;
      const d = vfsDisp(joined);
      HK.set(recv, { kind: "file", path: vfsAbs(d), disp: d });
    },
    fileInitParentFileChild: (recv: number, parentRecv: number, childPtr: number) => {
      const parent = fileDisp(parentRecv);
      const child = readString(childPtr);
      const joined = child.startsWith("/") || child.startsWith("\\") ? child : parent === "" ? child : parent + "/" + child;
      const d = vfsDisp(joined);
      HK.set(recv, { kind: "file", path: vfsAbs(d), disp: d });
    },
    fileGetPath: (recv: number) => allocStringFromJs(fileDisp(recv)),
    fileGetName: (recv: number) => allocStringFromJs(dispBase(fileDisp(recv))),
    fileGetParent: (recv: number) => {
      const par = dispParent(fileDisp(recv));
      return par === null ? 0 : allocStringFromJs(par);
    },
    fileGetParentFile: (recv: number) => {
      const par = dispParent(fileDisp(recv));
      return par === null ? 0 : fileAlloc(vfsAbs(par), par);
    },
    fileGetAbsPath: (recv: number) => allocStringFromJs(fileRecOf(recv).path),
    fileExists: (recv: number) => { const p = fileRecOf(recv).path; return vfsFiles.has(p) || vfsDirs.has(p) ? 1 : 0; },
    fileIsFile: (recv: number) => (vfsFiles.has(fileRecOf(recv).path) ? 1 : 0),
    fileIsDirectory: (recv: number) => (vfsDirs.has(fileRecOf(recv).path) ? 1 : 0),
    fileLength: (recv: number) => BigInt(vfsReadAll(fileRecOf(recv).path).length),
    fileDelete: (recv: number) => {
      const p = fileRecOf(recv).path;
      if (vfsFiles.has(p)) { vfsFiles.delete(p); vfsTimes.delete(p); return 1; }
      if (p !== "/" && vfsDirs.has(p)) {
        const prefix = p + "/";
        for (const k of vfsFiles.keys()) if (k.startsWith(prefix)) return 0;
        for (const d of vfsDirs) if (d !== p && d.startsWith(prefix)) return 0;
        vfsDirs.delete(p); vfsTimes.delete(p); return 1;
      }
      return 0;
    },
    fileMkdir: (recv: number) => {
      const p = fileRecOf(recv).path;
      const parent = vfsParent(p);
      if (vfsDirs.has(p) || vfsFiles.has(p) || parent === null || !vfsDirs.has(parent)) return 0;
      vfsDirs.add(p); vfsTouch(p); return 1;
    },
    fileMkdirs: (recv: number) => {
      const p = fileRecOf(recv).path;
      const existed = vfsDirs.has(p) || vfsFiles.has(p);
      vfsEnsureDir(p);
      vfsTouch(p);
      return existed ? 0 : 1;
    },
    fileCreateNewFile: (recv: number) => {
      const p = fileRecOf(recv).path;
      if (vfsFiles.has(p) || vfsDirs.has(p)) return 0;
      const parent = vfsParent(p);
      if (parent === null || !vfsDirs.has(parent)) { raiseExc("java/io/IOException"); return 0; }
      vfsFiles.set(p, new Uint8Array(0)); vfsTouch(p); return 1;
    },
    fileRenameTo: (recv: number, other: number) => {
      const from = fileRecOf(recv).path;
      const to = fileRecOf(other).path;
      if (from === to) return 1;
      const isFile = vfsFiles.has(from);
      const isDir = vfsDirs.has(from);
      if (!isFile && !isDir) return 0;
      const parent = vfsParent(to);
      if (parent === null || !vfsDirs.has(parent)) return 0;
      if (isFile) {
        vfsFiles.set(to, vfsFiles.get(from)!);
        vfsFiles.delete(from);
        const t = vfsTimes.get(from); vfsTimes.delete(from);
        if (t !== undefined) vfsTimes.set(to, t);
        return 1;
      }
      const prefix = from + "/";
      for (const [k, v] of [...vfsFiles.entries()]) {
        if (k.startsWith(prefix)) { vfsFiles.set(to + k.slice(from.length), v); vfsFiles.delete(k); }
      }
      for (const [k, v] of [...vfsTimes.entries()]) {
        if (k.startsWith(prefix)) { vfsTimes.set(to + k.slice(from.length), v); vfsTimes.delete(k); }
      }
      for (const d of [...vfsDirs]) {
        if (d === from || d.startsWith(prefix)) { vfsDirs.delete(d); vfsDirs.add(to + d.slice(from.length)); }
      }
      return 1;
    },
    fileListStr: (recv: number) => {
      const p = fileRecOf(recv).path;
      if (!vfsDirs.has(p)) return 0;
      const names = new Set<string>();
      const prefix = p === "/" ? "/" : p + "/";
      for (const k of vfsFiles.keys()) if (k.startsWith(prefix)) names.add(k.slice(prefix.length).split("/")[0]);
      for (const d of vfsDirs) if (d.startsWith(prefix) && d !== p) names.add(d.slice(prefix.length).split("/")[0]);
      return allocStringArrayFromJs([...names].sort());
    },
    fileCanRead: (recv: number) => { const p = fileRecOf(recv).path; return vfsFiles.has(p) || vfsDirs.has(p) ? 1 : 0; },
    fileCanWrite: (recv: number) => { const p = fileRecOf(recv).path; if (vfsFiles.has(p)) return 1; if (vfsDirs.has(p)) return 1; const par = vfsParent(p); return par !== null && vfsDirs.has(par) ? 1 : 0; },
    fileCanExecute: (recv: number) => (vfsFiles.has(fileRecOf(recv).path) ? 1 : 0),
    fileLastModified: (recv: number) => BigInt(vfsTimes.get(fileRecOf(recv).path) ?? 0),
    fileToString: (recv: number) => allocStringFromJs(fileDisp(recv)),
    fileEquals: (recv: number, other: number) => {
      if (other === 0) return 0;
      const o = HK.get(other);
      return o && o.kind === "file" && (o.disp ?? o.path) === fileDisp(recv) ? 1 : 0;
    },
    fileHashCode: (recv: number) => javaStringHash(fileDisp(recv)),
    fileCompareTo: (recv: number, other: number) => {
      const a = fileDisp(recv);
      const b = other !== 0 ? fileDisp(other) : "";
      return a < b ? -1 : a > b ? 1 : 0;
    },
    fisInitPath: (recv: number, pathPtr: number) => {
      const key = vfsAbs(readString(pathPtr));
      const ok = fisOpen(key);
      HK.set(recv, { kind: "fis", path: key, pos: 0, closed: !ok });
    },
    fisInitFile: (recv: number, fileRecv: number) => {
      const key = fileRecOf(fileRecv).path;
      const ok = fisOpen(key);
      HK.set(recv, { kind: "fis", path: key, pos: 0, closed: !ok });
    },
    fisRead: (recv: number) => {
      const s = st(recv, () => ({ kind: "fis", path: "/", pos: 0, closed: false }));
      if (s.closed) { raiseExc("java/io/IOException"); return -1; }
      const data = streamBytesOf(recv);
      return s.pos < data.length ? data[s.pos++] : -1;
    },
    fisReadBytes: (recv: number, arr: number, off: number, len: number) => streamReadBytes(recv, arr, off, len),
    fisReadAll: (recv: number, arr: number) => streamReadBytes(recv, arr, 0, readByteArray(arr).length),
    fisAvailable: (recv: number) => {
      const s = st(recv, () => ({ kind: "fis", path: "/", pos: 0, closed: false }));
      return Math.max(0, streamBytesOf(recv).length - s.pos);
    },
    fisClose: (recv: number) => { const s = HK.get(recv); if (s) s.closed = true; },
    fisSkip: (recv: number, n: bigint) => {
      const s = st(recv, () => ({ kind: "fis", path: "/", pos: 0, closed: false }));
      const data = streamBytesOf(recv);
      const skip = Math.min(Number(n), Math.max(0, data.length - s.pos));
      s.pos += Math.max(0, skip);
      return BigInt(Math.max(0, skip));
    },
    fosInitPath: (recv: number, pathPtr: number) => {
      const key = vfsAbs(readString(pathPtr));
      const ok = fosOpen(key, false);
      HK.set(recv, { kind: "fos", path: key, pos: 0, closed: !ok });
    },
    fosInitPathAppend: (recv: number, pathPtr: number, append: number) => {
      const key = vfsAbs(readString(pathPtr));
      const ap = append !== 0;
      const ok = fosOpen(key, ap);
      HK.set(recv, { kind: "fos", path: key, pos: ap ? vfsReadAll(key).length : 0, closed: !ok });
    },
    fosInitFile: (recv: number, fileRecv: number) => {
      const key = fileRecOf(fileRecv).path;
      const ok = fosOpen(key, false);
      HK.set(recv, { kind: "fos", path: key, pos: 0, closed: !ok });
    },
    fosInitFileAppend: (recv: number, fileRecv: number, append: number) => {
      const key = fileRecOf(fileRecv).path;
      const ap = append !== 0;
      const ok = fosOpen(key, ap);
      HK.set(recv, { kind: "fos", path: key, pos: ap ? vfsReadAll(key).length : 0, closed: !ok });
    },
    fosWriteInt: (recv: number, b: number) => streamWriteBytes(recv, new Uint8Array([b & 0xff]), 0, 1),
    fosWriteBytes: (recv: number, arr: number, off: number, len: number) => {
      const bytes = readByteArray(arr);
      streamWriteBytes(recv, bytes, off, len);
    },
    fosWriteAll: (recv: number, arr: number) => { const b = readByteArray(arr); streamWriteBytes(recv, b, 0, b.length); },
    fosFlush: () => undefined,
    fosClose: (recv: number) => { const s = HK.get(recv); if (s) s.closed = true; },
    rafInitPath: (recv: number, pathPtr: number, modePtr: number) => {
      const key = vfsAbs(readString(pathPtr));
      const mode = readString(modePtr);
      HK.set(recv, { kind: "raf", path: key, pos: 0, closed: false, writable: false });
      rafOpen(recv, key, mode);
    },
    rafInitFile: (recv: number, fileRecv: number, modePtr: number) => {
      const key = fileRecOf(fileRecv).path;
      HK.set(recv, { kind: "raf", path: key, pos: 0, closed: false, writable: false });
      rafOpen(recv, key, readString(modePtr));
    },
    rafRead: (recv: number) => {
      const s = st(recv, () => ({ kind: "raf", path: "/", pos: 0, closed: false, writable: false }));
      if (s.closed) { raiseExc("java/io/IOException"); return -1; }
      const data = vfsReadAll(s.path as string);
      return s.pos < data.length ? data[s.pos++] : -1;
    },
    rafReadBytes: (recv: number, arr: number, off: number, len: number) => {
      const s = st(recv, () => ({ kind: "raf", path: "/", pos: 0, closed: false, writable: false }));
      if (s.closed) { raiseExc("java/io/IOException"); return -1; }
      const data = vfsReadAll(s.path as string);
      if ((len | 0) === 0) return 0;
      if (s.pos >= data.length) return -1;
      const n = Math.min(len | 0, data.length - s.pos);
      for (let i = 0; i < n; i++) dv().setInt8(arr + 12 + (off | 0) + i, data[s.pos + i]);
      s.pos += n;
      return n;
    },
    rafReadAll: (recv: number, arr: number) => {
      const s2 = st(recv, () => ({ kind: "raf", path: "/", pos: 0, closed: false, writable: false }));
      if (s2.closed) { raiseExc("java/io/IOException"); return -1; }
      const len = readByteArray(arr).length;
      const data = vfsReadAll(s2.path);
      if (len === 0) return 0;
      if (s2.pos >= data.length) return -1;
      const n = Math.min(len, data.length - s2.pos);
      for (let i = 0; i < n; i++) dv().setInt8(arr + 12 + i, data[s2.pos + i]);
      s2.pos += n;
      return n;
    },
    rafWriteInt: (recv: number, b: number) => {
      const s = st(recv, () => ({ kind: "raf", path: "/", pos: 0, closed: false, writable: false }));
      if (s.closed || !s.writable) { raiseExc("java/io/IOException"); return; }
      vfsWriteAt(s.path as string, s.pos as number, new Uint8Array([b & 0xff]));
      s.pos = (s.pos as number) + 1;
    },
    rafWriteBytes: (recv: number, arr: number, off: number, len: number) => {
      const s = st(recv, () => ({ kind: "raf", path: "/", pos: 0, closed: false, writable: false }));
      if (s.closed || !s.writable) { raiseExc("java/io/IOException"); return; }
      const bytes = readByteArray(arr);
      vfsWriteAt(s.path as string, s.pos as number, bytes.subarray(off | 0, (off | 0) + (len | 0)));
      s.pos = (s.pos as number) + (len | 0);
    },
    rafWriteAll: (recv: number, arr: number) => {
      const s2 = st(recv, () => ({ kind: "raf", path: "/", pos: 0, closed: false, writable: false }));
      if (s2.closed || !s2.writable) { raiseExc("java/io/IOException"); return; }
      const bytes = readByteArray(arr);
      vfsWriteAt(s2.path, s2.pos, bytes);
      s2.pos += bytes.length;
    },
    rafSeek: (recv: number, pos: bigint) => {
      const s = st(recv, () => ({ kind: "raf", path: "/", pos: 0, closed: false, writable: false }));
      if (s.closed || Number(pos) < 0) { raiseExc("java/io/IOException"); return; }
      s.pos = Number(pos);
    },
    rafPos: (recv: number) => BigInt(st(recv, () => ({ kind: "raf", path: "/", pos: 0, closed: false, writable: false })).pos ?? 0),
    rafLength: (recv: number) => BigInt(vfsReadAll(st(recv, () => ({ kind: "raf", path: "/", pos: 0, closed: false, writable: false })).path as string).length),
    rafSetLength: (recv: number, len: bigint) => {
      const s = st(recv, () => ({ kind: "raf", path: "/", pos: 0, closed: false, writable: false }));
      if (s.closed || !s.writable) { raiseExc("java/io/IOException"); return; }
      const key = s.path as string;
      const n = Math.max(0, Number(len));
      const cur = vfsReadAll(key);
      if (cur.length !== n) {
        const nxt = new Uint8Array(n);
        nxt.set(cur.subarray(0, Math.min(cur.length, n)));
        vfsFiles.set(key, nxt);
        vfsTouch(key);
      }
    },
    rafClose: (recv: number) => { const s = HK.get(recv); if (s) s.closed = true; },
    // --- java.net.URL value semantics ---
    urlInitSpec: (recv: number, specPtr: number) => { HK.set(recv, urlParse(readString(specPtr), null)); },
    urlInit3: (recv: number, protoPtr: number, hostPtr: number, filePtr: number) => {
      const file = readString(filePtr);
      const q = file.indexOf("?");
      HK.set(recv, {
        kind: "url",
        protocol: readString(protoPtr).toLowerCase(),
        authority: readString(hostPtr),
        userInfo: null,
        host: readString(hostPtr),
        port: -1,
        hasAuthority: true,
        path: q >= 0 ? file.slice(0, q) : file,
        query: q >= 0 ? file.slice(q + 1) : null,
        ref: null,
      });
    },
    urlInitCtx: (recv: number, ctxRecv: number, specPtr: number) => {
      const base = ctxRecv !== 0 ? urlRecOf(ctxRecv) : null;
      HK.set(recv, urlParse(readString(specPtr), base));
    },
    urlGetProtocol: (recv: number) => allocStringFromJs(urlRecOf(recv).protocol),
    urlGetHost: (recv: number) => allocStringFromJs(urlRecOf(recv).host),
    urlGetPort: (recv: number) => urlRecOf(recv).port,
    urlGetDefaultPort: (recv: number) => urlDefaultPort(urlRecOf(recv).protocol),
    urlGetPath: (recv: number) => allocStringFromJs(urlRecOf(recv).path),
    urlGetFile: (recv: number) => { const r = urlRecOf(recv); return allocStringFromJs(r.path + (r.query !== null ? "?" + r.query : "")); },
    urlGetQuery: (recv: number) => { const q = urlRecOf(recv).query; return q === null ? 0 : allocStringFromJs(q); },
    urlGetRef: (recv: number) => { const q = urlRecOf(recv).ref; return q === null ? 0 : allocStringFromJs(q); },
    urlGetAuthority: (recv: number) => { const r = urlRecOf(recv); return r.hasAuthority ? allocStringFromJs(r.authority) : 0; },
    urlGetUserInfo: (recv: number) => { const u = urlRecOf(recv).userInfo; return u === null ? 0 : allocStringFromJs(u); },
    urlToString: (recv: number) => allocStringFromJs(urlExternal(urlRecOf(recv))),
    urlEquals: (recv: number, other: number) => {
      if (other === 0) return 0;
      const o = HK.get(other);
      return o && o.kind === "url" ? (urlKey(urlRecOf(recv)) === urlKey(o as UrlRec) ? 1 : 0) : 0;
    },
    urlHashCode: (recv: number) => javaStringHash(urlKey(urlRecOf(recv))),
    urlSameFile: (recv: number, other: number) => {
      if (other === 0) return 0;
      const o = HK.get(other);
      return o && o.kind === "url" ? (urlKey(urlRecOf(recv)) === urlKey(o as UrlRec) ? 1 : 0) : 0;
    },
    // --- java.awt value classes (heap fields at +8/+12) ---
    pointInit: (recv: number) => { writeI32(recv + 8, 0); writeI32(recv + 12, 0); },
    pointInitXY: (recv: number, x: number, y: number) => { writeI32(recv + 8, x | 0); writeI32(recv + 12, y | 0); },
    pointInitPoint: (recv: number, src: number) => { writeI32(recv + 8, readI32(src + 8)); writeI32(recv + 12, readI32(src + 12)); },
    pointMove: (recv: number, x: number, y: number) => { writeI32(recv + 8, x | 0); writeI32(recv + 12, y | 0); },
    pointTranslate: (recv: number, dx: number, dy: number) => { writeI32(recv + 8, (readI32(recv + 8) + (dx | 0)) | 0); writeI32(recv + 12, (readI32(recv + 12) + (dy | 0)) | 0); },
    pointGetLocation: (recv: number) => {
      const p = allocObj(idByName.get("java/awt/Point") ?? 62, 16);
      writeI32(p + 8, readI32(recv + 8)); writeI32(p + 12, readI32(recv + 12));
      return p;
    },
    pointSetLocationXY: (recv: number, x: number, y: number) => { writeI32(recv + 8, x | 0); writeI32(recv + 12, y | 0); },
    pointSetLocationPoint: (recv: number, src: number) => { writeI32(recv + 8, readI32(src + 8)); writeI32(recv + 12, readI32(src + 12)); },
    pointSetLocationDD: (recv: number, x: number, y: number) => { writeI32(recv + 8, Math.trunc(x) | 0); writeI32(recv + 12, Math.trunc(y) | 0); },
    pointGetX: (recv: number) => readI32(recv + 8),
    pointGetY: (recv: number) => readI32(recv + 12),
    pointEquals: (recv: number, other: number) => {
      if (other === 0) return 0;
      return readI32(recv + 8) === readI32(other + 8) && readI32(recv + 12) === readI32(other + 12) ? 1 : 0;
    },
    pointHashCode: (recv: number) => (31 * readI32(recv + 8) + readI32(recv + 12)) | 0,
    pointToString: (recv: number) => allocStringFromJs(`java.awt.Point[x=${readI32(recv + 8)},y=${readI32(recv + 12)}]`),
    dimInit: (recv: number) => { writeI32(recv + 8, 0); writeI32(recv + 12, 0); },
    dimInitWH: (recv: number, w: number, h: number) => { writeI32(recv + 8, w | 0); writeI32(recv + 12, h | 0); },
    dimInitDim: (recv: number, src: number) => { writeI32(recv + 8, readI32(src + 8)); writeI32(recv + 12, readI32(src + 12)); },
    dimSetSizeWH: (recv: number, w: number, h: number) => { writeI32(recv + 8, w | 0); writeI32(recv + 12, h | 0); },
    dimSetSizeDim: (recv: number, src: number) => { writeI32(recv + 8, readI32(src + 8)); writeI32(recv + 12, readI32(src + 12)); },
    dimSetSizeDD: (recv: number, w: number, h: number) => { writeI32(recv + 8, Math.trunc(w) | 0); writeI32(recv + 12, Math.trunc(h) | 0); },
    dimGetSize: (recv: number) => {
      const p = allocObj(idByName.get("java/awt/Dimension") ?? 63, 16);
      writeI32(p + 8, readI32(recv + 8)); writeI32(p + 12, readI32(recv + 12));
      return p;
    },
    dimGetWidth: (recv: number) => readI32(recv + 8),
    dimGetHeight: (recv: number) => readI32(recv + 12),
    dimEquals: (recv: number, other: number) => {
      if (other === 0) return 0;
      return readI32(recv + 8) === readI32(other + 8) && readI32(recv + 12) === readI32(other + 12) ? 1 : 0;
    },
    dimHashCode: (recv: number) => (31 * readI32(recv + 8) + readI32(recv + 12)) | 0,
    dimToString: (recv: number) => allocStringFromJs(`java.awt.Dimension[width=${readI32(recv + 8)},height=${readI32(recv + 12)}]`),
    // --- networking bridge ---
    raiseUnsupported: (msgPtr: number) => {
      const cid = idByName.get("java/lang/UnsupportedOperationException") ?? 32;
      const p = allocObj(cid, 16);
      writeI32(p + 4, msgPtr | 0);
      writeI32(EXC_CELL_ADDR, p);
    },
    urlOpenStream: (recv: number) => {
      const ext = urlExternal(urlRecOf(recv));
      const res = syncXhr("GET", ext, [], null, 0);
      if (!res || res.status === 0) { raiseExcMsg("java/net/ConnectException", `failed to connect to ${ext}`); return 0; }
      if (res.status >= 400) { raiseExcMsg("java/io/FileNotFoundException", `${ext} -> HTTP ${res.status}`); return 0; }
      return allocBais(res.body);
    },
    urlOpenConnection: (recv: number) => {
      const p = allocObj(idByName.get("java/net/HttpURLConnection") ?? 75, 16);
      HK.set(p, freshConnRec(urlExternal(urlRecOf(recv))));
      return p;
    },
    urlOpenConnectionProxy: (recv: number, _proxy: number) => {
      const p = allocObj(idByName.get("java/net/HttpURLConnection") ?? 75, 16);
      HK.set(p, freshConnRec(urlExternal(urlRecOf(recv))));
      return p;
    },
    urlConnAlloc: (recv: number, urlPtr: number) => {
      HK.set(recv, freshConnRec(urlExternal(urlRecOf(urlPtr))));
    },
    connConnect: (recv: number) => { connConnectImpl(recv); },
    connGetInputStream: (recv: number) => {
      connConnectImpl(recv);
      const s = connRecOf(recv);
      if (!s.connected) return 0;
      if (s.status >= 400) { raiseExcMsg("java/io/FileNotFoundException", `${s.urlExt} -> HTTP ${s.status}`); return 0; }
      return allocBais(s.respBody);
    },
    connGetErrorStream: (recv: number) => {
      connConnectImpl(recv);
      const s = connRecOf(recv);
      return s.errorBody ? allocBais(s.errorBody) : 0;
    },
    connGetOutputStream: (recv: number) => {
      const s = connRecOf(recv);
      if (!s.doOutput) { raiseExcMsg("java/net/ProtocolException", "cannot write to a URLConnection that is not set to doOutput"); return 0; }
      const p = allocObj(idByName.get("java/io/OutputStream") ?? 77, 16);
      HK.set(p, { kind: "httpout", conn: recv, closed: false });
      return p;
    },
    connGetURL: (recv: number) => allocUrlFromExt(connRecOf(recv).urlExt),
    connGetResponseCode: (recv: number) => { connConnectImpl(recv); return connRecOf(recv).status; },
    connGetResponseMessage: (recv: number) => { connConnectImpl(recv); return allocStringFromJs(connRecOf(recv).statusText); },
    connSetRequestMethod: (recv: number, methodPtr: number) => {
      const s = connRecOf(recv);
      if (s.connected) { raiseExcMsg("java/net/ProtocolException", "cannot reset HTTP method after connect"); return; }
      s.method = readString(methodPtr).toUpperCase();
    },
    connGetRequestMethod: (recv: number) => allocStringFromJs(connRecOf(recv).method),
    connSetRequestProperty: (recv: number, keyPtr: number, valPtr: number) => {
      const s = connRecOf(recv);
      const k = readString(keyPtr);
      s.headers = s.headers.filter(([h]) => h.toLowerCase() !== k.toLowerCase());
      s.headers.push([k, readString(valPtr)]);
    },
    connAddRequestProperty: (recv: number, keyPtr: number, valPtr: number) => {
      connRecOf(recv).headers.push([readString(keyPtr), readString(valPtr)]);
    },
    connGetRequestProperty: (recv: number, keyPtr: number) => {
      const k = readString(keyPtr).toLowerCase();
      const hit = connRecOf(recv).headers.find(([h]) => h.toLowerCase() === k);
      return hit ? allocStringFromJs(hit[1]) : 0;
    },
    connSetDoOutput: (recv: number, v: number) => { connRecOf(recv).doOutput = v !== 0; },
    connGetDoOutput: (recv: number) => (connRecOf(recv).doOutput ? 1 : 0),
    connSetDoInput: (recv: number, v: number) => { connRecOf(recv).doInput = v !== 0; },
    connSetUseCaches: (recv: number, v: number) => { connRecOf(recv).useCaches = v !== 0; },
    connSetConnectTimeout: (recv: number, v: number) => { connRecOf(recv).connectTimeout = v | 0; },
    connSetReadTimeout: (recv: number, v: number) => { connRecOf(recv).readTimeout = v | 0; },
    connGetHeaderField: (recv: number, namePtr: number) => {
      connConnectImpl(recv);
      const v = connRecOf(recv).respHeaders.get(readString(namePtr).toLowerCase());
      return v === undefined ? 0 : allocStringFromJs(v);
    },
    connGetHeaderFieldKey: (recv: number, n: number) => {
      connConnectImpl(recv);
      const entries = [...connRecOf(recv).respHeaders.entries()];
      const i = n | 0;
      return i >= 0 && i < entries.length ? allocStringFromJs(entries[i][0]) : 0;
    },
    connGetHeaderFieldAt: (recv: number, n: number) => {
      connConnectImpl(recv);
      const entries = [...connRecOf(recv).respHeaders.entries()];
      const i = n | 0;
      return i >= 0 && i < entries.length ? allocStringFromJs(entries[i][1]) : 0;
    },
    connGetHeaderFields: () => 0,
    connGetContentType: (recv: number) => {
      const v = connRecOf(recv).respHeaders.get("content-type");
      return v === undefined ? 0 : allocStringFromJs(v);
    },
    connGetContentLength: (recv: number) => {
      const v = connRecOf(recv).respHeaders.get("content-length");
      if (v === undefined) return -1;
      const n = parseInt(v, 10);
      return Number.isFinite(n) ? n | 0 : -1;
    },
    connGetContentLengthLong: (recv: number) => {
      const v = connRecOf(recv).respHeaders.get("content-length");
      if (v === undefined) return BigInt(-1);
      const n = parseInt(v, 10);
      return Number.isFinite(n) ? BigInt(n) : BigInt(-1);
    },
    connGetContentEncoding: (recv: number) => {
      const v = connRecOf(recv).respHeaders.get("content-encoding");
      return v === undefined ? 0 : allocStringFromJs(v);
    },
    connGetLastModified: (recv: number) => {
      const v = connRecOf(recv).respHeaders.get("last-modified");
      if (v === undefined) return BigInt(0);
      const t = Date.parse(v);
      return BigInt(Number.isFinite(t) ? t : 0);
    },
    connGetDate: (recv: number) => {
      const v = connRecOf(recv).respHeaders.get("date");
      if (v === undefined) return BigInt(0);
      const t = Date.parse(v);
      return BigInt(Number.isFinite(t) ? t : 0);
    },
    connGetExpiration: (recv: number) => {
      const v = connRecOf(recv).respHeaders.get("expires");
      if (v === undefined) return BigInt(0);
      const t = Date.parse(v);
      return BigInt(Number.isFinite(t) ? t : 0);
    },
    connDisconnect: (recv: number) => {
      const s = connRecOf(recv);
      s.connected = false; s.status = 0; s.statusText = "";
      s.respHeaders = new Map(); s.respBody = new Uint8Array(0); s.errorBody = null;
    },
    connUsingProxy: () => 0,
    httpGetInstanceFollowRedirects: () => 1,
    httpSetInstanceFollowRedirects: () => undefined,
    sockInitEmpty: (recv: number) => { HK.set(recv, freshSockRec()); },
    sockInitHostPort: (recv: number, hostPtr: number, port: number) => {
      HK.set(recv, freshSockRec());
      sockConnectImpl(recv, readString(hostPtr), port | 0);
    },
    sockInitAddrPort: (recv: number, addrRecv: number, port: number) => {
      HK.set(recv, freshSockRec());
      const a = inetRecOf(addrRecv);
      sockConnectImpl(recv, a.host, port | 0);
    },
    sockInitHostPortBind: (recv: number, hostPtr: number, port: number) => {
      HK.set(recv, freshSockRec());
      sockConnectImpl(recv, readString(hostPtr), port | 0);
    },
    sockInitAddrPortBind: (recv: number, addrRecv: number, port: number) => {
      HK.set(recv, freshSockRec());
      const a = inetRecOf(addrRecv);
      sockConnectImpl(recv, a.host, port | 0);
    },
    sockConnectAddr: (recv: number, addrRecv: number) => {
      const a = isaRecOf(addrRecv);
      sockConnectImpl(recv, a.host, a.port | 0);
    },
    sockConnectAddrTimeout: (recv: number, addrRecv: number, _timeout: number) => {
      const a = isaRecOf(addrRecv);
      sockConnectImpl(recv, a.host, a.port | 0);
    },
    sockGetInputStream: (recv: number) => {
      const s = sockRecOf(recv);
      if (!s.connected) { raiseExcMsg("java/net/SocketException", "socket is not connected"); return 0; }
      const p = allocObj(idByName.get("java/io/InputStream") ?? 76, 16);
      HK.set(p, { kind: "sockin", sock: recv, pos: 0, closed: false });
      return p;
    },
    sockGetOutputStream: (recv: number) => {
      const s = sockRecOf(recv);
      if (!s.connected) { raiseExcMsg("java/net/SocketException", "socket is not connected"); return 0; }
      const p = allocObj(idByName.get("java/io/OutputStream") ?? 77, 16);
      HK.set(p, { kind: "sockout", sock: recv, closed: false });
      return p;
    },
    sockClose: (recv: number) => {
      const s = sockRecOf(recv);
      if (s.closed) return;
      s.closed = true;
      if (s.session) {
        syncJson("POST", gatewayBase() + "/close", { session: s.session }, 5000);
        s.session = null;
      }
    },
    sockIsClosed: (recv: number) => (sockRecOf(recv).closed ? 1 : 0),
    sockIsConnected: (recv: number) => (sockRecOf(recv).connected ? 1 : 0),
    sockGetInetAddress: (recv: number) => {
      const s = sockRecOf(recv);
      return s.connected ? inetAlloc(s.host, resolveHostAddr(s.host)) : 0;
    },
    sockGetPort: (recv: number) => sockRecOf(recv).port | 0,
    sockGetLocalPort: (recv: number) => sockRecOf(recv).port | 0,
    sockGetRemoteSocketAddress: (recv: number) => {
      const s = sockRecOf(recv);
      return isaAlloc(s.host, resolveHostAddr(s.host), s.port);
    },
    sockSetTcpNoDelay: () => undefined,
    sockSetSoTimeout: (recv: number, v: number) => { sockRecOf(recv).soTimeout = v | 0; },
    sockShutdownInput: (recv: number) => { sockRecOf(recv).shutdownIn = true; },
    sockShutdownOutput: (recv: number) => { sockRecOf(recv).shutdownOut = true; },
    sockToString: (recv: number) => {
      const s = sockRecOf(recv);
      return allocStringFromJs(`Socket[addr=${s.host},port=${s.port}]`);
    },
    inetGetByName: (hostPtr: number) => {
      const h = readString(hostPtr);
      if (h === "") { raiseExcMsg("java/net/UnknownHostException", "empty host name"); return 0; }
      return inetAlloc(h, resolveHostAddr(h));
    },
    inetGetLocalHost: () => inetAlloc("localhost", "127.0.0.1"),
    inetGetHostName: (recv: number) => allocStringFromJs(inetRecOf(recv).host),
    inetGetHostAddress: (recv: number) => allocStringFromJs(inetRecOf(recv).addr),
    inetToString: (recv: number) => {
      const a = inetRecOf(recv);
      return allocStringFromJs(a.host === a.addr ? a.addr : `${a.host}/${a.addr}`);
    },
    inetEquals: (recv: number, other: number) => {
      if (other === 0) return 0;
      const o = HK.get(other);
      return o && o.kind === "inet" && o.addr === inetRecOf(recv).addr ? 1 : 0;
    },
    inetHashCode: (recv: number) => javaStringHash(inetRecOf(recv).addr),
    isaInitHostPort: (recv: number, hostPtr: number, port: number) => {
      const h = readString(hostPtr);
      HK.set(recv, { kind: "isa", host: h, addr: resolveHostAddr(h), port: port | 0 });
    },
    isaInitAddrPort: (recv: number, addrRecv: number, port: number) => {
      const a = inetRecOf(addrRecv);
      HK.set(recv, { kind: "isa", host: a.host, addr: a.addr, port: port | 0 });
    },
    isaInitPort: (recv: number, port: number) => {
      HK.set(recv, { kind: "isa", host: "localhost", addr: "127.0.0.1", port: port | 0 });
    },
    isaGetHostString: (recv: number) => allocStringFromJs(isaRecOf(recv).host),
    isaGetHostName: (recv: number) => {
      const a = isaRecOf(recv);
      return allocStringFromJs(isIpv4Literal(a.host) ? a.addr : a.host);
    },
    isaGetPort: (recv: number) => isaRecOf(recv).port | 0,
    isaToString: (recv: number) => {
      const a = isaRecOf(recv);
      return allocStringFromJs(a.host === a.addr ? `${a.addr}:${a.port}` : `${a.host}/${a.addr}:${a.port}`);
    },

    breaderInit: (recv: number, reader: number) => { HK.set(recv, { kind: "breader", src: reader | 0, buf: "", pos: 0, eof: false }); },
    breaderReadLine: (recv: number) => {
      const s = st(recv, () => ({ kind: "breader", src: 0, buf: "", pos: 0, eof: true }));
      breaderFill(s);
      if (s.pos >= s.buf.length) return 0;
      let end = s.buf.indexOf("\n", s.pos);
      if (end < 0) { const line = s.buf.slice(s.pos); s.pos = s.buf.length; return allocStringFromJs(line.endsWith("\r") ? line.slice(0, -1) : line); }
      let line = s.buf.slice(s.pos, end);
      s.pos = end + 1;
      if (line.endsWith("\r")) line = line.slice(0, -1);
      return allocStringFromJs(line);
    },
    breaderReadChar: (recv: number) => {
      const s = st(recv, () => ({ kind: "breader", src: 0, buf: "", pos: 0, eof: true }));
      breaderFill(s);
      return s.pos < s.buf.length ? s.buf.charCodeAt(s.pos++) : -1;
    },
    // io: print writer
    pwriterInitStream: (recv: number, ps: number) => { HK.set(recv, { kind: "pwriter", mode: "stream", target: ps | 0 }); },
    pwriterInitWriter: (recv: number, w: number) => { HK.set(recv, { kind: "pwriter", mode: "writer", target: w | 0 }); },
    pwriterPrintStr: (recv: number, str: number) => pwText(recv, readString(str), false),
    pwriterPrintInt: (recv: number, v: number) => pwText(recv, String(v | 0), false),
    pwriterPrintLong: (recv: number, v: bigint) => pwText(recv, v.toString(), false),
    pwriterPrintDouble: (recv: number, v: number) => pwText(recv, javaDoubleToString(v), false),
    pwriterPrintBool: (recv: number, v: number) => pwText(recv, v !== 0 ? "true" : "false", false),
    pwriterPrintChar: (recv: number, v: number) => pwText(recv, String.fromCharCode(v & 0xffff), false),
    pwriterPrintObj: (recv: number, obj: number) => pwText(recv, obj === 0 ? "null" : readString(objToString(obj)), false),
    pwriterPrintlnStr: (recv: number, str: number) => pwText(recv, readString(str), true),
    pwriterPrintlnInt: (recv: number, v: number) => pwText(recv, String(v | 0), true),
    pwriterPrintlnLong: (recv: number, v: bigint) => pwText(recv, v.toString(), true),
    pwriterPrintlnDouble: (recv: number, v: number) => pwText(recv, javaDoubleToString(v), true),
    pwriterPrintlnBool: (recv: number, v: number) => pwText(recv, v !== 0 ? "true" : "false", true),
    pwriterPrintlnChar: (recv: number, v: number) => pwText(recv, String.fromCharCode(v & 0xffff), true),
    pwriterPrintlnObj: (recv: number, obj: number) => pwText(recv, obj === 0 ? "null" : readString(objToString(obj)), true),
    pwriterPrintln0: (recv: number) => pwText(recv, "", true),
    bufImgInit: bufImgInit,
    bufImgInitType: bufImgInitType,
    bufImgGetWidth: bufImgGetWidth,
    bufImgGetHeight: bufImgGetHeight,
    bufImgGetType: bufImgGetType,
    bufImgGetRGB: bufImgGetRGB,
    bufImgSetRGB: bufImgSetRGB,
    bufImgGetRGBArr: bufImgGetRGBArr,
    bufImgSetRGBArr: bufImgSetRGBArr,
    bufImgGetGraphics: bufImgGetGraphics,
    bufImgGetRaster: bufImgGetRaster,
    bufImgGetColorModel: bufImgGetColorModel,
    bufImgGetData: bufImgGetData,
    bufImgFlush: bufImgFlush,
    canvasGetGraphics: canvasGetGraphics,
    canvasPaint: canvasPaint,
    compGetWidth: compGetWidth,
    compGetHeight: compGetHeight,
    compGetSize: compGetSize,
    compGetPreferredSize: compGetPreferredSize,
    compGetMinimumSize: compGetMinimumSize,
    compGetLocation: compGetLocation,
    compGetBackground: compGetBackground,
    compGetForeground: compGetForeground,
    compSetSizeWH: compSetSizeWH,
    compSetSizeDim: compSetSizeDim,
    compSetLocationXY: compSetLocationXY,
    compSetLocationPt: compSetLocationPt,
    compSetBoundsXYWH: compSetBoundsXYWH,
    compSetBoundsRect: compSetBoundsRect,
    compGetX: compGetX,
    compGetY: compGetY,
    compSetBackground: compSetBackground,
    compSetForeground: compSetForeground,
    compSetVisible: compSetVisible,
    compIsVisible: compIsVisible,
    compIsShowing: compIsShowing,
    compGetBounds: compGetBounds,
    compGetParent: compGetParent,
    compGetGraphicsConfiguration: compGetGraphicsConfiguration,
    compRepaint: compRepaint,
    compRepaintArgs: compRepaintArgs,
    compRepaintRect: compRepaintRect,
    compValidate: compValidate,
    compInvalidate: compInvalidate,
    compRequestFocus: compRequestFocus,
    compGetName: compGetName,
    compSetName: compSetName,
    compIsEnabled: compIsEnabled,
    compSetEnabled: compSetEnabled,
    compIsFocusable: compIsFocusable,
    compGetFont: compGetFont,
    compGetTreeLock: compGetTreeLock,
    compGetToolkit: compGetToolkit,
    compGetComponentOrientation: compGetComponentOrientation,
    compToString: compToString,
    contAdd: contAdd,
    contAddIdx: contAddIdx,
    contAddConstr: contAddConstr,
    contRemove: contRemove,
    contRemoveAll: contRemoveAll,
    contGetComponentCount: contGetComponentCount,
    contGetComponent: contGetComponent,
    contGetComponents: contGetComponents,
    contDoLayout: contDoLayout,
    contGetLayout: contGetLayout,
    contSetLayout: contSetLayout,
    contIsAncestorOf: contIsAncestorOf,
    gfxDrawLine: gfxDrawLine,
    gfxDrawRect: gfxDrawRect,
    gfxFillRect: gfxFillRect,
    gfxClearRect: gfxClearRect,
    gfxDrawOval: gfxDrawOval,
    gfxFillOval: gfxFillOval,
    gfxDrawArc: gfxDrawArc,
    gfxFillArc: gfxFillArc,
    gfxDrawString: gfxDrawString,
    gfxFillPolygon: gfxFillPolygon,
    gfxDrawPolygon: gfxDrawPolygon,
    gfxCopyArea: gfxCopyArea,
    gfxSetColor: gfxSetColor,
    gfxGetColor: gfxGetColor,
    gfxSetPaintMode: gfxSetPaintMode,
    gfxSetXORMode: gfxSetXORMode,
    gfxSetFont: gfxSetFont,
    gfxGetFont: gfxGetFont,
    gfxGetClipBounds: gfxGetClipBounds,
    gfxGetClip: gfxGetClip,
    gfxClipRect: gfxClipRect,
    gfxSetClipXYWH: gfxSetClipXYWH,
    gfxSetClipShape: gfxSetClipShape,
    gfxTranslate: gfxTranslate,
    gfxCreate: gfxCreate,
    gfxCreateXYWH: gfxCreateXYWH,
    gfxDispose: gfxDispose,
    gfxFinalize: gfxFinalize,
    gfxGetTransform: gfxGetTransform,
    gfxSetTransform: gfxSetTransform,
    gfxGetStroke: gfxGetStroke,
    gfxSetStroke: gfxSetStroke,
    gfxSetRenderingHint: gfxSetRenderingHint,
    gfxGetRenderingHint: gfxGetRenderingHint,
    gfxDrawImage5: gfxDrawImage5,
    gfxDrawImage6: gfxDrawImage6,
    gfxDrawImage7: gfxDrawImage7,
    gfxDrawImage8: gfxDrawImage8,
    gfxDrawImage9: gfxDrawImage9,
    gfxDrawImage10: gfxDrawImage10,
    gfxDrawImage11: gfxDrawImage11,
    gfxDrawImage12: gfxDrawImage12,
    gfxDrawImageObs: gfxDrawImageObs,
    gfxDrawRenderedImage: gfxDrawRenderedImage,
    mouseInfoGetPtrInfo: mouseInfoGetPtrInfo,
    mouseInfoGetNumButtons: mouseInfoGetNumButtons,
    mouseInfoGetNumberOfButtons: mouseInfoGetNumberOfButtons,
    ptrInfoInit: ptrInfoInit,
    ptrInfoGetPoint: ptrInfoGetPoint,
    ptrInfoGetDeviceNumber: ptrInfoGetDeviceNumber,
    robotInit: robotInit,
    robotInitGC: robotInitGC,
    robotCreateScreenCapture: robotCreateScreenCapture,
    robotGetPixelColor: robotGetPixelColor,
    robotMouseMove: robotMouseMove,
    robotMousePress: robotMousePress,
    robotMouseRelease: robotMouseRelease,
    robotMouseWheel: robotMouseWheel,
    robotKeyPress: robotKeyPress,
    robotKeyRelease: robotKeyRelease,
    robotDelay: robotDelay,
    robotIsAutoDelay: robotIsAutoDelay,
    robotSetAutoDelay: robotSetAutoDelay,
    robotSetAutoWaitForIdle: robotSetAutoWaitForIdle,
    robotWaitForIdle: robotWaitForIdle,
    robotGetAutoDelay: robotGetAutoDelay,
    robotGetAutoWaitForIdle: robotGetAutoWaitForIdle,
    optPaneShowMsg: optPaneShowMsg,
    optPaneShowMsgIcon: optPaneShowMsgIcon,
    optPaneShowMsgOpt: optPaneShowMsgOpt,
    optPaneShowConfirm: optPaneShowConfirm,
    optPaneShowConfirmIO: optPaneShowConfirmIO,
    optPaneShowConfirmIOOpt: optPaneShowConfirmIOOpt,
    optPaneShowConfirmIOOptT: optPaneShowConfirmIOOptT,
    optPaneShowInput: optPaneShowInput,
    optPaneShowInputSel: optPaneShowInputSel,
    optPaneShowInputOpt: optPaneShowInputOpt,
    optPaneShowInputOptObj: optPaneShowInputOptObj,
    optPaneShowOption: optPaneShowOption,
    optPaneCreateDialog: optPaneCreateDialog,
    optPaneCreateDialogT: optPaneCreateDialogT,
    optPaneGetValue: optPaneGetValue,
    optPaneGetOptions: optPaneGetOptions,
    optPaneGetInitialValue: optPaneGetInitialValue,
    optPaneSetValue: optPaneSetValue,
    optPaneSetOptions: optPaneSetOptions,
    optPaneSetInitialValue: optPaneSetInitialValue,
    optPaneGetMessage: optPaneGetMessage,
    optPaneSetMessage: optPaneSetMessage,
    optPaneGetMessageType: optPaneGetMessageType,
    optPaneSetMessageType: optPaneSetMessageType,
    optPaneGetOptionType: optPaneGetOptionType,
    optPaneSetOptionType: optPaneSetOptionType,
    uiMgrGet: uiMgrGet,
    uiMgrGet2: uiMgrGet2,
    uiMgrGetBoolean: uiMgrGetBoolean,
    uiMgrGetBoolean2: uiMgrGetBoolean2,
    uiMgrGetInt: uiMgrGetInt,
    uiMgrGetInt2: uiMgrGetInt2,
    uiMgrGetString: uiMgrGetString,
    uiMgrGetString2: uiMgrGetString2,
    uiMgrGetColor: uiMgrGetColor,
    uiMgrGetColor2: uiMgrGetColor2,
    uiMgrGetFont: uiMgrGetFont,
    uiMgrGetFont2: uiMgrGetFont2,
    uiMgrGetIcon: uiMgrGetIcon,
    uiMgrGetIcon2: uiMgrGetIcon2,
    uiMgrGetBorder: uiMgrGetBorder,
    uiMgrGetBorder2: uiMgrGetBorder2,
    uiMgrPut: uiMgrPut,
    uiMgrGetDefaults: uiMgrGetDefaults,
    uiMgrGetInstalledLookAndFeels: uiMgrGetInstalledLookAndFeels,
    uiMgrGetLookAndFeel: uiMgrGetLookAndFeel,
    uiMgrSetLookAndFeelS: uiMgrSetLookAndFeelS,
    uiMgrSetLookAndFeelC: uiMgrSetLookAndFeelC,
    uiMgrGetSystemLookAndFeelClassName: uiMgrGetSystemLookAndFeelClassName,
    uiMgrGetCrossPlatformLookAndFeelClassName: uiMgrGetCrossPlatformLookAndFeelClassName,
    borderLayoutInit: borderLayoutInit,
    borderLayoutInit0: borderLayoutInit0,
    borderLayoutGetHgap: borderLayoutGetHgap,
    borderLayoutGetVgap: borderLayoutGetVgap,
    borderLayoutSetHgap: borderLayoutSetHgap,
    borderLayoutSetVgap: borderLayoutSetVgap,
    borderLayoutToString: borderLayoutToString,
    chooserInit: chooserInit,
    chooserInitPath: chooserInitPath,
    chooserInitFile: chooserInitFile,
    chooserShowOpenDialog: chooserShowOpenDialog,
    chooserShowSaveDialog: chooserShowSaveDialog,
    chooserShowDialog: chooserShowDialog,
    chooserGetSelectedFile: chooserGetSelectedFile,
    chooserSetSelectedFile: chooserSetSelectedFile,
    chooserGetSelectedFiles: chooserGetSelectedFiles,
    chooserSetSelectedFiles: chooserSetSelectedFiles,
    chooserGetCurrentDirectory: chooserGetCurrentDirectory,
    chooserSetCurrentDirectory: chooserSetCurrentDirectory,
    chooserGetFileFilter: chooserGetFileFilter,
    chooserSetFileFilter: chooserSetFileFilter,
    chooserGetFileSelectionMode: chooserGetFileSelectionMode,
    chooserSetFileSelectionMode: chooserSetFileSelectionMode,
    chooserIsMultiSelectionEnabled: chooserIsMultiSelectionEnabled,
    chooserSetMultiSelectionEnabled: chooserSetMultiSelectionEnabled,
    chooserGetDialogTitle: chooserGetDialogTitle,
    chooserSetDialogTitle: chooserSetDialogTitle,
    chooserGetDialogType: chooserGetDialogType,
    chooserSetDialogType: chooserSetDialogType,
    chooserApproveSelection: chooserApproveSelection,
    chooserCancelSelection: chooserCancelSelection,
    chooserRescanCurrentDirectory: chooserRescanCurrentDirectory,
    chooserSetFileView: chooserSetFileView,
    chooserEnsuredSelectedFileIsValid: chooserEnsuredSelectedFileIsValid,
    chooserGetAccessory: chooserGetAccessory,
    chooserSetAccessory: chooserSetAccessory,
    fnFilterInit: fnFilterInit,
    fnFilterInitDesc: fnFilterInitDesc,
    fnFilterAccept: fnFilterAccept,
    fnFilterGetDescription: fnFilterGetDescription,
    fnFilterGetExtensions: fnFilterGetExtensions,
    fnFilterSetExtensions: fnFilterSetExtensions,
    fnFilterSetDescription: fnFilterSetDescription,
    swingIsEventDispatchThread: swingIsEventDispatchThread,
    colorInit: colorInit,
    colorInitRGB: colorInitRGB,
    colorInitF: colorInitF,
    colorInitF4: colorInitF4,
    colorGetRGB: colorGetRGB,
    colorGetRed: colorGetRed,
    colorGetGreen: colorGetGreen,
    colorGetBlue: colorGetBlue,
    colorGetAlpha: colorGetAlpha,
    colorBrighter: colorBrighter,
    colorDarker: colorDarker,
    colorEquals: colorEquals,
    colorHashCode: colorHashCode,
    colorToString: colorToString,
    colorGetHSBColor: colorGetHSBColor,
    colorDecode: colorDecode,
    colorGetColor: colorGetColor,
    colorGetColorDef: colorGetColorDef,
    oosInit: oosInit,
    oosWriteObject: oosWriteObject,
    oosWriteInt: oosWriteInt,
    oosWriteLong: oosWriteLong,
    oosWriteDouble: oosWriteDouble,
    oosWriteFloat: oosWriteFloat,
    oosWriteBoolean: oosWriteBoolean,
    oosWriteByte: oosWriteByte,
    oosWriteChar: oosWriteChar,
    oosWriteShort: oosWriteShort,
    oosWrite: oosWrite,
    oosWriteBytes: oosWriteBytes,
    oosWriteUTF: oosWriteUTF,
    oosFlush: oosFlush,
    oosClose: oosClose,
    oosReset: oosReset,
    oisInit: oisInit,
    oisReadObject: oisReadObject,
    oisReadInt: oisReadInt,
    oisReadLong: oisReadLong,
    oisReadDouble: oisReadDouble,
    oisReadFloat: oisReadFloat,
    oisReadBoolean: oisReadBoolean,
    oisReadByte: oisReadByte,
    oisReadChar: oisReadChar,
    oisReadShort: oisReadShort,
    oisRead: oisRead,
    oisReadBytes: oisReadBytes,
    oisReadUTF: oisReadUTF,
    oisAvailable: oisAvailable,
    oisClose: oisClose,
    oisSkip: oisSkip,
    oisMark: oisMark,
    oisResetMark: oisResetMark,
    oisMarkSupported: oisMarkSupported,
    rectInit: rectInit,
    rectInit4: rectInit4,
    rectInitRect: rectInitRect,
    rectInitPD: rectInitPD,
    rectInitPt: rectInitPt,
    rectToString: rectToString,
    rectEquals: rectEquals,
    rectHashCode: rectHashCode,
    rectGetSize: rectGetSize,
    rectGetLocation: rectGetLocation,
    rectGetBounds: rectGetBounds,
    rectGetCenterPoint: rectGetCenterPoint,
    rectSetBounds4: rectSetBounds4,
    rectSetBoundsRect: rectSetBoundsRect,
    rectSetLocationXY: rectSetLocationXY,
    rectSetLocationPt: rectSetLocationPt,
    rectSetSizeWH: rectSetSizeWH,
    rectSetSizeDim: rectSetSizeDim,
    rectTranslate: rectTranslate,
    rectGrow: rectGrow,
    rectContainsXY: rectContainsXY,
    rectContainsPt: rectContainsPt,
    rectContainsRect: rectContainsRect,
    rectIntersects: rectIntersects,
    rectUnion: rectUnion,
    rectIntersection: rectIntersection,
    rectAddPt: rectAddPt,
    rectAddRect: rectAddRect,
    rectIsEmpty: rectIsEmpty,
    rectGetX: rectGetX,
    rectGetY: rectGetY,
    rectGetWidthD: rectGetWidthD,
    rectGetHeightD: rectGetHeightD,
    rectGetMinX: rectGetMinX,
    rectGetMinY: rectGetMinY,
    rectGetMaxX: rectGetMaxX,
    rectGetMaxY: rectGetMaxY,
    rectGetCenterX: rectGetCenterX,
    rectGetCenterY: rectGetCenterY,
    rectOutOfBounds: rectOutOfBounds,
    insetsInit4: insetsInit4,
    insetsInit0: insetsInit0,
    insetsToString: insetsToString,
    insetsClone: insetsClone,
    compGetInsets: compGetInsets,
    iconGetWidth: iconGetWidth,
    iconGetHeight: iconGetHeight,
    iconPaint: iconPaint,
    bufImgInitCM: bufImgInitCM,
    bufImgGetWidthObs: bufImgGetWidthObs,
    bufImgGetHeightObs: bufImgGetHeightObs,
    bufImgGetSource: bufImgGetSource,
    bufImgGetPropNames: bufImgGetPropNames,
    bufImgGetProp: bufImgGetProp,
    bufImgIsAlphaPremult: bufImgIsAlphaPremult,
    bufImgScale: bufImgScale,
    bufImgPrepare: bufImgPrepare,
    bufImgGetDataRect: bufImgGetDataRect,
    compRequestFocusW: compRequestFocusW,
    compSetFocusable: compSetFocusable,
    compSetFont: compSetFont,
    compRepaintJ: compRepaintJ,
    compRepaintJArgs: compRepaintJArgs,
    gfxDrawStringF: gfxDrawStringF,
    gfxDrawPolygonObj: gfxDrawPolygonObj,
    gfxFillPolygonObj: gfxFillPolygonObj,
    gfxDrawRenderedImageObs: gfxDrawRenderedImageObs,
    gfxRotate: gfxRotate,
    gfxRotateXY: gfxRotateXY,
    gfxScale: gfxScale,
    gfxShear: gfxShear,
    gfxTransform: gfxTransform,
    gfxSetComposite: gfxSetComposite,
    gfxSetPaint: gfxSetPaint,
    gfxFillShape: gfxFillShape,
    gfxDrawShape: gfxDrawShape,
    optPaneInit: optPaneInit,
    optPaneInitMsg: optPaneInitMsg,
    optPaneInitMsgType: optPaneInitMsgType,
    optPaneInitMsgTypeT: optPaneInitMsgTypeT,
    optPaneInitFull: optPaneInitFull,
    optPaneShowMsg4: optPaneShowMsg4,
    optPaneShowInput4: optPaneShowInput4,
    lafInfoGetName: lafInfoGetName,
    lafInfoGetClassName: lafInfoGetClassName,
    blAdd: blAdd,
    blMinSize: blMinSize,
    blPrefSize: blPrefSize,
    chooserInitView: chooserInitView,
    chooserGetFileView: chooserGetFileView,
    chooserGetUI: chooserGetUI,
    chooserGetUIClassID: chooserGetUIClassID,
    chooserGetAcceptAll: chooserGetAcceptAll,
    swingValueOfBool: swingValueOfBool,
    swingConvertPointXY: swingConvertPointXY,
    swingIdentityPoint1st: swingIdentityPoint1st,
    swingIdentityPoint2nd: swingIdentityPoint2nd,
    swingGetWindowAncestor: swingGetWindowAncestor,
    colorInitRGBA: colorInitRGBA,
    colorInitHSB4: colorInitHSB4,
    colorInitHex: colorInitHex,
    colorHSBtoRGB: colorHSBtoRGB,
    colorRGBtoHSB: colorRGBtoHSB,
    colorGetColorSpace: colorGetColorSpace,
    colorGetComponents: colorGetComponents,
    colorGetRGBComponents: colorGetRGBComponents,
    colorGetRGBColorComponents: colorGetRGBColorComponents,
    colorGetRGBColorComponentsCS: colorGetRGBColorComponentsCS,
    colorGetTransparency: colorGetTransparency,
    rectInitDim: rectInitDim,
    rectSetRectD: rectSetRectD,
    rectSetRectR2D: rectSetRectR2D,
    rectContainsDD: rectContainsDD,
    oosWriteArr: oosWriteArr,
    oosWriteChars: oosWriteChars,
    oosWriteBytesStr: oosWriteBytesStr,
    oisReadUnsignedByte: oisReadUnsignedByte,
    oisReadUnsignedShort: oisReadUnsignedShort,
    oisReadArr: oisReadArr,
    oisReadFully: oisReadFully,
    oisReadFully3: oisReadFully3,
    affineInit: affineInit,
    affineInit6D: affineInit6D,
    affineInit4F: affineInit4F,
    affineInit2D: affineInit2D,
    affineInit2F: affineInit2F,
    affineSetIdentity: affineSetIdentity,
    affineSetToScale: affineSetToScale,
    affineSetToScaleF: affineSetToScaleF,
    affineSetToTranslation: affineSetToTranslation,
    affineSetToTranslationF: affineSetToTranslationF,
    affineSetToRotation: affineSetToRotation,
    affineSetToRotationXY: affineSetToRotationXY,
    affineSetToShear: affineSetToShear,
    affineRotate: affineRotate,
    affineRotateXY: affineRotateXY,
    affineScale: affineScale,
    affineShear: affineShear,
    affineTranslate: affineTranslate,
    affineTranslateF: affineTranslateF,
    affineConcatenate: affineConcatenate,
    affinePremultiply: affinePremultiply,
    affineCreateConcatenation: affineCreateConcatenation,
    affineInverse: affineInverse,
    affineCreateInverse: affineCreateInverse,
    affineDeterminant: affineDeterminant,
    affineGetScaleX: affineGetScaleX,
    affineGetScaleY: affineGetScaleY,
    affineGetShearX: affineGetShearX,
    affineGetShearY: affineGetShearY,
    affineGetTranslateX: affineGetTranslateX,
    affineGetTranslateY: affineGetTranslateY,
    affineCreateTranslationD: affineCreateTranslationD,
    affineCreateTranslationF: affineCreateTranslationF,
    affineCreateRotationD: affineCreateRotationD,
    affineCreateRotationXY: affineCreateRotationXY,
    affineCreateScale: affineCreateScale,
    affineCreateShear: affineCreateShear,
    affineClone: affineClone,
    affineToString: affineToString,
    affineIsIdentity: affineIsIdentity,
  };
}

export type HostFunctionTable = ReturnType<typeof createHost>;
