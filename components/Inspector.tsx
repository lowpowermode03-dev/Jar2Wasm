"use client";

import { Fragment, useMemo, useState } from "react";
import type { PackageReport } from "@/lib/analyze";
import { cpClassName, cpStringValue, type ClassFile } from "@/lib/classfile";
import { formatBytes, shannonEntropy, suspiciousRatioEntries } from "@/lib/zipinspect";
import { summarizeApiSupport } from "@/lib/apidb";
import { buildDependencyGraph } from "@/lib/depgraph";
import {
  summarizeClass, instructionInventory, accessWords,
  entryCandidates, stringConstants, unreachableInternalClasses,
} from "@/lib/classinfo";
import {
  detectProjectStructure, parseBuildCoordinates, nestedArchiveTree, countNestedNodes,
  type NestedNode,
} from "@/lib/projectdetect";
import { inspectWasmModuleDeep } from "@/lib/wasminfo";
import { buildMigrationMarkdown } from "@/lib/migrationmd";

const TABS = ["Overview", "Manifest", "Classes", "API surface", "Dependencies", "Structure", "Resources", "WASM", "Nested archives"] as const;
type Tab = (typeof TABS)[number];
type ClassSort = "name" | "methods" | "instructions";

function referencedClassNames(classes: Map<string, ClassFile>): string[] {
  const out = new Set<string>();
  for (const cf of classes.values()) {
    for (let i = 1; i < cf.cp.length; i++) {
      const e = cf.cp[i];
      if (e && e.tag === 7) { try { out.add(cpClassName(cf, i)); } catch { /* dangling CP entry */ } }
    }
  }
  return [...out];
}

