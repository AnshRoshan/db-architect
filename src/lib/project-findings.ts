import type { Finding } from "./analysis";

export function normalizeFindingRow(f: Record<string, unknown>): Finding {
  return {
    ruleId: String(f.ruleId ?? f.rule_id ?? "UNKNOWN"),
    category: (f.category as Finding["category"]) ?? "structure",
    severity: (f.severity as Finding["severity"]) ?? "info",
    title: String(f.title ?? ""),
    object: String(f.object ?? f.objectName ?? f.object_name ?? ""),
    evidence: (f.evidence as Record<string, unknown>) ?? {},
    explanation: String(f.explanation ?? ""),
    recommendation: String(f.recommendation ?? ""),
    confidence: Number(f.confidence ?? 50),
    requiresWorkload: Boolean(f.requiresWorkload ?? f.requires_workload),
    limitations: Array.isArray(f.limitations) ? (f.limitations as string[]) : [],
    evidenceLevel: (f.evidenceLevel ?? f.evidence_level ?? "schema") as Finding["evidenceLevel"],
  };
}

/** Group in input order. Each bucket is owned by this invocation; append
 * without copying the accumulated findings for every row. */
export function groupActiveFindings<T extends { scanId: string; status: string }>(rows: readonly T[]): Map<string, Finding[]> {
  const grouped = new Map<string, Finding[]>();
  for (const row of rows) {
    if (row.status === "dismissed" || row.status === "fixed") continue;
    const finding = normalizeFindingRow(row as unknown as Record<string, unknown>);
    const bucket = grouped.get(row.scanId);
    if (bucket) bucket.push(finding);
    else grouped.set(row.scanId, [finding]);
  }
  return grouped;
}
