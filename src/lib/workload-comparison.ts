/**
 * Conservative comparison of two already sanitized EXPLAIN projections.
 * No raw plans, filenames, SQL, queries, timestamps or external provenance.
 * Shared capture identity is a comparison context, not proof of source or
 * equivalence. Only a unique, exactly bound known scan can be paired.
 */
import { WorkloadPlanError, type PlanNode, type PlanReport, type WorkloadScope } from "./workload-plan";

export function importedInScope(report: PlanReport | null, scope: WorkloadScope | null): report is PlanReport {
  const captured = report?.scope;
  return !!report && report.origin === "imported" && !!captured && !!scope &&
    ["completed", "partial"].includes(scope.status) && ["completed", "partial"].includes(captured.status) &&
    !!scope.projectId && !!scope.storeId && !!scope.scanId && !!scope.versionId &&
    captured.projectId === scope.projectId && captured.storeId === scope.storeId &&
    captured.scanId === scope.scanId && captured.versionId === scope.versionId;
}

export type ComparisonMetric = {
  label: string;
  unit: string;
  a: number | null;
  b: number | null;
  /** B minus A, not a measured improvement or benchmark. */
  delta: number | null;
  unavailable: "missing" | "not_executed" | null;
};

function metric(label: string, unit: string, a: number | null | undefined, b: number | null | undefined, executed = true): ComparisonMetric {
  const av = a ?? null, bv = b ?? null;
  return {
    label, unit, a: av, b: bv,
    delta: av !== null && bv !== null && executed ? bv - av : null,
    unavailable: !executed ? "not_executed" : av === null || bv === null ? "missing" : null,
  };
}

export type UnpairedReason =
  | "unsupported_operator" | "not_scan" | "unsupported_scan" | "missing_schema" | "unmatched_relation" | "ambiguous_relation"
  | "no_relation" | "unsupported_relation_kind" | "repeated_relation" | "no_counterpart" | "different_identity";
export type UnpairedOperator = { node: PlanNode; reason: UnpairedReason };
export type ScanPair = {
  a: PlanNode;
  b: PlanNode;
  // Both nodes have the same exact captured entity; this does not prove the
  // same underlying query, predicate, scan direction, role or planner settings.
  entityName: string;
};
export type WorkloadComparison = {
  estimates: ComparisonMetric[];
  runtime: ComparisonMetric[];
  pairs: ScanPair[];
  onlyA: UnpairedOperator[];
  onlyB: UnpairedOperator[];
};

/** Count all exact entity bindings, including unsupported/non-scan nodes;
 * repeated entities make correspondence uncertain even with one known scan. */
function byEntity(report: PlanReport) {
  const result = new Map<string, PlanNode[]>();
  for (const node of report.nodes) {
    if (node.binding.status !== "matched") continue;
    const id = node.binding.entityId;
    const nodes = result.get(id) ?? [];
    nodes.push(node);
    result.set(id, nodes);
  }
  return result;
}

// Only known relation-bearing access operators are eligible. Subquery,
// function, bitmap-index and custom scans must not gain an identity merely
// because an unverified artifact attached a Relation Name to their node.
const relationScans = new Set(["Seq Scan", "Sample Scan", "Index Scan", "Index Only Scan", "Bitmap Heap Scan", "Tid Scan", "Tid Range Scan", "Foreign Scan"]);
function eligibleScan(node: PlanNode) {
  return node.group === "scan" && relationScans.has(node.operator);
}

