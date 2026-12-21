# Jar2Wasm socket gateway — Supabase Edge Function (free)

The same long-poll TCP gateway protocol as `../socket-gateway.mjs` (local)
and `../vercel/` (Vercel), as a single Supabase Edge Function (Deno), which
can open outbound TCP via `Deno.connect`.

## Deploy

1. In a Supabase project, set secret `JAR2WASM_GATEWAY_TOKEN` to a long
   random value (`openssl rand -hex 24`).
2. Deploy `index.ts` as an edge function named `jar2wasm-gateway` with
   **Verify JWT disabled** (the gateway token is its own auth).
3. Use this base URL in Jar2Wasm Config → Networking:

   ```
   https://<project-ref>.supabase.co/functions/v1/jar2wasm-gateway
   ```

   with the same token in "Socket gateway token".

## Honest limitations (free serverless)

- Sessions live in isolate memory; isolate rotation loses a session and
  reads return EOF (clean close, never a hang). Short
  connect → send → read flows work well; long idle connections may drop.
- `/recv` long-polls cap at 25 s per invocation; the runtime re-polls.
- Free-plan invocation/CPU quotas apply.
- For dedicated reliability, run `../socket-gateway.mjs` locally or on any
  always-on Node host.

## This deployment is Jar2Wasm's hosted default

The live `jar2wasm-gateway` function on this project is the gateway that
ships as the zero-setup default for everyone (`lib/gateway.ts` in the repo:
URL + shared token, applied by the preview and baked into downloaded
projects' `config/runtime.json`). That means the token is, by design,
present in client-side code — a shared credential that stops casual
unauthenticated abuse, not a private secret. Rotating it means updating the
`JAR2WASM_GATEWAY_TOKEN` secret here **and** `HOSTED_SOCKET_GATEWAY_TOKEN`
in `lib/gateway.ts` together. For a private deployment, deploy this same
source to your own project with your own token and point Config →
Networking → "My own gateway" at it.

## Security

**Never leave `JAR2WASM_GATEWAY_TOKEN` unset on a public deployment** —
this endpoint can open TCP to arbitrary hosts and would otherwise be an
open relay. With the token set, all endpoints except `/health` require the
`X-Jar2Wasm-Gateway-Token` header (the Jar2Wasm runtime sends it to the
gateway only).
