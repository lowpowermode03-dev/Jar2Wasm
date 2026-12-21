// Conversion configuration: archive security limits + WASM memory settings.
//
// The config is plain JSON so users can export/import it. Validation clamps
// every numeric field into a sane range and reports what was adjusted — a
// config can loosen defaults within hard caps, but never beyond the absolute
// ceilings the browser tab can honour.

import { DEFAULT_LIMITS, type SecurityLimits } from "./zipinspect";

export interface ConversionConfig {
  limits: SecurityLimits;
  /** WASM memory: initial pages (1 page = 64 KiB). Undefined = translator default. */
  initialPages?: number;
  /** WASM memory: maximum pages. Undefined = translator default. */
  maxPages?: number;
  /** Base URL of the optional TCP socket gateway (gateway/socket-gateway.mjs),
   *  e.g. "http://localhost:8787". Undefined/empty = raw sockets unavailable;
   *  HTTP (URL/URLConnection) works without it over synchronous XHR. */
  socketGateway?: string;
  /** Shared secret for token-protected gateways (e.g. the free Vercel
   *  deployment in gateway/vercel/). Sent as X-Jar2Wasm-Gateway-Token to
   *  the gateway only — never to application HTTP URLs. */
  socketGatewayToken?: string;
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
  return { limits: { ...DEFAULT_LIMITS } };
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
  const gw = root.socketGateway;
  if (gw !== undefined && gw !== null) {
    if (typeof gw !== "string") {
      errors.push(`socketGateway: not a string (${String(gw)}) — ignoring.`);
    } else {
      const trimmed = gw.trim();
      if (trimmed !== "") {
        if (/^https?:\/\//i.test(trimmed)) cfg.socketGateway = trimmed.replace(/\/+$/, "");
        else errors.push(`socketGateway: must start with http:// or https:// — ignoring "${trimmed}".`);
      }
    }
  }
  const gwt = root.socketGatewayToken;
  if (gwt !== undefined && gwt !== null) {
    if (typeof gwt !== "string") {
      errors.push(`socketGatewayToken: not a string (${String(gwt)}) — ignoring.`);
    } else {
      const trimmed = gwt.trim();
      if (trimmed !== "") {
        if (/\s/.test(trimmed)) errors.push("socketGatewayToken: must not contain whitespace — ignoring.");
        else if (trimmed.length > 512) errors.push("socketGatewayToken: longer than 512 characters — ignoring.");
        else cfg.socketGatewayToken = trimmed;
      }
    }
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
  return JSON.stringify({ limits: cfg.limits, initialPages: cfg.initialPages, maxPages: cfg.maxPages, socketGateway: cfg.socketGateway, socketGatewayToken: cfg.socketGatewayToken, bestEffort: cfg.bestEffort }, null, 2);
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
    desc: "The shipped defaults: 256 MiB total, 128 MiB/entry, 200× ratio, 128 MiB upload.",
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
