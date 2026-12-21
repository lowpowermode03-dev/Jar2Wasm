// Jar2Wasm socket gateway — the long-poll TCP bridge for raw java.net.Socket.
//
// Why this exists: browsers expose no blocking TCP API. fetch() and
// WebSocket are asynchronous, and their callbacks cannot fire while the
// single-threaded WebAssembly run() call is executing. The Jar2Wasm runtime
// therefore talks to raw sockets through this tiny HTTP sidecar: the page
// sends synchronous XHR requests here, and this process holds the real TCP
// connection. That is the closest possible equivalent to a WebSocket bridge
// for a blocking, single-threaded guest (a real WebSocket cannot deliver
// events into a blocked event loop).
//
// HTTP APIs (URL.openStream / URLConnection) do NOT need this gateway — they
// run over synchronous XHR directly. Only raw TCP (java.net.Socket) does.
//
// Usage:
//   node gateway/socket-gateway.mjs            (port 8787 on 127.0.0.1)
//   JAR2WASM_GATEWAY_PORT=9000 node gateway/socket-gateway.mjs
//   HOST=0.0.0.0 node gateway/socket-gateway.mjs   (LAN-exposed; be careful)
//
// Then point the runtime at it:
//   - Web app: Config → Networking → Socket gateway URL
//   - Packaged app: set "socketGateway" in config/runtime.json
//   - Manually: globalThis.__JAR2WASM_SOCKET_GATEWAY__ = "http://localhost:8787"
//
// Protocol (JSON, base64 payloads; the page is synchronous, so /recv is a
// long-poll):
//   POST /connect  {host, port}            -> {session}
//   POST /send     {session, data}         -> {ok:true}
//   GET  /recv?session=..&timeout=ms       -> {data, closed}
//   POST /close    {session}               -> {ok:true}
//   GET  /health                           -> {ok:true, sessions:n}
//
// Optional shared-secret token: set JAR2WASM_GATEWAY_TOKEN=... on the
// gateway (and the matching "Socket gateway token" in Jar2Wasm's Config).
// When set, every endpoint except /health requires the header
// X-Jar2Wasm-Gateway-Token: <token> (or ?token=...). Deployed gateways are
// internet-facing, so a token is strongly recommended there; the local
// 127.0.0.1 default works fine without one.
//
// This is a local development bridge, not an internet-facing service:
// CORS is wide open and there is no authentication. Bind it to 127.0.0.1
// (the default) unless you understand the exposure. Node built-ins only.

import { createServer } from "node:http";
import { connect as tcpConnect } from "node:net";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";