function downloadBytes(name: string, bytes: Uint8Array, mime = "application/octet-stream") {
  const blob = new Blob([bytes as BlobPart], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function downloadText(name: string, text: string, mime = "text/plain") {
  downloadBytes(name, new TextEncoder().encode(text), mime);
}

/** Conservative text sniff: valid UTF-8, no NULs, mostly printable. */
function tryDecodeText(bytes: Uint8Array): string | null {
  if (bytes.length > 64 * 1024) return null;
  if (bytes.includes(0)) return null;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    let printable = 0;
    for (const ch of text) {
      const c = ch.codePointAt(0) ?? 0;
      if (c === 9 || c === 10 || c === 13 || (c >= 32 && c < 0x110000)) printable++;
    }
    return printable / Math.max(1, text.length) > 0.95 ? text : null;
  } catch {
    return null;
  }
}

export function Inspector({ report }: { report: PackageReport }) {
  const [tab, setTab] = useState<Tab>("Overview");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [classQuery, setClassQuery] = useState("");
  const [classSort, setClassSort] = useState<ClassSort>("name");
  const [unsupportedOnly, setUnsupportedOnly] = useState(false);

  const apiSummary = useMemo(() => summarizeApiSupport(referencedClassNames(report.classes)), [report]);
  const graph = useMemo(() => buildDependencyGraph(report.classes), [report]);
  const inventory = useMemo(() => instructionInventory(report.classes), [report]);
  const structure = useMemo(() => {
    const paths = report.files.size > 0 ? [...report.files.keys()] : (report.zip?.entries.map((e) => e.name) ?? []);
    return detectProjectStructure(paths);
  }, [report]);
  const build = useMemo(() => parseBuildCoordinates(report.files), [report]);
  const nested = useMemo(() => nestedArchiveTree(report.files), [report]);
  const nestedCount = useMemo(() => nested.reduce((a, n) => a + countNestedNodes([n]), 0), [nested]);

  const candidates = useMemo(() => entryCandidates(report.classes), [report]);
  const allStrings = useMemo(() => stringConstants(report.classes), [report]);
  const unreachable = useMemo(
    () => unreachableInternalClasses(report.classes, [report.mainClass ?? "", ...candidates]),
    [report, candidates],
  );

  const classSummaries = useMemo(() => {
    const all = [...report.classes.values()].map(summarizeClass);
    const q = classQuery.trim().toLowerCase();
    const filtered = q ? all.filter((c) => c.name.toLowerCase().includes(q)) : all;
    const sorted = [...filtered];
    if (classSort === "name") sorted.sort((a, b) => a.name.localeCompare(b.name));
    else if (classSort === "methods") sorted.sort((a, b) => b.methods.length - a.methods.length);
    else sorted.sort((a, b) => b.totalInstructions - a.totalInstructions);
    return sorted;
  }, [report, classQuery, classSort]);

  const externalTop = useMemo(
    () => graph.nodes.filter((n) => !n.internal).sort((x, y) => y.referencedBy - x.referencedBy).slice(0, 30),
    [graph],
  );

  const manifestRaw = useMemo(() => {
    const path = [...report.files.keys()].find((p) => p.endsWith("META-INF/MANIFEST.MF")) ??
      [...report.files.keys()].find((p) => p.toLowerCase().endsWith("manifest.mf"));
    if (!path) return null;
    const bytes = report.files.get(path);
    return bytes ? new TextDecoder().decode(bytes) : null;
  }, [report]);

  const services = useMemo(() => {
    const out: { path: string; text: string }[] = [];
    for (const [path, bytes] of report.files) {
      if (/^META-INF\/services\//.test(path) && !path.endsWith("/")) {
        out.push({ path, text: new TextDecoder().decode(bytes).split("\n").map((l) => l.trim()).filter(Boolean).join(", ") });
      }
    }
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }, [report]);

  const signatures = useMemo(
    () => [...report.files.keys()].filter((p) => /^META-INF\/[^/]+\.(SF|RSA|DSA|EC)$/i.test(p)),
    [report],
  );

  const ratioFlags = useMemo(
    () => (report.zip ? suspiciousRatioEntries(report.zip.entries) : []),
    [report],
  );

  const topEntropy = useMemo(() => {
    const rows: { name: string; entropy: number; size: number }[] = [];
    for (const [path, bytes] of report.files) {
      if (bytes.length < 4096 || bytes.length > 2 * 1024 * 1024) continue;
      rows.push({ name: path, entropy: shannonEntropy(bytes), size: bytes.length });
    }
    return rows.sort((a, b) => b.entropy - a.entropy).slice(0, 3);
  }, [report]);

  const downloadChecklist = () => {
    const base = report.fileName.replace(/\.(jar|zip)$/i, "");
    downloadText(`${base}-migration-checklist.md`, buildMigrationMarkdown(report), "text/markdown");
  };

  return (
    <div>
      <div className="toolbar" style={{ marginBottom: 10 }}>
        <span className="small muted">Deep inspection of <span className="mono">{report.fileName}</span> — computed locally from the parsed archive and class files.</span>
        <span className="spacer" />
        <button type="button" className="btn btn-sm" onClick={downloadChecklist}>
          Download migration checklist (.md)
        </button>
      </div>

      <div className="tabs" role="tablist" aria-label="Package inspector">
        {TABS.map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            className={`tab-btn${tab === t ? " active" : ""}`}
            onClick={() => setTab(t)}
          >
            {t}
            {t === "Classes" && report.classCount > 0 ? ` (${report.classCount})` : ""}
            {t === "Nested archives" && nestedCount > 0 ? ` (${nestedCount})` : ""}
            {t === "WASM" && report.wasmAssets.length > 0 ? ` (${report.wasmAssets.length})` : ""}
          </button>
        ))}
      </div>

      {tab === "Overview" && (
        <>
          <table className="facts"><tbody>
            <tr><th>Kind</th><td className="mono">{report.kind}</td></tr>
            <tr><th>Layout</th><td className="mono">{structure.layout}{structure.buildTool ? ` · build tool: ${structure.buildTool}` : ""}</td></tr>
            <tr><th>Java / bytecode</th><td>{report.javaVersion ?? "no class files"}{report.bytecodeVersions.length ? ` — ${report.bytecodeVersions.map((v) => `${v.label} (major ${v.major}) ×${v.count}`).join(", ")}` : ""}</td></tr>
            <tr><th>Entry point</th><td>{report.mainClass ? <><span className="mono">{report.mainClass}</span> <span className="faint">(from {report.mainClassSource})</span></> : <span className="muted">none detected</span>}</td></tr>
            {candidates.length > 0 && (
              <tr><th>Entry candidates</th><td className="mono small">{candidates.join(", ")}</td></tr>
            )}
            <tr><th>Contents</th><td>{report.classCount} class(es) · {report.resourceCount} resource(s) · {report.sourceFiles.length} source file(s) · {report.nestedArchives.length} nested archive(s) · {report.nativeLibraries.length} native lib(s) · {report.wasmAssets.length} WASM asset(s)</td></tr>
            <tr><th>API blockers / warnings</th><td>{report.apiFindings.filter((f) => f.severity === "blocker").length} blocker(s) · {report.apiFindings.filter((f) => f.severity === "warning").length} warning(s)</td></tr>
            <tr><th>Security</th><td>{report.securityOk ? <span className="badge badge-ok">archive checks passed</span> : <span className="badge badge-err">archive rejected — see below</span>}</td></tr>
            {signatures.length > 0 && (
              <tr><th>Signature files</th><td className="mono small">{signatures.join(", ")} <span className="faint">(inventoried; cryptographic verification is not performed)</span></td></tr>
            )}
            {services.length > 0 && (
              <tr><th>Service providers</th><td className="small">{services.map((s) => <span key={s.path}><span className="mono">{s.path.replace("META-INF/services/", "")}</span> → {s.text}</span>).reduce<React.ReactNode[]>((acc, el, i) => (i === 0 ? [el] : [...acc, <span key={i} className="faint"> · </span>, el]), [])}</td></tr>
            )}
            {report.summary.length > 0 && <tr><th>Summary</th><td className="small muted">{report.summary.join(" · ")}</td></tr>}
          </tbody></table>

          <h3>Security findings ({report.security.length})</h3>
          {report.security.length === 0 ? (
            <p className="muted small">No findings: no traversal, duplicates, symlinks, encryption flags, or limit violations detected.</p>
          ) : (
            <div className="card" style={{ padding: 0, overflow: "hidden" }}>
              <table className="tbl">
                <thead><tr><th>Severity</th><th>Code</th><th>Entry</th><th>Message</th></tr></thead>
                <tbody>
                  {report.security.map((f, i) => (
                    <tr key={i}>
                      <td><span className={`badge ${f.severity === "error" ? "badge-err" : "badge-warn"}`}>{f.severity}</span></td>
                      <td className="mono small">{f.code}</td>
                      <td className="mono small muted">{f.entry ?? "—"}</td>
                      <td className="small">{f.message}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {(ratioFlags.length > 0 || topEntropy.length > 0) && (
            <>
              <h3>Payload anomalies</h3>
              {ratioFlags.length > 0 && (
                <p className="small muted" style={{ marginTop: 0 }}>
                  <strong>Extreme compression ratios:</strong>{" "}
                  {ratioFlags.slice(0, 5).map((r) => <span key={r.name}><span className="mono">{r.name}</span> ({Number.isFinite(r.ratio) ? `${Math.round(r.ratio)}×` : "∞×"}, {formatBytes(r.uncompressedSize)})</span>).reduce<React.ReactNode[]>((acc, el, i) => (i === 0 ? [el] : [...acc, <span key={i} className="faint"> · </span>, el]), [])}
                </p>
              )}
              {topEntropy.length > 0 && (
                <p className="small muted" style={{ margin: 0 }}>
                  <strong>Highest-entropy entries (≥4 KiB):</strong>{" "}
                  {topEntropy.map((r) => <span key={r.name}><span className="mono">{r.name}</span> ({r.entropy.toFixed(2)} bits/byte)</span>).reduce<React.ReactNode[]>((acc, el, i) => (i === 0 ? [el] : [...acc, <span key={i} className="faint"> · </span>, el]), [])}
                  <span className="faint"> — values near 8.0 look packed/encrypted; ordinary bytecode is far lower. Informational only.</span>
                </p>
              )}
            </>
          )}
        </>
      )}

      {tab === "Manifest" && (
        report.manifest ? (
          <>
            <table className="facts"><tbody>
              {Object.entries(report.manifest).map(([k, v]) => (
                <tr key={k}><th className="mono" style={{ width: 220 }}>{k}</th><td className="mono small">{v}</td></tr>
              ))}
            </tbody></table>
            {report.detectedMavenCompiler && (
              <p className="small muted" style={{ marginTop: 10 }}>Maven compiler setting detected: <span className="mono">{report.detectedMavenCompiler}</span></p>
            )}
            {manifestRaw && (
              <div style={{ marginTop: 14 }}>
                <div className="toolbar" style={{ marginBottom: 6 }}>
                  <strong className="small">Raw MANIFEST.MF</strong>
                  <span className="spacer" />
                  <button type="button" className="btn btn-sm" onClick={() => downloadText("MANIFEST.MF", manifestRaw)}>
                    Download MANIFEST.MF
                  </button>
                </div>
                <pre className="mono small" style={{ whiteSpace: "pre-wrap", background: "var(--panel)", border: "1px solid var(--border)", borderRadius: 4, padding: 12, maxHeight: 240, overflow: "auto", margin: 0 }}>{manifestRaw}</pre>
              </div>
            )}
          </>
        ) : (
          <p className="muted">No <span className="mono">META-INF/MANIFEST.MF</span> found. {report.mainClass ? <>Entry point was inferred from bytecode: <span className="mono">{report.mainClass}</span>.</> : "No entry point could be inferred either."}</p>
        )
      )}

      {tab === "Classes" && (
        report.classCount === 0 ? <p className="muted">No class files in this package.</p> : (
          <>
            <div className="stat-grid" style={{ marginBottom: 14 }}>
              <div className="stat"><span className="stat-v">{inventory.totalInstructions.toLocaleString()}</span><span className="stat-l">instructions</span></div>
              <div className="stat"><span className="stat-v">{inventory.invokedynamicCount}</span><span className="stat-l">invokedynamic sites</span></div>
              <div className="stat"><span className="stat-v">{inventory.nativeMethodCount}</span><span className="stat-l">native methods</span></div>
              <div className="stat"><span className={`stat-v${inventory.refused.length ? " finding-blocker" : ""}`}>{inventory.refused.length}</span><span className="stat-l">refused opcode families</span></div>
              <div className="stat"><span className="stat-v">{candidates.length}</span><span className="stat-l">entry candidates</span></div>
              <div className="stat"><span className="stat-v">{unreachable.length}</span><span className="stat-l">unreached classes</span></div>
            </div>
            {inventory.refused.length > 0 && (
              <div className="banner banner-err" style={{ marginBottom: 12 }}>
                <strong>Refused opcode families present:</strong>{" "}
                {inventory.refused.map((r) => `${r.opcode} ×${r.count} (${r.classes.join(", ")})`).join(" · ")}.
                The translator refuses these with precise reasons instead of emitting wrong code.
              </div>
            )}
            {unreachable.length > 0 && (
              <p className="small muted" style={{ margin: "0 0 10px" }}>
                Not reachable from entry points via constant-pool references:{" "}
                <span className="mono">{unreachable.slice(0, 12).join(", ")}{unreachable.length > 12 ? ` … (+${unreachable.length - 12} more)` : ""}</span>
                <span className="faint"> (reflection would hide edges; treat as a hint, not dead-code proof)</span>
              </p>
            )}
            <p className="small muted" style={{ margin: "0 0 10px" }}>
              Most frequent: {inventory.byOpcode.slice(0, 12).map((o) => <span key={o.opcode} className="badge" style={{ marginRight: 4, marginBottom: 4 }}>{o.opcode} ×{o.count}</span>)}
            </p>

            <div className="toolbar" style={{ marginBottom: 10 }}>
              <input
                className="txt mono"
                style={{ minWidth: 220 }}
                type="search"
                placeholder="Filter classes by name…"
                value={classQuery}
                onChange={(e) => setClassQuery(e.target.value)}
                aria-label="Filter classes by name"
              />
              <label className="small muted" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                Sort
                <select className="txt" value={classSort} onChange={(e) => setClassSort(e.target.value as ClassSort)} aria-label="Sort classes">
                  <option value="name">Name</option>
                  <option value="methods">Method count</option>
                  <option value="instructions">Instruction count</option>
                </select>
              </label>
              <span className="spacer" />
              <span className="small faint">{classSummaries.length} of {report.classCount} shown · click a row for members + disassembly</span>
            </div>

            <div className="card" style={{ padding: 0, overflow: "hidden", marginTop: 4 }}>
              <table className="tbl">
                <thead><tr><th>Class</th><th>Access</th><th>Extends</th><th>Bytecode</th><th>Methods</th><th>Instructions</th><th>Source file</th></tr></thead>
                <tbody>
                  {classSummaries.map((cs) => {
                    const cf = report.classes.get(cs.name);
                    const isOpen = expanded === cs.name;
                    return (
                      <Fragment key={cs.name}>
                        <tr onClick={() => setExpanded(isOpen ? null : cs.name)} style={{ cursor: "pointer" }} title="Click to expand members and disassembly">
                          <td className="mono small" style={{ fontWeight: 600 }}>{cs.name}{isOpen ? " ▾" : " ›"}</td>
                          <td className="small">{cs.access}</td>
                          <td className="mono small muted">{cs.superName ?? "—"}</td>
                          <td className="small muted">major {cs.majorVersion}</td>
                          <td className="small">{cs.methods.length}</td>
                          <td className="small">{cs.totalInstructions}</td>
                          <td className="mono small faint">{cs.sourceFile ?? "—"}</td>
                        </tr>
                        {isOpen && cf && (
                          <tr>
                            <td colSpan={7} style={{ background: "var(--panel)" }}>
                              <ClassDetail report={report} cf={cf} summary={cs} allStringsCount={allStrings.length} />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                  {classSummaries.length === 0 && (
                    <tr><td colSpan={7} className="muted small">No classes match “{classQuery}”.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </>
        )
      )}

      {tab === "API surface" && (
        <>
          <p className="small muted" style={{ marginTop: 0 }}>
            Classification comes from the built-in API compatibility database (see <a href="/docs">Documentation</a>),
            evaluated against the {apiSummary.total} distinct class names referenced from constant pools.
            “Hosted” means the closed host runtime implements the surface; “translated” means bytecode is emitted
            directly. Unsupported areas are never silently approximated.
          </p>
          <div className="toolbar" style={{ marginBottom: 10 }}>
            <label className="small muted" style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <input type="checkbox" checked={unsupportedOnly} onChange={(e) => setUnsupportedOnly(e.target.checked)} />
              Show unsupported areas only
            </label>
          </div>
          <div className="stat-grid" style={{ marginBottom: 14 }}>
            <div className="stat"><span className="stat-v">{apiSummary.translated}</span><span className="stat-l">translated</span></div>
            <div className="stat"><span className="stat-v">{apiSummary.hosted}</span><span className="stat-l">host-implemented</span></div>
            <div className="stat"><span className={`stat-v${apiSummary.unsupported ? " finding-blocker" : ""}`}>{apiSummary.unsupported}</span><span className="stat-l">unsupported</span></div>
            <div className="stat"><span className="stat-v">{apiSummary.unknown}</span><span className="stat-l">app / third-party</span></div>
          </div>
          {apiSummary.unsupportedAreas.length > 0 ? (
            <table className="tbl">
              <thead><tr><th>Area</th><th>Prefix</th><th>Refs</th><th>Browser alternative</th></tr></thead>
              <tbody>
                {apiSummary.unsupportedAreas.map((a) => (
                  <tr key={a.prefix}>
                    <td style={{ fontWeight: 600 }}>{a.label}</td>
                    <td className="mono small">{a.prefix}</td>
                    <td className="small">{a.count}</td>
                    <td className="small muted">{a.replacement ?? "— none honest; see migration plan —"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : unsupportedOnly ? (
            <p className="muted">Filter on: no unsupported areas referenced. Turn the filter off to see the full classification.</p>
          ) : (
            <p className="muted">No unsupported JDK areas referenced. Note the database classifies by constant-pool references; runtime-only reflective use would not appear here (and is itself unsupported).</p>
          )}
          {unsupportedOnly && apiSummary.unsupportedAreas.length === 0 && apiSummary.unsupported > 0 && (
            <p className="muted">Unsupported references exist but were not grouped into named areas (unknown prefixes count as unsupported only when the database matches).</p>
          )}
        </>
      )}

      {tab === "Dependencies" && (
        <>
          <table className="facts" style={{ marginBottom: 6 }}><tbody>
            <tr><th>Declared dependencies</th><td>{report.dependencies.length}</td></tr>
            <tr><th>Internal classes</th><td>{graph.internalClassCount} · {graph.edges.length} internal reference edge(s){graph.truncated ? " (graph display capped)" : ""}</td></tr>
            <tr><th>External references</th><td>{graph.externalReferenceCount} distinct external class(es) referenced</td></tr>
          </tbody></table>
          {report.dependencies.length > 0 ? (
            <div className="card" style={{ padding: 0, overflow: "hidden" }}>
              <table className="tbl">
                <thead><tr><th>Dependency</th><th>Version</th><th>Scope / configuration</th><th>Source</th></tr></thead>
                <tbody>
                  {report.dependencies.map((d, i) => (
                    <tr key={i}>
                      <td className="mono small" style={{ fontWeight: 600 }}>{d.name}</td>
                      <td className="small">{d.version ?? "—"}</td>
                      <td className="small">{d.scope ?? "compile"}</td>
                      <td className="small muted">{d.source}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className="muted">No Maven/Gradle dependency metadata found in this package.</p>}
          {externalTop.length > 0 && (
            <>
              <h3 style={{ marginTop: 16 }}>Most-referenced external classes</h3>
              <div className="kv-list mono small">
                {externalTop.map((n) => (
                  <div key={n.name}>{n.name} <span className="faint">referenced by {n.referencedBy} class(es){n.references ? ` · references ${n.references}` : ""}</span></div>
                ))}
              </div>
            </>
          )}
          <p className="small faint" style={{ marginTop: 10 }}>
            Dependency <em>resolution</em> (downloading artifacts) is not performed in the browser — that needs a
            package repository and a JVM toolchain. Jar2Wasm reports declared coordinates and scopes honestly, and the
            native translator only bundles classes that are inside your input package.
          </p>
        </>
      )}

      {tab === "Structure" && (
        <table className="facts"><tbody>
          <tr><th>Layout</th><td className="mono">{structure.layout}</td></tr>
          <tr><th>Build tool</th><td>{structure.buildTool ?? <span className="muted">none detected</span>}</td></tr>
          <tr><th>src/main/java</th><td>{structure.hasSrcMainJava ? "✓" : "—"}</td></tr>
          <tr><th>src/main/resources</th><td>{structure.hasSrcMainResources ? "✓" : "—"}</td></tr>
          <tr><th>Test sources</th><td>{structure.hasTestSources ? "✓" : "—"}</td></tr>
          <tr><th>Java sources / resource sources</th><td>{structure.sourceCount} / {structure.resourceSourceCount}</td></tr>
          <tr><th>Package roots</th><td className="mono small">{structure.packageRoots.join(", ") || "—"}</td></tr>
          <tr><th>Build output dirs</th><td className="mono small">{structure.buildOutputDirs.join(", ") || "—"}</td></tr>
          <tr><th>Dependency dirs</th><td className="mono small">{structure.dependencyDirs.join(", ") || "—"}</td></tr>
          {build.maven && (
            <>
              <tr><th>Maven coordinates</th><td className="mono small">{[build.maven.groupId, build.maven.artifactId, build.maven.version].filter(Boolean).join(":")}{build.maven.packaging ? ` · packaging ${build.maven.packaging}` : ""}</td></tr>
              {build.maven.parent && <tr><th>Maven parent</th><td className="mono small">{[build.maven.parent.groupId, build.maven.parent.artifactId, build.maven.parent.version].filter(Boolean).join(":")}</td></tr>}
            </>
          )}
          {build.gradleRootName && <tr><th>Gradle root project</th><td className="mono small">{build.gradleRootName}</td></tr>}
          {build.gradleModules.length > 0 && <tr><th>Gradle modules</th><td className="mono small">{build.gradleModules.join(", ")}</td></tr>}
          <tr><th>Build files</th><td className="mono small">{report.buildFiles.join(", ") || "—"}</td></tr>
          {report.detectedMavenCompiler && <tr><th>Maven compiler</th><td className="mono small">{report.detectedMavenCompiler}</td></tr>}
        </tbody></table>
      )}

      {tab === "Resources" && (
        <ResourcesTab report={report} />
      )}

      {tab === "WASM" && (
        report.wasmAssets.length === 0 ? (
          <p className="muted">No .wasm assets in this package. Strategy B output modules are deep-inspected in the Verification panel after conversion.</p>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            {report.wasmAssets.map((w) => {
              const bytes = report.files.get(w.path);
              const deep = bytes ? inspectWasmModuleDeep(bytes) : null;
              return (
                <div key={w.path}>
                  <div className="toolbar" style={{ marginBottom: 6 }}>
                    <span className="mono small" style={{ fontWeight: 700 }}>{w.path}</span>
                    <span className={`badge ${w.valid ? "badge-ok" : "badge-err"}`}>{w.valid ? "valid module" : `invalid: ${w.error ?? "unknown"}`}</span>
                    {bytes && (
                      <button type="button" className="btn btn-sm" onClick={() => downloadBytes(w.path.split("/").pop() ?? "module.wasm", bytes, "application/wasm")}>
                        Download .wasm
                      </button>
                    )}
                  </div>
                  {deep ? (
                    <>
                      <table className="facts"><tbody>
                        <tr><th>Size</th><td className="mono small">{formatBytes(bytes!.length)}</td></tr>
                        <tr><th>Functions</th><td>{deep.importedFunctions} imported · {deep.definedFunctions} defined</td></tr>
                        <tr><th>Memory</th><td>{deep.memoryCount} segment(s){deep.hasSharedMemory ? " · shared memory" : ""}</td></tr>
                        <tr><th>Imports</th><td className="mono small">{deep.imports.slice(0, 20).join(", ") || "—"}{deep.imports.length > 20 ? ` … (+${deep.imports.length - 20} more)` : ""}</td></tr>
                        <tr><th>Exports</th><td className="mono small">{deep.exports.slice(0, 30).join(", ") || "—"}{deep.exports.length > 30 ? ` … (+${deep.exports.length - 30} more)` : ""}</td></tr>
                      </tbody></table>
                      {deep.sections.length > 0 && (
                        <div className="card" style={{ padding: 0, overflow: "hidden", marginTop: 10 }}>
                          <table className="tbl">
                            <thead><tr><th>#</th><th>Section</th><th>Size</th><th>Count</th></tr></thead>
                            <tbody>
                              {deep.sections.map((s, i) => (
                                <tr key={i}>
                                  <td className="mono small faint">{s.id}</td>
                                  <td className="mono small" style={{ fontWeight: 600 }}>{s.name}</td>
                                  <td className="small">{formatBytes(s.size)}</td>
                                  <td className="small">{s.count ?? "—"}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </>
                  ) : (
                    <p className="small muted">Module bytes were not retained by the analyzer bounds, so section inspection is unavailable for this asset.</p>
                  )}
                </div>
              );
            })}
          </div>
        )
      )}

      {tab === "Nested archives" && (
        nestedCount === 0 ? (
          <p className="muted">No nested .jar/.war/.ear/.zip archives inside this package. {report.nestedArchives.length > 0 && `(${report.nestedArchives.length} listed at depth 0 by the analyzer.)`}</p>
        ) : (
          <>
            <p className="small muted" style={{ marginTop: 0 }}>
              Recursive inspection (depth ≤ 2, every level re-scanned with the same archive-security policy).
              {nestedCount} archive(s) found inside the package. Top-level archives can be downloaded as-is.
            </p>
            <NestedTree nodes={nested} files={report.files} />
          </>
        )
      )}
    </div>
  );
}

function ClassDetail({
  report, cf, summary,
}: {
  report: PackageReport;
  cf: ClassFile;
  summary: ReturnType<typeof summarizeClass>;
  allStringsCount: number;
}) {
  const classStrings = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (let i = 1; i < cf.cp.length; i++) {
      const e = cf.cp[i];
      if (e && e.tag === 8) {
        try {
          const v = cpStringValue(cf, i);
          if (!seen.has(v)) { seen.add(v); out.push(v); }
        } catch { /* dangling */ }
      }
    }
    void report;
    return out;
  }, [cf, report]);

  return (
    <div>
      <div className="grid2">
        <div>
          <div className="small" style={{ fontWeight: 700, marginBottom: 4 }}>Methods ({summary.methods.length}) — expand for disassembly</div>
          <div className="kv-list mono small">
            {summary.methods.map((m, i) => {
              const method = cf.methods[i];
              return (
                <div key={i}>
                  <span className={m.isNative ? "finding-blocker" : ""}>{m.access} {m.name}{m.descriptor}</span>
                  <span className="faint"> — {m.instructionCount} instr{m.isNative ? " · native" : ""}{m.isAbstract ? " · abstract" : ""}</span>
                  {method && method.instructions.length > 0 && (
                    <details style={{ marginLeft: 12 }}>
                      <summary className="faint" style={{ cursor: "pointer" }}>disassembly ({method.instructions.length})</summary>
                      <div className="card" style={{ padding: 0, overflow: "hidden", marginTop: 6 }}>
                        <table className="tbl">
                          <tbody>
                            {method.instructions.slice(0, 400).map((ins) => (
                              <tr key={ins.offset}>
                                <td className="mono small faint" style={{ width: 56 }}>{ins.offset}</td>
                                <td className="mono small" style={{ width: 150, fontWeight: 600 }}>{ins.name}</td>
                                <td className="mono small muted">{[...ins.operands].map((b) => b.toString(16).padStart(2, "0")).join(" ")}</td>
                              </tr>
                            ))}
                            {method.instructions.length > 400 && (
                              <tr><td colSpan={3} className="small faint">…and {method.instructions.length - 400} more instructions (truncated for display)</td></tr>
                            )}
                          </tbody>
                        </table>
                      </div>
                    </details>
                  )}
                </div>
              );
            })}
            {summary.methods.length === 0 && <span className="muted">none</span>}
          </div>
        </div>
        <div>
          <div className="small" style={{ fontWeight: 700, marginBottom: 4 }}>Fields ({summary.fields.length}) · interfaces ({summary.interfaces.length})</div>
          <div className="kv-list mono small">
            {summary.interfaces.map((it) => <div key={it}><span className="faint">implements</span> {it}</div>)}
            {summary.fields.map((f, i) => <div key={i}>{f.access} {f.name}: <span className="muted">{f.descriptor}</span></div>)}
            {summary.fields.length === 0 && summary.interfaces.length === 0 && <span className="muted">none</span>}
          </div>
          <div className="small" style={{ fontWeight: 700, margin: "12px 0 4px" }}>String constants in this class ({classStrings.length})</div>
          <div className="kv-list mono small">
            {classStrings.slice(0, 40).map((s) => <div key={s}>“{s.length > 90 ? `${s.slice(0, 90)}…` : s}”</div>)}
            {classStrings.length === 0 && <span className="muted">none</span>}
            {classStrings.length > 40 && <div className="faint">…and {classStrings.length - 40} more</div>}
          </div>
          <p className="small faint" style={{ marginTop: 8 }}>
            Access words are the decoded JVMS flags ({accessWords(0x61).join(", ")} shown for a public final super class).
          </p>
        </div>
      </div>
    </div>
  );
}

function ResourcesTab({ report }: { report: PackageReport }) {
  const [selected, setSelected] = useState<string | null>(null);
  const bytes = selected ? report.files.get(selected) : undefined;
  const text = bytes ? tryDecodeText(bytes) : null;

  const download = (path: string) => {
    const b = report.files.get(path);
    if (b) downloadBytes(path.split("/").pop() ?? "resource", b);
  };

  return (
    <div>
      <table className="facts" style={{ marginBottom: 10 }}><tbody>
        <tr><th>Resources</th><td>{report.resources.length}</td></tr>
        <tr><th>HTML entries</th><td className="mono small">{report.htmlEntries.join(", ") || "—"}</td></tr>
        <tr><th>JS glue</th><td className="mono small">{report.jsGlue.join(", ") || "—"}</td></tr>
        <tr><th>Source files</th><td>{report.sourceFiles.length}</td></tr>
      </tbody></table>

      {report.resources.length === 0 && report.sourceFiles.length === 0 ? (
        <p className="muted">No resources or sources in this package.</p>
      ) : (
        <div className="card" style={{ padding: 0, overflow: "hidden" }}>
          <table className="tbl">
            <thead><tr><th>Path</th><th>Size</th><th style={{ textAlign: "right" }}>Actions</th></tr></thead>
            <tbody>
              {report.resources.map((r) => (
                <tr key={r.path}>
                  <td className="mono small" style={{ fontWeight: selected === r.path ? 700 : 400 }}>
                    <button
                      type="button"
                      className="tab-btn"
                      style={{ padding: 0, border: 0, textTransform: "none", letterSpacing: 0 }}
                      onClick={() => setSelected(selected === r.path ? null : r.path)}
                      title="Preview (text resources only)"
                    >
                      {r.path}
                    </button>
                  </td>
                  <td className="small muted">{formatBytes(r.size)}</td>
                  <td style={{ textAlign: "right" }}>
                    <button type="button" className="btn btn-sm" onClick={() => download(r.path)}>Download</button>
                  </td>
                </tr>
              ))}
              {report.sourceFiles.map((p) => (
                <tr key={p}>
                  <td className="mono small muted">{p} <span className="badge">source</span></td>
                  <td className="small muted">{formatBytes(report.files.get(p)?.length ?? 0)}</td>
                  <td style={{ textAlign: "right" }}>
                    <button type="button" className="btn btn-sm" onClick={() => download(p)}>Download</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {selected && bytes && (
        <div style={{ marginTop: 14 }}>
          <div className="toolbar" style={{ marginBottom: 6 }}>
            <strong className="small mono">{selected}</strong>
            <span className="spacer" />
            <button type="button" className="btn btn-sm" onClick={() => download(selected)}>Download file</button>
          </div>
          {text !== null ? (
            <pre className="mono small" style={{ whiteSpace: "pre-wrap", background: "var(--panel)", border: "1px solid var(--border)", borderRadius: 4, padding: 12, maxHeight: 320, overflow: "auto", margin: 0 }}>{text}</pre>
          ) : (
            <p className="small muted">Binary or large resource ({formatBytes(bytes.length)}) — preview unavailable; download to inspect. First bytes:{" "}
              <span className="mono">{[...bytes.subarray(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join(" ")}</span>
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function NestedTree({ nodes, files }: { nodes: NestedNode[]; files: Map<string, Uint8Array> }) {
  return (
    <div className="kv-list" style={{ gap: 6 }}>
      {nodes.map((n) => {
        const bytes = n.depth === 0 ? files.get(n.path) : undefined;
        return (
          <div key={n.path}>
            <span className="mono small" style={{ fontWeight: 600 }}>{"  ".repeat(n.depth)}{n.path}</span>
            <span className="small faint">
              {" "}· {formatBytes(n.size)} · {n.classCount} class(es){n.mainClass ? ` · main ${n.mainClass}` : ""}{n.truncated ? " · truncated (limit)" : ""}
            </span>
            {bytes && (
              <>
                {" "}
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => downloadBytes(n.path.split("/").pop() ?? "nested.jar", bytes)}
                >
                  Download
                </button>
              </>
            )}
            {n.error && <div className="small finding-blocker">{n.error}</div>}
            {n.children.length > 0 && <NestedTree nodes={n.children} files={files} />}
          </div>
        );
      })}
    </div>
  );
}
