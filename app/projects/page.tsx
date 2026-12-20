"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { unzipSync } from "fflate";
import { listProjects, getProjectZip, deleteProject, renameProject, type StoredProject } from "@/lib/store";

type Meta = Omit<StoredProject, "zip" | "fileCount"> & { fileCount: number };

function saveBlob(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export default function ProjectsPage() {
  const [projects, setProjects] = useState<Meta[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const list = await listProjects();
      setProjects(list as Meta[]);
    } catch {
      setProjects([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const download = async (id: string, name: string) => {
    setBusyId(id);
    try {
      const p = await getProjectZip(id);
      if (!p) return;
      saveBlob(`${name}.zip`, new Blob([p.zip as BlobPart], { type: "application/zip" }));
    } finally {
      setBusyId(null);
    }
  };

  const downloadDiagnostics = async (id: string, name: string) => {
    setBusyId(id);
    setNote(null);
    try {
      const p = await getProjectZip(id);
      if (!p) return;
      const files = unzipSync(p.zip);
      const report = files["diagnostics/compatibility-report.json"];
      if (!report) {
        setNote(`Project ${name} has no diagnostics/compatibility-report.json inside its ZIP.`);
        return;
      }
      saveBlob(`${name}-compatibility-report.json`, new Blob([report as BlobPart], { type: "application/json" }));
    } catch (err) {
      setNote(`Could not read project ZIP: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusyId(null);
    }
  };

  const rename = async (id: string, current: string) => {
    const next = window.prompt("Rename project (used for the downloaded file name):", current);
    if (next === null) return;
    const trimmed = next.trim();
    if (!trimmed || trimmed === current) return;
    setBusyId(id);
    try {
      await renameProject(id, trimmed.replace(/[\\/:*?"<>|]/g, "-"));
      await refresh();
    } catch (err) {
      setNote(`Rename failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (id: string) => {
    setBusyId(id);
    try {
      await deleteProject(id);
      await refresh();
    } finally {
      setBusyId(null);
    }
  };

  const totalFiles = projects.reduce((a, p) => a + (p.fileCount ?? 0), 0);

  return (
    <div>
      <h1>Projects</h1>
      <p className="lede">
        Converted projects generated in this browser are stored locally (IndexedDB) so you can re-download them later.
        They never leave your device unless you download them yourself.
      </p>

      {loading && <div className="card muted">Loading projects…</div>}

      {!loading && projects.length === 0 && (
        <div className="card">
          <p style={{ marginTop: 0 }}><strong>No converted projects yet.</strong></p>
          <p className="muted">Run a conversion on the Converter page and the resulting downloadable project will appear here.</p>
          <Link className="btn btn-primary" href="/">Go to Converter</Link>
        </div>
      )}

      {note && (
        <div className="banner banner-info">{note}</div>
      )}

      {!loading && projects.length > 0 && (
        <>
          <div className="toolbar">
            <span className="muted small">{projects.length} project(s) · {totalFiles} files total</span>
          </div>
          <div className="card" style={{ padding: 0, overflow: "hidden" }}>
            <table className="tbl">
              <thead>
                <tr>
                  <th>Project</th>
                  <th>Source</th>
                  <th>Strategy</th>
                  <th>Created</th>
                  <th>Files</th>
                  <th style={{ textAlign: "right" }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {projects.map((p) => (
                  <tr key={p.id}>
                    <td className="mono" style={{ fontWeight: 600 }}>{p.name}</td>
                    <td className="mono small muted">{p.sourceName}</td>
                    <td><span className="badge badge-strat">{p.strategy}</span></td>
                    <td className="small muted">{new Date(p.createdAt).toLocaleString()}</td>
                    <td className="small muted">{p.fileCount}</td>
                    <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                      <button type="button" className="btn btn-sm" disabled={busyId === p.id} onClick={() => void download(p.id, p.name)}>
                        Download ZIP
                      </button>{" "}
                      <button type="button" className="btn btn-sm" disabled={busyId === p.id} onClick={() => void downloadDiagnostics(p.id, p.name)}>
                        Diagnostics JSON
                      </button>{" "}
                      <button type="button" className="btn btn-sm" disabled={busyId === p.id} onClick={() => void rename(p.id, p.name)}>
                        Rename
                      </button>{" "}
                      <button type="button" className="btn btn-sm btn-danger" disabled={busyId === p.id} onClick={() => void remove(p.id)}>
                        Delete
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <p className="small faint" style={{ marginTop: 12 }}>
        Storage is per-browser. Clearing site data removes these projects; the ZIP downloads are yours to keep anywhere.
        The diagnostics JSON (compatibility report, backend and toolchain versions) is extracted from the stored ZIP itself.
      </p>
    </div>
  );
}
