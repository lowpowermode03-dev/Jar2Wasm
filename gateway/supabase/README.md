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

## Security

**Never leave `JAR2WASM_GATEWAY_TOKEN` unset on a public deployment** —
this endpoint can open TCP to arbitrary hosts and would otherwise be an
open relay. With the token set, all endpoints except `/health` require the
`X-Jar2Wasm-Gateway-Token` header (the Jar2Wasm runtime sends it to the
gateway only).
