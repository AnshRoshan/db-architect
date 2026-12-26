/** Read-only, bounded dependency analysis over one already authorized captured
 * model. Relationship direction is referring entity -> referenced entity.
 * This is schema evidence, NOT observed data lineage or migration execution. */
export const IMPACT_MAX_ENTITIES = 3000;
export const IMPACT_MAX_RELATIONSHIPS = 12_000;
export const IMPACT_MAX_FIELDS = 200_000;
export const IMPACT_MAX_MAPPING_CHARS = 2_000_000;
export const IMPACT_MAX_DEPTH = 8;
export const IMPACT_MAX_REACHED = 240;
const MAX_DIRECT = 80;
const MAX_CYCLE_GROUPS = 12;
const MAX_CYCLE_MEMBERS = 24;
const MAX_BOUNDARIES = 32;
const MAX_COLUMN_PAIRS = 64;
const MAX_LABEL = 512;

type Capture = {
  scan: { id: string; projectId?: string; dataStoreId?: string | null; engine: string; status: string };
  version: { id?: string; scanId?: string; projectId?: string; model: { engine: string } } | null;
  store?: { id: string; engine?: string } | null;
};

/** Reject a stale asynchronous detail, mismatched version/store/engine or
 * non-terminal scan. A legacy unattached capture must explicitly have no store. */
export function selectedImpactSnapshot<T extends Capture>(detail: T | null, projectId: string, scanId: string): T | null {
  if (!projectId || !scanId || !detail || detail.scan.id !== scanId ||
    detail.scan.projectId !== projectId || !["completed", "partial"].includes(detail.scan.status) ||
    !detail.version?.id || detail.version.scanId !== scanId || detail.version.projectId !== projectId ||
    !detail.version.model || detail.version.model.engine !== detail.scan.engine) return null;
  if (detail.scan.dataStoreId === null) return detail.store == null ? detail : null;
  if (!detail.scan.dataStoreId || detail.store?.id !== detail.scan.dataStoreId || detail.store.engine !== detail.scan.engine) return null;
  return detail;
}

export type ImpactScope = { projectId: string; storeId: string | null; scanId: string; versionId: string; project: string; store: string; label?: string | null; version?: number | null; status: string };
export function impactScopeKey(scope: ImpactScope): string {
  return JSON.stringify([scope.projectId, scope.storeId, scope.scanId, scope.versionId]);
}
export type ImpactModel = {
  entities: { id: string; name: string; fields: { name: string }[] }[];
  relationships: { id: string; fromEntity: string; toEntity: string; fromColumns: string[]; toColumns: string[]; provenance: string }[];
  catalog?: { excludedNamespaces?: string[] };
  warnings?: string[];
};
export type ImpactEntity = { id: string; name: string };
export type ImpactEdge = {
  key: string; from: ImpactEntity; to: ImpactEntity;
  columns: { from: string; to: string }[];
  provenance: "explicit" | "inferred_schema" | "inferred_sample" | "user_confirmed";
};
export type ImpactPath = { entity: ImpactEntity; steps: ImpactEdge[]; hops: number };
export type ImpactDirection = "dependencies" | "dependents";
export type ImpactDirectionResult = { direct: ImpactEdge[]; directTotal: number; paths: ImpactPath[]; depthLimited: boolean; nodeLimited: boolean; directLimited: boolean };
export type ImpactIssueCode = "invalid_entity" | "ambiguous_entity" | "invalid_relationship" | "duplicate_relationship" | "ambiguous_relationship" | "missing_endpoint" | "ambiguous_endpoint" | "invalid_mapping" | "unknown_provenance";
export type ImpactBoundary = { code: ImpactIssueCode; from: ImpactEntity | null; to: ImpactEntity | null };
export type ImpactCycle = { members: ImpactEntity[]; memberCount: number; selfLoop: boolean };
export type ImpactResult =
  | { status: "unavailable"; reason: "invalid_model" | "capture_limit" | "ambiguous_selection" | "missing_selection" }
  | { status: "ready"; root: ImpactEntity; dependencies: ImpactDirectionResult; dependents: ImpactDirectionResult;
      inferred: ImpactEdge[]; inferredTotal: number;
      cycles: ImpactCycle[]; cycleCount: number;
      issues: Partial<Record<ImpactIssueCode, number>>; issueTotal: number; boundaries: ImpactBoundary[]; boundaryTotal: number;
      excludedNamespaces: number; captureWarnings: number; entities: number; declaredEdges: number };
