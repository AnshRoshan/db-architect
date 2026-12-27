import { describe, expect, it } from "vitest";
import fixtureA from "../examples/workload-windows/window-a.json";
import fixtureB from "../examples/workload-windows/window-b.json";
import { compareWindows, importWindow, MAX_WINDOW_BYTES, METRICS, serializeAggregate, WindowInputError } from "../src/lib/workload-aggregate";

const scope = '["project-private","store-private","scan-private","version-private"]';
const read = (value: unknown, key = scope) => importWindow(JSON.stringify(value), key);
const a = read(fixtureA), b = read(fixtureB);
const changeB = (delta: Record<string, unknown>) => read({ ...fixtureB, ...delta });
const changeEnd = (delta: Record<string, unknown>) => read({ ...fixtureA, end: { ...fixtureA.end, ...delta } });
describe("offline pg_stat_database window contract", () => {
  it("works above Number.MAX_SAFE_INTEGER, keeps zero, counts only covered counters and compares exact deltas", () => {
    expect(a.covered).toBe(3); expect(METRICS).toHaveLength(9);
    expect(a.metrics.xact_commit.value).toBe("5"); expect(a.metrics.deadlocks.value).toBe("0");
    expect(a.metrics.temp_bytes).toEqual({ value: null, reason: "missing_endpoint" });
    expect(compareWindows(a, b, scope)).toEqual({ reason: null, covered: 3,
      differences: { xact_commit: "-2", blks_read: "-2", deadlocks: "1" } });
  });
  it("treats null, omission, decline, changed and unknown reset as unavailable, not zero", () => {
    expect(changeEnd({ counters: { xact_commit: null } }).metrics.xact_commit.reason).toBe("missing_endpoint");
    expect(changeEnd({ counters: { xact_commit: "1" } }).metrics.xact_commit.reason).toBe("counter_decreased");
    expect(changeEnd({ stats_reset: null }).metrics.deadlocks.reason).toBe("unknown_reset");
    expect(changeEnd({ stats_reset: "2026-01-02T10:30:00Z" }).metrics.deadlocks.reason).toBe("changed_reset");
    const top = changeEnd({ counters: { deadlocks: "9223372036854775807" } });
    expect(top.metrics.deadlocks.value).toBe("9223372036854775807");
  });
  it("requires exact selected scope, OID, reset including sub-ms precision, nonoverlap and equal duration", () => {
    const reset = "2026-01-01T00:00:00.123457Z";
    const variants = [
      [read(fixtureB, scope + "x"), "capture_mismatch"], [changeB({ database_oid: 4243 }), "oid_mismatch"],
      [changeB({ start: { ...fixtureB.start, stats_reset: reset }, end: { ...fixtureB.end, stats_reset: reset } }), "reset_mismatch_or_unknown"],
      [changeB({ end: { ...fixtureB.end, stats_reset: null } }), "reset_mismatch_or_unknown"],
      [changeB({ end: { ...fixtureB.end, at: "2026-01-02T12:00:00.000001Z" } }), "unequal_duration"], [a, "overlap"],
      [changeB({ start: { ...fixtureB.start, at: "2026-01-02T10:59:59.999999Z" }, end: { ...fixtureB.end, at: "2026-01-02T11:59:59.999999Z" } }), "overlap"],
    ] as const;
    for (const [candidate, why] of variants) expect(compareWindows(a, candidate, scope)).toEqual({ reason: why, differences: {}, covered: 0 });
    expect(compareWindows(a, b, "elsewhere").reason).toBe("capture_mismatch");
    expect(compareWindows(b, a, scope).differences.xact_commit).toBe("2"); // No implied chronology.
  });
  it("withholds only contradictory cumulative boundaries, in chronological order without exposing endpoints", () => {
    const changed = (start:string,end:string,from=fixtureB.start.at,to=fixtureB.end.at) => changeB({
      start:{...fixtureB.start,at:from,counters:{...fixtureB.start.counters,xact_commit:start}},
      end:{...fixtureB.end,at:to,counters:{...fixtureB.end.counters,xact_commit:end}},
    });
    const lower=changed("9007199254740996","9007199254740999");
    const higher=changed("9007199254740998","9007199254741001");
    const gapLower=changed("9007199254740996","9007199254740999","2026-01-02T11:01:00Z","2026-01-02T12:01:00Z");
    for(const candidate of [lower,higher,gapLower]){
      expect(candidate.metrics.xact_commit.value).toBe("3");
      for(const [first,second] of [[a,candidate],[candidate,a]]){
        const comparison=compareWindows(first,second,scope);
        expect(comparison).toMatchObject({reason:null,covered:2,withheld:{xact_commit:"counter_boundary_conflict"}});
        expect(comparison.differences.xact_commit).toBeUndefined();
      }
      const summary=serializeAggregate(a,candidate,scope);
      expect(summary).not.toMatch(/900719925474099[0-9]|900719925474100[0-9]/);
      expect(JSON.parse(summary).comparison.withheld).toEqual({xact_commit:"counter_boundary_conflict"});
      expect(JSON.stringify(candidate)).not.toMatch(/900719925474099[0-9]|900719925474100[0-9]/);
    }
    const gapHigher=changed("9007199254740998","9007199254741001","2026-01-02T11:01:00Z","2026-01-02T12:01:00Z");
    expect(compareWindows(a,gapHigher,scope).differences.xact_commit).toBe("-2");
    expect(compareWindows(gapHigher,a,scope).differences.xact_commit).toBe("2");
    const detached=compareWindows(a,{...b},scope);
    expect(detached.covered).toBe(0);expect(detached.withheld?.xact_commit).toBe("counter_boundary_unavailable");
  });
  it("validates temporal ranges including invalid calendar dates and reset later than observation", () => {
    for (const at of ["2026-02-29T00:00:00Z","2026-01-02T11:00:00+00:00","2026-01-02T11:00:00.1234567Z",
      fixtureA.start.at, "2026-01-02T09:59:59Z","2026-02-01T10:00:00.000001Z"]) expect(() => changeEnd({ at })).toThrow(WindowInputError);
    expect(() => changeEnd({ at: "2026-02-01T10:00:00Z" })).not.toThrow(); // exactly 30 days
    expect(() => changeEnd({ stats_reset: "2026-01-02T11:00:00.000001Z" })).toThrow(WindowInputError);
  });
  it("refuses unknown, duplicate or escaped-duplicate fields on any level without echoing inputs", () => {
    const text = JSON.stringify(fixtureA);
    const variants = [
      text.replace('"version":1', '"version":1,"version":1'), text.replace('"xact_commit":', '"xact_commit":"0","\\u0078act_commit":'),
      text.replace('"counters":', '"PRIVATE_QUERY":"PRIVATE_INPUT","counters":'),
      text.replace('"deadlocks":', '"PRIVATE_QUERY":'), text.replace('"format":', '"__proto__":{},"format":'),
      text.replace('"database_oid":4242','"database_oid":4242.0000000000000000001'),
      text.replace('"database_oid":4242','"database_oid":4.242e3'),
      text.replace('"start":','"rows":[],"start":'), text.replace('"start":','"extra":{"a":{"b":{"c":{}}}},"start":'),
      "PRIVATE_INPUT", " ".repeat(MAX_WINDOW_BYTES + 1), '"' + "€".repeat(6000) + '"',
    ];
    for (const source of variants) {
      expect(() => importWindow(source, scope)).toThrow(WindowInputError);
      try { importWindow(source, scope); } catch (e) { expect(String(e)).not.toMatch(/PRIVATE_/); }
    }
  });
  it("refuses unsafe, non-canonical counters and invalid OID, source, version or missing required fields", () => {
    for (const n of [0, -1, "", "01", "1e3", "+2", "1.0","-1", "9223372036854775808", [], {}, true])
      expect(() => changeEnd({ counters: { xact_commit: n } })).toThrow(WindowInputError);
    for (const patch of [{ database_oid: 0 }, { database_oid: -1 }, { database_oid: 4294967296 }, { database_oid: "42" }, { database_oid: null },
      { source: "pg_stat_statements" }, { format: "other" }, { version: "1" }, { version: 2 }, { start: {} }])
      expect(() => read({ ...fixtureA, ...patch })).toThrow(WindowInputError);
    expect(() => changeEnd({ stats_reset: undefined })).toThrow(WindowInputError);
    expect(() => read(fixtureA, "")).toThrow(WindowInputError);
  });
  it("exports only normalized boundaries, coverage, changes and reasons, never internal attribution", () => {
    const summary = serializeAggregate(a,b,scope);
    expect(summary).not.toMatch(/4242|900719925474099|2026-01-01|private|database_oid|stats_reset|filename/);
    const payload = JSON.parse(summary);
    expect(payload.windowA.start).toBe("2026-01-02T10:00:00.000000Z");
    expect(payload.windowA.counters.deadlocks.delta).toBe("0"); expect(payload.windowA.covered).toBe(3);
    expect(payload.windowA.counters.tup_updated).toEqual({delta:null, unavailable:"missing_endpoint"});
    expect(payload.comparison.differences.xact_commit).toBe("-2");
    expect(() => serializeAggregate(a,b,"wrong")).toThrow(WindowInputError);
  });
});
