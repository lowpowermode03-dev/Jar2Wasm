// Generated-project builder. Produces the downloadable output archive for
// each strategy:
//   B: Java bytecode translated to WebAssembly (+ JS runtime)
//   C: existing WASM assets repackaged as a runnable web project
//   D: compatibility report + migration plan (no fake execution)

import { zipSync } from "fflate";
import type { PackageReport } from "./analyze";
import type { CoverageResult, TranslateResult } from "./translator";
import { RUNTIME_JS_SOURCE } from "./runtimeTemplate";
import { formatBytes } from "./zipinspect";

export type Strategy = "B" | "C" | "D";

export interface OutputInput {
  report: PackageReport;
  strategy: Strategy;
  coverage?: CoverageResult;
  translated?: TranslateResult;
  wasmBytes?: Uint8Array; // translated module bytes (strategy B) or existing (C, single)
  complexity: { level: string; reasons: string[] }
  /** Backend that produced this artifact (see lib/backends.ts); recorded in diagnostics. */
  backend?: string;
  /** Toolchain versions (build info); recorded in diagnostics. */
  toolVersions?: Record<string, string>;
  generatedAt: string; // ISO timestamp supplied by caller for determinism in tests
  memoryPages?: { initial: number; max: number };
  /** Runtime networking/best-effort settings baked into config/runtime.json. */
  runtimeConfig?: { socketGateway?: string; socketGatewayToken?: string; bestEffort?: boolean };
}