function classify(node: PlanNode, own: Map<string, PlanNode[]>, other: Map<string, PlanNode[]>): { counterpart: PlanNode } | { reason: UnpairedReason } {
  if (node.group === "other") return { reason: "unsupported_operator" };
  if (node.group !== "scan") return { reason: "not_scan" };
  if (!eligibleScan(node)) return { reason: "unsupported_scan" };
  if (node.binding.status !== "matched") {
    return { reason: ({
      missing_schema: "missing_schema", unmatched: "unmatched_relation",
      ambiguous: "ambiguous_relation", not_applicable: "no_relation",
    } as const)[node.binding.status] };
  }
  if (node.binding.kind === "entity") return { reason: "unsupported_relation_kind" };
  const ours = own.get(node.binding.entityId) ?? [];
  const theirs = other.get(node.binding.entityId) ?? [];
  if (ours.length !== 1 || theirs.length > 1) return { reason: "repeated_relation" };
  const counterpart = theirs[0];
  if (!counterpart || !eligibleScan(counterpart) || counterpart.binding.status !== "matched") return { reason: "no_counterpart" };
  if (counterpart.binding.kind === "entity") return { reason: "unsupported_relation_kind" };
  if (counterpart.binding.name !== node.binding.name || counterpart.binding.kind !== node.binding.kind) return { reason: "different_identity" };
  return { counterpart };
}

/** Accepts only projections from analyzeWorkloadPlan under the same selected
 * captured context. Does not accept raw JSON or compare independent samples.
 * No positional or fuzzy matching; a differing known scan kind is allowed. */
export function compareWorkloadPlans(a: PlanReport, b: PlanReport, scope: WorkloadScope): WorkloadComparison {
  if (!importedInScope(a, scope) || !importedInScope(b, scope)) {
    throw new WorkloadPlanError("scope", "Compare two imported plans in the same selected captured PostgreSQL version.");
  }
  const left = byEntity(a), right = byEntity(b);
  const pairs: ScanPair[] = [], onlyA: UnpairedOperator[] = [], onlyB: UnpairedOperator[] = [];
  for (const node of a.nodes) {
    const match = classify(node, left, right);
    if ("reason" in match) onlyA.push({ node, reason: match.reason });
    else if (node.binding.status === "matched") pairs.push({ a: node, b: match.counterpart, entityName: node.binding.name });
  }
  for (const node of b.nodes) {
    const match = classify(node, right, left);
    if ("reason" in match) onlyB.push({ node, reason: match.reason });
  }
  const ar = a.nodes[0]?.estimate, br = b.nodes[0]?.estimate;
  return {
    estimates: [
      metric("Root estimated rows / invocation", "rows", ar?.rows, br?.rows),
      metric("Root startup cost", "planner units", ar?.startupCost, br?.startupCost),
      metric("Root total cost", "planner units", ar?.totalCost, br?.totalCost),
    ],
    runtime: [
      metric("Reported planning time", "ms", a.planningTimeMs, b.planningTimeMs),
      metric("Reported execution time", "ms", a.executionTimeMs, b.executionTimeMs),
    ],
    pairs, onlyA, onlyB,
  };
}

/** Compare reported per-node fields only; never sum inclusive timing or rows.
 * Zero loops are not an observed execution and must not yield runtime deltas. */
export function compareScanPair(pair: ScanPair): { estimates: ComparisonMetric[]; runtime: ComparisonMetric[] } {
  const { a, b } = pair;
  const ar = a.actual, br = b.actual;
  // Missing counters get a missing label; an explicit zero loop is distinct.
  const executed = ar?.loops !== 0 && br?.loops !== 0;
  return {
    estimates: [
      metric("Estimated rows / invocation", "rows", a.estimate.rows, b.estimate.rows),
      metric("Startup cost", "planner units", a.estimate.startupCost, b.estimate.startupCost),
      metric("Total cost", "planner units", a.estimate.totalCost, b.estimate.totalCost),
    ],
    runtime: [
      metric("Actual rows / loop", "rows", ar?.rowsPerLoop, br?.rowsPerLoop, executed),
      metric("Actual loops", "loops", ar?.loops, br?.loops, executed),
      metric("Approx. output across loops", "rows", ar?.approxOutputRows, br?.approxOutputRows, executed),
      metric("Inclusive elapsed / loop", "ms", ar?.totalTimePerLoopMs, br?.totalTimePerLoopMs, executed),
      metric("Rows removed by filter / loop", "rows", ar?.removedByFilterPerLoop, br?.removedByFilterPerLoop, executed),
    ],
  };
}
