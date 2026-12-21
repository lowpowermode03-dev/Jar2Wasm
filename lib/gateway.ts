// Hosted socket-gateway defaults — the single source of truth.
//
// Browsers have no blocking TCP API, and async WebSocket callbacks can
// never fire while the single-threaded WASM `run()` blocks the event loop.
// Every raw-socket ("needs WebSocket") path in converted JARs therefore
// goes through the long-poll socket gateway (see gateway/socket-gateway.mjs
// for the protocol). So converted apps work for everyone with zero setup,
// the default configuration points at the free hosted Supabase Edge
// deployment below. Users can always override it in
// Config -> Networking:
//
//   - "Hosted gateway"  this URL + token (the default for everyone);
//   - "My own gateway"  e.g. the local `node gateway/socket-gateway.mjs`
//                       on http://127.0.0.1:8787 (required for loopback
//                       targets like 127.0.0.1:<port>, which a hosted
//                       gateway cannot reach) or your own deployment of
//                       gateway/vercel/ / gateway/supabase/;
//   - "Off"             raw sockets fail loudly with a catchable
//                       SocketException (HTTP still works over XHR).
//
// Honest caveats about the shared hosted default:
//   - The token below is necessarily shipped in client-side code (that is
//     what "works for everyone" means here), so treat it as a shared,
//     publicly-known credential: it stops casual unauthenticated abuse of
//     the endpoint, it is not a private secret. Anyone determined to burn
//     the free-tier quota can extract and reuse it. For privacy or
//     reliability, run your own gateway and set your own token.
//   - Rotating the token = update JAR2WASM_GATEWAY_TOKEN on the Supabase
//     project *and* HOSTED_SOCKET_GATEWAY_TOKEN here, together.
//   - Hosted sessions live in serverless isolate memory: instance
//     rotation drops sessions (reads then return EOF, never a hang), and
//     /recv long-polls cap at 25 s per invocation (the runtime re-polls).
//     Short connect -> send -> receive flows work well; long-lived idle
//     connections may drop. The local gateway has none of these limits.
//   - ServerSocket / UDP are NOT bridged by any gateway variant: browsers
//     cannot listen on ports, and the gateway is a client-TCP bridge.

/** Free hosted gateway deployed for everyone (Supabase Edge Function
 *  `jar2wasm-gateway`, source in gateway/supabase/index.ts). */
export const HOSTED_SOCKET_GATEWAY_URL =
  "https://yfewasxzazortdqrekpm.supabase.co/functions/v1/jar2wasm-gateway";

/** Shared token for the hosted gateway above. Sent only to the gateway as
 *  X-Jar2Wasm-Gateway-Token, never to application HTTP URLs. Because it
 *  ships in the client bundle by design (zero-setup default), it is a
 *  shared credential, not a private secret — see the file header. */
export const HOSTED_SOCKET_GATEWAY_TOKEN =
  "90833b9a73e1fe709cf8120021322fb397aeda1ecf0b8c16";

/** Default URL of the local gateway (`node gateway/socket-gateway.mjs`). */
export const LOCAL_SOCKET_GATEWAY_URL = "http://127.0.0.1:8787";

export function isHostedSocketGateway(url: string | undefined | null): boolean {
  if (!url) return false;
  return url.replace(/\/+$/, "") === HOSTED_SOCKET_GATEWAY_URL;
}

export type SocketGatewayMode = "hosted" | "custom" | "off";

/** Classify a config's gateway fields into the UI's three modes. Anything
 *  enabled without a custom URL counts as the hosted default. */
export function socketGatewayMode(cfg: {
  socketGateway?: string;
  socketGatewayEnabled?: boolean;
}): SocketGatewayMode {
  if (cfg.socketGatewayEnabled === false) return "off";
  if (!cfg.socketGateway || isHostedSocketGateway(cfg.socketGateway)) return "hosted";
  return "custom";
}
