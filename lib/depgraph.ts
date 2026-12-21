// Class dependency graph.
//
// Edges come from constant-pool Class entries (type references) and
// method/field refs. Internal classes link to each other; external (JDK or
// missing) classes are counted as referenced nodes so the UI can show what
// the package depends on beyond itself.

import { cpClassName, cpRef, type ClassFile } from "./classfile";

export interface DepNode {
  name: string;
  internal: boolean;
  /** Number of distinct classes referencing this node. */
  referencedBy: number;
  /** Number of distinct classes this node references (internal edges only). */
  references: number;
}

export interface DepEdge { from: string; to: string }

export interface DepGraph {
  nodes: DepNode[];
  edges: DepEdge[];
  /** True when the node list was capped for display. */
  truncated: boolean;
  internalClassCount: number;
  externalReferenceCount: number;
}

export interface DepGraphOptions {
  maxNodes?: number;
}

export function buildDependencyGraph(
  classes: Map<string, ClassFile>,
  opts: DepGraphOptions = {}
): DepGraph {
  const maxNodes = opts.maxNodes ?? 140;
  const internal = new Set(classes.keys());
  const edgeSet = new Set<string>();
  const edges: DepEdge[] = [];
  const referencedBy = new Map<string, Set<string>>();
  const references = new Map<string, Set<string>>();
  const externalRefs = new Map<string, Set<string>>();

  const addRef = (map: Map<string, Set<string>>, key: string, val: string) => {
    let s = map.get(key);
    if (!s) { s = new Set(); map.set(key, s); }
    s.add(val);
  };

  for (const [name, cf] of classes) {
    for (let i = 1; i < cf.cp.length; i++) {
      const e = cf.cp[i];
      if (!e) continue;
      let target: string | null = null;
      if (e.tag === 7) {
        target = cpClassName(cf, i);
      } else if (e.tag === 10 || e.tag === 11) {
        try { target = cpRef(cf, i).owner; } catch { target = null; }
      }
      if (!target || target === name) continue;
      if (internal.has(target)) {
        const key = `${name}\u0000${target}`;
        if (!edgeSet.has(key)) {
          edgeSet.add(key);
          edges.push({ from: name, to: target });
        }
        addRef(referencedBy, target, name);
        addRef(references, name, target);
      } else {
        addRef(externalRefs, target, name);
      }
    }
  }

  const internalNodes: DepNode[] = [...internal].sort().map((name) => ({
    name,
    internal: true,
    referencedBy: referencedBy.get(name)?.size ?? 0,
    references: references.get(name)?.size ?? 0,
  }));
  const externalNodes: DepNode[] = [...externalRefs.entries()]
    .map(([name, froms]) => ({ name, internal: false, referencedBy: froms.size, references: 0 }))
    .sort((a, b) => b.referencedBy - a.referencedBy || a.name.localeCompare(b.name));

  let nodes = [...internalNodes, ...externalNodes];
  let truncated = false;
  if (nodes.length > maxNodes) {
    truncated = true;
    // Keep: every internal class fitting the budget (sorted by degree), then
    // the most-referenced externals. Deterministic.
    const internalByDegree = [...internalNodes].sort((a, b) =>
      (b.referencedBy + b.references) - (a.referencedBy + a.references) || a.name.localeCompare(b.name));
    const keepInternal = new Set(internalByDegree.slice(0, Math.floor(maxNodes * 0.7)).map((n) => n.name));
    const kept: DepNode[] = [];
    const budgetForExternal = maxNodes - keepInternal.size;
    let externalTaken = 0;
    for (const n of nodes) {
      if (n.internal) {
        if (keepInternal.has(n.name)) kept.push(n);
      } else if (externalTaken < budgetForExternal) {
        kept.push(n);
        externalTaken++;
      }
    }
    nodes = kept;
  }

  const shown = new Set(nodes.map((n) => n.name));
  const shownEdges = edges.filter((e) => shown.has(e.from) && shown.has(e.to));

  return {
    nodes,
    edges: shownEdges,
    truncated,
    internalClassCount: internal.size,
    externalReferenceCount: externalRefs.size,
  };
}
