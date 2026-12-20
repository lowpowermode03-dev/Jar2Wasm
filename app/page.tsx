"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  analyzeForUi, runConversion, STAGE_NAMES, ConversionError,
  type AnalyzeUiResult, type ConversionResult,
} from "@/lib/pipeline";
import { outputSummary, type Strategy, type OutputProject } from "@/lib/output";
import { formatBytes } from "@/lib/zipinspect";
import { addHistory, saveProject, newProjectId } from "@/lib/store";
import { ReportView } from "@/components/ReportView";
import { PreviewPanel } from "@/components/PreviewPanel";

const SAMPLES = ["hello.jar", "loop.jar", "shapes.jar", "concat.jar", "resources.jar", "classlib.jar", "trycatch.jar", "collections.jar", "native.jar", "wasm-app.zip", "project.zip", "invalid.jar"];

type StageState = "pending" | "active" | "done" | "failed";

interface QueueItem {
  id: string;
  name: string;
  size: number;
  bytes: Uint8Array;
  status: "analyzing" | "ready" | "failed";
  error?: string;
  analysis?: AnalyzeUiResult;
  strategyChoice: Strategy;
  entryChoice: string;
  initialPages: string;
  maxPages: string;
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
  const inputRef = useRef<HTMLInputElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const idCounter = useRef(0);

  const selected = useMemo(() => items.find((i) => i.id === selectedId) ?? items[items.length - 1] ?? null, [items, selectedId]);

  const patch = useCallback((id: string, fn: (it: QueueItem) => QueueItem) => {
    setItems((prev) => prev.map((it) => (it.id === id ? fn(it) : it)));
  }, []);