const MAX_BODY_BYTES = 8 * 1024 * 1024;
const IDLE_SWEEP_MS = 60_000;

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error("request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

export function createGatewayServer() {
  /** session id -> { sock, queue: Buffer[], closed, waiters: Array<fn> } */
  const sessions = new Map();

  function wake(session) {
    const waiters = session.waiters.splice(0, session.waiters.length);
    for (const fn of waiters) fn();
  }

  function dropSession(id) {
    const s = sessions.get(id);
    if (!s) return;
    sessions.delete(id);
    try { s.sock.destroy(); } catch { /* already gone */ }
    wake(s);
  }

  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [id, s] of sessions) {
      if (now - s.lastTouched > IDLE_SWEEP_MS * 5) dropSession(id);
    }
  }, IDLE_SWEEP_MS);
  sweep.unref?.();

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    try {
      if (req.method === "OPTIONS") {
        res.writeHead(204, {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
        });
        res.end();
        return;
      }
      if (url.pathname === "/health") {
        sendJson(res, 200, { ok: true, sessions: sessions.size, protected: Boolean(process.env.JAR2WASM_GATEWAY_TOKEN) });
        return;
      }
      const requiredToken = process.env.JAR2WASM_GATEWAY_TOKEN ?? "";
      if (requiredToken !== "") {
        const presented = String(req.headers["x-jar2wasm-gateway-token"] ?? url.searchParams.get("token") ?? "");
        if (presented !== requiredToken) {
          sendJson(res, 401, { error: "unauthorized: missing or wrong gateway token" });
          return;
        }
      }
      if (req.method === "POST" && url.pathname === "/connect") {
        const body = await readJsonBody(req);
        const host = String(body.host ?? "");
        const port = Number(body.port ?? 0) | 0;
        if (!host || !(port >= 1 && port <= 65535)) {
          sendJson(res, 400, { error: "connect requires {host, port}" });
          return;
        }
        const sessionId = randomUUID();
        const session = {
          sock: null,
          queue: [],
          closed: false,
          waiters: [],
          lastTouched: Date.now(),
        };
        sessions.set(sessionId, session);
        const sock = tcpConnect({ host, port });
        session.sock = sock;
        sock.on("data", (chunk) => {
          session.queue.push(chunk);
          session.lastTouched = Date.now();
          wake(session);
        });
        sock.on("close", () => { session.closed = true; wake(session); });
        sock.on("end", () => { session.closed = true; wake(session); });
        sock.on("error", () => { session.closed = true; wake(session); });
        try {
          await new Promise((resolve, reject) => {
            const onOk = () => { cleanup(); resolve(); };
            const onErr = (err) => { cleanup(); reject(err); };
            const cleanup = () => { sock.off("connect", onOk); sock.off("error", onErr); };
            sock.once("connect", onOk);
            sock.once("error", onErr);
          });
        } catch (err) {
          sessions.delete(sessionId);
          sendJson(res, 502, { error: `gateway could not connect to ${host}:${port}: ${err.message}` });
          return;
        }
        sendJson(res, 200, { session: sessionId });
        return;
      }
      if (req.method === "POST" && url.pathname === "/send") {
        const body = await readJsonBody(req);
        const session = sessions.get(String(body.session ?? ""));
        if (!session || !session.sock) { sendJson(res, 404, { error: "unknown session" }); return; }
        session.lastTouched = Date.now();
        const bytes = Buffer.from(String(body.data ?? ""), "base64");
        if (bytes.length > 0 && !session.sock.destroyed) session.sock.write(bytes);
        sendJson(res, 200, { ok: true });
        return;
      }
      if (req.method === "GET" && url.pathname === "/recv") {
        const session = sessions.get(url.searchParams.get("session") ?? "");
        if (!session) { sendJson(res, 404, { error: "unknown session" }); return; }
        session.lastTouched = Date.now();
        const timeoutMs = Math.max(0, Math.min(120_000, Number(url.searchParams.get("timeout") ?? "0") || 0));
        const deadline = Date.now() + timeoutMs;
        while (session.queue.length === 0 && !session.closed) {
          const remaining = deadline - Date.now();
          if (remaining <= 0) break;
          await new Promise((resolve) => {
            const timer = setTimeout(resolve, remaining);
            session.waiters.push(() => { clearTimeout(timer); resolve(); });
          });
        }
        const chunks = session.queue.splice(0, session.queue.length);
        sendJson(res, 200, {
          data: chunks.length ? Buffer.concat(chunks).toString("base64") : "",
          closed: session.closed,
        });
        return;
      }
      if (req.method === "POST" && url.pathname === "/close") {
        const body = await readJsonBody(req);
        dropSession(String(body.session ?? ""));
        sendJson(res, 200, { ok: true });
        return;
      }
      sendJson(res, 404, { error: `no such endpoint: ${url.pathname}` });
    } catch (err) {
      try { sendJson(res, 500, { error: String(err?.message ?? err) }); } catch { /* socket gone */ }
    }
  });

  server.on("close", () => {
    clearInterval(sweep);
    for (const id of [...sessions.keys()]) dropSession(id);
  });
  return server;
}

const isMain = (() => {
  try {
    return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
  } catch { return false; }
})();

if (isMain) {
  const port = Number(process.env.JAR2WASM_GATEWAY_PORT ?? "8787") | 0;
  const host = process.env.JAR2WASM_GATEWAY_HOST ?? "127.0.0.1";
  const server = createGatewayServer();
  server.listen(port, host, () => {
    console.log(`Jar2Wasm socket gateway listening on http://${host}:${port}`);
    console.log("Point the runtime at it via Config -> Networking, config/runtime.json,");
    console.log('or globalThis.__JAR2WASM_SOCKET_GATEWAY__ = "http://localhost:' + port + '"');
  });
}
