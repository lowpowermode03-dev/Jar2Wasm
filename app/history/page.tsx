"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { loadHistory, clearHistory, type HistoryEntry } from "@/lib/store";
import { formatBytes } from "@/lib/zipinspect";

export default function HistoryPage() {
  const [entries, setEntries] = useState<HistoryEntry[]>([]);

  const refresh = useCallback(() => setEntries(loadHistory()), []);
  useEffect(() => { refresh(); }, [refresh]);

  return (
    <div>
      <h1>Conversion History</h1>
      <p className="lede">
        Every conversion attempt made in this browser — successes and honest failures alike. Stored locally only;
        clearing site data erases it.
      </p>

      {entries.length === 0 ? (
        <div className="card">
          <p style={{ marginTop: 0 }}><strong>No conversions recorded yet.</strong></p>
          <p className="muted">Convert a JAR or ZIP on the Converter page and it will be listed here with its outcome.</p>
          <Link className="btn btn-primary" href="/">Go to Converter</Link>
        </div>
      ) : (
        <>
          <div className="toolbar">
            <span className="muted small">{entries.length} entr{entries.length === 1 ? "y" : "ies"}</span>
            <span className="spacer" />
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
                  <th>Outcome</th>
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
                    <td>
                      {e.status === "success" ? (
                        <span className="badge badge-ok">success</span>
                      ) : (
                        <span className="badge badge-err">failed</span>
                      )}
                    </td>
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
