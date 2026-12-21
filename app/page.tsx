"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  analyzeForUi, runConversion, STAGE_NAMES, ConversionError,
  type AnalyzeUiResult, type ConversionResult, type CancellationToken,
} from "@/lib/pipeline";
import { outputSummary, type Strategy, type OutputProject } from "@/lib/output";
import { formatBytes } from "@/lib/zipinspect";
import { addHistory, saveProject, newProjectId } from "@/lib/store";
import { ReportView } from "@/components/ReportView";
import { PreviewPanel } from "@/components/PreviewPanel";
import { Inspector } from "@/components/Inspector";
import { ConfigPanel } from "@/components/ConfigPanel";
import { BackendPanel } from "@/components/BackendPanel";
import { VerificationPanel } from "@/components/VerificationPanel";
import { ComparePanel } from "@/components/ComparePanel";
import { SAMPLE_GROUPS } from "@/lib/samples";
import { selectBackend, backendForStrategy, backendById, type BackendId, type BackendSelection } from "@/lib/backends";
import { summarizeReportLike, compareSummaries } from "@/lib/compare";
import { verificationSummary } from "@/lib/verify";
import { defaultConfig, parseConfig, serializeConfig, type ConversionConfig } from "@/lib/config";
import { sha256Hex, shortHash } from "@/lib/fingerprint";

type StageState = "pending" | "active" | "done" | "failed";

interface QueueItem {
  id: string;
  name: string;
  size: number;
  sha256?: string;
  outputName: string;
  bytes: Uint8Array;
  status: "analyzing" | "ready" | "failed";
  error?: string;
  analysis?: AnalyzeUiResult;
  strategyChoice: Strategy;
  backendChoice: BackendId;
  backendSelection: BackendSelection | null;
  compareId: string | null;
  entryChoice: string;
  converting: boolean;
  stageStates: StageState[];
  stageFractions: number[];
  logs: string[];
  convError: { stage: number; message: string } | null;
  result: ConversionResult | null;
}

