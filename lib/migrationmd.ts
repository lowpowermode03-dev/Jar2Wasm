// Standalone migration-checklist markdown, generated from a finished
// analysis. This is the downloadable counterpart of the strategy-D
// MIGRATION_PLAN.md: same findings, but available straight from the
// Inspector before any conversion is attempted.

import type { PackageReport } from "./analyze";
import { cpClassName } from "./classfile";
import { API_DATABASE, classifyApi } from "./apidb";

export function buildMigrationMarkdown(report: PackageReport): string {
  const lines: string[] = [];
  lines.push(`# Migration checklist — ${report.fileName}`);
  lines.push("");
  lines.push(`- Kind: \`${report.kind}\``);
  lines.push(`- Java: ${report.javaVersion ?? "no class files"}`);
  lines.push(`- Entry point: ${report.mainClass ? `\`${report.mainClass}\` (${report.mainClassSource ?? "detected"})` : "none detected"}`);
  lines.push(`- Classes: ${report.classCount} · resources: ${report.resourceCount} · sources: ${report.sourceFiles.length}`);
  lines.push("");

  const blockers = report.apiFindings.filter((f) => f.severity === "blocker");
  const warnings = report.apiFindings.filter((f) => f.severity === "warning");

  if (blockers.length) {
    lines.push("## Blockers (must change before this can run as WebAssembly)");
    lines.push("");
    for (const f of blockers) {
      lines.push(`- [ ] **${f.category}** — \`${f.api}\``);
      lines.push(`  - Recommendation: ${f.recommendation}`);
      lines.push(`  - Affected: ${f.classes.join(", ")}`);
    }
    lines.push("");
  }

  if (warnings.length) {
    lines.push("## Warnings (behavior may differ)");
    lines.push("");
    for (const f of warnings) {
      lines.push(`- [ ] **${f.category}** — \`${f.api}\``);
      lines.push(`  - Recommendation: ${f.recommendation}`);
    }
    lines.push("");
  }

  // API-database view: areas referenced anywhere in constant pools.
  const referenced = new Set<string>();
  for (const cf of report.classes.values()) {
    for (let i = 1; i < cf.cp.length; i++) {
      const e = cf.cp[i];
      if (e && e.tag === 7) {
        try { referenced.add(cpClassName(cf, i)); } catch { /* ignore dangling entries */ }
      }
    }
  }
  const unsupported = [...referenced]
    .map((n) => ({ name: n, entry: classifyApi(n) }))
    .filter((x) => x.entry && x.entry.native === "unsupported");
  if (unsupported.length) {
    lines.push("## Unsupported API areas (compatibility database)");
    lines.push("");
    const byLabel = new Map<string, { count: number; e: (typeof API_DATABASE)[number]; names: string[] }>();
    for (const u of unsupported) {
      const e = u.entry!;
      const cur = byLabel.get(e.label) ?? { count: 0, e, names: [] };
      cur.count++;
      if (cur.names.length < 3) cur.names.push(u.name);
      byLabel.set(e.label, cur);
    }
    for (const { e, count, names } of [...byLabel.values()].sort((a, b) => b.count - a.count)) {
      lines.push(`- [ ] **${e.label}** (${count} referenced class${count === 1 ? "" : "es"}: ${names.join(", ")})`);
      lines.push(`  - ${e.note}`);
      if (e.replacement) lines.push(`  - Browser alternative: ${e.replacement}`);
      if (e.teavm !== "unsupported") lines.push(`  - TeaVM covers this area (${e.teavm}) — a local TeaVM build is a legitimate migration path.`);
    }
    lines.push("");
  }

  if (report.nativeLibraries.length) {
    lines.push("## Native libraries to rebuild or replace");
    lines.push("");
    for (const n of report.nativeLibraries) lines.push(`- [ ] \`${n}\` — rebuild for wasm32 (C/C++/Rust) or replace with a pure-Java implementation.`);
    lines.push("");
  }

  if (report.dependencies.length) {
    lines.push("## Declared dependencies (resolve before compiling)");
    lines.push("");
    for (const d of report.dependencies) {
      lines.push(`- [ ] \`${d.name}\`${d.version ? `@${d.version}` : ""} (${d.source}${d.scope ? `, ${d.scope}` : ""})`);
    }
    lines.push("");
  }

  if (!blockers.length && !warnings.length && !unsupported.length && !report.nativeLibraries.length) {
    lines.push("No blockers found by the current checks. The package may already convert — try strategy B in the converter.");
    lines.push("");
  }

  lines.push("---");
  lines.push("Generated locally by Jar2Wasm from archive/bytecode analysis. Nothing was uploaded.");
  return lines.join("\n");
}