type Node = ImpactEntity & { fields: Set<string>; repeatedFields: Set<string> };
type Candidate = { edge: ImpactEdge; id: string };
const label = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= MAX_LABEL;
const cmp = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const view = (n: ImpactEntity): ImpactEntity => ({ id: n.id, name: n.name });
const knownProvenance = new Set(["explicit", "inferred_schema", "inferred_sample", "user_confirmed"]);
function bump(counts: Map<string, number>, key: string) { counts.set(key, (counts.get(key) ?? 0) + 1); }
function validColumns(values: unknown, node: Node): values is string[] {
  return Array.isArray(values) && values.length > 0 && values.length <= MAX_COLUMN_PAIRS &&
    new Set(values).size === values.length && values.every(v => label(v) && node.fields.has(v) && !node.repeatedFields.has(v));
}
type Graph = { out: Map<string, ImpactEdge[]>; in: Map<string, ImpactEdge[]> };
function next(edge: ImpactEdge, direction: ImpactDirection) { return direction === "dependencies" ? edge.to : edge.from; }
function graphEdges(graph: Graph, name: string, direction: ImpactDirection) { return (direction === "dependencies" ? graph.out : graph.in).get(name) ?? []; }

/** Bounded BFS, sorted stable adjacency and one shortest declared path per
 * distinct entity. Revisits do not falsely imply cycles. Self edges are shown
 * in direct mappings but never count the selected root as another entity. */
function traverse(graph: Graph, root: ImpactEntity, direction: ImpactDirection): ImpactDirectionResult {
  const direct = graphEdges(graph, root.name, direction);
  const paths: ImpactPath[] = [];
  const visited = new Set([root.name]);
  const queue: { name: string; steps: ImpactEdge[] }[] = [{ name: root.name, steps: [] }];
  let depthLimited = false, nodeLimited = false;
  for (let i = 0; i < queue.length; i++) {
    const entry = queue[i];
    for (const edge of graphEdges(graph, entry.name, direction)) {
      const entity = next(edge, direction);
      if (visited.has(entity.name)) continue;
      if (entry.steps.length >= IMPACT_MAX_DEPTH) { depthLimited = true; continue; }
      if (paths.length >= IMPACT_MAX_REACHED) { nodeLimited = true; continue; }
      visited.add(entity.name);
      const steps = [...entry.steps, edge];
      paths.push({ entity, steps, hops: steps.length });
      queue.push({ name: entity.name, steps });
    }
  }
  return { direct: direct.slice(0, MAX_DIRECT), directTotal: direct.length, directLimited: direct.length > MAX_DIRECT, paths, depthLimited, nodeLimited };
}

/** Iterative Kosaraju SCC over validated declared edges, not an inferred
 * revisit/diamond. This detects length >2 cycles and explicit self-loops.
 * Only groups intersecting the bounded traversed neighborhood are reported. */
function cycleGroups(graph: Graph, nodes: Map<string, Node>, reachable: Set<string>) {
  const visited = new Set<string>(), finish: string[] = [];
  for (const name of [...nodes.keys()].sort(cmp)) {
    if (visited.has(name)) continue;
    visited.add(name);
    const stack: { name: string; index: number }[] = [{ name, index: 0 }];
    while (stack.length) {
      const top = stack[stack.length - 1];
      const edges = graph.out.get(top.name) ?? [];
      if (top.index === edges.length) { finish.push(top.name); stack.pop(); continue; }
      const target = edges[top.index++].to.name;
      if (!visited.has(target)) { visited.add(target); stack.push({ name: target, index: 0 }); }
    }
  }
  visited.clear();
  const groups: ImpactCycle[] = [];
  let count = 0;
  for (let i = finish.length - 1; i >= 0; i--) {
    const name = finish[i];
    if (visited.has(name)) continue;
    const members = [name]; visited.add(name);
    for (let j = 0; j < members.length; j++) {
      for (const edge of graph.in.get(members[j]) ?? []) {
        if (!visited.has(edge.from.name)) { visited.add(edge.from.name); members.push(edge.from.name); }
      }
    }
    const selfLoop = members.some(m => (graph.out.get(m) ?? []).some(e => e.to.name === m));
    if ((members.length > 1 || selfLoop) && members.some(m => reachable.has(m))) {
      count++;
      if (groups.length < MAX_CYCLE_GROUPS) groups.push({ members: members.sort(cmp).slice(0, MAX_CYCLE_MEMBERS).map(m => view(nodes.get(m)!)), memberCount: members.length, selfLoop });
    }
  }
  return { groups, count };
}

