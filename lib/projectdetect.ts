// Project structure recognition + recursive nested-archive inspection.
//
// Complements lib/analyze.ts: analysis answers "what is in this package";
// this module answers "what kind of project is it, where do its sources,
// resources, test trees, build outputs and dependency jars live, and what is
// nested inside its archives (recursively, within configurable limits)".

import {
  parseCentralDirectory, extractArchive, DEFAULT_LIMITS,
  type SecurityLimits, checkArchiveSecurity,
} from "./zipinspect";
import { parseManifest, type PackageReport } from "./analyze";

export type ProjectLayout =
  | "maven" | "gradle" | "maven+gradle" | "source-tree"
  | "jar" | "wasm-app" | "mixed" | "unknown";

export interface ProjectStructure {
  layout: ProjectLayout;
  buildTool: "maven" | "gradle" | "maven+gradle" | null;
  hasSrcMainJava: boolean;
  hasSrcMainResources: boolean;
  hasTestSources: boolean;
  /** Directories that look like build output (build/, target/). */
  buildOutputDirs: string[];
  /** Directories holding dependency jars (lib/ style). */
  dependencyDirs: string[];
  /** Top-level package segments under src/main/java. */
  packageRoots: string[];
  sourceCount: number;
  resourceSourceCount: number;
}

export interface MavenCoordinates {
  groupId?: string;
  artifactId?: string;
  version?: string;
  packaging?: string;
  parent?: { groupId?: string; artifactId?: string; version?: string };
}

export interface ProjectBuildInfo {
  maven?: MavenCoordinates;
  gradleRootName?: string;
  gradleModules: string[];
}

function baseName(p: string): string {
  const i = p.lastIndexOf("/");
  return i >= 0 ? p.slice(i + 1) : p;
}

