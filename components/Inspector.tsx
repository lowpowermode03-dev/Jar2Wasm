"use client";

import { Fragment, useMemo, useState } from "react";
import type { PackageReport } from "@/lib/analyze";
import { cpClassName, type ClassFile } from "@/lib/classfile";
import { formatBytes } from "@/lib/zipinspect";
import { summarizeApiSupport } from "@/lib/apidb";
import { buildDependencyGraph } from "@/lib/depgraph";
import { summarizeClass, instructionInventory, accessWords } from "@/lib/classinfo";
import {
  detectProjectStructure, parseBuildCoordinates, nestedArchiveTree, countNestedNodes,
  type NestedNode,
} from "@/lib/projectdetect";

const TABS = ["Overview", "Manifest", "Classes", "API surface", "Dependencies", "Structure", "Nested archives"] as const;
type Tab = (typeof TABS)[number];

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

export function Inspector({ report }: { report: PackageReport }) {
  const [tab, setTab] = useState<Tab>("Overview");
  const [expanded, setExpanded] = useState<string | null>(null);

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

  const classSummaries = useMemo(() => [...report.classes.values()].map(summarizeClass), [report]);
  const externalTop = useMemo(
    () => graph.nodes.filter((n) => !n.internal).sort((x, y) => y.referencedBy - x.referencedBy).slice(0, 30),
    [graph],
  );

  return (
    <div>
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
          </button>
        ))}
      </div>

      {tab === "Overview" && (
        <table className="facts"><tbody>
          <tr><th>Kind</th><td className="mono">{report.kind}</td></tr>
          <tr><th>Layout</th><td className="mono">{structure.layout}{structure.buildTool ? ` · build tool: ${structure.buildTool}` : ""}</td></tr>
          <tr><th>Java / bytecode</th><td>{report.javaVersion ?? "no class files"}{report.bytecodeVersions.length ? ` — ${report.bytecodeVersions.map((v) => `${v.label} (major ${v.major}) ×${v.count}`).join(", ")}` : ""}</td></tr>
          <tr><th>Entry point</th><td>{report.mainClass ? <><span className="mono">{report.mainClass}</span> <span className="faint">(from {report.mainClassSource})</span></> : <span className="muted">none detected</span>}</td></tr>
          <tr><th>Contents</th><td>{report.classCount} class(es) · {report.resourceCount} resource(s) · {report.sourceFiles.length} source file(s) · {report.nestedArchives.length} nested archive(s) · {report.nativeLibraries.length} native lib(s) · {report.wasmAssets.length} WASM asset(s)</td></tr>
          <tr><th>API blockers / warnings</th><td>{report.apiFindings.filter((f) => f.severity === "blocker").length} blocker(s) · {report.apiFindings.filter((f) => f.severity === "warning").length} warning(s)</td></tr>
          <tr><th>Security</th><td>{report.securityOk ? <span className="badge badge-ok">archive checks passed</span> : <span className="badge badge-err">archive rejected — see analysis</span>}</td></tr>
          {report.summary.length > 0 && <tr><th>Summary</th><td className="small muted">{report.summary.join(" · ")}</td></tr>}
        </tbody></table>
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
            </div>
            {inventory.refused.length > 0 && (
              <div className="banner banner-err" style={{ marginBottom: 12 }}>
                <strong>Refused opcode families present:</strong>{" "}
                {inventory.refused.map((r) => `${r.opcode} ×${r.count} (${r.classes.join(", ")})`).join(" · ")}.
                The translator refuses these with precise reasons instead of emitting wrong code.
              </div>
            )}
            <p className="small muted" style={{ margin: "0 0 10px" }}>
              Most frequent: {inventory.byOpcode.slice(0, 12).map((o) => <span key={o.opcode} className="badge" style={{ marginRight: 4, marginBottom: 4 }}>{o.opcode} ×{o.count}</span>)}
            </p>
            <div className="card" style={{ padding: 0, overflow: "hidden", marginTop: 10 }}>
              <table className="tbl">
                <thead><tr><th>Class</th><th>Access</th><th>Extends</th><th>Bytecode</th><th>Methods</th><th>Instructions</th><th>Source file</th></tr></thead>
                <tbody>
                  {classSummaries.map((cs) => (
                    <Fragment key={cs.name}>
                      <tr key={cs.name} onClick={() => setExpanded(expanded === cs.name ? null : cs.name)} style={{ cursor: "pointer" }} title="Click to expand members">
                        <td className="mono small" style={{ fontWeight: 600 }}>{cs.name}{expanded === cs.name ? " ▾" : " ›"}</td>
                        <td className="small">{cs.access}</td>
                        <td className="mono small muted">{cs.superName ?? "—"}</td>
                        <td className="small muted">major {cs.majorVersion}</td>
                        <td className="small">{cs.methods.length}</td>
                        <td className="small">{cs.totalInstructions}</td>
                        <td className="mono small faint">{cs.sourceFile ?? "—"}</td>
                      </tr>
                      {expanded === cs.name && (
                        <tr key={`${cs.name}-detail`}>
                          <td colSpan={7} style={{ background: "var(--panel)" }}>
                            <div className="grid2">
                              <div>
                                <div className="small" style={{ fontWeight: 600, marginBottom: 4 }}>Methods</div>
                                <div className="kv-list mono small">
                                  {cs.methods.map((m, i) => (
                                    <div key={i}>
                                      <span className={m.isNative ? "finding-blocker" : ""}>{m.access} {m.name}{m.descriptor}</span>
                                      <span className="faint"> — {m.instructionCount} instr{m.isNative ? " · native" : ""}{m.isAbstract ? " · abstract" : ""}</span>
                                    </div>
                                  ))}
                                  {cs.methods.length === 0 && <span className="muted">none</span>}
                                </div>
                              </div>
                              <div>
                                <div className="small" style={{ fontWeight: 600, marginBottom: 4 }}>Fields ({cs.fields.length}) · interfaces ({cs.interfaces.length})</div>
                                <div className="kv-list mono small">
                                  {cs.interfaces.map((it) => <div key={it}><span className="faint">implements</span> {it}</div>)}
                                  {cs.fields.map((f, i) => <div key={i}>{f.access} {f.name}: <span className="muted">{f.descriptor}</span></div>)}
                                  {cs.fields.length === 0 && cs.interfaces.length === 0 && <span className="muted">none</span>}
                                </div>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="small faint" style={{ marginTop: 8 }}>Click a class row to expand its members. Access flags: {accessWords(0x1).join(", ")} = public bit shown first per member.</p>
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
          ) : (
            <p className="muted">No unsupported JDK areas referenced. Note the database classifies by constant-pool references; runtime-only reflective use would not appear here (and is itself unsupported).</p>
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
        </tbody></table>
      )}

      {tab === "Nested archives" && (
        nestedCount === 0 ? (
          <p className="muted">No nested .jar/.war/.ear/.zip archives inside this package. {report.nestedArchives.length > 0 && `(${report.nestedArchives.length} listed at depth 0 by the analyzer.)`}</p>
        ) : (
          <>
            <p className="small muted" style={{ marginTop: 0 }}>
              Recursive inspection (depth ≤ 2, every level re-scanned with the same archive-security policy).
              {nestedCount} archive(s) found inside the package.
            </p>
            <NestedTree nodes={nested} />
          </>
        )
      )}
    </div>
  );
}

function NestedTree({ nodes }: { nodes: NestedNode[] }) {
  return (
    <div className="kv-list" style={{ gap: 6 }}>
      {nodes.map((n) => (
        <div key={n.path}>
          <span className="mono small" style={{ fontWeight: 600 }}>{"  ".repeat(n.depth)}{n.path}</span>
          <span className="small faint">
            {" "}· {formatBytes(n.size)} · {n.classCount} class(es){n.mainClass ? ` · main ${n.mainClass}` : ""}{n.truncated ? " · truncated (limit)" : ""}
          </span>
          {n.error && <div className="small finding-blocker">{n.error}</div>}
          {n.children.length > 0 && <NestedTree nodes={n.children} />}
        </div>
      ))}
    </div>
  );
}
