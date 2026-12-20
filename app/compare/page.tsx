"use client";

import { useMemo, useState } from "react";
import { analyzeForUi } from "@/lib/pipeline";
import { summarizeReportLike, compareSummaries, type ReportSummary } from "@/lib/compare";
import { SAMPLES } from "@/lib/samples";
import { ComparePanel } from "@/components/ComparePanel";

interface Side {
  name: string;
  summary: ReportSummary | null;
  error: string | null;
  busy: boolean;
}

const emptySide: Side = { name: "", summary: null, error: null, busy: false };

export default function ComparePage() {
  const [a, setA] = useState<Side>(emptySide);
  const [b, setB] = useState<Side>(emptySide);

  const diff = useMemo(() => {
    if (!a.summary || !b.summary) return null;
    return compareSummaries(a.summary, b.summary);
  }, [a.summary, b.summary]);

  const analyze = async (which: "a" | "b", name: string, bytes: Uint8Array) => {
    const set = which === "a" ? setA : setB;
    set({ name, summary: null, error: null, busy: true });
    try {
      const analysis = await analyzeForUi(name, bytes);
      set({
        name, busy: false, error: null,
        summary: summarizeReportLike(analysis.report as unknown as Record<string, unknown>),
      });
    } catch (err) {
      set({ name, summary: null, busy: false, error: err instanceof Error ? err.message : String(err) });
    }
  };

  const onFile = (which: "a" | "b") => async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    await analyze(which, f.name, new Uint8Array(await f.arrayBuffer()));
  };

  const onSample = (which: "a" | "b") => async (e: React.ChangeEvent<HTMLSelectElement>) => {
    const name = e.target.value;
    if (!name) return;
    try {
      const res = await fetch(`/samples/${name}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await analyze(which, name, new Uint8Array(await res.arrayBuffer()));
    } catch (err) {
      const set = which === "a" ? setA : setB;
      set({ name, summary: null, busy: false, error: err instanceof Error ? err.message : String(err) });
    }
  };

  const sideBlock = (which: "a" | "b", side: Side, label: string) => (
    <div className="card">
      <h2 style={{ marginTop: 0 }}>{label}</h2>
      {side.name && (
        <p className="small" style={{ marginTop: 0 }}>
          <span className="mono" style={{ fontWeight: 600 }}>{side.name}</span>
          {side.summary && <span className="faint"> · {side.summary.kind} · {side.summary.classCount} class(es)</span>}
        </p>
      )}
      {side.busy && <p className="muted small">Analyzing in this tab…</p>}
      {side.error && <div className="banner banner-err" style={{ marginBottom: 0 }}>Could not analyze: {side.error}</div>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
        <label className="btn" style={{ cursor: "pointer" }}>
          Choose .jar/.zip
          <input type="file" accept=".jar,.zip" style={{ display: "none" }} onChange={(e) => void onFile(which)(e)} />
        </label>
        <select className="txt" defaultValue="" onChange={(e) => void onSample(which)(e)} aria-label={`Sample for ${label}`}>
          <option value="">…or pick a sample</option>
          {SAMPLES.map((s) => <option key={s.name} value={s.name}>{s.name}</option>)}
        </select>
      </div>
    </div>
  );

  return (
    <div>
      <h1>Compare archives</h1>
      <p className="lede">
        Pick two packages to diff: classes, resources, sources, dependencies (including version and scope changes),
        native libraries and metadata. Both files are analyzed locally in this tab — nothing is uploaded.
        The same diff is available inside the Converter for files already in the queue.
      </p>

      <div className="grid2">
        {sideBlock("a", a, "Archive A")}
        {sideBlock("b", b, "Archive B")}
      </div>

      {a.summary && b.summary && diff && (
        <div className="card" style={{ marginTop: 16 }}>
          <h2 style={{ marginTop: 0 }}>Diff — A → B</h2>
          <ComparePanel a={a.summary} b={b.summary} diff={diff} />
        </div>
      )}

      {(!a.summary || !b.summary) && (
        <div className="card muted" style={{ marginTop: 16 }}>
          Choose two archives above. Tip: compare <span className="mono">hello.jar</span> against{" "}
          <span className="mono">loop.jar</span> for a small readable diff, or{" "}
          <span className="mono">maven-project.zip</span> against <span className="mono">gradle-project.zip</span>{" "}
          to see build-system differences.
        </div>
      )}
    </div>
  );
}
