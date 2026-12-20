"use client";

import type { PackageReport } from "@/lib/analyze";
import { formatBytes, type SecurityFinding } from "@/lib/zipinspect";

interface Props {
  report: PackageReport;
  complexity: { level: string; score: number; reasons: string[] };
  securityFindings: SecurityFinding[];
}

export function ReportView({ report, complexity, securityFindings }: Props) {
  const blockers = report.apiFindings.filter((f) => f.severity === "blocker");
  const warnings = report.apiFindings.filter((f) => f.severity === "warning");
  const securityErrors = securityFindings.filter((f) => f.severity === "error");
  const bytecode = report.bytecodeVersions.map((v) => `${v.label} (major ${v.major}) ×${v.count}`).join(", ");

  return (
    <div>
      {securityErrors.length > 0 && (
        <div className="banner banner-err" style={{ marginBottom: 14 }}>
          <strong>Archive rejected by security scan.</strong>{" "}
          {securityErrors.map((e) => `${e.code}: ${e.message}`).join(" ")}
          <br />
          <span className="small">Conversion is blocked for this file. Nothing was extracted for execution.</span>
        </div>
      )}

      <table className="facts">
        <tbody>
          <tr>
            <th>Package</th>
            <td>
              <span className="mono">{report.fileName}</span> · {formatBytes(report.fileSize)} · kind{" "}
              <span className="mono">{report.kind}</span>
            </td>
          </tr>
          <tr>
            <th>Entry point</th>
            <td>
              {report.mainClass ? (
                <>
                  <span className="mono">{report.mainClass}</span>
                  <span className="faint"> (from {report.mainClassSource ?? "detection"})</span>
                </>
              ) : (
                <span className="muted">none detected</span>
              )}
            </td>
          </tr>
          <tr>
            <th>Java / bytecode</th>
            <td>{report.javaVersion ? `${report.javaVersion} — ${bytecode}` : <span className="muted">no class files</span>}</td>
          </tr>
          <tr>
            <th>Contents</th>
            <td>
              {report.classCount} class(es) · {report.resourceCount} resource(s) · {report.sourceFiles.length} source file(s) ·{" "}
              {report.nestedArchives.length} nested archive(s)
            </td>
          </tr>
          {report.dependencies.length > 0 && (
            <tr>
              <th>Dependencies</th>
              <td>
                {report.dependencies.map((d, i) => (
                  <span key={i} className="badge" style={{ marginRight: 6, marginBottom: 4 }}>
                    {d.name}
                    {d.version ? `@${d.version}` : ""} <span className="faint">({d.source})</span>
                  </span>
                ))}
              </td>
            </tr>
          )}
          {report.nativeLibraries.length > 0 && (
            <tr>
              <th>Native libraries</th>
              <td>
                {report.nativeLibraries.map((n, i) => (
                  <span key={i} className="badge badge-warn" style={{ marginRight: 6, marginBottom: 4 }}>
                    {n}
                  </span>
                ))}
              </td>
            </tr>
          )}
          {report.wasmAssets.length > 0 && (
            <tr>
              <th>Existing WASM</th>
              <td>
                {report.wasmAssets.map((w, i) => (
                  <span key={i} className={`badge ${w.valid ? "badge-ok" : "badge-err"}`} style={{ marginRight: 6, marginBottom: 4 }}>
                    {w.path} {w.valid ? `exports [${w.exports.join(", ")}]` : `invalid: ${w.error ?? "unknown"}`}
                  </span>
                ))}
              </td>
            </tr>
          )}
          {report.buildFiles.length > 0 && (
            <tr>
              <th>Build files</th>
              <td className="mono small">{report.buildFiles.join(", ")}</td>
            </tr>
          )}
          <tr>
            <th>Complexity</th>
            <td>
              <span className="badge">{complexity.level}</span>{" "}
              <span className="muted small">score {complexity.score}</span>
              {complexity.reasons.length > 0 && (
                <div className="small muted" style={{ marginTop: 3 }}>
                  {complexity.reasons.join(" · ")}
                </div>
              )}
            </td>
          </tr>
        </tbody>
      </table>

      {blockers.length > 0 && (
        <>
          <h3 style={{ marginTop: 18 }}>Blocking compatibility issues ({blockers.length})</h3>
          <div className="kv-list">
            {blockers.map((b, i) => (
              <div key={i}>
                <span className="finding-blocker mono small">■ {b.api}</span>{" "}
                <span className="small muted">
                  [{b.category}] {b.recommendation}
                </span>
              </div>
            ))}
          </div>
        </>
      )}
      {warnings.length > 0 && (
        <>
          <h3 style={{ marginTop: 14 }}>Warnings ({warnings.length})</h3>
          <div className="kv-list">
            {warnings.map((w, i) => (
              <div key={i}>
                <span className="finding-warning mono small">▲ {w.api}</span>{" "}
                <span className="small muted">
                  [{w.category}] {w.recommendation}
                </span>
              </div>
            ))}
          </div>
        </>
      )}
      {report.classErrors.length > 0 && (
        <div className="small muted" style={{ marginTop: 12 }}>
          {report.classErrors.length} class file(s) failed to parse (first: {report.classErrors[0].path}).
        </div>
      )}
    </div>
  );
}
