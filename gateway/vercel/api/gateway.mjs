// Jar2Wasm socket gateway — Vercel serverless deployment (free-tier friendly).
//
// Same long-poll protocol as gateway/socket-gateway.mjs (the local Node
// server), packaged as a single Vercel Node function so the gateway can be
// hosted for free instead of running next to the browser:
//
//   POST /api/gw/connect  {host, port}        -> {session}
//   POST /api/gw/send     {session, data}     -> {ok:true}
//   GET  /api/gw/recv?session=..&timeout=ms   -> {data, closed}
//   POST /api/gw/close    {session}           -> {ok:true}
//   GET  /api/gw/health                       -> {ok:true, sessions:n, protected:bool}
//
// Honest serverless caveats (this is the free option, not a dedicated box):
// - Sessions (live TCP connections) live in the memory of a warm function
//   instance. Vercel may rotate instances, in which case a session is lost
//   and reads return closed — the Java app sees a clean EOF, never a hang.
//   Consecutive requests usually land on the same warm instance, so short
//   request/response interactions work well; long-lived idle connections
//   may drop.
// - /recv long-polls are capped at 25 s per invocation; the runtime simply
//   polls again.
// - Hobby quotas apply (invocations, bandwidth, execution time). Keep
//   traffic light.
//
// Security: this endpoint can open TCP connections to arbitrary hosts, so
// it MUST be token-protected before real use. Set the environment variable
// JAR2WASM_GATEWAY_TOKEN on the Vercel project and the matching "Socket
// gateway token" in Jar2Wasm's Config. Without a token the gateway is an
// open relay — don't leave it that way on a public URL.
//
// Deploy: import this folder as a Vercel project (or `vercel deploy --prod`
// from gateway/vercel/), set JAR2WASM_GATEWAY_TOKEN, then use
// https://<your-project>.vercel.app/api/gw as the Socket gateway URL.

import net from "node:net";
import { randomUUID } from "node:crypto";

const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_QUEUE_BYTES = 16 * 1024 * 1024;
const RECV_CAP_MS = 25_000;
const SESSION_IDLE_MS = 10 * 60_000;

function sessions() {
  if (!globalThis.__jar2wasmGwSessions) globalThis.__jar2wasmGwSessions = new Map();
  return globalThis.__jar2wasmGwSessions;
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Jar2Wasm-Gateway-Token",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function readJsonBody(req) {
  if (req.body && typeof req.body === "object") return Promise.resolve(req.body);
  if (typeof req.body === "string" && req.body.length > 0) {
    try { return Promise.resolve(JSON.parse(req.body)); } catch { /* fall through to stream */ }
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) { reject(new Error("request body too large")); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); }
      catch (err) { reject(err); }
    });
    req.on("error", reject);
  });
}

function wake(session) {
  const waiters = session.waiters.splice(0, session.waiters.length);
  for (const fn of waiters) fn();
}

function dropSession(id) {
  const s = sessions().get(id);
  if (!s) return;
  sessions().delete(id);
  try { s.sock?.destroy(); } catch { /* gone */ }
  wake(s);
}

function sweepIdle() {
  const now = Date.now();
  for (const [id, s] of sessions()) {
    if (now - s.lastTouched > SESSION_IDLE_MS) dropSession(id);
  }
}

function endpointOf(req) {
  try {
    const url = new URL(req.url ?? "/", "http://localhost");
    const p = url.searchParams.get("p");
    if (p) return { url, endpoint: p.replace(/^\/+/, "") };
    const seg = url.pathname.split("/").filter(Boolean);
    return { url, endpoint: seg.length ? seg[seg.length - 1] : "" };
  } catch {
    return { url: new URL("http://localhost/"), endpoint: "" };
  }
}

export default async function handler(req, res) {
  const { url, endpoint } = endpointOf(req);
  try {
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, X-Jar2Wasm-Gateway-Token",
      });
      res.end();
      return;
    }
    sweepIdle();
    if (endpoint === "" || endpoint === "gateway" || endpoint === "gw" || endpoint === "health") {
      sendJson(res, 200, {
        ok: true,
        service: "jar2wasm-socket-gateway (vercel)",
        sessions: sessions().size,
        protected: Boolean(process.env.JAR2WASM_GATEWAY_TOKEN),
        endpoints: ["connect", "send", "recv", "close", "health"],
      });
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
    if (req.method === "POST" && endpoint === "connect") {
      const body = await readJsonBody(req);
      const host = String(body.host ?? "");
      const port = Number(body.port ?? 0) | 0;
      if (!host || !(port >= 1 && port <= 65535)) {
        sendJson(res, 400, { error: "connect requires {host, port}" });
        return;
      }
      const maxSessions = Math.max(1, Number(process.env.JAR2WASM_GATEWAY_MAX_SESSIONS ?? "64") | 0);
      if (sessions().size >= maxSessions) {
        sendJson(res, 429, { error: "gateway session limit reached" });
        return;
      }
      const sessionId = randomUUID();
      const session = { sock: null, queue: [], queueBytes: 0, closed: false, waiters: [], lastTouched: Date.now() };
      sessions().set(sessionId, session);
      const sock = net.connect({ host, port });
      session.sock = sock;
      sock.on("data", (chunk) => {
        session.queue.push(chunk);
        session.queueBytes += chunk.length;
        session.lastTouched = Date.now();
        if (session.queueBytes > MAX_QUEUE_BYTES) { session.closed = true; try { sock.destroy(); } catch { /* noop */ } }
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
        sessions().delete(sessionId);
        sendJson(res, 502, { error: `gateway could not connect to ${host}:${port}: ${err.message}` });
        return;
      }
      sendJson(res, 200, { session: sessionId });
      return;
    }
    if (req.method === "POST" && endpoint === "send") {
      const body = await readJsonBody(req);
      const session = sessions().get(String(body.session ?? ""));
      if (!session || !session.sock) { sendJson(res, 404, { error: "unknown session" }); return; }
      session.lastTouched = Date.now();
      const bytes = Buffer.from(String(body.data ?? ""), "base64");
      if (bytes.length > 0 && !session.sock.destroyed) session.sock.write(bytes);
      sendJson(res, 200, { ok: true });
      return;
    }
    if (req.method === "GET" && endpoint === "recv") {
      const session = sessions().get(url.searchParams.get("session") ?? "");
      if (!session) { sendJson(res, 404, { error: "unknown session" }); return; }
      session.lastTouched = Date.now();
      const asked = Number(url.searchParams.get("timeout") ?? "0") || 0;
      const waitMs = Math.max(0, Math.min(RECV_CAP_MS, asked));
      const deadline = Date.now() + waitMs;
      while (session.queue.length === 0 && !session.closed) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, remaining);
          session.waiters.push(() => { clearTimeout(timer); resolve(); });
        });
      }
      const chunks = session.queue.splice(0, session.queue.length);
      session.queueBytes = 0;
      sendJson(res, 200, {
        data: chunks.length ? Buffer.concat(chunks).toString("base64") : "",
        closed: session.closed,
      });
      return;
    }
    if (req.method === "POST" && endpoint === "close") {
      const body = await readJsonBody(req);
      dropSession(String(body.session ?? ""));
      sendJson(res, 200, { ok: true });
      return;
    }
    sendJson(res, 404, { error: `no such endpoint: ${endpoint}` });
  } catch (err) {
    try { sendJson(res, 500, { error: String(err?.message ?? err) }); } catch { /* socket gone */ }
  }
}
