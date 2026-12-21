"use client";

import { useEffect, useRef, useState } from "react";
import { PREVIEW_WORKER_GLUE, RUNTIME_JS_SOURCE } from "@/lib/runtimeTemplate";
import { isHostedSocketGateway } from "@/lib/gateway";

export type PreviewMode = "worker" | "html";

interface ConsoleLine {
  text: string;
  isErr: boolean;
}

interface WorkerPreviewProps {
  mode: "worker";
  wasmBytes: Uint8Array;
  classNames?: string[];
  serialMeta?: Record<string, unknown>;
  title?: string;
  /** Start the module as soon as the worker glue is ready. */
  autoRun?: boolean;
  /** Base URL of the TCP socket gateway (see Config → Networking). HTTP
   *  does not need it; raw java.net.Socket connections go through it. */
  socketGateway?: string;
  /** Shared secret for token-protected socket gateways. */
  socketGatewayToken?: string;
}

interface HtmlPreviewProps {
  mode: "html";
  htmlDoc: string;
  title?: string;
}

type Props = WorkerPreviewProps | HtmlPreviewProps;

export function PreviewPanel(props: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);

  const goFullscreen = () => {
    const el = wrapRef.current;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void el.requestFullscreen().catch(() => undefined);
  };

  return (
    <div ref={wrapRef} className="card" style={{ padding: 0, overflow: "hidden" }}>
      <div style={{ padding: "12px 16px", borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", gap: 8 }}>
        <strong style={{ fontSize: 14 }}>{props.title ?? "Browser preview"}</strong>
        <span style={{ flex: 1 }} />
        {props.mode === "worker" ? (
          <span className="badge badge-ok">Web Worker sandbox</span>
        ) : (
          <span className="badge">Sandboxed iframe</span>
        )}
        <button type="button" className="btn btn-sm" onClick={goFullscreen}>Fullscreen</button>
      </div>
      {props.mode === "worker" ? <WorkerBody wasmBytes={props.wasmBytes} classNames={props.classNames} serialMeta={props.serialMeta} autoRun={props.autoRun} socketGateway={props.socketGateway} socketGatewayToken={props.socketGatewayToken} /> : <HtmlBody htmlDoc={props.htmlDoc} />}
    </div>
  );
}

function WorkerBody({ wasmBytes, classNames, serialMeta, autoRun, socketGateway, socketGatewayToken }: { wasmBytes: Uint8Array; classNames?: string[]; serialMeta?: Record<string, unknown>; autoRun?: boolean; socketGateway?: string; socketGatewayToken?: string }) {
  const workerRef = useRef<Worker | null>(null);
  const consoleRef = useRef<HTMLDivElement>(null);
  const [lines, setLines] = useState<ConsoleLine[]>([]);
  const [status, setStatus] = useState<"idle" | "running" | "done" | "error">("idle");
  const [durationMs, setDurationMs] = useState<number | null>(null);
  const [workerUrl, setWorkerUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const autoRanRef = useRef(false);
  const wasmRef = useRef(wasmBytes);
  wasmRef.current = wasmBytes;
  const classNamesRef = useRef(classNames);
  classNamesRef.current = classNames;
  const serialMetaRef = useRef(serialMeta);
  serialMetaRef.current = serialMeta;

  useEffect(() => {
    const blob = new Blob([RUNTIME_JS_SOURCE + "\n" + PREVIEW_WORKER_GLUE], { type: "text/javascript" });
    const url = URL.createObjectURL(blob);
    setWorkerUrl(url);
    return () => {
      workerRef.current?.terminate();
      workerRef.current = null;
      URL.revokeObjectURL(url);
    };
  }, []);

  useEffect(() => {
    consoleRef.current?.scrollTo({ top: consoleRef.current.scrollHeight });
  }, [lines]);

  useEffect(() => {
    if (autoRun && workerUrl && !autoRanRef.current && status === "idle") {
      autoRanRef.current = true;
      run();
    }
    // run() is re-created per render; workerUrl/status gate the one-shot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRun, workerUrl, status]);

  const stop = () => {
    workerRef.current?.terminate();
    workerRef.current = null;
    setStatus("idle");
    setLines((prev) => [...prev, { text: "[preview stopped]", isErr: false }]);
  };

  const run = () => {
    if (!workerUrl) return;
    workerRef.current?.terminate();
    const worker = new Worker(workerUrl);
    workerRef.current = worker;
    setLines([]);
    setDurationMs(null);
    setStatus("running");
    worker.onmessage = (e: MessageEvent) => {
      const data = e.data as { type: string; text?: string; isErr?: boolean; message?: string; durationMs?: number };
      if (data.type === "output") {
        setLines((prev) => [...prev.slice(-1999), { text: data.text ?? "", isErr: !!data.isErr }]);
      } else if (data.type === "done") {
        setStatus("done");
        setDurationMs(typeof data.durationMs === "number" ? data.durationMs : null);
        worker.terminate();
        workerRef.current = null;
      } else if (data.type === "error") {
        setStatus("error");
        setLines((prev) => [...prev.slice(-1999), { text: `[error] ${data.message ?? "unknown error"}`, isErr: true }]);
        worker.terminate();
        workerRef.current = null;
      }
    };
    worker.onerror = (e) => {
      setStatus("error");
      setLines((prev) => [...prev, { text: `[worker error] ${e.message}`, isErr: true }]);
    };
    worker.postMessage({ type: "run", wasm: wasmRef.current, classNames: classNamesRef.current ?? [], serialMeta: serialMetaRef.current ?? {}, socketGateway: socketGateway ?? "", socketGatewayToken: socketGatewayToken ?? "" });
  };

  return (
    <div style={{ padding: 16 }}>
      <div className="toolbar" style={{ marginBottom: 12 }}>
        {status === "running" ? (
          <button type="button" className="btn btn-danger" onClick={stop}>Stop</button>
        ) : (
          <button type="button" className="btn btn-primary" onClick={run} disabled={!workerUrl}>
            {status === "idle" ? "Run" : "Restart"}
          </button>
        )}
        <span className="spacer" />
        <button
          type="button"
          className="btn btn-sm"
          disabled={lines.length === 0}
          onClick={() => {
            const text = lines.map((l) => l.text).join("");
            try {
              void navigator.clipboard?.writeText(text).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1600);
              }).catch(() => undefined);
            } catch { /* clipboard unavailable */ }
          }}
        >
          {copied ? "Copied ✓" : "Copy console"}
        </button>
        <button
          type="button"
          className="btn btn-sm"
          disabled={lines.length === 0}
          onClick={() => setLines([])}
        >
          Clear console
        </button>
        {status === "running" && <span className="badge badge-warn">running in worker…</span>}
        {status === "done" && <span className="badge badge-ok">finished{durationMs !== null ? ` in ${durationMs} ms` : ""}</span>}
        {status === "error" && <span className="badge badge-err">trapped / failed</span>}
        <span className="small faint">Output streams from the real WASM module; stop terminates the worker.</span>
        <span className="small faint">{socketGateway ? (isHostedSocketGateway(socketGateway) ? "socket gateway: hosted default (on for everyone)" : `socket gateway: ${socketGateway}`) : "socket gateway: off (HTTP still works; raw TCP will fail loudly)"}</span>
      </div>
      <div className="console-box" ref={consoleRef}>
        {lines.length === 0 ? (
          <span className="console-empty">$ (no output yet — press Run)</span>
        ) : (
          lines.map((l, i) => (
            <span key={i} className={l.isErr ? "cerr" : undefined}>{l.text}</span>
          ))
        )}
      </div>
    </div>
  );
}

function HtmlBody({ htmlDoc }: { htmlDoc: string }) {
  const [widthPct, setWidthPct] = useState(100);
  const [height, setHeight] = useState(480);
  const [nonce, setNonce] = useState(0);
  return (
    <div>
      <div className="toolbar" style={{ padding: "12px 16px 0", marginBottom: 8 }}>
        <button type="button" className="btn btn-sm" onClick={() => setNonce((n) => n + 1)}>Reload</button>
        <label className="small muted" style={{ display: "flex", alignItems: "center", gap: 6 }}>
          Width
          <input type="range" min={40} max={100} value={widthPct} onChange={(e) => setWidthPct(Number(e.target.value))} />
          <span className="mono">{widthPct}%</span>
        </label>
        <label className="small muted" style={{ display: "flex", alignItems: "center", gap: 6 }}>
          Height
          <input type="range" min={240} max={900} step={20} value={height} onChange={(e) => setHeight(Number(e.target.value))} />
          <span className="mono">{height}px</span>
        </label>
        <span className="spacer" />
        <span className="small faint">Existing HTML app, assets inlined as data URLs</span>
      </div>
      <div style={{ display: "flex", justifyContent: "center", padding: "0 16px 16px" }}>
        <div className="preview-frame-wrap" style={{ width: `${widthPct}%`, maxWidth: "100%" }}>
          <iframe
            key={nonce}
            title="Converted application preview"
            sandbox="allow-scripts allow-modals"
            srcDoc={htmlDoc}
            style={{ height }}
          />
        </div>
      </div>
    </div>
  );
}
