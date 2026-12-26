import type { EntityT, Finding, ModelT } from "@/components/views/types";

/** Finding object strings have different documented shapes in analysis.ts.
 * Never treat an unknown, multi-object or namespace/database finding as a
 * table name, and never infer identity from short names, prefixes or casing. */
type Shape = "entity" | "field" | "index" | "fk-columns";
const ENTITY = new Set(["PG-CONST-001", "PG-INDEX-001", "PG-INDEX-002", "PG-PERF-001", "PG-PERF-002", "PG-PERF-003", "PG-REL-001",
  "MY-ENGINE-001", "MY-CHARSET-001", "MG-VALID-001", "MG-INDEX-001", "MG-INDEX-002", "MG-PERF-001",
  "RD-TTL-001", "RD-TTL-002", "RD-TTL-003", "RD-SIZE-001", "RD-MEM-001", "RD-TYPE-001", "RD-NAME-001", "RD-STRUCT-001"]);
const FIELD = new Set(["PG-CONST-002", "PG-CONST-003", "PG-TYPE-001", "PG-TYPE-002", "PG-TYPE-003", "PG-TYPE-004", "PG-TYPE-020", "PG-SEC-001",
  "MG-DOC-001", "MG-DOC-002", "MG-DOC-003", "MG-DOC-004", "MG-INDEX-003", "MY-TYPE-010"]);
const INDEX = new Set(["PG-INDEX-004", "PG-INDEX-005", "PG-INDEX-006", "PG-INDEX-007"]);
function shapeOf(rule: string): Shape | null {
  // SQLite reuses this ID for a database-wide type-affinity finding and a
  // re-labeled field rule. Refuse the ambiguous shape, even if a database
  // name happens to equal a captured field path.
  if (rule === "SQLITE-TYPE-001") return null;
  // The shared relational rules are re-labeled for MySQL and SQLite.
  const canonical = rule.replace(/^(?:MY|SQLITE)-/, "PG-");
  if (ENTITY.has(rule) || ENTITY.has(canonical)) return "entity";
  if (FIELD.has(rule) || FIELD.has(canonical)) return "field";
  if (INDEX.has(canonical)) return "index";
  return canonical === "PG-INDEX-003" ? "fk-columns" : null;
}
export type FindingEntityLink = { status: "exact"; entityId: string; entityName: string } |
  { status: "unavailable"; reason: "unsupported" | "missing" | "ambiguous" };
export const unavailableFindingLink = (link: FindingEntityLink | undefined) => link?.status === "unavailable" && link.reason === "ambiguous"
  ? "Ambiguous captured object; no entity selected." : link?.status === "unavailable" && link.reason === "unsupported"
  ? "This finding does not identify a single supported captured entity." : "Exact captured entity is unavailable.";
function unique<T>(rows: readonly T[], match: (row: T) => boolean): T | null {
  let found: T | null = null;
  for (const row of rows) if (match(row)) { if (found !== null) return null; found = row; }
  return found;
}
export function uniqueFinding(findings: readonly Finding[], id: string): Finding | null {
  return id ? unique(findings, f => f.id === id) : null;
}
export function uniqueEntityById(model: ModelT | null, id: string): EntityT | null {
  return model && id ? unique(model.entities, e => e.id === id) : null;
}
export function uniqueEntityByName(model: ModelT | null, name: string): EntityT | null {
  const e = model && name ? unique(model.entities, e => e.name === name) : null;
  return e && uniqueEntityById(model, e.id) ? e : null;
}

/** Collect only requested exact shapes, one pass through model metadata. A
 * duplicate identifier, duplicate full name, or multiple matching targets is
 * refused. No string parsing, suffix matching, or guessed names. */
