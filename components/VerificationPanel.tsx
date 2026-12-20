"use client";

import { STAGE_NAMES } from "@/lib/pipeline";
import { verificationSummary, type VerificationCheck } from "@/lib/verify";
import { backendById, type BackendId } from "@/lib/backends";

interface Props {
  checks: VerificationCheck[];
  stageDurationsMs: number[];
  toolVersions: { jar2wasm: string; translator: string; teavm: string };
  backend: BackendId;
  strategy: string;
}

const MARK: Record<VerificationCheck["status"], string> = {
  pass: "✓", warn: "!", fail: "×", na: "–",
};

/** Verification-center results for a finished conversion. A conversion is
 *  only reported successful to the user after these checks pass (the
 *  pipeline throws otherwise); this panel shows the evidence. */
export function VerificationPanel({ checks, stageDurationsMs, toolVersions, backend, strategy }: Props) {
  const failed = checks.filter((c) => c.status === "fail").length;
  const backendInfo = backendById(backend);
  return (
    <div className="card" style={{ marginTop: 16 }}>
      <div className="toolbar" style={{ marginBottom: 6 }}>
        <strong style={{ fontSize: 14 }}>Verification center</strong>
        <span className={failed ? "badge badge-err" : "badge badge-ok"}>
          {failed ? "FAILED" : "PASSED"} · {verificationSummary(checks)}
        </span>
        <span className="spacer" />
        <span className="small faint">
          backend: {backendInfo.name} · strategy {strategy}
        </span>
      </div>
      <p className="small muted" style={{ marginTop: 0 }}>
        These checks ran against the produced ZIP itself (re-opened and re-validated after generation), not against
        intentions. A conversion is only declared successful when every check passes.
      </p>
      <table className="tbl">
        <tbody>
          {checks.map((c) => (
            <tr key={c.id}>
              <td style={{ width: 44, textAlign: "center" }}>
                <span className={`check-mark check-${c.status}`} aria-label={c.status}>{MARK[c.status]}</span>
              </td>
              <td style={{ width: 240, fontWeight: 600 }}>{c.label}</td>
              <td className="small muted">{c.detail}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="grid2" style={{ marginTop: 14 }}>
        <div>
          <h3 style={{ marginTop: 0 }}>Stage durations</h3>
          <table className="facts"><tbody>
            {STAGE_NAMES.map((name, i) => (
              <tr key={name}>
                <th style={{ width: 230 }}>{i + 1}. {name}</th>
                <td className="mono small">{typeof stageDurationsMs[i] === "number" ? `${stageDurationsMs[i]} ms` : "—"}</td>
              </tr>
            ))}
          </tbody></table>
        </div>
        <div>
          <h3 style={{ marginTop: 0 }}>Toolchain (recorded for reproducibility)</h3>
          <table className="facts"><tbody>
            <tr><th style={{ width: 160 }}>Jar2Wasm</th><td className="mono small">{toolVersions.jar2wasm}</td></tr>
            <tr><th>Translator ABI</th><td className="mono small">{toolVersions.translator}</td></tr>
            <tr><th>TeaVM</th><td className="mono small">{toolVersions.teavm}</td></tr>
          </tbody></table>
          <p className="small faint" style={{ marginTop: 8 }}>
            The same versions are embedded in the artifact&apos;s <span className="mono">diagnostics/compatibility-report.json</span>.
          </p>
        </div>
      </div>
    </div>
  );
}
