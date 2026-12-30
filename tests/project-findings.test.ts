import { describe, expect, it } from "vitest";
import { groupActiveFindings, normalizeFindingRow } from "../src/lib/project-findings";

describe("project findings grouping", () => {
  it("keeps normalized values, input order and active-only buckets", () => {
    const rows = [
      { scanId: "a", status: "open", rule_id: "first", object_name: "table", confidence: 0 },
      { scanId: "b", status: "open", ruleId: "second", title: "other" },
      { scanId: "a", status: "fixed", ruleId: "fixed" },
      { scanId: "a", status: "dismissed", ruleId: "dismissed" },
      { scanId: "a", status: "open", ruleId: "third", evidence: { a: 1 } },
      { scanId: "__proto__", status: "open", ruleId: "literal key" },
    ];
    const grouped = groupActiveFindings(rows);
    expect([...grouped.keys()]).toEqual(["a", "b", "__proto__"]);
    expect(grouped.get("a")).toEqual([normalizeFindingRow(rows[0]), normalizeFindingRow(rows[4])]);
    expect(grouped.get("b")).toEqual([normalizeFindingRow(rows[1])]);
    expect(grouped.get("__proto__")).toEqual([normalizeFindingRow(rows[5])]);
    expect(grouped.get("a")?.[0].confidence).toBe(0);
  });

  it("does not share mutable buckets across calls or scans", () => {
    const rows = [{ scanId: "a", status: "open" }, { scanId: "b", status: "open" }];
    const first = groupActiveFindings(rows);
    const second = groupActiveFindings(rows);
    first.get("a")?.pop();
    expect(first.get("a")).toEqual([]);
    expect(first.get("b")).toHaveLength(1);
    expect(second.get("a")).toHaveLength(1);
    expect(groupActiveFindings([]).size).toBe(0);
  });
});
