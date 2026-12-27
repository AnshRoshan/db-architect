/** Bounded browser-local projection of two operator-supplied pg_stat_database snapshots. */
export const MAX_WINDOW_BYTES = 16 * 1024;
export const FORMAT = "db-architect.pg-stat-database-window";
export const SOURCE = "pg_stat_database";
export const METRICS = [
  "xact_commit", "xact_rollback", "blks_read", "blks_hit", "tup_inserted",
  "tup_updated", "tup_deleted", "temp_bytes", "deadlocks",
] as const;
type Metric = typeof METRICS[number];
type Counters = Partial<Record<Metric, string | null>>;
type Reason = "missing_endpoint" | "unknown_reset" | "changed_reset" | "counter_decreased";
type Reading = { value: string; reason: null } | { value: null; reason: Reason };
type Snapshot = { instant: string; reset: string | null; counters: Counters };
export type AggregateWindow = {
  scope: string; oid: number; start: string; end: string; reset: string | null;
  metrics: Record<Metric, Reading>; covered: number;
};
type ComparisonReason = "capture_mismatch" | "oid_mismatch" | "reset_mismatch_or_unknown" | "unequal_duration" | "overlap";
type ContinuityReason = "counter_boundary_conflict" | "counter_boundary_unavailable";
export type AggregateComparison = {
  reason: ComparisonReason | null;
  differences: Partial<Record<Metric, string>>; covered: number;
  withheld?: Partial<Record<Metric, ContinuityReason>>;
};
// Only valid metric endpoints needed for chronological continuity stay in
// process memory, keyed to the imported window. They are never properties of
// the public projection, rendered, serialized, or persisted; replacing or
// clearing a window releases its boundary data for garbage collection.
const boundaries = new WeakMap<AggregateWindow, Partial<Record<Metric, {start:string;end:string}>>>();
export const reasonText = {
  missing_endpoint: "Counter missing at one or both snapshots",
  unknown_reset: "Reset epoch unavailable",
  changed_reset: "Statistics reset within this window",
  counter_decreased: "Cumulative counter decreased",
  capture_mismatch: "Different selected capture",
  oid_mismatch: "Different declared database OID",
  reset_mismatch_or_unknown: "Reset epochs differ or are unknown",
  unequal_duration: "Different window lengths",
  overlap: "Windows overlap",
  counter_boundary_conflict: "Reported cumulative window boundaries conflict",
  counter_boundary_unavailable: "Window continuity evidence unavailable",
} satisfies Record<Reason | ComparisonReason | ContinuityReason, string>;

export class WindowInputError extends Error {}
function refuse(message: string): never { throw new WindowInputError(message); }

