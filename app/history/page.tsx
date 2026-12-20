"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { loadHistory, clearHistory, type HistoryEntry } from "@/lib/store";
import { formatBytes } from "@/lib/zipinspect";

export default function HistoryPage() {
  const [entries, setEntries] = useState<HistoryEntry[]>([]);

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

          <div className="toolbar">
            <span className="muted small">{entries.length} entr{entries.length === 1 ? "y" : "ies"}</span>
            <span className="spacer" />
            <button type="button" className="btn btn-sm" onClick={exportJson}>Export JSON</button>
            <button
              type="button"
              className="btn btn-sm btn-danger"
              onClick={() => { clearHistory(); refresh(); }}
            >
              Clear history
            </button>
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
                </tr>
              </thead>
              <tbody>
                {entries.map((e) => (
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
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