export function analyzeDependencyImpact(model: ImpactModel, selected: ImpactEntity): ImpactResult {
  if (!model || !Array.isArray(model.entities) || !Array.isArray(model.relationships)) return { status: "unavailable", reason: "invalid_model" };
  if (model.entities.length > IMPACT_MAX_ENTITIES || model.relationships.length > IMPACT_MAX_RELATIONSHIPS) return { status: "unavailable", reason: "capture_limit" };
  const issues: Partial<Record<ImpactIssueCode, number>> = {};
  const boundaries: ImpactBoundary[] = [];
  const issue = (code: ImpactIssueCode, from: ImpactEntity | null = null, to: ImpactEntity | null = null) => {
    issues[code] = (issues[code] ?? 0) + 1;
    // Bounded by input relationships. Only resolved authorized endpoints.
    if (from || to) boundaries.push({ code, from: from ? view(from) : null, to: to ? view(to) : null });
  };
  const nameCounts = new Map<string, number>(), idCounts = new Map<string, number>();
  let totalFields = 0;
  for (const e of model.entities) {
    if (e && label(e.name)) bump(nameCounts, e.name);
    if (e && label(e.id)) bump(idCounts, e.id);
    if (e && Array.isArray(e.fields)) totalFields += e.fields.length;
    if (totalFields > IMPACT_MAX_FIELDS) return { status: "unavailable", reason: "capture_limit" };
  }
  const nodes = new Map<string, Node>(), ambiguous = new Set<string>(), malformed = new Set<string>();
  for (const e of model.entities) {
    if (!e || !label(e.name) || !label(e.id) || !Array.isArray(e.fields)) {
      issue("invalid_entity"); if (e && label(e.name)) malformed.add(e.name); continue;
    }
    if (nameCounts.get(e.name) !== 1 || idCounts.get(e.id) !== 1) {
      ambiguous.add(e.name); issue("ambiguous_entity"); continue;
    }
    const fields = new Set<string>(), repeatedFields = new Set<string>();
    for (const f of e.fields) {
      if (!f || !label(f.name)) continue;
      if (fields.has(f.name)) repeatedFields.add(f.name);
      fields.add(f.name);
    }
    nodes.set(e.name, { id: e.id, name: e.name, fields, repeatedFields });
  }
  if (!selected || !label(selected.name) || !label(selected.id)) return { status: "unavailable", reason: "missing_selection" };
  if (ambiguous.has(selected.name) || (nameCounts.get(selected.name) ?? 0) > 1 || (idCounts.get(selected.id) ?? 0) > 1)
    return { status: "unavailable", reason: "ambiguous_selection" };
  const chosen = nodes.get(selected.name);
  if (!chosen || chosen.id !== selected.id) return { status: "unavailable", reason: "missing_selection" };
  const root = view(chosen);
  // First identify duplicate IDs (including malformed entries) conservatively.
  const relationIds = new Map<string, number>();
  for (const r of model.relationships) if (r && label(r.id)) bump(relationIds, r.id);
  const candidates: Candidate[] = [];
  let mappingChars = 0;
  for (const r of model.relationships) {
    const from = r && label(r.fromEntity) ? nodes.get(r.fromEntity) ?? null : null;
    const to = r && label(r.toEntity) ? nodes.get(r.toEntity) ?? null : null;
    if (!r || !label(r.id) || !label(r.fromEntity) || !label(r.toEntity)) { issue("invalid_relationship", from, to); continue; }
    if ((relationIds.get(r.id) ?? 0) !== 1) { issue("ambiguous_relationship", from, to); continue; }
    if (!knownProvenance.has(r.provenance)) { issue("unknown_provenance", from, to); continue; }
    if (!from || !to) {
      issue(ambiguous.has(r.fromEntity) || ambiguous.has(r.toEntity) || (nameCounts.get(r.fromEntity) ?? 0) > 1 || (nameCounts.get(r.toEntity) ?? 0) > 1 ? "ambiguous_endpoint" :
        malformed.has(r.fromEntity) || malformed.has(r.toEntity) ? "invalid_entity" : "missing_endpoint", from, to);
      continue;
    }
    if (!validColumns(r.fromColumns, from) || !validColumns(r.toColumns, to) || r.fromColumns.length !== r.toColumns.length) {
      issue("invalid_mapping", from, to); continue;
    }
    const key = JSON.stringify([from.name, r.fromColumns, to.name, r.toColumns, r.provenance]);
    mappingChars += key.length;
    if (mappingChars > IMPACT_MAX_MAPPING_CHARS) return { status: "unavailable", reason: "capture_limit" };
    candidates.push({ id: r.id, edge: { key, from: view(from), to: view(to), columns: r.fromColumns.map((f, i) => ({ from: f, to: r.toColumns[i] })), provenance: r.provenance as ImpactEdge["provenance"] } });
  }
  candidates.sort((a, b) => cmp(a.edge.key, b.edge.key) || cmp(a.id, b.id));
  const graph: Graph = { out: new Map(), in: new Map() }, inferred: ImpactEdge[] = [];
  const seen = new Set<string>();
  let declaredEdges = 0;
  for (const { edge } of candidates) {
    if (seen.has(edge.key)) { issue("duplicate_relationship", edge.from, edge.to); continue; }
    seen.add(edge.key);
    if (edge.provenance !== "explicit") {
      if (edge.from.name === root.name || edge.to.name === root.name) inferred.push(edge);
      continue;
    }
    declaredEdges++;
    const out = graph.out.get(edge.from.name) ?? []; out.push(edge); graph.out.set(edge.from.name, out);
    const incoming = graph.in.get(edge.to.name) ?? []; incoming.push(edge); graph.in.set(edge.to.name, incoming);
  }
  for (const list of graph.out.values()) list.sort((a, b) => cmp(a.to.name, b.to.name) || cmp(a.key, b.key));
  for (const list of graph.in.values()) list.sort((a, b) => cmp(a.from.name, b.from.name) || cmp(a.key, b.key));
  const dependencies = traverse(graph, root, "dependencies"), dependents = traverse(graph, root, "dependents");
  const reachable = new Set([root.name, ...dependencies.paths.map(p => p.entity.name), ...dependents.paths.map(p => p.entity.name)]);
  const localBoundaries = boundaries.filter(x => (x.from && reachable.has(x.from.name)) || (x.to && reachable.has(x.to.name)))
    .sort((a, b) => cmp(a.from?.name ?? "", b.from?.name ?? "") || cmp(a.to?.name ?? "", b.to?.name ?? "") || cmp(a.code, b.code));
  const cycles = cycleGroups(graph, nodes, reachable);
  return {
    status: "ready", root, dependencies, dependents, inferred: inferred.slice(0, MAX_DIRECT), inferredTotal: inferred.length,
    cycles: cycles.groups, cycleCount: cycles.count, issues, issueTotal: Object.values(issues).reduce((total, count) => total + count, 0),
    boundaries: localBoundaries.slice(0, MAX_BOUNDARIES), boundaryTotal: localBoundaries.length,
    excludedNamespaces: Array.isArray(model.catalog?.excludedNamespaces) ? model.catalog.excludedNamespaces.length : 0,
    captureWarnings: Array.isArray(model.warnings) ? model.warnings.length : 0,
    entities: nodes.size, declaredEdges,
  };
}