function freshStages(): StageState[] {
  return STAGE_NAMES.map(() => "pending");
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function b64(bytes: Uint8Array): string {
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

/** Inline a strategy-C project's assets into one HTML document for preview. */
function buildCPreviewHtml(project: OutputProject): string | null {
  const idx = project.files.get("index.html");
  if (!idx) return null;
  let html = typeof idx === "string" ? idx : new TextDecoder().decode(idx);
  for (const [path, data] of project.files) {
    if (path === "index.html") continue;
    const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
    if (path.endsWith(".js")) {
      const re = new RegExp(`<script[^>]*src=["']${escapeRe(path)}["'][^>]*>(\\s*)</script>`, "i");
      if (re.test(html)) {
        html = html.replace(re, () => `<script>\n${new TextDecoder().decode(bytes)}\n</script>`);
      }
    } else if (path.endsWith(".css")) {
      const re = new RegExp(`<link[^>]*href=["']${escapeRe(path)}["'][^>]*>`, "i");
      if (re.test(html)) {
        html = html.replace(re, () => `<style>${new TextDecoder().decode(bytes)}</style>`);
      }
    } else if (path.endsWith(".wasm")) {
      html = html.split(path).join(`data:application/wasm;base64,${b64(bytes)}`);
    }
  }
  return html;
}

function downloadBytes(name: string, bytes: Uint8Array) {
  const blob = new Blob([bytes as BlobPart], { type: "application/zip" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

const STRATEGY_CARDS: { id: Strategy | "A"; title: string; desc: string; disabled?: boolean }[] = [
  {
    id: "A",
    title: "A · JVM in WebAssembly",
    desc: "Run a full JVM compiled to WASM. Needs a separately built JVM artifact (not bundled here); apps that require native code or the full JDK surface belong here and are routed to D with an explanation.",
    disabled: true,
  },
  {
    id: "B",
    title: "B · Bytecode → WASM",
    desc: "Real translation: .class files are parsed and JVM bytecode is emitted as a WebAssembly module with a Jar2Wasm host runtime. Refused when coverage finds unsupported constructs — no partial fakes.",
  },
  {
    id: "C",
    title: "C · Existing-WASM packaging",
    desc: "For packages that already ship a .wasm module: validate its imports/exports and repackage it with its HTML/JS entry point intact.",
  },
  {
    id: "D",
    title: "D · Assisted porting",
    desc: "Compatibility report + structured migration plan: blockers, alternatives, and remediation steps. Produces no executable — honestly.",
  },
];

export default function ConverterPage() {
  const [items, setItems] = useState<QueueItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [loadingSample, setLoadingSample] = useState<string | null>(null);
  const [sampleFilter, setSampleFilter] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const idCounter = useRef(0);
  const cancelRef = useRef<Map<string, CancellationToken>>(new Map());
  const [config, setConfig] = useState<ConversionConfig>(() => defaultConfig());
  const configRef = useRef(config);
  configRef.current = config;

  // Persist conversion settings locally (never uploaded).
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem("jar2wasm.config.v1");
      if (raw) {
        const parsed = parseConfig(raw);
        setConfig(parsed.config);
      }
    } catch { /* storage unavailable — defaults are fine */ }
  }, []);

  const updateConfig = useCallback((cfg: ConversionConfig, _errors: string[]) => {
    setConfig(cfg);
    try { window.localStorage.setItem("jar2wasm.config.v1", serializeConfig(cfg)); } catch { /* ignore */ }
  }, []);

  const [batchRunning, setBatchRunning] = useState(false);
  const [batchResults, setBatchResults] = useState<{ name: string; ok: boolean; detail: string }[] | null>(null);

  const runBatch = useCallback(async () => {
    if (batchRunning) return;
    setBatchRunning(true);
    setBatchResults([]);
    const runnable = SAMPLE_GROUPS.flatMap((g) => g.samples).filter((sm) => sm.expect === "B");
    const results: { name: string; ok: boolean; detail: string }[] = [];
    for (const smp of runnable) {
      try {
        const res = await fetch(`/samples/${smp.name}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const bytes = new Uint8Array(await res.arrayBuffer());
        const r = await runConversion({
          fileName: smp.name, bytes, strategy: "B",
          limits: configRef.current.limits,
          onEvent: () => undefined,
        });
        results.push({ name: smp.name, ok: true, detail: `strategy ${r.strategy} · ${verificationSummary(r.verification)} · ${r.durationMs} ms` });
      } catch (err) {
        results.push({ name: smp.name, ok: false, detail: err instanceof Error ? err.message : String(err) });
      }
      setBatchResults([...results]);
    }
    setBatchRunning(false);
  }, [batchRunning]);

  const selected = useMemo(() => items.find((i) => i.id === selectedId) ?? items[items.length - 1] ?? null, [items, selectedId]);

  const patch = useCallback((id: string, fn: (it: QueueItem) => QueueItem) => {
    setItems((prev) => prev.map((it) => (it.id === id ? fn(it) : it)));
  }, []);

  const analyzeItem = useCallback(async (item: QueueItem) => {
    try {
      const analysis = await analyzeForUi(item.name, item.bytes, { limits: configRef.current.limits });
      const selection = selectBackend(analysis.report, analysis.recommendation);
      patch(item.id, (it) => ({
        ...it,
        status: "ready",
        result: null,
        logs: [],
        convError: null,
        stageStates: freshStages(),
        stageFractions: STAGE_NAMES.map(() => 0),
        analysis,
        strategyChoice: analysis.recommendation.strategy,
        backendChoice: selection.primary.backend.id,
        backendSelection: selection,
        entryChoice: analysis.report.mainClass ?? "",
      }));
    } catch (err) {
      patch(item.id, (it) => ({
        ...it,
        status: "failed",
        error: err instanceof Error ? err.message : String(err),
      }));
    }
  }, [patch]);

  const addBytes = useCallback(async (name: string, bytes: Uint8Array) => {
    const id = `file-${++idCounter.current}-${name}`;
    let hash: string | undefined;
    try { hash = await sha256Hex(bytes); } catch { hash = undefined; }
    const item: QueueItem = {
      id,
      name,
      size: bytes.length,
      sha256: hash,
      outputName: name.replace(/\.(jar|zip)$/i, ""),
      bytes,
      status: "analyzing",
      strategyChoice: "B",
      backendChoice: "native",
      backendSelection: null,
      compareId: null,
      entryChoice: "",
      converting: false,
      stageStates: freshStages(),
      stageFractions: STAGE_NAMES.map(() => 0),
      logs: [],
      convError: null,
      result: null,
    };
    setItems((prev) => [...prev, item]);
    setSelectedId(id);
    void analyzeItem(item);
  }, [analyzeItem]);

  const addFiles = useCallback(async (files: File[]) => {
    for (const f of files) {
      const buf = new Uint8Array(await f.arrayBuffer());
      await addBytes(f.name, buf);
    }
  }, [addBytes]);

  const loadSample = useCallback(async (name: string) => {
    setLoadingSample(name);
    try {
      const res = await fetch(`/samples/${name}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      await addBytes(name, bytes);
    } catch (err) {
      alert(`Could not load sample ${name}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoadingSample(null);
    }
  }, [addBytes]);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [selected?.logs]);

  // Window-wide drag & drop and paste-to-queue: files can be dropped
  // anywhere in the window, or pasted after copying in a file manager.
  useEffect(() => {
    const hasFiles = (dt: DataTransfer | null) => !!dt && [...dt.types].includes("Files");
    const onDragOver = (e: DragEvent) => {
      if (!hasFiles(e.dataTransfer)) return;
      e.preventDefault();
      setDragging(true);
    };
    const onDragLeave = (e: DragEvent) => {
      if (e.relatedTarget === null) setDragging(false);
    };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e.dataTransfer)) return;
      e.preventDefault();
      setDragging(false);
      const files = [...(e.dataTransfer?.files ?? [])].filter((f) => /\.(jar|zip)$/i.test(f.name));
      if (files.length) void addFiles(files);
    };
    const onPaste = (e: ClipboardEvent) => {
      const files = [...(e.clipboardData?.files ?? [])].filter((f) => /\.(jar|zip)$/i.test(f.name));
      if (files.length) {
        e.preventDefault();
        void addFiles(files);
      }
    };
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
      window.removeEventListener("paste", onPaste);
    };
  }, [addFiles]);

  const convert = useCallback(async (item: QueueItem) => {
    patch(item.id, (it) => ({
      ...it,
      converting: true,
      stageStates: freshStages(),
      stageFractions: STAGE_NAMES.map(() => 0),
      logs: [],
      convError: null,
      result: null,
    }));
    const startedAt = Date.now();
    const token: CancellationToken = { cancelled: false };
    cancelRef.current.set(item.id, token);
    try {
      const result = await runConversion({
        fileName: item.name,
        bytes: item.bytes,
        strategy: item.strategyChoice,
        backend: item.backendChoice,
        limits: configRef.current.limits,
        config: configRef.current,
        signal: token,
        entryClass: item.entryChoice.trim() ? item.entryChoice.trim() : undefined,
        initialPages: configRef.current.initialPages,
        maxPages: configRef.current.maxPages,
        onEvent: (e) => {
          patch(item.id, (it) => {
            const stageStates = [...it.stageStates];
            const stageFractions = [...it.stageFractions];
            let logs = it.logs;
            if (e.type === "stage-start") stageStates[e.stage] = "active";
            else if (e.type === "stage-done") { stageStates[e.stage] = "done"; stageFractions[e.stage] = 1; }
            else if (e.type === "progress") { stageFractions[e.stage] = e.fraction; logs = [...logs.slice(-499), e.message]; }
            else if (e.type === "log") logs = [...logs.slice(-499), e.message];
            return { ...it, stageStates, stageFractions, logs };
          });
        },
      });
      cancelRef.current.delete(item.id);
      patch(item.id, (it) => ({ ...it, converting: false, result }));
      const base = item.outputName.trim() || item.name.replace(/\.(jar|zip)$/i, "");
      saveProject({
        id: newProjectId(),
        name: `${base}-jar2wasm`,
        sourceName: item.name,
        createdAt: new Date().toISOString(),
        strategy: result.strategy,
        zip: result.zipBytes,
        fileCount: result.project.files.size,
        zipSize: result.zipBytes.length,
      }).catch(() => undefined);
      addHistory({
        fileName: item.name,
        fileSize: item.size,
        strategy: result.strategy,
        status: "success",
        durationMs: Date.now() - startedAt,
        backend: result.backend,
        verification: verificationSummary(result.verification),
        detail: `Strategy ${result.strategy} · ${result.project.files.size} output files · ${formatBytes(result.zipBytes.length)}`,
      });
    } catch (err) {
      cancelRef.current.delete(item.id);
      const stageIdx = err instanceof ConversionError ? err.stage : -1;
      const message = err instanceof Error ? err.message : String(err);
      patch(item.id, (it) => {
        const stageStates = [...it.stageStates];
        if (stageIdx >= 0 && stageIdx < stageStates.length) stageStates[stageIdx] = "failed";
        return { ...it, converting: false, convError: { stage: stageIdx, message }, stageStates, logs: [...it.logs, `[error] ${message}`] };
      });
      addHistory({
        fileName: item.name,
        fileSize: item.size,
        strategy: item.strategyChoice,
        status: "failed",
        durationMs: Date.now() - startedAt,
        backend: item.backendChoice,
        detail: message.slice(0, 160),
      });
    }
  }, [patch]);

  const removeItem = (id: string) => {
    setItems((prev) => prev.filter((i) => i.id !== id));
    setSelectedId((cur) => (cur === id ? null : cur));
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragging(false);
    const files = [...e.dataTransfer.files].filter((f) => /\.(jar|zip)$/i.test(f.name));
    if (files.length) void addFiles(files);
  };

  const logClass = (line: string) => {
    if (line.startsWith("[error]") || line.startsWith("[blocker]") || line.includes("rejected")) return "lt-err";
    if (line.startsWith("[warning]") || line.startsWith("[coverage-warning]")) return "lt-warn";
    if (line.startsWith("Strategy:")) return "lt-dim";
    return "";
  };

  const compareOthers = items.filter((i) => i.id !== selected?.id && i.status === "ready");
  const compareData = useMemo(() => {
    if (!selected || selected.status !== "ready" || !selected.analysis || !selected.compareId) return null;
    const other = items.find((i) => i.id === selected.compareId);
    if (!other || other.status !== "ready" || !other.analysis) return null;
    const a = summarizeReportLike(selected.analysis.report as unknown as Record<string, unknown>);
    const b = summarizeReportLike(other.analysis.report as unknown as Record<string, unknown>);
    return { a, b, diff: compareSummaries(a, b) };
  }, [selected, items]);

  return (
    <div>
      <h1>Convert a JAR or ZIP into a WebAssembly web app</h1>
      <p className="lede">
        Jar2Wasm parses your Java package in the browser, analyzes compatibility, then either translates its bytecode to
        WebAssembly, repackages an existing WASM application, or produces an honest migration plan when an app cannot
        be converted as-is. Nothing is uploaded to a server and no uploaded code runs outside a sandboxed worker.
      </p>

      <div
        className={`dropzone${dragging ? " drag" : ""}`}
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        <div className="dropzone-title">Drag &amp; drop .jar / .zip files here</div>
        <div className="dropzone-sub">or</div>
        <div style={{ marginTop: 10 }}>
          <button type="button" className="btn btn-primary" onClick={() => inputRef.current?.click()}>
            Upload JAR / ZIP
          </button>
          <input
            ref={inputRef}
            type="file"
            accept=".jar,.zip"
            multiple
            style={{ display: "none" }}
            onChange={(e) => {
              const files = e.target.files ? [...e.target.files] : [];
              if (files.length) void addFiles(files);
              e.target.value = "";
            }}
          />
        </div>
        <div className="dropzone-sub" style={{ marginTop: 12 }}>
          Max 128 MB · ZIP-Slip / archive-bomb / malformed-archive checks run before anything is extracted ·
          analysis + conversion happen locally in this tab
        </div>
        <div style={{ marginTop: 16 }}>
          <div className="small muted" style={{ textAlign: "center", marginBottom: 4 }}>Sample laboratory — every fixture is generated locally and analyzed in this tab:</div>
          <div style={{ textAlign: "center", marginBottom: 4 }}>
            <input
              className="txt mono"
              type="search"
              placeholder="Filter samples…"
              value={sampleFilter}
              onChange={(e) => setSampleFilter(e.target.value)}
              aria-label="Filter samples"
              style={{ width: 240 }}
            />
          </div>
          {SAMPLE_GROUPS.map((g) => {
            const visible = sampleFilter.trim()
              ? g.samples.filter((sm) => `${sm.name} ${sm.title} ${sm.desc}`.toLowerCase().includes(sampleFilter.trim().toLowerCase()))
              : g.samples;
            if (visible.length === 0) return null;
            return (
            <div key={g.id} className="sample-row" style={{ justifyContent: "center" }}>
              <span className="small faint" style={{ width: "100%", textAlign: "center" }}>{g.label}</span>
              {visible.map((smp) => (
                <button key={smp.name} type="button" className="chip" title={`${smp.title} — ${smp.desc} (expected strategy: ${smp.expect})`} disabled={loadingSample === smp.name} onClick={() => void loadSample(smp.name)}>
                  {loadingSample === smp.name ? "loading…" : smp.name}
                </button>
              ))}
            </div>
            );
          })}
        </div>
      </div>

      <ConfigPanel config={config} onChange={updateConfig} />

      <div className="card" style={{ marginTop: 16 }}>
        <div className="toolbar" style={{ marginBottom: 6 }}>
          <strong style={{ fontSize: 14 }}>Sample laboratory — batch verification</strong>
          <span className="spacer" />
          <button type="button" className="btn btn-sm btn-primary" disabled={batchRunning} onClick={() => void runBatch()}>
            {batchRunning ? "Verifying samples…" : "Analyze + convert all runnable samples"}
          </button>
        </div>
        <p className="small muted" style={{ marginTop: 0 }}>
          Runs the full 12-stage pipeline (strategy B) over every runnable fixture in this tab and reports the
          verification-center outcome per sample. Nothing is queued or uploaded; results appear as each sample finishes.
        </p>
        {batchResults && batchResults.length > 0 && (
          <table className="tbl">
            <thead><tr><th>Sample</th><th>Result</th><th>Detail</th></tr></thead>
            <tbody>
              {batchResults.map((r) => (
                <tr key={r.name}>
                  <td className="mono small" style={{ fontWeight: 600 }}>{r.name}</td>
                  <td>{r.ok ? <span className="badge badge-ok">verified</span> : <span className="badge badge-err">failed</span>}</td>
                  <td className="small muted">{r.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {items.length > 0 && (
        <div className="file-list">
          {items.map((it) => (
            <div
              key={it.id}
              className={`file-row${selected?.id === it.id ? " selected" : ""}`}
              role="button"
              tabIndex={0}
              onClick={() => setSelectedId(it.id)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setSelectedId(it.id); }
              }}
            >
              <div>
                <div className="fname mono">{it.name}</div>
                <div className="fmeta">{formatBytes(it.size)}{it.sha256 ? ` · sha256 ${shortHash(it.sha256)}` : ""}</div>
              </div>
              <span className="spacer" />
              {it.status === "analyzing" && <span className="badge badge-warn">analyzing…</span>}
              {it.status === "ready" && it.analysis && (
                <span className={`badge ${it.analysis.report.mainClass ? "badge-ok" : ""}`}>analyzed</span>
              )}
              {it.status === "failed" && <span className="badge badge-err">invalid package</span>}
              {it.result && <span className="badge badge-strat">strategy {it.result.strategy} done</span>}
              {it.status === "ready" && !it.converting && (
                <button type="button" className="btn btn-sm" onClick={(e) => { e.stopPropagation(); void analyzeItem(it); }}>
                  Re-analyze
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm btn-danger"
                onClick={(e) => { e.stopPropagation(); removeItem(it.id); }}
                aria-label={`Remove ${it.name}`}
              >
                Remove
              </button>
            </div>
          ))}
        </div>
      )}

      {selected && (
        <div style={{ marginTop: 20 }}>
          {selected.status === "analyzing" && (
            <div className="card muted">Analyzing <span className="mono">{selected.name}</span> — parsing archive, manifest, and class files…</div>
          )}

          {selected.status === "failed" && (
            <div className="banner banner-err">
              <strong>Could not analyze {selected.name}.</strong> {selected.error}
              <div className="small" style={{ marginTop: 4 }}>No conversion was attempted. This is the expected outcome for corrupted or non-archive files.</div>
            </div>
          )}

          {selected.status === "ready" && selected.analysis && (
            <>
              <div className="card">
                <h2 style={{ marginTop: 0 }}>Analysis — {selected.name}</h2>
                <ReportView
                  report={selected.analysis.report}
                  complexity={selected.analysis.complexity}
                  securityFindings={selected.analysis.securityFindings}
                />
              </div>

              <div className="card">
                <h2 style={{ marginTop: 0 }}>Inspector — {selected.name}</h2>
                <Inspector report={selected.analysis.report} />
              </div>

              <div className="card">
                <h2 style={{ marginTop: 0 }}>Conversion strategy</h2>
                <p className="small muted" style={{ marginTop: 0 }}>
                  Recommendation: <strong>strategy {selected.analysis.recommendation.strategy}</strong> —{" "}
                  {selected.analysis.recommendation.reasons[0] ?? ""}
                  {selected.analysis.recommendation.jvmInWasmRequired && (
                    <> This app likely needs a JVM inside WebAssembly (strategy A) to run unmodified; that artifact is not bundled, so D documents the path honestly.</>
                  )}
                </p>
                <div className="radio-grid">
                  {STRATEGY_CARDS.map((c) => {
                    const isSel = selected.strategyChoice === c.id;
                    const isRec = selected.analysis!.recommendation.strategy === c.id;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        className={`radio-card${isSel ? " sel" : ""}${c.disabled ? " disabled" : ""}`}
                        disabled={c.disabled || selected.converting}
                        aria-pressed={isSel}
                        onClick={() => !c.disabled && patch(selected.id, (it) => ({ ...it, strategyChoice: c.id as Strategy, backendChoice: backendForStrategy(c.id as Strategy).id }))}
                      >
                        <span className="rt">
                          {c.title}
                          {isRec && <span className="badge badge-ok">recommended</span>}
                        </span>
                        <span className="rd" style={{ display: "block" }}>{c.desc}</span>
                      </button>
                    );
                  })}
                </div>

                {selected.backendSelection && (
                  <BackendPanel
                    selection={selected.backendSelection}
                    value={selected.backendChoice}
                    disabled={selected.converting}
                    onChange={(id) => patch(selected.id, (it) => {
                      const b = backendById(id);
                      return { ...it, backendChoice: id, strategyChoice: b.strategy ?? it.strategyChoice };
                    })}
                  />
                )}

                {selected.strategyChoice === "B" && (
                  <div className="grid2" style={{ marginTop: 16 }}>
                    <div>
                      <label className="flabel" htmlFor="entry-class">Entry point class</label>
                      <input
                        id="entry-class"
                        className="txt mono"
                        style={{ width: "100%" }}
                        value={selected.entryChoice}
                        list={`classes-${selected.id}`}
                        placeholder="e.g. com.example.Main"
                        onChange={(e) => patch(selected.id, (it) => ({ ...it, entryChoice: e.target.value }))}
                      />
                      <datalist id={`classes-${selected.id}`}>
                        {[...selected.analysis.report.classes.keys()].map((c) => (
                          <option key={c} value={c} />
                        ))}
                      </datalist>
                      <div className="small faint" style={{ marginTop: 4 }}>Defaults to the detected Main-Class / static main(). The entry method must be main([Ljava/lang/String;)V.</div>
                    </div>
                    <div className="small faint" style={{ marginTop: 4 }}>
                      WASM memory sizing (initial/max pages) lives in <strong>Conversion settings</strong> above and applies to every conversion.
                    </div>
                  </div>
                )}

                <div style={{ marginTop: 16, maxWidth: 420 }}>
                  <label className="flabel" htmlFor="output-name">Download project name</label>
                  <input
                    id="output-name"
                    className="txt mono"
                    style={{ width: "100%" }}
                    value={selected.outputName}
                    onChange={(e) => patch(selected.id, (it) => ({ ...it, outputName: e.target.value }))}
                    placeholder="output-name"
                  />
                </div>

                <div style={{ marginTop: 18, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                  <button type="button" className="btn btn-primary" disabled={selected.converting} onClick={() => void convert(selected)}>
                    {selected.converting ? "Converting…" : `Convert with strategy ${selected.strategyChoice}`}
                  </button>
                  {selected.converting && (
                    <button
                      type="button"
                      className="btn btn-danger"
                      onClick={() => { const t = cancelRef.current.get(selected.id); if (t) t.cancelled = true; }}
                    >
                      Cancel conversion
                    </button>
                  )}
                  <span className="small faint">Real 12-stage pipeline — progress and logs below come from the actual work.</span>
                </div>
              </div>

              {compareOthers.length > 0 && (
                <div className="card">
                  <div className="toolbar" style={{ marginBottom: 6 }}>
                    <h2 style={{ margin: 0, fontSize: 16 }}>Compare archives</h2>
                    <span className="spacer" />
                    <label className="small muted" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      B:
                      <select
                        className="txt"
                        value={selected.compareId ?? ""}
                        onChange={(e) => patch(selected.id, (it) => ({ ...it, compareId: e.target.value || null }))}
                      >
                        <option value="">Select analyzed file…</option>
                        {compareOthers.map((o) => (
                          <option key={o.id} value={o.id}>{o.name}</option>
                        ))}
                      </select>
                    </label>
                  </div>
                  {compareData ? (
                    <ComparePanel a={compareData.a} b={compareData.b} diff={compareData.diff} />
                  ) : (
                    <p className="small muted" style={{ margin: 0 }}>
                      A is <span className="mono">{selected.name}</span>. Pick B to diff classes, resources, sources,
                      dependencies (including version and scope changes), native libraries and metadata.
                    </p>
                  )}
                </div>
              )}

              {(selected.converting || selected.logs.length > 0) && (
                <div className="card">
                  <h2 style={{ marginTop: 0 }}>Conversion pipeline</h2>
                  {selected.convError && (
                    <div className="banner banner-err">
                      <strong>Conversion stopped at stage {selected.convError.stage + 1} ({STAGE_NAMES[selected.convError.stage] ?? "unknown"}).</strong>{" "}
                      {selected.convError.message}
                    </div>
                  )}
                  <div className="grid2">
                    <div className="stages">
                      {STAGE_NAMES.map((name, i) => {
                        const st = selected.stageStates[i];
                        return (
                          <div key={name} className={`stage ${st}`}>
                            <span className="smarker">
                              {st === "active" ? <span className="spin" /> : st === "done" ? "✓" : st === "failed" ? "!" : i + 1}
                            </span>
                            <span>{name}</span>
                            {st === "active" && selected.stageFractions[i] > 0 && (
                              <span className="stage-progress"><div style={{ width: `${Math.round(selected.stageFractions[i] * 100)}%` }} /></span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                    <div className="logbox" ref={logRef}>
                      {selected.logs.map((l, i) => (
                        <div key={i} className={logClass(l)}>{l}</div>
                      ))}
                      {selected.logs.length === 0 && <span className="lt-dim">waiting for first stage…</span>}
                    </div>
                  </div>
                </div>
              )}

              {selected.result && <ResultSection item={selected} config={config} />}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function ResultSection({ item, config }: { item: QueueItem; config: ConversionConfig }) {
  const result = item.result!;
  const base = item.outputName.trim() || item.name.replace(/\.(jar|zip)$/i, "");
  const [copied, setCopied] = useState(false);
  const [autoRun, setAutoRun] = useState(false);
  const [rerunning, setRerunning] = useState(false);
  const [rerunMsg, setRerunMsg] = useState<string | null>(null);
  const zipName = `${base}-jar2wasm.zip`;
  const files = outputSummary(result.project);
  const totalSize = files.reduce((a, f) => a + f.size, 0);
  const diagFile = result.project.files.get("diagnostics/compatibility-report.json");
  const diagText = diagFile
    ? (typeof diagFile === "string" ? diagFile : new TextDecoder().decode(diagFile))
    : null;
  const summaryText = [
    `${item.name} -> strategy ${result.strategy} (backend ${result.backend})`,
    `verification: ${verificationSummary(result.verification)}`,
    `duration: ${result.durationMs} ms · zip: ${formatBytes(result.zipBytes.length)}${result.translated ? ` · wasm: ${formatBytes(result.translated.wasm.length)}, ${result.translated.functionCount} functions` : ""}`,
    `files: ${files.length} (${formatBytes(totalSize)} uncompressed)`,
  ].join("\n");

  const downloadOne = (path: string) => {
    const data = result.project.files.get(path);
    if (data === undefined) return;
    const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
    downloadBytes(path.split("/").pop() ?? path, bytes);
  };

  const rerunCompare = async () => {
    setRerunning(true);
    setRerunMsg(null);
    try {
      const again = await runConversion({
        fileName: item.name,
        bytes: item.bytes,
        strategy: result.strategy,
        backend: result.backend,
        limits: config.limits,
        entryClass: item.entryChoice.trim() ? item.entryChoice.trim() : undefined,
        initialPages: config.initialPages,
        maxPages: config.maxPages,
        onEvent: () => undefined,
      });
      const enc = new TextEncoder();
      const bytesOf = (proj: OutputProject, path: string): Uint8Array | null => {
        const v = proj.files.get(path);
        return v === undefined ? null : (typeof v === "string" ? enc.encode(v) : v);
      };
      const paths = new Set<string>([...result.project.files.keys(), ...again.project.files.keys()]);
      const diffs: string[] = [];
      for (const path of paths) {
        const x = bytesOf(result.project, path);
        const y = bytesOf(again.project, path);
        if (!x || !y) { diffs.push(`${path} (missing in one run)`); continue; }
        if (x.length !== y.length || x.some((v, i) => v !== y[i])) diffs.push(path);
      }
      setRerunMsg(diffs.length === 0
        ? "Reproducible: byte-identical artifact on re-run."
        : `Not byte-identical — differing file(s): ${diffs.join(", ")}. Generated timestamps inside diagnostics/README are the usual cause; content files should match.`);
    } catch (err) {
      setRerunMsg(`Re-run failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setRerunning(false);
    }
  };

  let preview: React.ReactNode = null;
  if (result.strategy === "B" && result.translated) {
    preview = (
      <PreviewPanel
        mode="worker"
        wasmBytes={result.translated.wasm}
        classNames={result.translated.classNames}
        serialMeta={result.translated.serialMeta}
        title="Run the translated application"
        autoRun={autoRun}
      />
    );
  } else if (result.strategy === "C") {
    const html = buildCPreviewHtml(result.project);
    const wasmAsset = result.report.wasmAssets.find((w) => w.valid);
    const wasmBytes = wasmAsset ? result.report.files.get(wasmAsset.path) : undefined;
    preview = html ? (
      <PreviewPanel mode="html" htmlDoc={html} title="Run the packaged application" />
    ) : wasmBytes ? (
      <PreviewPanel mode="worker" wasmBytes={wasmBytes} title="Run the packaged application" socketGateway={config.socketGateway} socketGatewayToken={config.socketGatewayToken} />
    ) : (
      <div className="banner banner-info">This package has no HTML entry point or runnable WASM export to preview. Download the project to inspect it.</div>
    );
  } else if (result.strategy === "D") {
    const plan = result.project.files.get("MIGRATION_PLAN.md");
    const planText = plan ? (typeof plan === "string" ? plan : new TextDecoder().decode(plan)) : "";
    preview = (
      <div className="card">
        <h2 style={{ marginTop: 0 }}>Migration plan (strategy D — nothing to run)</h2>
        <p className="muted small">
          Strategy D deliberately produces no executable: pretending this app runs would be fake. The plan below is included
          in the download as <span className="mono">MIGRATION_PLAN.md</span> together with the full compatibility report.
        </p>
        <pre className="mono" style={{ whiteSpace: "pre-wrap", fontSize: 12.5, background: "var(--panel)", border: "1px solid var(--border)", borderRadius: 8, padding: 14, maxHeight: 380, overflow: "auto" }}>
          {planText}
        </pre>
      </div>
    );
  }

  return (
    <div style={{ marginTop: 16 }}>
      <div className="banner banner-ok">
        <strong>Conversion complete.</strong> Strategy {result.strategy} · backend {result.backend} · {result.durationMs} ms · ZIP {formatBytes(result.zipBytes.length)} ·{" "}
        {result.translated ? `${formatBytes(result.translated.wasm.length)} WASM, ${result.translated.functionCount} functions` : `${files.length} project files`}
        {result.translated && result.translated.warnings.length > 0 && ` · ${result.translated.warnings.length} translation warning(s) in the report`}
      </div>

      <div className="card">
        <div className="toolbar" style={{ marginBottom: 6 }}>
          <strong style={{ fontSize: 14 }}>Downloadable project</strong>
          <span className="spacer" />
          <button type="button" className="btn btn-primary" onClick={() => downloadBytes(zipName, result.zipBytes)}>
            Download {zipName}
          </button>
          {result.strategy === "B" && result.translated && (
            <button type="button" className="btn" onClick={() => downloadBytes(`${base}.wasm`, result.translated!.wasm)}>
              Download .wasm ({formatBytes(result.translated.wasm.length)})
            </button>
          )}
          <button
            type="button"
            className="btn"
            onClick={() => {
              try {
                void navigator.clipboard?.writeText(summaryText).then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1600);
                }).catch(() => undefined);
              } catch { /* clipboard unavailable */ }
            }}
          >
            {copied ? "Copied ✓" : "Copy summary"}
          </button>
        </div>
        <p className="small muted" style={{ marginTop: 0 }}>
          Saved to this browser&rsquo;s Projects page as well. Layout: index.html, runtime/, wasm/, src/, assets/, config/
          (runtime.json), diagnostics/compatibility-report.json, README.md, package.json — deterministic ZIP (fixed timestamps).
        </p>
        <div className="mono small" style={{ columns: 2, columnGap: 28 }}>
          {files.map((f) => (
            <div key={f.path} style={{ breakInside: "avoid", display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center", marginBottom: 2 }}>
              <span>{f.path}</span>
              <span style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>
                <span className="faint">{formatBytes(f.size)}</span>
                <button type="button" className="btn btn-sm" title={`Download ${f.path}`} onClick={() => downloadOne(f.path)}>↓</button>
              </span>
            </div>
          ))}
        </div>
        <div className="small faint" style={{ marginTop: 8 }}>{files.length} files · {formatBytes(totalSize)} uncompressed — use ↓ to grab a single file without unzipping.</div>

        {diagText && (
          <details style={{ marginTop: 12 }}>
            <summary className="small muted" style={{ cursor: "pointer" }}>Preview diagnostics/compatibility-report.json</summary>
            <pre className="mono small" style={{ whiteSpace: "pre-wrap", background: "var(--panel)", border: "1px solid var(--border)", borderRadius: 4, padding: 12, maxHeight: 320, overflow: "auto", marginTop: 8 }}>
              {diagText.length > 12000 ? `${diagText.slice(0, 12000)}\n… (truncated here; use ↓ above for the full report)` : diagText}
            </pre>
          </details>
        )}

        <div className="toolbar" style={{ marginTop: 12, marginBottom: 0 }}>
          <button type="button" className="btn btn-sm" disabled={rerunning} onClick={() => void rerunCompare()}>
            {rerunning ? "Re-running conversion…" : "Re-run & compare (reproducibility)"}
          </button>
          {rerunMsg && <span className="small muted">{rerunMsg}</span>}
        </div>
      </div>

      <VerificationPanel
        checks={result.verification}
        stageDurationsMs={result.stageDurationsMs}
        toolVersions={result.toolVersions}
        backend={result.backend}
        strategy={result.strategy}
      />

      <div style={{ marginTop: 16 }}>
        {result.strategy === "B" && (
          <label className="small muted" style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 8 }}>
            <input type="checkbox" checked={autoRun} onChange={(e) => setAutoRun(e.target.checked)} />
            Auto-run preview (starts the worker immediately)
          </label>
        )}
        {preview}
      </div>
    </div>
  );
}
