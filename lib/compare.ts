// Archive / project comparison.
//
// Works on "report summaries" — a duck-typed projection that accepts both a
// live PackageReport (classes as a Map) and the serializable JSON stored in
// generated projects (diagnostics/compatibility-report.json, classes as a
// string array). That lets the UI compare two uploads, two history entries'
// source packages, or two stored projects' diagnostics with the same code.

export interface ReportSummary {
  fileName: string;
  kind: string;
  javaVersion: string | null;
  mainClass: string | null;
  classCount: number;
  classes: string[];
  resources: string[];
  dependencies: { name: string; version?: string; scope?: string }[];
  nativeLibraries: string[];
  wasmAssets: { path: string; valid: boolean }[];
  nestedArchives: { path: string }[];
  sourceFiles: string[];
  buildFiles: string[];
  securityOk: boolean;
  blockerCount: number;
}

/** Accepts a PackageReport or its serializable JSON twin. */
export function summarizeReportLike(r: Record<string, unknown>): ReportSummary {
  const classesRaw = (r as { classes?: unknown }).classes;
  const classes: string[] = classesRaw instanceof Map
    ? [...(classesRaw as Map<string, unknown>).keys()].sort()
    : Array.isArray(classesRaw) ? [...(classesRaw as string[])].sort() : [];
  const resourcesRaw = (r as { resources?: unknown }).resources;
  const resources: string[] = Array.isArray(resourcesRaw)
    ? (resourcesRaw as ({ path: string } | string)[]).map((x) => (typeof x === "string" ? x : x.path)).sort()
    : [];
  const deps = ((r as { dependencies?: unknown }).dependencies ?? []) as ReportSummary["dependencies"];
  const wasmAssets = ((r as { wasmAssets?: unknown }).wasmAssets ?? []) as ReportSummary["wasmAssets"];
  const findings = ((r as { apiFindings?: unknown }).apiFindings ?? []) as { severity?: string }[];
  return {
    fileName: String((r as { fileName?: unknown }).fileName ?? ""),
    kind: String((r as { kind?: unknown }).kind ?? "unknown"),
    javaVersion: ((r as { javaVersion?: unknown }).javaVersion as string | null) ?? null,
    mainClass: ((r as { mainClass?: unknown }).mainClass as string | null) ?? null,
    classCount: typeof (r as { classCount?: unknown }).classCount === "number"
      ? (r as { classCount: number }).classCount : classes.length,
    classes,
    resources,
    dependencies: deps.map((d) => ({ name: d.name, version: d.version, scope: d.scope })),
    nativeLibraries: [...(((r as { nativeLibraries?: unknown }).nativeLibraries ?? []) as string[])].sort(),
    wasmAssets: wasmAssets.map((w) => ({ path: w.path, valid: Boolean(w.valid) })),
    nestedArchives: (((r as { nestedArchives?: unknown }).nestedArchives ?? []) as { path: string }[]).map((n) => ({ path: n.path })),
    sourceFiles: [...(((r as { sourceFiles?: unknown }).sourceFiles ?? []) as string[])].sort(),
    buildFiles: [...(((r as { buildFiles?: unknown }).buildFiles ?? []) as string[])].sort(),
    securityOk: ((r as { securityOk?: unknown }).securityOk as boolean | undefined) ?? true,
    blockerCount: findings.filter((f) => f.severity === "blocker").length,
  };
}

export interface MetadataDiff { field: string; a: string; b: string }

export interface ArchiveDiff {
  classesAdded: string[];
  classesRemoved: string[];
  classesCommon: number;
  resourcesAdded: string[];
  resourcesRemoved: string[];
  sourcesAdded: string[];
  sourcesRemoved: string[];
  depsAdded: { name: string; version?: string }[];
  depsRemoved: { name: string; version?: string }[];
  depsVersionChanged: { name: string; a?: string; b?: string }[];
  nativeAdded: string[];
  nativeRemoved: string[];
  metadata: MetadataDiff[];
}

function setDiff(a: string[], b: string[]): { added: string[]; removed: string[]; common: number } {
  const sa = new Set(a), sb = new Set(b);
  return {
    added: [...sb].filter((x) => !sa.has(x)).sort(),
    removed: [...sa].filter((x) => !sb.has(x)).sort(),
    common: [...sa].filter((x) => sb.has(x)).length,
  };
}

export function compareSummaries(a: ReportSummary, b: ReportSummary): ArchiveDiff {
  const cls = setDiff(a.classes, b.classes);
  const res = setDiff(a.resources, b.resources);
  const src = setDiff(a.sourceFiles, b.sourceFiles);
  const nat = setDiff(a.nativeLibraries, b.nativeLibraries);

  const nameKey = (d: { name: string }) => d.name;
  const aDeps = new Map(a.dependencies.map((d) => [nameKey(d), d]));
  const bDeps = new Map(b.dependencies.map((d) => [nameKey(d), d]));
  const depsAdded = [...bDeps.values()].filter((d) => !aDeps.has(d.name))
    .map((d) => ({ name: d.name, version: d.version })).sort((x, y) => x.name.localeCompare(y.name));
  const depsRemoved = [...aDeps.values()].filter((d) => !bDeps.has(d.name))
    .map((d) => ({ name: d.name, version: d.version })).sort((x, y) => x.name.localeCompare(y.name));
  const depsVersionChanged: { name: string; a?: string; b?: string }[] = [];
  for (const [name, da] of aDeps) {
    const db = bDeps.get(name);
    if (db && da.version !== db.version) depsVersionChanged.push({ name, a: da.version, b: db.version });
  }
  depsVersionChanged.sort((x, y) => x.name.localeCompare(y.name));

  const metadata: MetadataDiff[] = [];
  const meta = (field: string, va: unknown, vb: unknown) => {
    const sa = va === null || va === undefined ? "—" : String(va);
    const sb = vb === null || vb === undefined ? "—" : String(vb);
    if (sa !== sb) metadata.push({ field, a: sa, b: sb });
  };
  meta("Kind", a.kind, b.kind);
  meta("Java version", a.javaVersion, b.javaVersion);
  meta("Main-Class", a.mainClass, b.mainClass);
  meta("Class count", a.classCount, b.classCount);
  meta("WASM assets", a.wasmAssets.map((w) => w.path).join(", ") || "none", b.wasmAssets.map((w) => w.path).join(", ") || "none");
  meta("Nested archives", a.nestedArchives.length, b.nestedArchives.length);
  meta("API blockers", a.blockerCount, b.blockerCount);
  meta("Security", a.securityOk ? "ok" : "rejected", b.securityOk ? "ok" : "rejected");

  return {
    classesAdded: cls.added,
    classesRemoved: cls.removed,
    classesCommon: cls.common,
    resourcesAdded: res.added,
    resourcesRemoved: res.removed,
    sourcesAdded: src.added,
    sourcesRemoved: src.removed,
    depsAdded,
    depsRemoved,
    depsVersionChanged,
    nativeAdded: nat.added,
    nativeRemoved: nat.removed,
    metadata,
  };
}