export interface OutputProject {
  files: Map<string, string | Uint8Array>;
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function serializableReport(report: PackageReport, extra: Record<string, unknown> = {}) {
  return {
    fileName: report.fileName,
    fileSize: report.fileSize,
    kind: report.kind,
    javaVersion: report.javaVersion,
    bytecodeVersions: report.bytecodeVersions,
    mainClass: report.mainClass,
    mainClassSource: report.mainClassSource,
    manifest: report.manifest,
    classCount: report.classCount,
    classes: [...report.classes.keys()].sort(),
    classErrors: report.classErrors,
    resourceCount: report.resourceCount,
    resources: report.resources.slice(0, 200),
    dependencies: report.dependencies,
    nestedArchives: report.nestedArchives,
    nativeLibraries: report.nativeLibraries,
    wasmAssets: report.wasmAssets,
    htmlEntries: report.htmlEntries,
    jsGlue: report.jsGlue,
    sourceFiles: report.sourceFiles,
    buildFiles: report.buildFiles,
    security: report.security,
    securityOk: report.securityOk,
    apiFindings: report.apiFindings,
    summary: report.summary,
    ...extra,
  };
}

function readmeFor(input: OutputInput): string {
  const { report, strategy, complexity } = input;
  const lines: string[] = [];
  lines.push(`# Jar2Wasm output — ${report.fileName}`);
  lines.push("");
  lines.push(`Generated ${input.generatedAt} by Jar2Wasm (strategy ${strategy}).`);
  lines.push("");
  if (strategy === "B") {
    lines.push("## What this is");
    lines.push("");
    lines.push("The Java bytecode in this package was translated to a WebAssembly module");
    lines.push("(`wasm/application.wasm`) by the Jar2Wasm bytecode translator. It is *not* a");
    lines.push("Java-to-JavaScript transpilation and it does not embed a JVM: the module");
    lines.push("implements the translated subset of JVM bytecode directly, with host");
    lines.push("functions (`env.*`, implemented in `runtime/runtime.js`) providing console");
    lines.push("output and String/StringBuilder operations over linear memory.");
    lines.push("");
    lines.push("Entry point: `" + (report.mainClass ?? "?") + "`");
    lines.push("");
  } else if (strategy === "C") {
    lines.push("## What this is");
    lines.push("");
    lines.push("This package already contained WebAssembly assets. Jar2Wasm validated the");
    lines.push("modules and repackaged them, unchanged, into a runnable web project.");
    lines.push("");
  } else {
    lines.push("## What this is");
    lines.push("");
    lines.push("Automatic translation to WebAssembly was not possible for this package.");
    lines.push("Instead of faking execution, Jar2Wasm produced a compatibility report and a");
    lines.push("migration plan (`MIGRATION_PLAN.md`). Nothing in this project executes the");
    lines.push("original Java code.");
    lines.push("");
  }
  lines.push("## Run");
  lines.push("");
  lines.push("```sh");
  lines.push("npm install");
  lines.push("npm start        # serves index.html on http://localhost:4173");
  lines.push("```");
  lines.push("");
  lines.push("Or serve the directory with any static file server, e.g. `npx serve .`.");
  lines.push("");
  lines.push("## Package facts");
  lines.push("");
  lines.push(`- Kind: ${report.kind}`);
  lines.push(`- Java version (bytecode): ${report.javaVersion ?? "unknown"}`);
  lines.push(`- Classes: ${report.classCount}`);
  lines.push(`- Resources: ${report.resourceCount}`);
  lines.push(`- Conversion complexity: ${complexity.level}${complexity.reasons.length ? " (" + complexity.reasons.join("; ") + ")" : ""}`);
  if (strategy === "B" && input.translated) {
    lines.push(`- WASM functions: ${input.translated.functionCount}, imports: ${input.translated.importCount}, heap base: ${input.translated.heapBase}`);
  }
  lines.push("");
  lines.push("## Compatibility");
  lines.push("");
  lines.push("See `diagnostics/compatibility-report.json` for the full analysis, including");
  lines.push("unsupported APIs and the exact bytecode-level blockers when translation was");
  lines.push("not possible.");
  lines.push("");
  if (strategy === "B") {
    lines.push("## Known limits of the translated subset");
    lines.push("");
    lines.push("- Exception handling covers try/catch/athrow over the exception-table subset; uncaught exceptions print their type/message and stop. No stack-trace frames, and host-side failures surface as JS errors.");
    lines.push("- No threads, monitors, reflection, JNI/native libraries, or file/socket IO.");
    lines.push("- Collections, Random, BigInteger and the in-memory streams are bundled host-backed reimplementations; HashMap/HashSet iterate in insertion order, not JDK bucket order.");
    lines.push("- Static initializers run eagerly, superclass-first, before `main`.");
    lines.push("- `Double.toString` formatting approximates the JDK algorithm.");
    lines.push("- `println(Object)` dispatches to the receiver's `toString()` (like Java),");
    lines.push("  with a default `ClassName@hash` rendering for non-overridden cases.");
    lines.push("");
  }
  return lines.join("\n");
}

const MAIN_JS_B = `
"use strict";
async function boot() {
  const logEl = document.getElementById("console");
  const statusEl = document.getElementById("status");
  const write = (text, isErr) => {
    if (!logEl) return;
    const span = document.createElement("span");
    if (isErr) span.className = "err";
    span.textContent = text;
    logEl.appendChild(span);
    logEl.scrollTop = logEl.scrollHeight;
  };
  const setStatus = (s) => { if (statusEl) statusEl.textContent = s; };
  let config = {};
  try { config = await (await fetch("config/runtime.json")).json(); } catch (e) { /* defaults */ }
  if (config.socketGateway) window.__JAR2WASM_SOCKET_GATEWAY__ = config.socketGateway;
  if (config.socketGatewayToken) window.__JAR2WASM_SOCKET_GATEWAY_TOKEN__ = config.socketGatewayToken;
  setStatus("Loading WebAssembly module…");
  const bytes = await (await fetch("wasm/application.wasm")).arrayBuffer();
  const { instance } = await window.Jar2WasmRuntime.instantiate(bytes, {
    hooks: { write },
    classNames: config.classNames || [],
    serialMeta: config.serialMeta || {},
  });
  setStatus("Running " + (config.entryClass || "application") + "…");
  const entry = instance.exports.run || instance.exports.main;
  const t0 = performance.now();
  entry();
  setStatus("Finished in " + Math.round(performance.now() - t0) + " ms");
}
boot().catch((err) => {
  const el = document.getElementById("status");
  if (el) el.textContent = "Runtime error: " + (err && err.message ? err.message : String(err));
});
`;

const INDEX_HTML_B = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Jar2Wasm application</title>
<style>
  body { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; margin: 2rem; background: #fff; color: #18181b; }
  h1 { font-size: 1rem; }
  #console { background: #0c0c0d; color: #e4e4e7; padding: 1rem; border-radius: 6px; height: 320px; overflow: auto; white-space: pre-wrap; }
  #console .err { color: #fca5a5; }
  #status { color: #52525b; font-size: 0.85rem; margin-top: 0.5rem; }
</style>
</head>
<body>
<h1>WebAssembly application</h1>
<pre id="console" aria-label="application output"></pre>
<div id="status">Starting…</div>
<script src="runtime/runtime.js"></script>
<script src="src/main.js"></script>
</body>
</html>
`;

const INDEX_HTML_C_GENERIC = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Jar2Wasm application</title>
<style>body{font-family:ui-monospace,Menlo,monospace;margin:2rem;background:#fff;color:#18181b}pre{background:#0c0c0d;color:#e4e4e7;padding:1rem;border-radius:6px;height:320px;overflow:auto;white-space:pre-wrap}</style>
</head>
<body>
<h1>WebAssembly application</h1>
<pre id="console"></pre>
<div id="status">Starting…</div>
<script src="runtime/runtime.js"></script>
<script src="src/main.js"></script>
</body>
</html>
`;

const MAIN_JS_C = `
"use strict";
async function boot() {
  const logEl = document.getElementById("console");
  const statusEl = document.getElementById("status");
  const write = (text, isErr) => {
    if (!logEl) return;
    const span = document.createElement("span");
    if (isErr) span.className = "err";
    span.textContent = text;
    logEl.appendChild(span);
  };
  const config = await (await fetch("config/runtime.json")).json();
  const wasmPath = config.wasmPath;
  const bytes = await (await fetch(wasmPath)).arrayBuffer();
  const { instance } = await window.Jar2WasmRuntime.instantiate(bytes, { hooks: { write }, classNames: config.classNames || [] });
  const ex = instance.exports;
  const entry = ex.run || ex.main || ex._start || ex.start;
  if (statusEl) statusEl.textContent = entry ? "Running…" : "Module loaded (no entry export found; exports: " + Object.keys(ex).join(", ") + ")";
  if (typeof entry === "function") {
    entry();
    if (statusEl) statusEl.textContent = "Finished";
  }
}
boot().catch((err) => {
  const el = document.getElementById("status");
  if (el) el.textContent = "Runtime error: " + (err && err.message ? err.message : String(err));
});
`;

function migrationPlan(input: OutputInput): string {
  const { report, coverage } = input;
  const lines: string[] = [];
  lines.push(`# Migration plan — ${report.fileName}`);
  lines.push("");
  lines.push(`Generated ${input.generatedAt}. Automatic bytecode translation was not possible;`);
  lines.push("the blockers below are taken verbatim from the bytecode coverage analysis.");
  lines.push("");
  if (coverage && coverage.reasons.length) {
    lines.push("## Bytecode-level blockers");
    lines.push("");
    const seen = new Set<string>();
    for (const r of coverage.reasons) {
      const k = r.reason;
      lines.push(`- **${r.where}** — ${r.reason}`);
      seen.add(k);
    }
    lines.push("");
  }
  if (report.apiFindings.length) {
    lines.push("## API-level incompatibilities");
    lines.push("");
    for (const f of report.apiFindings) {
      lines.push(`- **${f.category}** (${f.api}) affecting ${f.classes.join(", ")}`);
      lines.push(`  → ${f.recommendation}`);
    }
    lines.push("");
  }
  if (report.nativeLibraries.length) {
    lines.push("## Native libraries");
    lines.push("");
    for (const n of report.nativeLibraries) lines.push(`- ${n}`);
    lines.push("");
    lines.push("Native libraries must be rebuilt for WebAssembly (C/C++/Rust → wasm32) or replaced");
    lines.push("with pure-Java implementations before translation can succeed.");
    lines.push("");
  }
  if (report.dependencies.length) {
    lines.push("## Dependencies to resolve");
    lines.push("");
    for (const d of report.dependencies) lines.push(`- ${d.name}${d.version ? "@" + d.version : ""} (${d.source})`);
    lines.push("");
    lines.push("Embed dependency jars in the conversion input, or vendor their classes, so the");
    lines.push("translator can analyse them. Classes from the JDK outside the supported subset");
    lines.push("must be replaced (see blockers above).");
    lines.push("");
  }
  lines.push("## Recommended route");
  lines.push("");
  lines.push("1. Remove or replace each blocker above (usually: file/socket IO, GUI,");
  lines.push("   reflection, unsupported exception flows, native calls).");
  lines.push("2. Re-run the conversion in Jar2Wasm; the coverage analysis will shrink");
  lines.push("   the blocker list until translation succeeds.");
  lines.push("3. If the application genuinely needs a full JVM (complete JDK surface),");
  lines.push("   consider a JVM-in-WebAssembly runtime as a separate, larger project —");
  lines.push("   no maintained embeddable JVM-to-WASM runtime suitable for arbitrary");
  lines.push("   JARs is bundled with Jar2Wasm, and this plan does not pretend otherwise.");
  lines.push("");
  return lines.join("\n");
}

function reportHtml(input: OutputInput): string {
  const { report, coverage } = input;
  const row = (k: string, v: string) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`;
  const blockers = (coverage?.reasons ?? []).map((r) => `<li><code>${esc(r.where)}</code> — ${esc(r.reason)}</li>`).join("") || "<li>None recorded</li>";
  const api = report.apiFindings.map((f) => `<li><strong>${esc(f.category)}</strong>: ${esc(f.api)} — ${esc(f.recommendation)}</li>`).join("") || "<li>None detected</li>";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Jar2Wasm compatibility report</title>
<style>body{font-family:system-ui,sans-serif;margin:2rem;color:#18181b;max-width:900px}table{border-collapse:collapse}th,td{border:1px solid #e4e4e7;padding:4px 10px;text-align:left;font-size:14px}code{font-family:ui-monospace,monospace}</style>
</head><body>
<h1>Compatibility report — ${esc(report.fileName)}</h1>
<p>Automatic conversion was not possible for this package. This page is the generated
diagnostic deliverable; it does not execute the original code. See
<code>MIGRATION_PLAN.md</code> for remediation steps.</p>
<table>
${row("Package kind", report.kind)}
${row("Java version", report.javaVersion ?? "unknown")}
${row("Classes", String(report.classCount))}
${row("Main class", report.mainClass ?? "none detected")}
${row("Security check", report.securityOk ? "passed" : "FAILED — see JSON report")}
</table>
<h2>Translation blockers</h2>
<ul>${blockers}</ul>
<h2>API incompatibilities</h2>
<ul>${api}</ul>
</body></html>`;
}

/** Source of the optional TCP socket gateway (gateway/socket-gateway.mjs in
 *  the Jar2Wasm repo), embedded so generated projects are self-contained:
 *  run `node gateway/socket-gateway.mjs` next to your TCP server when the
 *  converted app uses raw java.net.Socket. Keep in sync with the repo file
 *  (tests/networking.test.ts asserts they match). */
export const SOCKET_GATEWAY_SOURCE = [
  "// Jar2Wasm socket gateway \u2014 the long-poll TCP bridge for raw java.net.Socket.",
  "//",
  "// Why this exists: browsers expose no blocking TCP API. fetch() and",
  "// WebSocket are asynchronous, and their callbacks cannot fire while the",
  "// single-threaded WebAssembly run() call is executing. The Jar2Wasm runtime",
  "// therefore talks to raw sockets through this tiny HTTP sidecar: the page",
  "// sends synchronous XHR requests here, and this process holds the real TCP",
  "// connection. That is the closest possible equivalent to a WebSocket bridge",
  "// for a blocking, single-threaded guest (a real WebSocket cannot deliver",
  "// events into a blocked event loop).",
  "//",
  "// HTTP APIs (URL.openStream / URLConnection) do NOT need this gateway \u2014 they",
  "// run over synchronous XHR directly. Only raw TCP (java.net.Socket) does.",
  "//",
  "// Usage:",
  "//   node gateway/socket-gateway.mjs            (port 8787 on 127.0.0.1)",
  "//   JAR2WASM_GATEWAY_PORT=9000 node gateway/socket-gateway.mjs",
  "//   HOST=0.0.0.0 node gateway/socket-gateway.mjs   (LAN-exposed; be careful)",
  "//",
  "// Then point the runtime at it:",
  "//   - Web app: Config \u2192 Networking \u2192 Socket gateway URL",
  "//   - Packaged app: set \"socketGateway\" in config/runtime.json",
  "//   - Manually: globalThis.__JAR2WASM_SOCKET_GATEWAY__ = \"http://localhost:8787\"",
  "//",
  "// Protocol (JSON, base64 payloads; the page is synchronous, so /recv is a",
  "// long-poll):",
  "//   POST /connect  {host, port}            -> {session}",
  "//   POST /send     {session, data}         -> {ok:true}",
  "//   GET  /recv?session=..&timeout=ms       -> {data, closed}",
  "//   POST /close    {session}               -> {ok:true}",
  "//   GET  /health                           -> {ok:true, sessions:n}",
  "//",
  "// Optional shared-secret token: set JAR2WASM_GATEWAY_TOKEN=... on the",
  "// gateway (and the matching \"Socket gateway token\" in Jar2Wasm's Config).",
  "// When set, every endpoint except /health requires the header",
  "// X-Jar2Wasm-Gateway-Token: <token> (or ?token=...). Deployed gateways are",
  "// internet-facing, so a token is strongly recommended there; the local",
  "// 127.0.0.1 default works fine without one.",
  "//",
  "// This is a local development bridge, not an internet-facing service:",
  "// CORS is wide open and there is no authentication. Bind it to 127.0.0.1",
  "// (the default) unless you understand the exposure. Node built-ins only.",
  "",
  "import { createServer } from \"node:http\";",
  "import { connect as tcpConnect } from \"node:net\";",
  "import { randomUUID } from \"node:crypto\";",
  "import { pathToFileURL } from \"node:url\";",
  "",
  "const MAX_BODY_BYTES = 8 * 1024 * 1024;",
  "const IDLE_SWEEP_MS = 60_000;",
  "",
  "function sendJson(res, status, obj) {",
  "  const body = JSON.stringify(obj);",
  "  res.writeHead(status, {",
  "    \"Content-Type\": \"application/json\",",
  "    \"Access-Control-Allow-Origin\": \"*\",",
  "    \"Access-Control-Allow-Methods\": \"GET, POST, OPTIONS\",",
  "    \"Access-Control-Allow-Headers\": \"Content-Type\",",
  "    \"Cache-Control\": \"no-store\",",
  "  });",
  "  res.end(body);",
  "}",
  "",
  "function readJsonBody(req) {",
  "  return new Promise((resolve, reject) => {",
  "    const chunks = [];",
  "    let total = 0;",
  "    req.on(\"data\", (chunk) => {",
  "      total += chunk.length;",
  "      if (total > MAX_BODY_BYTES) {",
  "        reject(new Error(\"request body too large\"));",
  "        req.destroy();",
  "        return;",
  "      }",
  "      chunks.push(chunk);",
  "    });",
  "    req.on(\"end\", () => {",
  "      if (chunks.length === 0) return resolve({});",
  "      try {",
  "        resolve(JSON.parse(Buffer.concat(chunks).toString(\"utf8\")));",
  "      } catch (err) {",
  "        reject(err);",
  "      }",
  "    });",
  "    req.on(\"error\", reject);",
  "  });",
  "}",
  "",
  "export function createGatewayServer() {",
  "  /** session id -> { sock, queue: Buffer[], closed, waiters: Array<fn> } */",
  "  const sessions = new Map();",
  "",
  "  function wake(session) {",
  "    const waiters = session.waiters.splice(0, session.waiters.length);",
  "    for (const fn of waiters) fn();",
  "  }",
  "",
  "  function dropSession(id) {",
  "    const s = sessions.get(id);",
  "    if (!s) return;",
  "    sessions.delete(id);",
  "    try { s.sock.destroy(); } catch { /* already gone */ }",
  "    wake(s);",
  "  }",
  "",
  "  const sweep = setInterval(() => {",
  "    const now = Date.now();",
  "    for (const [id, s] of sessions) {",
  "      if (now - s.lastTouched > IDLE_SWEEP_MS * 5) dropSession(id);",
  "    }",
  "  }, IDLE_SWEEP_MS);",
  "  sweep.unref?.();",
  "",
  "  const server = createServer(async (req, res) => {",
  "    const url = new URL(req.url ?? \"/\", \"http://127.0.0.1\");",
  "    try {",
  "      if (req.method === \"OPTIONS\") {",
  "        res.writeHead(204, {",
  "          \"Access-Control-Allow-Origin\": \"*\",",
  "          \"Access-Control-Allow-Methods\": \"GET, POST, OPTIONS\",",
  "          \"Access-Control-Allow-Headers\": \"Content-Type\",",
  "        });",
  "        res.end();",
  "        return;",
  "      }",
  "      if (url.pathname === \"/health\") {",
  "        sendJson(res, 200, { ok: true, sessions: sessions.size, protected: Boolean(process.env.JAR2WASM_GATEWAY_TOKEN) });",
  "        return;",
  "      }",
  "      const requiredToken = process.env.JAR2WASM_GATEWAY_TOKEN ?? \"\";",
  "      if (requiredToken !== \"\") {",
  "        const presented = String(req.headers[\"x-jar2wasm-gateway-token\"] ?? url.searchParams.get(\"token\") ?? \"\");",
  "        if (presented !== requiredToken) {",
  "          sendJson(res, 401, { error: \"unauthorized: missing or wrong gateway token\" });",
  "          return;",
  "        }",
  "      }",
  "      if (req.method === \"POST\" && url.pathname === \"/connect\") {",
  "        const body = await readJsonBody(req);",
  "        const host = String(body.host ?? \"\");",
  "        const port = Number(body.port ?? 0) | 0;",
  "        if (!host || !(port >= 1 && port <= 65535)) {",
  "          sendJson(res, 400, { error: \"connect requires {host, port}\" });",
  "          return;",
  "        }",
  "        const sessionId = randomUUID();",
  "        const session = {",
  "          sock: null,",
  "          queue: [],",
  "          closed: false,",
  "          waiters: [],",
  "          lastTouched: Date.now(),",
  "        };",
  "        sessions.set(sessionId, session);",
  "        const sock = tcpConnect({ host, port });",
  "        session.sock = sock;",
  "        sock.on(\"data\", (chunk) => {",
  "          session.queue.push(chunk);",
  "          session.lastTouched = Date.now();",
  "          wake(session);",
  "        });",
  "        sock.on(\"close\", () => { session.closed = true; wake(session); });",
  "        sock.on(\"end\", () => { session.closed = true; wake(session); });",
  "        sock.on(\"error\", () => { session.closed = true; wake(session); });",
  "        try {",
  "          await new Promise((resolve, reject) => {",
  "            const onOk = () => { cleanup(); resolve(); };",
  "            const onErr = (err) => { cleanup(); reject(err); };",
  "            const cleanup = () => { sock.off(\"connect\", onOk); sock.off(\"error\", onErr); };",
  "            sock.once(\"connect\", onOk);",
  "            sock.once(\"error\", onErr);",
  "          });",
  "        } catch (err) {",
  "          sessions.delete(sessionId);",
  "          sendJson(res, 502, { error: `gateway could not connect to ${host}:${port}: ${err.message}` });",
  "          return;",
  "        }",
  "        sendJson(res, 200, { session: sessionId });",
  "        return;",
  "      }",
  "      if (req.method === \"POST\" && url.pathname === \"/send\") {",
  "        const body = await readJsonBody(req);",
  "        const session = sessions.get(String(body.session ?? \"\"));",
  "        if (!session || !session.sock) { sendJson(res, 404, { error: \"unknown session\" }); return; }",
  "        session.lastTouched = Date.now();",
  "        const bytes = Buffer.from(String(body.data ?? \"\"), \"base64\");",
  "        if (bytes.length > 0 && !session.sock.destroyed) session.sock.write(bytes);",
  "        sendJson(res, 200, { ok: true });",
  "        return;",
  "      }",
  "      if (req.method === \"GET\" && url.pathname === \"/recv\") {",
  "        const session = sessions.get(url.searchParams.get(\"session\") ?? \"\");",
  "        if (!session) { sendJson(res, 404, { error: \"unknown session\" }); return; }",
  "        session.lastTouched = Date.now();",
  "        const timeoutMs = Math.max(0, Math.min(120_000, Number(url.searchParams.get(\"timeout\") ?? \"0\") || 0));",
  "        const deadline = Date.now() + timeoutMs;",
  "        while (session.queue.length === 0 && !session.closed) {",
  "          const remaining = deadline - Date.now();",
  "          if (remaining <= 0) break;",
  "          await new Promise((resolve) => {",
  "            const timer = setTimeout(resolve, remaining);",
  "            session.waiters.push(() => { clearTimeout(timer); resolve(); });",
  "          });",
  "        }",
  "        const chunks = session.queue.splice(0, session.queue.length);",
  "        sendJson(res, 200, {",
  "          data: chunks.length ? Buffer.concat(chunks).toString(\"base64\") : \"\",",
  "          closed: session.closed,",
  "        });",
  "        return;",
  "      }",
  "      if (req.method === \"POST\" && url.pathname === \"/close\") {",
  "        const body = await readJsonBody(req);",
  "        dropSession(String(body.session ?? \"\"));",
  "        sendJson(res, 200, { ok: true });",
  "        return;",
  "      }",
  "      sendJson(res, 404, { error: `no such endpoint: ${url.pathname}` });",
  "    } catch (err) {",
  "      try { sendJson(res, 500, { error: String(err?.message ?? err) }); } catch { /* socket gone */ }",
  "    }",
  "  });",
  "",
  "  server.on(\"close\", () => {",
  "    clearInterval(sweep);",
  "    for (const id of [...sessions.keys()]) dropSession(id);",
  "  });",
  "  return server;",
  "}",
  "",
  "const isMain = (() => {",
  "  try {",
  "    return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;",
  "  } catch { return false; }",
  "})();",
  "",
  "if (isMain) {",
  "  const port = Number(process.env.JAR2WASM_GATEWAY_PORT ?? \"8787\") | 0;",
  "  const host = process.env.JAR2WASM_GATEWAY_HOST ?? \"127.0.0.1\";",
  "  const server = createGatewayServer();",
  "  server.listen(port, host, () => {",
  "    console.log(`Jar2Wasm socket gateway listening on http://${host}:${port}`);",
  "    console.log(\"Point the runtime at it via Config -> Networking, config/runtime.json,\");",
  "    console.log('or globalThis.__JAR2WASM_SOCKET_GATEWAY__ = \"http://localhost:' + port + '\"');",
  "  });",
  "}",
  ""
].join("\n");

export function buildOutputProject(input: OutputInput): OutputProject {
  const { report, strategy } = input;
  const files = new Map<string, string | Uint8Array>();
  const mtimeNote = input.generatedAt;

  const reportJson = serializableReport(report, {
    strategy,
    generatedAt: mtimeNote,
    complexity: input.complexity,
    coverage: input.coverage
      ? {
          ok: input.coverage.ok,
          reachableMethods: input.coverage.reachable.size,
          reasons: input.coverage.reasons,
          warnings: input.coverage.warnings,
          stubs: input.coverage.stubs ?? [],
        }
      : undefined,
    translation: input.translated
      ? {
          functionCount: input.translated.functionCount,
          importCount: input.translated.importCount,
          heapBase: input.translated.heapBase,
          entryKey: input.translated.entryKey,
        }
      : undefined,
    backend: input.backend,
    toolVersions: input.toolVersions,
  });

  files.set("diagnostics/compatibility-report.json", JSON.stringify(reportJson, null, 2));
  files.set("README.md", readmeFor(input));
  files.set("package.json", JSON.stringify({
    name: "jar2wasm-output",
    private: true,
    version: "1.0.0",
    scripts: { start: "npx --yes serve . -l 4173" },
    note: "Static WebAssembly web project generated by Jar2Wasm.",
  }, null, 2) + "\n");

  if (strategy === "B") {
    if (!input.wasmBytes || !input.translated) throw new Error("Strategy B requires translated WASM bytes");
    files.set("index.html", INDEX_HTML_B);
    files.set("runtime/runtime.js", RUNTIME_JS_SOURCE);
    files.set("gateway/socket-gateway.mjs", SOCKET_GATEWAY_SOURCE);
    files.set("wasm/application.wasm", input.wasmBytes);
    files.set("src/main.js", MAIN_JS_B);
    files.set("src/bridge.js", "// Console bridge is implemented inline in src/main.js via the runtime hooks.\n// This file is kept so projects have a stable place for app-specific glue.\n");
    files.set("config/runtime.json", JSON.stringify({
      entryClass: report.mainClass,
      javaVersion: report.javaVersion,
      classNames: input.translated.classNames,
      serialMeta: input.translated.serialMeta,
      classIdByName: input.translated.classIdByName,
      memory: input.memoryPages ?? { initial: 16, max: 1024 },
      heapBase: input.translated.heapBase,
      generatedAt: mtimeNote,
      ...(input.runtimeConfig?.socketGateway ? { socketGateway: input.runtimeConfig.socketGateway } : {}),
      ...(input.runtimeConfig?.socketGatewayToken ? { socketGatewayToken: input.runtimeConfig.socketGatewayToken } : {}),
      ...(input.runtimeConfig?.bestEffort ? { bestEffort: true } : {}),
    }, null, 2) + "\n");
    // include small text resources from the package
    for (const [path, data] of report.files) {
      if (path.endsWith(".class") || path.endsWith(".jar") || path.endsWith(".wasm")) continue;
      if (data.length > 2 * 1024 * 1024) continue;
      if (/\.(png|jpg|jpeg|gif|mp3|wav|ogg|ttf|woff2?)$/i.test(path) || data.length < 2 * 1024 * 1024) {
        files.set(`assets/${path}`, data);
      }
    }
  } else if (strategy === "C") {
    files.set("runtime/runtime.js", RUNTIME_JS_SOURCE);
    const htmlEntry = report.htmlEntries.find((h) => /(^|\/)index\.html?$/i.test(h)) ?? report.htmlEntries[0];
    const wasmAsset = report.wasmAssets[0];
    if (htmlEntry && report.files.has(htmlEntry)) {
      files.set("index.html", report.files.get(htmlEntry)!);
    } else {
      files.set("index.html", INDEX_HTML_C_GENERIC);
      files.set("src/main.js", MAIN_JS_C);
    }
    // copy web assets verbatim (html/js/css/json/wasm), bounded
    for (const [path, data] of report.files) {
      if (/\.(html?|js|css|json|wasm|png|jpg|jpeg|gif|svg|ico|woff2?|ttf)$/i.test(path)) {
        files.set(path, data);
      }
    }
    for (const a of report.wasmAssets) {
      const data = report.files.get(a.path);
      if (data) files.set(a.path, data);
    }
    files.set("config/runtime.json", JSON.stringify({
      entryClass: report.mainClass,
      javaVersion: report.javaVersion,
      wasmPath: wasmAsset ? wasmAsset.path : null,
      generatedAt: mtimeNote,
    }, null, 2) + "\n");
  } else {
    // Strategy D
    files.set("index.html", reportHtml(input));
    files.set("MIGRATION_PLAN.md", migrationPlan(input));
    files.set("config/runtime.json", JSON.stringify({
      strategy: "D",
      entryClass: report.mainClass,
      javaVersion: report.javaVersion,
      generatedAt: mtimeNote,
    }, null, 2) + "\n");
    for (const p of report.sourceFiles) {
      const data = report.files.get(p);
      if (data) files.set(`assets/project/${p}`, data);
    }
    for (const p of report.buildFiles) {
      const data = report.files.get(p);
      if (data) files.set(`assets/project/${p}`, data);
    }
  }

  return { files };
}

export function zipOutputProject(project: OutputProject, fixedMtime: Date = new Date(1980, 5, 15, 12, 0, 0)): Uint8Array {
  // The default mtime is built fresh in LOCAL time (mid-1980, noon) on every
  // call: fflate reads local date fields, so a UTC instant on the DOS epoch
  // boundary (1980-01-01T00:00:00Z) is still 1979 west of UTC and zipSync
  // throws "date not in range 1980-2099" for every Americas user. Local
  // construction also makes the DOS bytes identical in every timezone.
  const obj: Record<string, Uint8Array> = {};
  const enc = new TextEncoder();
  const sorted = [...project.files.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  for (const [path, data] of sorted) {
    obj[path] = typeof data === "string" ? enc.encode(data) : data;
  }
  return zipSync(obj, { mtime: fixedMtime });
}

export function outputSummary(project: OutputProject): { path: string; size: number }[] {
  return [...project.files.entries()]
    .map(([path, data]) => ({ path, size: typeof data === "string" ? new TextEncoder().encode(data).length : data.length }))
    .sort((a, b) => (a.path < b.path ? -1 : 1));
}

export { formatBytes };
