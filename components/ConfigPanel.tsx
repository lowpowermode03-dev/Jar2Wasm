"use client";

import { useRef, useState } from "react";
import {
  defaultConfig, serializeConfig, parseConfig, normalizeConfig, HARD_CAPS, CONFIG_PRESETS,
  type ConversionConfig,
} from "@/lib/config";
import { DEFAULT_LIMITS, formatBytes, type SecurityLimits } from "@/lib/zipinspect";
import { HOSTED_SOCKET_GATEWAY_URL, HOSTED_SOCKET_GATEWAY_TOKEN, LOCAL_SOCKET_GATEWAY_URL, socketGatewayMode, type SocketGatewayMode } from "@/lib/gateway";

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

  const gwMode = socketGatewayMode(config);
  const setGatewayMode = (mode: SocketGatewayMode) => {
    if (mode === "hosted") {
      onChange({ ...config, socketGatewayEnabled: true, socketGateway: HOSTED_SOCKET_GATEWAY_URL, socketGatewayToken: HOSTED_SOCKET_GATEWAY_TOKEN }, []);
    } else if (mode === "custom") {
      onChange({
        ...config, socketGatewayEnabled: true,
        socketGateway: config.socketGateway && config.socketGateway !== HOSTED_SOCKET_GATEWAY_URL ? config.socketGateway : LOCAL_SOCKET_GATEWAY_URL,
        socketGatewayToken: config.socketGatewayToken && config.socketGatewayToken !== HOSTED_SOCKET_GATEWAY_TOKEN ? config.socketGatewayToken : undefined,
      }, []);
    } else {
      onChange({ ...config, socketGatewayEnabled: false, socketGateway: undefined, socketGatewayToken: undefined }, []);
    }
  };

  const isDefault = JSON.stringify(config.limits) === JSON.stringify(DEFAULT_LIMITS)
    && config.initialPages === undefined && config.maxPages === undefined
    && gwMode === "hosted" && config.bestEffort !== true;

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
              <label className="flabel" htmlFor="cfg-gwmode">Socket gateway — raw TCP / WebSocket-equivalent traffic</label>
              <select id="cfg-gwmode" className="txt" value={gwMode}
                onChange={(e) => setGatewayMode(e.target.value as SocketGatewayMode)}>
                <option value="hosted">Hosted gateway — default for everyone (zero setup)</option>
                <option value="custom">My own gateway (local or self-hosted)</option>
                <option value="off">Off — raw sockets fail loudly (HTTP still works)</option>
              </select>
              <div className="small faint">
                Browsers have no blocking TCP, and async WebSocket callbacks cannot fire while the
                single-threaded WASM run() blocks — so every raw <span className="mono">java.net.Socket</span> connection
                goes through this long-poll gateway, which holds the real TCP connection.
                HTTP (<span className="mono">URL.openStream</span> / <span className="mono">URLConnection</span>) never needs it.
              </div>
            </div>
            {gwMode === "hosted" && (
              <div>
                <div className="banner banner-info" style={{ marginBottom: 0 }}>
                  <strong>Hosted gateway (already on):</strong>{" "}
                  <span className="mono small">{HOSTED_SOCKET_GATEWAY_URL}</span>
                  <div className="small" style={{ marginTop: 6 }}>
                    The free Supabase Edge gateway is preconfigured for everyone — previews and downloaded
                    projects carry it automatically, no token to paste. Caveats: it cannot reach
                    <span className="mono"> 127.0.0.1</span> targets on your machine (choose “My own gateway” + the local
                    gateway for those), and hosted sessions are best-effort (serverless memory).
                    Switch to your own gateway for privacy/reliability.
                  </div>
                </div>
              </div>
            )}
            {gwMode === "custom" && (
              <>
                <div>
                  <label className="flabel" htmlFor="cfg-gw">My gateway URL</label>
                  <input id="cfg-gw" className="txt" style={{ width: "100%" }} type="url" placeholder={LOCAL_SOCKET_GATEWAY_URL}
                    value={config.socketGateway ?? ""}
                    onChange={(e) => onChange({ ...config, socketGatewayEnabled: true, socketGateway: e.target.value.trim() === "" ? LOCAL_SOCKET_GATEWAY_URL : e.target.value.trim() }, [])} />
                  <div className="small faint">Local: <span className="mono">node gateway/socket-gateway.mjs</span> (the only way to reach loopback servers). Self-hosted free deployments ship in <span className="mono">gateway/vercel/</span> and <span className="mono">gateway/supabase/</span>.</div>
                </div>
                <div>
                  <label className="flabel" htmlFor="cfg-gwtok">My gateway token (only if your gateway requires one)</label>
                  <input id="cfg-gwtok" className="txt" style={{ width: "100%" }} type="password" autoComplete="off" placeholder="only for token-protected gateways"
                    value={config.socketGatewayToken ?? ""}
                    onChange={(e) => onChange({ ...config, socketGatewayEnabled: true, socketGatewayToken: e.target.value === "" ? undefined : e.target.value }, [])} />
                  <div className="small faint">Sent to your gateway (and only there) as <span className="mono">X-Jar2Wasm-Gateway-Token</span>; set the matching <span className="mono">JAR2WASM_GATEWAY_TOKEN</span> on your deployment.</div>
                </div>
              </>
            )}
            {gwMode === "off" && (
              <div>
                <div className="banner banner-info" style={{ marginBottom: 0 }}>
                  Gateway <strong>off</strong>: raw socket connects throw a catchable <span className="mono">SocketException</span> at runtime.
                  HTTP over synchronous XHR is unaffected. Choose “Hosted gateway” to turn the zero-setup default back on.
                </div>
              </div>
            )}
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
