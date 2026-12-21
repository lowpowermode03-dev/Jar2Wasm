# Jar2Wasm socket gateway — free Vercel deployment

The browser cannot open raw TCP sockets, and async WebSocket callbacks can
never fire while the single-threaded WASM `run()` blocks the event loop.
So converted apps using `java.net.Socket` talk to a small HTTP gateway that
holds the real TCP connection and is polled synchronously (long-poll).

This folder is that gateway as **one Vercel serverless function**, so it can
be hosted on Vercel's free tier instead of running `gateway/socket-gateway.mjs`
on your own machine. Same protocol either way.

## Deploy (about two minutes)

1. Import this folder as a Vercel project, or from a clone of Jar2Wasm:

   ```sh
   cd gateway/vercel
   vercel deploy --prod
   ```

2. In the Vercel project settings, add an environment variable:

   | Key | Value |
   |---|---|
   | `JAR2WASM_GATEWAY_TOKEN` | a long random secret (e.g. `openssl rand -hex 24`) |

   (Redeploy after adding it, or set it before the first deploy.)

3. In the Jar2Wasm web app: **Config → Networking**

   - Socket gateway URL: `https://<your-project>.vercel.app/api/gw`
   - Socket gateway token: the same secret

4. Convert/run your JAR. `java.net.Socket` now connects through the gateway.

Generated projects can also carry both values (`socketGateway` /
`socketGatewayToken` in `config/runtime.json`).

## Honest limitations of the free serverless version

- **Sessions are best-effort.** Live TCP connections live in a warm function
  instance's memory. If Vercel rotates instances mid-session, the session is
  lost and reads return EOF (a clean close, not a hang). Short
  connect → send → read interactions work reliably; long-lived idle
  connections may drop.
- `/recv` long-polls are capped at 25 s per invocation; the runtime re-polls.
- Hobby-plan quotas (invocations/bandwidth/time) apply — keep traffic light.
- For always-on, dedicated behavior use the local gateway
  (`node gateway/socket-gateway.mjs`, binds 127.0.0.1 by default) or deploy
  the same public protocol to any always-running Node host.

## Security

The gateway can open TCP connections to arbitrary host:port pairs. **Never
leave `JAR2WASM_GATEWAY_TOKEN` unset on a public deployment** — an
unauthenticated gateway is an open relay anyone can abuse for port scanning
or spam (several providers block SMTP ports outright for this reason).
With the token set, every endpoint except `/health` requires the
`X-Jar2Wasm-Gateway-Token` header; the Jar2Wasm runtime sends it to the
gateway only, never to application HTTP URLs.