export function detectProjectStructure(paths: string[]): ProjectStructure {
  const hasPom = paths.some((p) => baseName(p) === "pom.xml");
  const hasGradle = paths.some((p) => /^build\.gradle(\.kts)?$/.test(baseName(p)) || /^settings\.gradle(\.kts)?$/.test(baseName(p)));
  const hasSrcMainJava = paths.some((p) => /(^|\/)src\/main\/java\//.test(p));
  const hasSrcMainResources = paths.some((p) => /(^|\/)src\/main\/resources\//.test(p));
  const hasTestSources = paths.some((p) => /(^|\/)src\/test\//.test(p));
  const hasSources = paths.some((p) => p.endsWith(".java"));
  const hasClasses = paths.some((p) => p.endsWith(".class"));
  const hasWasm = paths.some((p) => p.endsWith(".wasm"));
  const hasHtml = paths.some((p) => /\.html?$/i.test(p));

  const buildOutputDirs = [...new Set(paths
    .map((p) => p.match(/^(.+?\/(?:build|target))\//)?.[1])
    .filter((x): x is string => Boolean(x)))].sort();
  const dependencyDirs = [...new Set(paths
    .filter((p) => p.endsWith(".jar"))
    .map((p) => p.match(/^(.+?\/)?lib\//)?.[1])
    .filter((x): x is string => Boolean(x))
    .map((x) => x.replace(/\/$/, "")))].sort();

  const packageRoots = [...new Set(paths
    .map((p) => p.match(/(?:^|\/)src\/main\/java\/([^/]+)\//)?.[1])
    .filter((x): x is string => Boolean(x)))].sort();

  let layout: ProjectLayout = "unknown";
  if (hasWasm && hasHtml && !hasClasses) layout = "wasm-app";
  else if (hasPom && hasGradle) layout = "maven+gradle";
  else if (hasPom) layout = "maven";
  else if (hasGradle) layout = "gradle";
  else if (hasClasses && hasSources) layout = "mixed";
  else if (hasClasses) layout = "jar";
  else if (hasSources) layout = "source-tree";

  return {
    layout,
    buildTool: hasPom && hasGradle ? "maven+gradle" : hasPom ? "maven" : hasGradle ? "gradle" : null,
    hasSrcMainJava,
    hasSrcMainResources,
    hasTestSources,
    buildOutputDirs,
    dependencyDirs,
    packageRoots,
    sourceCount: paths.filter((p) => p.endsWith(".java")).length,
    resourceSourceCount: paths.filter((p) => /(^|\/)src\/(main|test)\/resources\//.test(p) && !p.endsWith(".java")).length,
  };
}

function tagText(xml: string, tag: string): string | undefined {
  return xml.match(new RegExp(`<${tag}>([^<]+)</${tag}>`))?.[1]?.trim();
}

export function parseBuildCoordinates(files: Map<string, Uint8Array>): ProjectBuildInfo {
  const info: ProjectBuildInfo = { gradleModules: [] };
  const dec = new TextDecoder();
  for (const [path, data] of files) {
    const base = baseName(path);
    if (base === "pom.xml") {
      const xml = dec.decode(data);
      const parentBlock = xml.match(/<parent>([\s\S]*?)<\/parent>/)?.[1];
      // Project coordinates are the first groupId/artifactId/version that are
      // NOT inside <parent> or <dependencies>; a simple, honest heuristic:
      const head = xml.split(/<dependencies>/)[0].replace(/<parent>[\s\S]*?<\/parent>/, " ");
      info.maven = {
        groupId: tagText(head, "groupId"),
        artifactId: tagText(head, "artifactId"),
        version: tagText(head, "version"),
        packaging: tagText(head, "packaging"),
        parent: parentBlock ? {
          groupId: tagText(parentBlock, "groupId"),
          artifactId: tagText(parentBlock, "artifactId"),
          version: tagText(parentBlock, "version"),
        } : undefined,
      };
    } else if (/^settings\.gradle(\.kts)?$/.test(base)) {
      const text = dec.decode(data);
      info.gradleRootName = text.match(/rootProject\.name\s*=\s*['"]([^'"]+)['"]/)?.[1];
      for (const m of text.matchAll(/include\s*\(?([^\n)]*)\)?/g)) {
        for (const q of m[1].matchAll(/['"]([^'"]+)['"]/g)) info.gradleModules.push(q[1]);
      }
    }
  }
  info.gradleModules = [...new Set(info.gradleModules)];
  return info;
}

// --- Recursive nested archive inspection --------------------------------------

export interface NestedNode {
  path: string;
  /** 0 = direct child of the uploaded package. */
  depth: number;
  size: number;
  classCount: number;
  mainClass: string | null;
  isJar: boolean;
  /** True when recursion stopped at the depth/node limit. */
  truncated: boolean;
  error?: string;
  children: NestedNode[];
}

const MAX_NODES = 64;

interface WalkCtx {
  limits: SecurityLimits;
  maxDepth: number;
  budget: { nodes: number };
}

function inspectOneArchive(path: string, data: Uint8Array, depth: number, ctx: WalkCtx): NestedNode {
  const node: NestedNode = {
    path, depth, size: data.length, classCount: 0, mainClass: null,
    isJar: path.toLowerCase().endsWith(".jar"), truncated: false, children: [],
  };
  ctx.budget.nodes++;
  let zip;
  try {
    zip = parseCentralDirectory(data);
  } catch (err) {
    node.error = err instanceof Error ? err.message : String(err);
    return node;
  }
  node.classCount = zip.entries.filter((e) => e.name.endsWith(".class")).length;
  const findings = checkArchiveSecurity(zip, ctx.limits);
  if (findings.some((f) => f.severity === "error")) {
    node.error = "rejected by archive security limits";
    return node;
  }
  if (depth >= ctx.maxDepth || ctx.budget.nodes >= MAX_NODES) {
    node.truncated = zip.entries.some((e) => /\.(jar|zip)$/i.test(e.name));
    // still surface the manifest Main-Class cheaply
    try {
      const mf = extractArchive(data, zip, (p) => p === "META-INF/MANIFEST.MF", ctx.limits).get("META-INF/MANIFEST.MF");
      if (mf) node.mainClass = parseManifest(new TextDecoder().decode(mf))["Main-Class"] ?? null;
    } catch { /* ignore */ }
    return node;
  }
  let sub: Map<string, Uint8Array>;
  try {
    sub = extractArchive(data, zip, (p, info) =>
      !info.isDirectory && info.uncompressedSize <= ctx.limits.maxEntryUncompressed &&
      (p.endsWith(".class") || /\.(jar|zip)$/i.test(p) || p.endsWith(".mf") || p === "META-INF/MANIFEST.MF"),
      ctx.limits);
  } catch (err) {
    node.error = err instanceof Error ? err.message : String(err);
    return node;
  }
  const mf = sub.get("META-INF/MANIFEST.MF");
  if (mf) node.mainClass = parseManifest(new TextDecoder().decode(mf))["Main-Class"] ?? null;
  for (const [childPath, childData] of sub) {
    if (!/\.(jar|zip)$/i.test(childPath)) continue;
    if (ctx.budget.nodes >= MAX_NODES) { node.truncated = true; break; }
    node.children.push(inspectOneArchive(childPath, childData, depth + 1, ctx));
  }
  return node;
}

/**
 * Recursively inspect archives nested inside the uploaded package's extracted
 * files. Depth- and node-limited, and every level re-runs the archive
 * security policy — a nested bomb is rejected like a top-level one.
 */
export function nestedArchiveTree(
  files: Map<string, Uint8Array>,
  opts: { limits?: SecurityLimits; maxDepth?: number } = {}
): NestedNode[] {
  const ctx: WalkCtx = {
    limits: opts.limits ?? DEFAULT_LIMITS,
    maxDepth: opts.maxDepth ?? 2,
    budget: { nodes: 0 },
  };
  const out: NestedNode[] = [];
  for (const [path, data] of files) {
    if (!/\.(jar|zip)$/i.test(path)) continue;
    out.push(inspectOneArchive(path, data, 0, ctx));
    if (ctx.budget.nodes >= MAX_NODES) break;
  }
  return out;
}

export function countNestedNodes(nodes: NestedNode[]): number {
  return nodes.reduce((n, node) => n + 1 + countNestedNodes(node.children), 0);
}

export interface ProjectInfo {
  structure: ProjectStructure;
  build: ProjectBuildInfo;
  nested: NestedNode[];
}

/** Full project-level picture for a finished PackageReport. */
export function projectInfoFromReport(report: PackageReport, limits?: SecurityLimits): ProjectInfo {
  const paths = report.zip ? report.zip.entries.map((e) => e.name) : [...report.files.keys()];
  return {
    structure: detectProjectStructure(paths),
    build: parseBuildCoordinates(report.files),
    nested: nestedArchiveTree(report.files, { limits }),
  };
}
