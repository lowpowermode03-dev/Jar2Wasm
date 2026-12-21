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
  BOOLEAN: 11, CHARACTER: 12, BYTE: 13, SHORT: 14, THROWABLE: 15, ARRAY: -1,
  ARRAYLIST: 25, LINKEDLIST: 26, HASHMAP: 27, LINKEDHASHMAP: 28, HASHSET: 29, LINKEDHASHSET: 30,
  RANDOM: 31, STRING_TOKENIZER: 32, OPTIONAL: 33, ARRAYLIST_ITR: 34, ARRAYLIST_LISTITR: 35,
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
    writeI32(p + 8, 4); // typecode 4 = byte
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
    baosInit: () => {},
    baosInitCap: () => {},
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
  };
}

export type HostFunctionTable = ReturnType<typeof createHost>;