// JSON.parse does not report duplicate keys. Scan string/structural tokens of an already
// syntax-checked, size-bounded document; escaped spellings compare by decoded key.
function validateTokens(text: string) {
  const stack: Set<string>[] = [];
  for (const match of text.matchAll(/"(?:[^"\\]|\\[\s\S])*"|[{}\[\]]|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g)) {
    const token = match[0];
    if (token === "{" || token === "[") {
      if (token === "[" || stack.length >= 4) refuse("Only bounded nested objects are supported.");
      stack.push(new Set()); continue;
    }
    if (token === "}") { stack.pop(); continue; }
    if (token.startsWith('"')) {
      const after = match.index! + token.length;
      let i = after;
      while (/[\t\n\r ]/.test(text.charAt(i)) && i < text.length) i++;
      if (text[i] !== ":") continue;
      const key: string = JSON.parse(token), keys = stack[stack.length - 1];
      if (!keys || keys.has(key)) refuse("Duplicate JSON fields are not supported.");
      if (keys.size >= METRICS.length) refuse("Too many fields in one object.");
      keys.add(key);
    } else if (!/^(?:0|[1-9]\d{0,9})$/.test(token)) {
      refuse("Numeric fields must be bounded unsigned integer literals.");
    }
  }
}
function object(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(key => !keys.includes(key))) refuse("Unsupported field or object shape.");
  return value as Record<string, unknown>;
}
function instant(value: unknown): string {
  if (typeof value !== "string" || !/^(?!0000)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/.test(value))
    refuse("Supply UTC timestamps with seconds and at most six fractional digits.");
  const seconds = value.slice(0, 19), fraction = value.slice(19, -1).slice(1).padEnd(6, "0");
  const millis = seconds + "." + fraction.slice(0, 3) + "Z", ms = Date.parse(millis);
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== millis) refuse("Invalid UTC timestamp.");
  return seconds + "." + fraction + "Z";
}
// Preserve PostgreSQL's microsecond precision, including for reset identity and duration.
function microseconds(at: string) {
  return BigInt(Date.parse(at.slice(0, 23) + "Z")) * BigInt(1000) + BigInt(at.slice(23, 26));
}
function snapshot(value: unknown): Snapshot {
  const data = object(value, ["at", "stats_reset", "counters"]);
  const at = instant(data.at), reset = data.stats_reset === null ? null : instant(data.stats_reset);
  if (reset !== null && reset > at) refuse("A reset timestamp follows its snapshot.");
  const raw = object(data.counters, METRICS), counters: Counters = {};
  for (const key of METRICS) {
    const value = raw[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== "string" || !/^(?:0|[1-9]\d{0,18})$/.test(value) ||
        BigInt(value) > BigInt("9223372036854775807"))
      refuse("Counters must be nonnegative PostgreSQL bigint decimal strings, null or omitted.");
    counters[key] = value;
  }
  return { instant: at, reset, counters };
}
function reading(a: Snapshot, b: Snapshot, key: Metric): Reading {
  if (!a.reset || !b.reset) return { value: null, reason: "unknown_reset" };
  if (a.reset !== b.reset) return { value: null, reason: "changed_reset" };
  const x = a.counters[key], y = b.counters[key];
  if (x == null || y == null) return { value: null, reason: "missing_endpoint" };
  const delta = BigInt(y) - BigInt(x);
  return delta < BigInt(0) ? { value: null, reason: "counter_decreased" } : { value: String(delta), reason: null };
}
/** scope is the UI's selected capture key, never taken from the file. */
export function importWindow(text: string, scope: string): AggregateWindow {
  if (!scope) refuse("Select a captured PostgreSQL version first.");
  if (text.length > MAX_WINDOW_BYTES || new TextEncoder().encode(text).length > MAX_WINDOW_BYTES) refuse("Window exceeds 16 KiB.");
  let input: unknown;
  try { input = JSON.parse(text); } catch { refuse("Invalid JSON."); }
  validateTokens(text);
  const raw = object(input, ["format", "version", "source", "database_oid", "start", "end"]);
  if (raw.format !== FORMAT || raw.version !== 1 || raw.source !== SOURCE) refuse("Unsupported window format, version or source.");
  const oid = raw.database_oid;
  if (typeof oid !== "number" || !Number.isInteger(oid) || oid < 1 || oid > 4294967295) refuse("Supply a positive uint32 database OID.");
  const a = snapshot(raw.start), b = snapshot(raw.end);
  const duration = microseconds(b.instant) - microseconds(a.instant);
  if (duration <= BigInt(0) || duration > BigInt(30 * 86400000000)) refuse("Window must be positive and no longer than 30 days.");
  const metrics = Object.fromEntries(METRICS.map(k => [k, reading(a, b, k)])) as Record<Metric, Reading>;
  const available = METRICS.filter(k => metrics[k].value !== null);
  const window: AggregateWindow = { scope, oid, start: a.instant, end: b.instant, reset: a.reset === b.reset ? a.reset : null,
    metrics, covered: available.length };
  boundaries.set(window, Object.fromEntries(available.map(k => [k, { start: a.counters[k]!, end: b.counters[k]! }])));
  return window;
}
export function compareWindows(a: AggregateWindow, b: AggregateWindow, selected: string): AggregateComparison {
  const duration = (w: AggregateWindow) => microseconds(w.end) - microseconds(w.start);
  const reason: ComparisonReason | null =
    !selected || a.scope !== selected || b.scope !== selected ? "capture_mismatch" :
    a.oid !== b.oid ? "oid_mismatch" :
    !a.reset || a.reset !== b.reset ? "reset_mismatch_or_unknown" :
    duration(a) !== duration(b) ? "unequal_duration" :
    a.start < b.end && b.start < a.end ? "overlap" : null;
  const differences: Partial<Record<Metric, string>> = {}, withheld: Partial<Record<Metric, ContinuityReason>> = {};
  if (!reason) {
    // B − A stays in the operator's chosen direction; continuity is checked
    // in actual chronological order, independently of which slot is earlier.
    const [earlier,later] = a.end <= b.start ? [a,b] : [b,a];
    for (const key of METRICS) {
      const x = a.metrics[key].value, y = b.metrics[key].value;
      if (x === null || y === null) continue;
      const before = boundaries.get(earlier)?.[key]?.end, after = boundaries.get(later)?.[key]?.start;
      if (before === undefined || after === undefined) { withheld[key] = "counter_boundary_unavailable"; continue; }
      if (BigInt(after) < BigInt(before) || (earlier.end === later.start && after !== before)) {
        withheld[key] = "counter_boundary_conflict"; continue;
      }
      differences[key] = String(BigInt(y) - BigInt(x));
    }
  }
  return { reason, differences, covered: Object.keys(differences).length, ...(Object.keys(withheld).length ? {withheld} : {}) };
}
/** Rebuild allowlisted fields; do not export scope, declared OID, source counters or reset times. */
export function serializeAggregate(a: AggregateWindow, b: AggregateWindow | null, selected: string): string {
  if (!selected || a.scope !== selected || (b && b.scope !== selected)) refuse("Select the same capture before exporting.");
  const project = (w: AggregateWindow) => ({ start: w.start, end: w.end, covered: w.covered, total: METRICS.length,
    counters: Object.fromEntries(METRICS.map(k => [k, { delta: w.metrics[k].value, unavailable: w.metrics[k].reason }])) });
  return JSON.stringify({ format: "db-architect.pg-stat-database-summary", version: 1, source: SOURCE,
    provenance: "operator-supplied, unverified", windowA: project(a), windowB: b ? project(b) : null,
    comparison: b ? compareWindows(a, b, selected) : null }, null, 2);
}
