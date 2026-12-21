"use client";

import type { ArchiveDiff, ReportSummary } from "@/lib/compare";

const CAP = 40;

function List({ title, items, suffix }: { title: string; items: string[]; suffix?: string }) {
  if (items.length === 0) return null;
  return (
    <div style={{ marginTop: 12 }}>
      <h3 style={{ marginTop: 0 }}>{title} ({items.length})</h3>
      <div className="kv-list mono small">
        {items.slice(0, CAP).map((x) => <div key={x}>{x}{suffix ?? ""}</div>)}
        {items.length > CAP && <div className="faint">…and {items.length - CAP} more</div>}
      </div>
    </div>
  );
}

/** Side-by-side diff between two analyzed packages (classes, resources,
 *  sources, dependencies incl. version changes, native libs, metadata). */
export function ComparePanel({ a, b, diff }: { a: ReportSummary; b: ReportSummary; diff: ArchiveDiff }) {
  const empty =
    diff.classesAdded.length + diff.classesRemoved.length +
    diff.resourcesAdded.length + diff.resourcesRemoved.length +
    diff.sourcesAdded.length + diff.sourcesRemoved.length +
    diff.depsAdded.length + diff.depsRemoved.length + diff.depsVersionChanged.length +
    diff.nativeAdded.length + diff.nativeRemoved.length + diff.metadata.length === 0;

  return (
    <div>
      <table className="facts"><tbody>
        <tr>
          <th></th>
          <td className="small"><span className="mono" style={{ fontWeight: 600 }}>A: {a.fileName}</span> <span className="faint">({a.kind}{a.javaVersion ? ` · ${a.javaVersion}` : ""})</span></td>
          <td className="small"><span className="mono" style={{ fontWeight: 600 }}>B: {b.fileName}</span> <span className="faint">({b.kind}{b.javaVersion ? ` · ${b.javaVersion}` : ""})</span></td>
        </tr>
        <tr><th>Classes</th><td>{a.classCount}</td><td>{b.classCount}</td></tr>
        <tr><th>Main class</th><td className="mono small">{a.mainClass ?? "—"}</td><td className="mono small">{b.mainClass ?? "—"}</td></tr>
        <tr><th>Dependencies</th><td>{a.dependencies.length}</td><td>{b.dependencies.length}</td></tr>
        <tr><th>Security scan</th><td>{a.securityOk ? <span className="badge badge-ok">passed</span> : <span className="badge badge-err">rejected</span>}</td><td>{b.securityOk ? <span className="badge badge-ok">passed</span> : <span className="badge badge-err">rejected</span>}</td></tr>
        <tr><th>API blockers</th><td>{a.blockerCount}</td><td>{b.blockerCount}</td></tr>
      </tbody></table>

      {empty && <p className="muted" style={{ marginTop: 12 }}>No differences found — the two packages are equivalent at this level of detail.</p>}

      {diff.metadata.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <h3 style={{ marginTop: 0 }}>Metadata changes ({diff.metadata.length})</h3>
          <table className="tbl">
            <thead><tr><th>Field</th><th>A</th><th>B</th></tr></thead>
            <tbody>
              {diff.metadata.map((m) => (
                <tr key={m.field}>
                  <td className="mono small" style={{ fontWeight: 600 }}>{m.field}</td>
                  <td className="mono small muted">{m.a || "—"}</td>
                  <td className="mono small muted">{m.b || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <List title="Classes only in B (added)" items={diff.classesAdded} />
      <List title="Classes only in A (removed in B)" items={diff.classesRemoved} />
      {diff.classesCommon > 0 && <p className="small faint" style={{ marginTop: 8 }}>{diff.classesCommon} class(es) common to both.</p>}
      <List title="Resources only in B" items={diff.resourcesAdded} />
      <List title="Resources only in A" items={diff.resourcesRemoved} />
      <List title="Sources only in B" items={diff.sourcesAdded} />
      <List title="Sources only in A" items={diff.sourcesRemoved} />
      <List title="Native libraries only in B" items={diff.nativeAdded} />
      <List title="Native libraries only in A" items={diff.nativeRemoved} />

      {diff.depsVersionChanged.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <h3 style={{ marginTop: 0 }}>Dependency version changes ({diff.depsVersionChanged.length})</h3>
          <table className="tbl">
            <thead><tr><th>Dependency</th><th>A</th><th>B</th></tr></thead>
            <tbody>
              {diff.depsVersionChanged.map((d) => (
                <tr key={d.name}>
                  <td className="mono small" style={{ fontWeight: 600 }}>{d.name}</td>
                  <td className="mono small">{d.a ?? "—"}</td>
                  <td className="mono small">{d.b ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <List title="Dependencies only in B" items={diff.depsAdded.map((d) => `${d.name}${d.version ? "@" + d.version : ""}`)} />
      <List title="Dependencies only in A" items={diff.depsRemoved.map((d) => `${d.name}${d.version ? "@" + d.version : ""}`)} />
    </div>
  );
}
