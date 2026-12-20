"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { loadHistory, clearHistory, deleteHistoryEntry, importHistory, type HistoryEntry } from "@/lib/store";
import { formatBytes } from "@/lib/zipinspect";

type StatusFilter = "all" | "success" | "failed";

export default function HistoryPage() {
  const [entries, setEntries] = useState<HistoryEntry[]>([]);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [strategyFilter, setStrategyFilter] = useState<string>("all");
  const [note, setNote] = useState<string | null>(null);
  const importRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(() => setEntries(loadHistory()), []);
  useEffect(() => { refresh(); }, [refresh]);

  const stats = useMemo(() => {
    const ok = entries.filter((e) => e.status === "success");
    const verified = entries.filter((e) => e.verification && /0 failed/.test(e.verification));
    const avg = ok.length ? Math.round(ok.reduce((a, e) => a + e.durationMs, 0) / ok.length) : null;
    const byStrategy = entries.reduce<Record<string, number>>((m, e) => {
      m[e.strategy] = (m[e.strategy] ?? 0) + 1;
      return m;
    }, {});
    return {
      total: entries.length,
      ok: ok.length,
      failed: entries.length - ok.length,
      verified: verified.length,
      avg,
      byStrategy,
    };
  }, [entries]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((e) =>
      (statusFilter === "all" || e.status === statusFilter) &&
      (strategyFilter === "all" || e.strategy === strategyFilter) &&
      (!q || e.fileName.toLowerCase().includes(q)),
    );
  }, [entries, query, statusFilter, strategyFilter]);

  const exportJson = useCallback(() => {
    const blob = new Blob([JSON.stringify(entries, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "jar2wasm-history.json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }, [entries]);

  const importJson = useCallback(async (f: File) => {
    setNote(null);
    try {
      const parsed: unknown = JSON.parse(await f.text());
      const added = importHistory(parsed);
      refresh();
      setNote(added > 0
        ? `Imported ${added} new entr${added === 1 ? "y" : "ies"} (duplicates skipped).`
        : "Nothing new imported — the file contained no valid, unrecognized entries.");
    } catch {
      setNote("Import failed: not a valid history JSON file.");
    }
  }, [refresh]);

  const removeOne = useCallback((id: string) => {
    deleteHistoryEntry(id);
    refresh();
  }, [refresh]);

  return (
    <div>
      <h1>Conversion History</h1>
      <p className="lede">
        Every conversion attempt made in this browser — successes and honest failures alike. Stored locally only;
        clearing site data erases it. Backend and verification outcome are recorded per conversion.
      </p>

      {entries.length === 0 ? (
        <div className="card">
          <p style={{ marginTop: 0 }}><strong>No conversions recorded yet.</strong></p>
          <p className="muted">Convert a JAR or ZIP on the Converter page and it will be listed here with its outcome.</p>
          <Link className="btn btn-primary" href="/">Go to Converter</Link>
        </div>
      ) : (
        <>
          <div className="stat-grid" style={{ marginBottom: 16 }}>
            <div className="stat"><span className="stat-v">{stats.total}</span><span className="stat-l">conversions</span></div>
            <div className="stat"><span className="stat-v">{stats.ok}</span><span className="stat-l">succeeded</span></div>
            <div className="stat"><span className={`stat-v${stats.failed ? " finding-blocker" : ""}`}>{stats.failed}</span><span className="stat-l">failed / stopped</span></div>
            <div className="stat"><span className="stat-v">{stats.verified}</span><span className="stat-l">verified artifacts</span></div>
            <div className="stat"><span className="stat-v">{stats.avg !== null ? `${stats.avg} ms` : "—"}</span><span className="stat-l">avg success duration</span></div>
            <div className="stat"><span className="stat-v">{Object.entries(stats.byStrategy).map(([k, v]) => `${k}×${v}`).join(" · ") || "—"}</span><span className="stat-l">by strategy</span></div>
          </div>

          {note && <div className="banner banner-info">{note}</div>}

          <div className="toolbar">
            <input
              className="txt mono"
              type="search"
              placeholder="Filter by filename…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Filter history by filename"
              style={{ minWidth: 200 }}
            />
            <select className="txt" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as StatusFilter)} aria-label="Filter by outcome">
              <option value="all">All outcomes</option>
              <option value="success">Success</option>
              <option value="failed">Failed</option>
            </select>
            <select className="txt" value={strategyFilter} onChange={(e) => setStrategyFilter(e.target.value)} aria-label="Filter by strategy">
              <option value="all">All strategies</option>
              {Object.keys(stats.byStrategy).sort().map((s) => <option key={s} value={s}>Strategy {s}</option>)}
            </select>
            <span className="spacer" />
            <button type="button" className="btn btn-sm" onClick={exportJson}>Export JSON</button>
            <button type="button" className="btn btn-sm" onClick={() => importRef.current?.click()}>Import JSON</button>
            <input
              ref={importRef}
              type="file"
              accept="application/json,.json"
              style={{ display: "none" }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void importJson(f);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              className="btn btn-sm btn-danger"
              onClick={() => { clearHistory(); refresh(); }}
            >
              Clear history
            </button>
          </div>
          <div className="small faint" style={{ marginBottom: 8 }}>
            Showing {filtered.length} of {entries.length} entr{entries.length === 1 ? "y" : "ies"}
          </div>
          <div className="card" style={{ padding: 0, overflow: "hidden" }}>
            <table className="tbl">
              <thead>
                <tr>
                  <th>File</th>
                  <th>Size</th>
                  <th>Strategy</th>
                  <th>Backend</th>
                  <th>Outcome</th>
                  <th>Verification</th>
                  <th>Duration</th>
                  <th>When</th>
                  <th>Detail</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((e) => (
                  <tr key={e.id}>
                    <td className="mono" style={{ fontWeight: 600 }}>{e.fileName}</td>
                    <td className="small muted">{formatBytes(e.fileSize)}</td>
                    <td><span className="badge badge-strat">{e.strategy}</span></td>
                    <td className="small muted mono">{e.backend ?? "—"}</td>
                    <td>
                      {e.status === "success" ? (
                        <span className="badge badge-ok">success</span>
                      ) : (
                        <span className="badge badge-err">failed</span>
                      )}
                    </td>
                    <td className="small muted">{e.verification ?? "—"}</td>
                    <td className="small muted">{e.durationMs} ms</td>
                    <td className="small muted">{new Date(e.at).toLocaleString()}</td>
                    <td className="small muted">{e.detail}</td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      <button type="button" className="btn btn-sm btn-danger" onClick={() => removeOne(e.id)} aria-label={`Delete history entry for ${e.fileName}`}>
                        Delete
                      </button>
                    </td>
                  </tr>
                ))}
                {filtered.length === 0 && (
                  <tr><td colSpan={10} className="muted small">No entries match the current filters.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
