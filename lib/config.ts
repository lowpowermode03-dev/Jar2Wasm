// Conversion configuration: archive security limits + WASM memory settings.
//
// The config is plain JSON so users can export/import it. Validation clamps
// every numeric field into a sane range and reports what was adjusted — a
// config can loosen defaults within hard caps, but never beyond the absolute
// ceilings the browser tab can honour.

import { DEFAULT_LIMITS, type SecurityLimits } from "./zipinspect";
import { HOSTED_SOCKET_GATEWAY_URL, HOSTED_SOCKET_GATEWAY_TOKEN } from "./gateway";

export interface ConversionConfig {
  limits: SecurityLimits;
  /** WASM memory: initial pages (1 page = 64 KiB). Undefined = translator default. */
  initialPages?: number;
  /** WASM memory: maximum pages. Undefined = translator default. */
  maxPages?: number;
  /** Base URL of the TCP socket gateway (gateway/socket-gateway.mjs).
   *  Defaults to the free hosted gateway (lib/gateway.ts) so raw sockets
   *  work for everyone with zero setup; set a custom URL (e.g. the local
   *  http://127.0.0.1:8787) in Config -> Networking to override it.
   *  HTTP (URL/URLConnection) works regardless, over synchronous XHR. */
  socketGateway?: string;
  /** Shared secret for token-protected gateways (e.g. the free Vercel
   *  deployment in gateway/vercel/). Sent as X-Jar2Wasm-Gateway-Token to
   *  the gateway only — never to application HTTP URLs. Defaults to the
   *  hosted gateway's shared token when the hosted URL is in effect. */
  socketGatewayToken?: string;
  /** Explicit gateway on/off switch. `false` = user chose "Off":
   *  socketGateway/token are cleared and raw sockets fail loudly.
   *  Undefined/true = gateway on (hosted default unless a custom
   *  socketGateway URL is set). Kept explicit so an imported/exported
   *  config preserves an intentional "off" instead of silently
   *  resurrecting the hosted default. */
  socketGatewayEnabled?: boolean;
  /** Best-effort conversion: still convert JARs that reference unsupported
   *  APIs; those calls become labeled runtime stubs that throw
   *  UnsupportedOperationException and are recorded in coverage. */
  bestEffort?: boolean;
}

export const HARD_CAPS = {
  maxTotalUncompressed: 1024 * 1024 * 1024, // 1 GiB
  maxEntryUncompressed: 512 * 1024 * 1024, // 512 MiB
  maxCompressionRatio: 10_000,
  maxArchiveBytes: 512 * 1024 * 1024, // 512 MiB
  minTotalUncompressed: 64 * 1024,
  minEntryUncompressed: 16 * 1024,
  minCompressionRatio: 2,
  minArchiveBytes: 64 * 1024,
  maxInitialPages: 65536,
  maxMaxPages: 65536,
} as const;

export function defaultConfig(): ConversionConfig {
  // The hosted socket gateway is the default for everyone: raw sockets
  // (the WebSocket-equivalent transport) work with zero setup. Users can
  // switch to their own/local gateway or turn it off in Config -> Networking.
  return {
    limits: { ...DEFAULT_LIMITS },
    socketGateway: HOSTED_SOCKET_GATEWAY_URL,
    socketGatewayToken: HOSTED_SOCKET_GATEWAY_TOKEN,
    socketGatewayEnabled: true,
  };
}

function clampNum(value: unknown, min: number, max: number, fallback: number, label: string, errors: string[]): number {
  if (value === undefined || value === null) return fallback;
  const n = typeof value === "string" ? Number(value) : (value as number);
  if (typeof n !== "number" || !Number.isFinite(n)) {
    errors.push(`${label}: not a number (${String(value)}) — using default ${fallback}.`);
    return fallback;
  }
  const clamped = Math.min(max, Math.max(min, Math.round(n)));
  if (clamped !== n) errors.push(`${label}: ${n} clamped to ${clamped} (allowed ${min}…${max}).`);
  return clamped;
}

