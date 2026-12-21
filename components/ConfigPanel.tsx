"use client";

import { useRef, useState } from "react";
import {
  defaultConfig, serializeConfig, parseConfig, normalizeConfig, HARD_CAPS, CONFIG_PRESETS,
  type ConversionConfig,
} from "@/lib/config";
import { DEFAULT_LIMITS, formatBytes, type SecurityLimits } from "@/lib/zipinspect";

const MB = 1024 * 1024;

interface Props {
  config: ConversionConfig;
  onChange: (cfg: ConversionConfig, errors: string[]) => void;
}

export function ConfigPanel({ config, onChange }: Props) {
  const [errors, setErrors] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const setLimit = (key: keyof SecurityLimits, mb: number) => {
    const next: ConversionConfig = {
      ...config,
      limits: { ...config.limits, [key]: Math.round(mb * MB) },
    };
    const norm = normalizeConfig(next);
    onChange(norm.config, norm.errors);
    setErrors(norm.errors);
  };

  const setPages = (which: "initialPages" | "maxPages", raw: string) => {
    const v = raw.trim() === "" ? undefined : Number(raw);
    const nextNorm = normalizeConfig({ ...config, [which]: v });
    onChange(nextNorm.config, nextNorm.errors);
    setErrors(nextNorm.errors);
  };

  const exportConfig = () => {
    const blob = new Blob([serializeConfig(config)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "jar2wasm-config.json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  };

  const importConfig = async (f: File) => {
    const text = await f.text();
    const parsed = parseConfig(text);
    onChange(parsed.config, parsed.errors);
    setErrors(parsed.errors);
  };

  const isDefault = JSON.stringify(config.limits) === JSON.stringify(DEFAULT_LIMITS)
    && config.initialPages === undefined && config.maxPages === undefined;

  return (
    <div className="card" style={{ marginTop: 16 }}>
      <div className="toolbar" style={{ marginBottom: open ? 12 : 0 }}>
        <strong style={{ fontSize: 14 }}>Conversion settings</strong>
        <span className="badge">security limits · memory · config file</span>
        <span className="spacer" />
        <button type="button" className="btn btn-sm" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          {open ? "Hide settings" : "Show settings"}
        </button>
      </div>
      {open && (
        <div>
          <p className="small muted" style={{ marginTop: 0 }}>
            Archive limits are enforced at the security stage of every conversion (and re-checked for nested archives).
            Values can be loosened up to hard browser caps; going further is clamped and reported, never silently accepted.
            Settings apply to conversions started now and to files analyzed afterwards; they persist locally in this browser.
          </p>
          <div className="grid2">
            <div>
              <label className="flabel" htmlFor="cfg-total">Max total uncompressed (MB) — hard cap {formatBytes(HARD_CAPS.maxTotalUncompressed)}</label>
              <input id="cfg-total" className="txt" style={{ width: "100%" }} type="number" min={0}
                value={Math.round((config.limits.maxTotalUncompressed / MB) * 10) / 10}
                onChange={(e) => setLimit("maxTotalUncompressed", Number(e.target.value))} />
            </div>
            <div>
              <label className="flabel" htmlFor="cfg-entry">Max single entry (MB) — hard cap {formatBytes(HARD_CAPS.maxEntryUncompressed)}</label>
              <input id="cfg-entry" className="txt" style={{ width: "100%" }} type="number" min={0}
                value={Math.round((config.limits.maxEntryUncompressed / MB) * 10) / 10}
                onChange={(e) => setLimit("maxEntryUncompressed", Number(e.target.value))} />
            </div>
            <div>
              <label className="flabel" htmlFor="cfg-ratio">Max compression ratio (×) — hard cap {HARD_CAPS.maxCompressionRatio.toLocaleString()}×</label>
              <input id="cfg-ratio" className="txt" style={{ width: "100%" }} type="number" min={1}
                value={config.limits.maxCompressionRatio}
                onChange={(e) => setLimit("maxCompressionRatio", Number(e.target.value) * MB / MB)} />
              <div className="small faint">Ratio limits defeat ZIP bombs; lowering it is safer, raising past the cap is refused.</div>
            </div>
            <div>
              <label className="flabel" htmlFor="cfg-archive">Max archive (upload) size (MB) — hard cap {formatBytes(HARD_CAPS.maxArchiveBytes)}</label>
              <input id="cfg-archive" className="txt" style={{ width: "100%" }} type="number" min={0}
                value={Math.round((config.limits.maxArchiveBytes / MB) * 10) / 10}
                onChange={(e) => setLimit("maxArchiveBytes", Number(e.target.value))} />
            </div>
            <div>
              <label className="flabel" htmlFor="cfg-init">WASM memory: initial pages (1 page = 64 KiB)</label>
              <input id="cfg-init" className="txt" style={{ width: "100%" }} type="number" min={1} placeholder="auto (translator default)"
                value={config.initialPages ?? ""} onChange={(e) => setPages("initialPages", e.target.value)} />
            </div>
            <div>
              <label className="flabel" htmlFor="cfg-max">WASM memory: maximum pages</label>
              <input id="cfg-max" className="txt" style={{ width: "100%" }} type="number" min={1} placeholder="auto (translator default)"
                value={config.maxPages ?? ""} onChange={(e) => setPages("maxPages", e.target.value)} />
            </div>
            <div>
              <label className="flabel" htmlFor="cfg-gw">Socket gateway URL (optional)</label>
              <input id="cfg-gw" className="txt" style={{ width: "100%" }} type="url" placeholder="http://localhost:8787"
                value={config.socketGateway ?? ""}
                onChange={(e) => onChange({ ...config, socketGateway: e.target.value.trim() === "" ? undefined : e.target.value.trim() }, [])} />
              <div className="small faint">Base URL of gateway/socket-gateway.mjs, the long-poll bridge for raw java.net.Socket traffic (browsers have no blocking TCP API). HTTP (URL.openStream / URLConnection) never needs this — it runs over synchronous XHR. Free hosting: deploy <span className="mono">gateway/vercel/</span> (Vercel) or <span className="mono">gateway/supabase/</span> (Supabase Edge) — function-only, a few minutes — and paste its URL here.</div>
            </div>
            <div>
              <label className="flabel" htmlFor="cfg-gwtok">Socket gateway token (optional)</label>
              <input id="cfg-gwtok" className="txt" style={{ width: "100%" }} type="password" autoComplete="off" placeholder="only for token-protected gateways"
                value={config.socketGatewayToken ?? ""}
                onChange={(e) => onChange({ ...config, socketGatewayToken: e.target.value === "" ? undefined : e.target.value }, [])} />
              <div className="small faint">Shared secret sent to the gateway (and only the gateway) as <span className="mono">X-Jar2Wasm-Gateway-Token</span>. Set JAR2WASM_GATEWAY_TOKEN on the gateway deployment to the same value so the free hosted gateway is not an open relay.</div>
            </div>
            <div>
              <label className="flabel" htmlFor="cfg-best" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <input id="cfg-best" type="checkbox"
                  checked={config.bestEffort === true}
                  onChange={(e) => onChange({ ...config, bestEffort: e.target.checked }, [])} />
                Best-effort conversion
              </label>
              <div className="small faint">Convert even when a JAR references unsupported APIs (threads, reflection, GUI robots…): those call sites become labeled stubs that throw UnsupportedOperationException at runtime and are listed in coverage. Strict mode (off) refuses partial output.</div>
            </div>
          </div>

          <div className="toolbar" style={{ marginTop: 4, marginBottom: 10 }}>
            <span className="small muted">Presets:</span>
            {CONFIG_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className="btn btn-sm"
                title={preset.desc}
                onClick={() => { onChange(preset.config, []); setErrors([]); }}
              >
                {preset.label}
              </button>
            ))}
            <span className="small faint">Strict for untrusted archives; Lenient only for files you produced yourself.</span>
          </div>

          {errors.length > 0 && (
            <div className="banner banner-info" style={{ marginTop: 12, marginBottom: 0 }}>
              <strong>Adjustments applied:</strong>{" "}
              {errors.join(" ")}
            </div>
          )}

          <details style={{ marginTop: 12 }}>
            <summary className="small muted" style={{ cursor: "pointer" }}>Effective configuration JSON (what will be applied)</summary>
            <pre className="mono small" style={{ whiteSpace: "pre", background: "var(--panel)", border: "1px solid var(--border)", borderRadius: 4, padding: 12, overflow: "auto", marginTop: 8 }}>{serializeConfig(config)}</pre>
          </details>

          <div className="toolbar" style={{ marginTop: 14, marginBottom: 0 }}>
            <button type="button" className="btn btn-sm" onClick={exportConfig}>Export config JSON</button>
            <button type="button" className="btn btn-sm" onClick={() => fileRef.current?.click()}>Import config JSON</button>
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              style={{ display: "none" }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void importConfig(f);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              className="btn btn-sm"
              disabled={isDefault}
              onClick={() => { onChange(defaultConfig(), []); setErrors([]); }}
            >
              Reset to defaults
            </button>
            <span className="spacer" />
            <span className="small faint">
              Defaults: {formatBytes(DEFAULT_LIMITS.maxTotalUncompressed)} total · {formatBytes(DEFAULT_LIMITS.maxEntryUncompressed)}/entry ·{" "}
              {DEFAULT_LIMITS.maxCompressionRatio}× ratio · {formatBytes(DEFAULT_LIMITS.maxArchiveBytes)} upload.
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
