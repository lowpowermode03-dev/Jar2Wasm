# Socket gateways

Browsers have no blocking TCP API, and async WebSocket callbacks can never
fire while the single-threaded WASM `run()` blocks the event loop — so raw
`java.net.Socket` traffic from converted JARs goes through a small HTTP
long-poll gateway that holds the real TCP connection:

| Option | Where | Notes |
|---|---|---|
| **Hosted default (for everyone)** | Supabase Edge deployment of `supabase/` | `https://yfewasxzazortdqrekpm.supabase.co/functions/v1/jar2wasm-gateway` — preconfigured in Jar2Wasm (`lib/gateway.ts`): previews and downloaded projects use it with zero setup, token included. Cannot reach `127.0.0.1` targets; sessions are best-effort serverless memory. |
| Local gateway | `socket-gateway.mjs` (this folder) | `node gateway/socket-gateway.mjs` — binds 127.0.0.1:8787, no deps. Best (only) choice for localhost servers. |
| Free hosted | `vercel/` | One Vercel serverless function; free-tier friendly. Sessions are best-effort (warm-instance memory) — see `vercel/README.md`. |
| Free hosted | `supabase/` | One Supabase Edge Function (Deno `Deno.connect`); free-tier friendly, same best-effort session caveat — see `supabase/README.md`. |

Both speak the identical protocol (`connect` / `send` / `recv` / `close` /
`health`, base64 payloads) and accept an optional shared-secret token
(`JAR2WASM_GATEWAY_TOKEN` env on the gateway, "Socket gateway token" in
Jar2Wasm's Config) — required for any internet-facing deployment.

Point the runtime at a gateway via Config → Networking (Gateway mode:
hosted default / your own / off), `socketGateway` in the generated
`config/runtime.json`, or `globalThis.__JAR2WASM_SOCKET_GATEWAY__`. HTTP
(`URL.openStream` / `URLConnection`) never needs a gateway — it runs over
synchronous XHR. The hosted default's shared token ships in client code by
design (zero setup for everyone) — see the header of `lib/gateway.ts` for
the honest caveats; run your own deployment with your own token for
privacy or reliability.