/** Validate/normalize an unknown config-shaped value. Never throws. */
export function normalizeConfig(input: unknown): { config: ConversionConfig; errors: string[] } {
  const errors: string[] = [];
  const cfg = defaultConfig();
  if (input === null || typeof input !== "object") {
    errors.push("Config is not an object — defaults applied.");
    return { config: cfg, errors };
  }
  const root = input as Record<string, unknown>;
  const limits = (root.limits ?? {}) as Record<string, unknown>;
  cfg.limits = {
    maxTotalUncompressed: clampNum(limits.maxTotalUncompressed, HARD_CAPS.minTotalUncompressed, HARD_CAPS.maxTotalUncompressed, DEFAULT_LIMITS.maxTotalUncompressed, "limits.maxTotalUncompressed", errors),
    maxEntryUncompressed: clampNum(limits.maxEntryUncompressed, HARD_CAPS.minEntryUncompressed, HARD_CAPS.maxEntryUncompressed, DEFAULT_LIMITS.maxEntryUncompressed, "limits.maxEntryUncompressed", errors),
    maxCompressionRatio: clampNum(limits.maxCompressionRatio, HARD_CAPS.minCompressionRatio, HARD_CAPS.maxCompressionRatio, DEFAULT_LIMITS.maxCompressionRatio, "limits.maxCompressionRatio", errors),
    maxArchiveBytes: clampNum(limits.maxArchiveBytes, HARD_CAPS.minArchiveBytes, HARD_CAPS.maxArchiveBytes, DEFAULT_LIMITS.maxArchiveBytes, "limits.maxArchiveBytes", errors),
  };
  const ip = clampNum(root.initialPages, 1, HARD_CAPS.maxInitialPages, -1, "initialPages", errors);
  const mp = clampNum(root.maxPages, 1, HARD_CAPS.maxMaxPages, -1, "maxPages", errors);
  if (ip > 0) cfg.initialPages = ip;
  if (mp > 0) cfg.maxPages = mp;
  // --- Socket gateway: hosted by default for everyone, explicit opt-out ---
  // Resolution order: an explicit socketGatewayEnabled=false clears the
  // gateway entirely ("Off"). Otherwise a valid custom URL wins; a missing,
  // empty, or invalid URL falls back to the free hosted gateway so raw
  // sockets work out of the box. The token likewise falls back to the
  // hosted shared token when the hosted URL ends up in effect and the user
  // did not supply a token of their own. An explicitly supplied (valid)
  // token always wins; an invalid one is reported and left unset.
  let gatewayEnabled = true;
  const gwe = root.socketGatewayEnabled;
  if (gwe !== undefined && gwe !== null) {
    if (typeof gwe === "boolean") gatewayEnabled = gwe;
    else errors.push(`socketGatewayEnabled: not a boolean (${String(gwe)}) — using true.`);
  }
  let customGateway: string | undefined;
  const gw = root.socketGateway;
  if (gw !== undefined && gw !== null) {
    if (typeof gw !== "string") {
      errors.push(`socketGateway: not a string (${String(gw)}) — using the hosted gateway.`);
    } else {
      const trimmed = gw.trim();
      if (trimmed !== "") {
        if (/^https?:\/\//i.test(trimmed)) customGateway = trimmed.replace(/\/+$/, "");
        else errors.push(`socketGateway: must start with http:// or https:// — using the hosted gateway instead of "${trimmed}".`);
      }
    }
  }
  let suppliedToken: string | undefined;
  let tokenSupplied = false;
  let tokenInvalid = false;
  const gwt = root.socketGatewayToken;
  if (gwt !== undefined && gwt !== null) {
    if (typeof gwt !== "string") {
      errors.push(`socketGatewayToken: not a string (${String(gwt)}) — ignoring.`);
      tokenSupplied = true; tokenInvalid = true;
    } else {
      const trimmed = gwt.trim();
      if (trimmed !== "") {
        tokenSupplied = true;
        if (/\s/.test(trimmed)) { errors.push("socketGatewayToken: must not contain whitespace — ignoring."); tokenInvalid = true; }
        else if (trimmed.length > 512) { errors.push("socketGatewayToken: longer than 512 characters — ignoring."); tokenInvalid = true; }
        else suppliedToken = trimmed;
      }
    }
  }
  if (!gatewayEnabled) {
    cfg.socketGatewayEnabled = false;
    cfg.socketGateway = undefined;
    cfg.socketGatewayToken = undefined;
  } else {
    cfg.socketGatewayEnabled = true;
    cfg.socketGateway = customGateway ?? HOSTED_SOCKET_GATEWAY_URL;
    if (tokenInvalid) cfg.socketGatewayToken = undefined;
    else if (suppliedToken !== undefined) cfg.socketGatewayToken = suppliedToken;
    else if (cfg.socketGateway === HOSTED_SOCKET_GATEWAY_URL && !tokenSupplied) cfg.socketGatewayToken = HOSTED_SOCKET_GATEWAY_TOKEN;
    else cfg.socketGatewayToken = undefined;
  }
  if (root.bestEffort !== undefined && root.bestEffort !== null) {
    if (typeof root.bestEffort === "boolean") cfg.bestEffort = root.bestEffort;
    else errors.push(`bestEffort: not a boolean (${String(root.bestEffort)}) — ignoring.`);
  }
  if (cfg.initialPages !== undefined && cfg.maxPages !== undefined && cfg.maxPages < cfg.initialPages) {
    errors.push(`maxPages (${cfg.maxPages}) < initialPages (${cfg.initialPages}) — maxPages raised to initialPages.`);
    cfg.maxPages = cfg.initialPages;
  }
  return { config: cfg, errors };
}

export function serializeConfig(cfg: ConversionConfig): string {
  return JSON.stringify({ limits: cfg.limits, initialPages: cfg.initialPages, maxPages: cfg.maxPages, socketGateway: cfg.socketGateway, socketGatewayToken: cfg.socketGatewayToken, socketGatewayEnabled: cfg.socketGatewayEnabled, bestEffort: cfg.bestEffort }, null, 2);
}

export function parseConfig(json: string): { config: ConversionConfig; errors: string[] } {
  try {
    return normalizeConfig(JSON.parse(json));
  } catch (err) {
    return { config: defaultConfig(), errors: [`Invalid JSON: ${err instanceof Error ? err.message : String(err)} — defaults applied.`] };
  }
}

export interface ConfigPreset {
  id: string;
  label: string;
  desc: string;
  config: ConversionConfig;
}

/** Named starting points. "lenient" stays inside the hard caps — the caps
 *  are the product's safety ceiling, presets can't exceed them. */
export const CONFIG_PRESETS: ConfigPreset[] = [
  {
    id: "strict",
    label: "Strict",
    desc: "Tighter limits for untrusted archives: half the default totals and a low compression-ratio ceiling.",
    config: normalizeConfig({
      limits: {
        ...DEFAULT_LIMITS,
        maxTotalUncompressed: 64 * 1024 * 1024,
        maxEntryUncompressed: 32 * 1024 * 1024,
        maxCompressionRatio: 50,
      },
    }).config,
  },
  {
    id: "default",
    label: "Default",
    desc: "The shipped defaults: 256 MiB total, 128 MiB/entry, 200× ratio, 128 MiB upload, hosted socket gateway on (raw sockets work out of the box).",
    config: defaultConfig(),
  },
  {
    id: "lenient",
    label: "Lenient (your own files)",
    desc: "For large archives you produced yourself: raised ceilings, still clamped to the hard browser caps.",
    config: normalizeConfig({
      limits: {
        ...DEFAULT_LIMITS,
        maxTotalUncompressed: 768 * 1024 * 1024,
        maxEntryUncompressed: 256 * 1024 * 1024,
        maxCompressionRatio: 1000,
        maxArchiveBytes: 256 * 1024 * 1024,
      },
    }).config,
  },
];