  const analyzeItem = useCallback(async (item: QueueItem) => {
    try {
      const analysis = await analyzeForUi(item.name, item.bytes);
      patch(item.id, (it) => ({
        ...it,
        status: "ready",
        analysis,
        strategyChoice: analysis.recommendation.strategy,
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
    const item: QueueItem = {
      id,
      name,
      size: bytes.length,
      bytes,
      status: "analyzing",
      strategyChoice: "B",
      entryChoice: "",
      initialPages: "",
      maxPages: "",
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
    try {
      const result = await runConversion({
        fileName: item.name,
        bytes: item.bytes,
        strategy: item.strategyChoice,
        entryClass: item.entryChoice.trim() ? item.entryChoice.trim() : undefined,
        initialPages: item.initialPages.trim() ? Number(item.initialPages) : undefined,
        maxPages: item.maxPages.trim() ? Number(item.maxPages) : undefined,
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
      patch(item.id, (it) => ({ ...it, converting: false, result }));
      const base = item.name.replace(/\.(jar|zip)$/i, "");
      saveProject({
        id: newProjectId(),
        name: `${base}-jar2wasm`,
        sourceName: item.name,
        createdAt: new Date().toISOString(),
        strategy: result.strategy,
        zip: result.zipBytes,
        fileCount: result.project.files.size,
      }).catch(() => undefined);
      addHistory({
        fileName: item.name,
        fileSize: item.size,
        strategy: result.strategy,
        status: "success",
        durationMs: Date.now() - startedAt,
        detail: `Strategy ${result.strategy} · ${result.project.files.size} output files · ${formatBytes(result.zipBytes.length)}`,
      });
    } catch (err) {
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
        <div className="sample-row" style={{ justifyContent: "center" }}>
          <span className="small muted">Try a sample:</span>
          {SAMPLES.map((s) => (
            <button key={s} type="button" className="chip" disabled={loadingSample === s} onClick={() => void loadSample(s)}>
              {loadingSample === s ? "loading…" : s}
            </button>
          ))}
        </div>
      </div>

      {items.length > 0 && (
        <div className="file-list">
          {items.map((it) => (
            <div key={it.id} className={`file-row${selected?.id === it.id ? " selected" : ""}`} role="button" tabIndex={0} onClick={() => setSelectedId(it.id)}>
              <div>
                <div className="fname mono">{it.name}</div>
                <div className="fmeta">{formatBytes(it.size)}</div>
              </div>
              <span className="spacer" />
              {it.status === "analyzing" && <span className="badge badge-warn">analyzing…</span>}
              {it.status === "ready" && it.analysis && (
                <span className={`badge ${it.analysis.report.mainClass ? "badge-ok" : ""}`}>analyzed</span>
              )}
              {it.status === "failed" && <span className="badge badge-err">invalid package</span>}
              {it.result && <span className="badge badge-strat">strategy {it.result.strategy} done</span>}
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
                        onClick={() => !c.disabled && patch(selected.id, (it) => ({ ...it, strategyChoice: c.id as Strategy }))}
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
                    <div className="grid2" style={{ gap: 10 }}>
                      <div>
                        <label className="flabel" htmlFor="init-pages">Initial memory (pages)</label>
                        <input id="init-pages" className="txt" style={{ width: "100%" }} type="number" min={1} value={selected.initialPages} placeholder="auto" onChange={(e) => patch(selected.id, (it) => ({ ...it, initialPages: e.target.value }))} />
                      </div>
                      <div>
                        <label className="flabel" htmlFor="max-pages">Max memory (pages)</label>
                        <input id="max-pages" className="txt" style={{ width: "100%" }} type="number" min={1} value={selected.maxPages} placeholder="1024" onChange={(e) => patch(selected.id, (it) => ({ ...it, maxPages: e.target.value }))} />
                      </div>
                    </div>
                  </div>
                )}

                <div style={{ marginTop: 18, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                  <button type="button" className="btn btn-primary" disabled={selected.converting} onClick={() => void convert(selected)}>
                    {selected.converting ? "Converting…" : `Convert with strategy ${selected.strategyChoice}`}
                  </button>
                  <span className="small faint">Real 12-stage pipeline — progress and logs below come from the actual work.</span>
                </div>
              </div>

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

              {selected.result && <ResultSection item={selected} />}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function ResultSection({ item }: { item: QueueItem }) {
  const result = item.result!;
  const base = item.name.replace(/\.(jar|zip)$/i, "");
  const zipName = `${base}-jar2wasm.zip`;
  const files = outputSummary(result.project);
  const totalSize = files.reduce((a, f) => a + f.size, 0);

  let preview: React.ReactNode = null;
  if (result.strategy === "B" && result.translated) {
    preview = (
      <PreviewPanel
        mode="worker"
        wasmBytes={result.translated.wasm}
        classNames={result.translated.classNames}
        title="Run the translated application"
      />
    );
  } else if (result.strategy === "C") {
    const html = buildCPreviewHtml(result.project);
    const wasmAsset = result.report.wasmAssets.find((w) => w.valid);
    const wasmBytes = wasmAsset ? result.report.files.get(wasmAsset.path) : undefined;
    preview = html ? (
      <PreviewPanel mode="html" htmlDoc={html} title="Run the packaged application" />
    ) : wasmBytes ? (
      <PreviewPanel mode="worker" wasmBytes={wasmBytes} title="Run the packaged application" />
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
        <strong>Conversion complete.</strong> Strategy {result.strategy} · {result.durationMs} ms · ZIP {formatBytes(result.zipBytes.length)} ·{" "}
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
        </div>
        <p className="small muted" style={{ marginTop: 0 }}>
          Saved to this browser&rsquo;s Projects page as well. Layout: index.html, runtime/, wasm/, src/, assets/, config/
          (runtime.json), diagnostics/compatibility-report.json, README.md, package.json — deterministic ZIP (fixed timestamps).
        </p>
        <div className="mono small" style={{ columns: 2, columnGap: 28 }}>
          {files.map((f) => (
            <div key={f.path} style={{ breakInside: "avoid", display: "flex", justifyContent: "space-between", gap: 12 }}>
              <span>{f.path}</span>
              <span className="faint">{formatBytes(f.size)}</span>
            </div>
          ))}
        </div>
        <div className="small faint" style={{ marginTop: 8 }}>{files.length} files · {formatBytes(totalSize)} uncompressed</div>
      </div>

      <div style={{ marginTop: 16 }}>{preview}</div>
    </div>
  );
}
