// Jar2Wasm socket gateway — Supabase Edge Function deployment (free tier).
//
// Same long-poll protocol as gateway/socket-gateway.mjs (local Node server)
// and gateway/vercel/ (Vercel serverless), packaged as a single Supabase
// Edge Function (Deno) so the gateway can be hosted free:
//
//   POST /jar2wasm-gateway/connect  {host, port}        -> {session}
//   POST /jar2wasm-gateway/send     {session, data}     -> {ok:true}
//   GET  /jar2wasm-gateway/recv?session=..&timeout=ms   -> {data, closed}
//   POST /jar2wasm-gateway/close    {session}           -> {ok:true}
//   GET  /jar2wasm-gateway/health                       -> {ok:true, ...}
//
// Gateway base URL for Jar2Wasm Config:
//   https://<project-ref>.supabase.co/functions/v1/jar2wasm-gateway
//
// Honest serverless caveats (free option, not a dedicated box):
// - Sessions (live TCP connections via Deno.connect) live in isolate
//   memory. Supabase may rotate isolates, losing a session; reads then
//   return closed (clean EOF in the Java app, never a hang). Short
//   connect -> send -> read interactions work well; long-lived idle
//   connections may drop.
// - /recv long-polls are capped at 25 s; the runtime re-polls.
// - Free-plan invocation/CPU quotas apply. Keep traffic light.
//
// Security: set the JAR2WASM_GATEWAY_TOKEN secret on the project (and the
// matching "Socket gateway token" in Jar2Wasm Config). Without it this is
// an open TCP relay on a public URL — do not leave it unprotected.

const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_QUEUE_BYTES = 16 * 1024 * 1024;
const RECV_CAP_MS = 25_000;
const SESSION_IDLE_MS = 10 * 60_000;

const sessions = new Map();

function sendJson(status, obj) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-Jar2Wasm-Gateway-Token, Authorization, apikey",
      "Cache-Control": "no-store",
    },
  });
}

function wake(session) {
  const waiters = session.waiters.splice(0, session.waiters.length);
  for (const fn of waiters) fn();
}

function dropSession(id) {
  const s = sessions.get(id);
  if (!s) return;
  sessions.delete(id);
  try { s.conn?.close(); } catch { /* gone */ }
  wake(s);
}

function sweepIdle() {
  const now = Date.now();
  for (const [id, s] of sessions) {
    if (now - s.lastTouched > SESSION_IDLE_MS) dropSession(id);
  }
}

function b64encode(bytes) {
  let out = "";
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) {
    out += btoa(String.fromCharCode(...bytes.subarray(i, i + CH)));
  }
  return out;
}

function b64decode(text) {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function concatBytes(chunks) {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out;
}

async function pump(session) {
  try {
    const reader = session.conn.readable.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      session.queue.push(value);
      session.queueBytes += value.length;
      session.lastTouched = Date.now();
      if (session.queueBytes > MAX_QUEUE_BYTES) {
        session.closed = true;
        try { session.conn.close(); } catch { /* noop */ }
      }
      wake(session);
    }
  } catch { /* stream error -> closed below */ }
  session.closed = true;
  wake(session);
}

async function readJson(req) {
  try {
    const text = await req.text();
    if (!text) return {};
    if (text.length > MAX_BODY_BYTES) throw new Error("request body too large");
    return JSON.parse(text);
  } catch {
    return {};
  }
}

Deno.serve(async (req) => {
  try {
    const url = new URL(req.url);
    const seg = url.pathname.split("/").filter(Boolean);
    const endpoint = seg.length ? seg[seg.length - 1] : "";
    if (req.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, X-Jar2Wasm-Gateway-Token, Authorization, apikey",
        },
      });
    }
    sweepIdle();
    if (endpoint === "" || endpoint === "jar2wasm-gateway" || endpoint === "health") {
      return sendJson(200, {
        ok: true,
        service: "jar2wasm-socket-gateway (supabase edge)",
        sessions: sessions.size,
        protected: Boolean(Deno.env.get("JAR2WASM_GATEWAY_TOKEN")),
        endpoints: ["connect", "send", "recv", "close", "health"],
      });
    }
    const requiredToken = Deno.env.get("JAR2WASM_GATEWAY_TOKEN") ?? "";
    if (requiredToken !== "") {
      const presented = req.headers.get("x-jar2wasm-gateway-token") ?? url.searchParams.get("token") ?? "";
      if (presented !== requiredToken) {
        return sendJson(401, { error: "unauthorized: missing or wrong gateway token" });
      }
    }
    if (req.method === "POST" && endpoint === "connect") {
      const body = await readJson(req);
      const host = String(body.host ?? "");
      const port = Number(body.port ?? 0) | 0;
      if (!host || !(port >= 1 && port <= 65535)) {
        return sendJson(400, { error: "connect requires {host, port}" });
      }
      const maxSessions = Math.max(1, Number(Deno.env.get("JAR2WASM_GATEWAY_MAX_SESSIONS") ?? "64") | 0);
      if (sessions.size >= maxSessions) {
        return sendJson(429, { error: "gateway session limit reached" });
      }
      let conn;
      try {
        conn = await Deno.connect({ hostname: host, port });
      } catch (err) {
        return sendJson(502, { error: `gateway could not connect to ${host}:${port}: ${err?.message ?? err}` });
      }
      const sessionId = crypto.randomUUID();
      const session = {
        conn,
        writer: conn.writable.getWriter(),
        queue: [],
        queueBytes: 0,
        closed: false,
        waiters: [],
        lastTouched: Date.now(),
      };
      sessions.set(sessionId, session);
      // Keep pumping bytes into the session queue beyond this response.
      if (typeof EdgeRuntime !== "undefined" && EdgeRuntime.waitUntil) {
        EdgeRuntime.waitUntil(pump(session));
      } else {
        void pump(session);
      }
      return sendJson(200, { session: sessionId });
    }
    if (req.method === "POST" && endpoint === "send") {
      const body = await readJson(req);
      const session = sessions.get(String(body.session ?? ""));
      if (!session || !session.conn) return sendJson(404, { error: "unknown session" });
      session.lastTouched = Date.now();
      const bytes = b64decode(String(body.data ?? ""));
      if (bytes.length > 0) {
        try { await session.writer.write(bytes); }
        catch (err) { return sendJson(502, { error: `gateway send failed: ${err?.message ?? err}` }); }
      }
      return sendJson(200, { ok: true });
    }
    if (req.method === "GET" && endpoint === "recv") {
      const session = sessions.get(url.searchParams.get("session") ?? "");
      if (!session) return sendJson(404, { error: "unknown session" });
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
      return sendJson(200, {
        data: chunks.length ? b64encode(concatBytes(chunks)) : "",
        closed: session.closed,
      });
    }
    if (req.method === "POST" && endpoint === "close") {
      const body = await readJson(req);
      dropSession(String(body.session ?? ""));
      return sendJson(200, { ok: true });
    }
    return sendJson(404, { error: `no such endpoint: ${endpoint}` });
  } catch (err) {
    return sendJson(500, { error: String(err?.message ?? err) });
  }
});