export function findingEntityLinks(model: ModelT | null, findings: readonly Finding[]): Map<string, FindingEntityLink> {
  const ids = new Map<string, number>();
  const wanted = new Map<Shape, Map<string, {count: number; entity: EntityT | null}>>();
  for (const f of findings) {
    ids.set(f.id, (ids.get(f.id) ?? 0) + 1);
    const shape = shapeOf(f.ruleId);
    if (!shape || !f.object) continue;
    const group = wanted.get(shape) ?? new Map();
    if (!group.has(f.object)) group.set(f.object, { count: 0, entity: null });
    wanted.set(shape, group);
  }
  const entityIds = new Map<string, number>(), names = new Map<string, number>();
  function add(shape: Shape, object: string, entity: EntityT) {
    const candidate = wanted.get(shape)?.get(object);
    if (candidate) { candidate.count++; candidate.entity = entity; }
  }
  for (const e of model?.entities ?? []) {
    entityIds.set(e.id, (entityIds.get(e.id) ?? 0) + 1);
    names.set(e.name, (names.get(e.name) ?? 0) + 1);
    add("entity", e.name, e);
    if (wanted.has("field")) for (const f of e.fields) add("field", `${e.name}.${f.name}`, e);
    if (wanted.has("index")) for (const i of e.indexes) add("index", `${e.name}.${i.name}`, e);
    if (wanted.has("fk-columns")) for (const c of e.constraints) if (c.kind === "foreign_key" && c.columns.length) add("fk-columns", `${e.name}.${c.columns.join(",")}`, e);
  }
  const links = new Map<string, FindingEntityLink>();
  for (const f of findings) {
    const shape = shapeOf(f.ruleId), candidate = shape ? wanted.get(shape)?.get(f.object) : undefined;
    const e = candidate?.entity;
    const ambiguous = !f.id || ids.get(f.id) !== 1 || (candidate?.count ?? 0) > 1 ||
      (!!e && (entityIds.get(e.id) !== 1 || names.get(e.name) !== 1));
    links.set(f.id, ambiguous ? { status: "unavailable", reason: "ambiguous" } : !shape ? { status: "unavailable", reason: "unsupported" } :
      !e?.id || !e.name ? { status: "unavailable", reason: "missing" } : { status: "exact", entityId: e.id, entityName: e.name });
  }
  return links;
}
export type ReviewTarget = { findingId: string; entityId: string; entityName: string; title: string; object: string };
export function reviewTarget(findings: readonly Finding[], links: Map<string, FindingEntityLink>, findingId: string): ReviewTarget | null {
  const f = uniqueFinding(findings, findingId), link = links.get(findingId);
  return f && link?.status === "exact" ? { findingId, entityId: link.entityId, entityName: link.entityName, title: f.title, object: f.object } : null;
}
export function chooseReviewTarget(model: ModelT | null, activeFindings: readonly Finding[], links: Map<string, FindingEntityLink>): ReviewTarget | null {
  if (!model) return null;
  const declared = new Set<string>();
  for (const rel of model.relationships) if (rel.provenance === "explicit" && rel.fromEntity !== rel.toEntity) {
    declared.add(rel.fromEntity); declared.add(rel.toEntity);
  }
  let fallback: ReviewTarget | null = null;
  for (const f of activeFindings) {
    const link=links.get(f.id);
    if(link?.status!=="exact") continue;
    const target={findingId:f.id,entityId:link.entityId,entityName:link.entityName,title:f.title,object:f.object};
    if (declared.has(target.entityName)) return target;
    fallback ??= target;
  }
  return fallback;
}
export type GuidedReview = { token: number; scope: string; target: ReviewTarget; findingRead: boolean; impactRead: boolean; artifactPrepared: boolean };
export type ReviewAction = { step: "finding" | "impact" | "artifact"; scope: string; token: number; targetId?: string };
export const reviewProgress = (review: GuidedReview) => Number(review.findingRead) + Number(review.impactRead) + Number(review.artifactPrepared);
/** Completion is explicit and ordered, never inferred from navigation, loaded
 * data, scan counts, triage counts, or a stale request finishing. */
export function acknowledgeReview(review: GuidedReview | null, action: ReviewAction): GuidedReview | null {
  if (!review || review.scope !== action.scope || review.token !== action.token) return review;
  if (action.step === "finding" && action.targetId === review.target.findingId) return { ...review, findingRead: true };
  if (action.step === "impact" && review.findingRead && action.targetId === review.target.entityId) return { ...review, impactRead: true };
  if (action.step === "artifact" && review.findingRead && review.impactRead) return { ...review, artifactPrepared: true };
  return review;
}
