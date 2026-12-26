"use client";

import { useState } from "react";
import { Activity, AlertTriangle, ArrowRight, Database, Gauge, GitBranch, GitCompare, ShieldCheck, Timer } from "lucide-react";
import { Card, CardHeader, Chip } from "@/components/ui";
import { compareScanPair, type ComparisonMetric, type ScanPair, type UnpairedOperator, type UnpairedReason, type WorkloadComparison } from "@/lib/workload-comparison";
import type { PlanReport } from "@/lib/workload-plan";

const aTone = "bg-sky-500/10 text-sky-700 ring-sky-500/25 dark:text-sky-300";
const bTone = "bg-violet-500/10 text-violet-700 ring-violet-500/25 dark:text-violet-300";
const neutral = "bg-muted text-ink-muted ring-line";
const fmt = (n: number | null) => n === null ? "—" : new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 }).format(n);
const signed = (n: number | null) => n === null ? "—" : (n >= 0.0005 ? "+" : "") + fmt(Math.abs(n) < 0.0005 ? 0 : n);
const evidence: Record<PlanReport["evidence"], string> = {
  estimated: "Estimates only",
  mixed: "Mixed / partial fields",
  reported_runtime: "Reported runtime fields",
};
const reasons: Record<UnpairedReason, string> = {
  unsupported_operator: "Unsupported operator",
  not_scan: "Not a scan; no positional matching",
  unsupported_scan: "Scan type not eligible for relation pairing",
  missing_schema: "Schema not supplied",
  unmatched_relation: "Unmatched captured relation",
  ambiguous_relation: "Ambiguous captured relation",
  no_relation: "No relation binding",
  unsupported_relation_kind: "Captured object is not a supported relation kind",
  repeated_relation: "Repeated relation; correspondence ambiguous",
  no_counterpart: "No unique captured scan counterpart",
  different_identity: "Captured identity differs",
};

function Metrics({ metrics }: { metrics: ComparisonMetric[] }) {
  return <dl className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-elevated">
    {metrics.map(m => <div key={m.label} className="space-y-1.5 px-3 py-2.5">
      <dt className="flex flex-wrap items-baseline justify-between gap-x-2 text-[11px] font-semibold text-ink">
        {m.label}<span className="text-[10px] font-normal text-ink-muted">{m.unit}</span>
      </dt>
      <dd className="grid min-w-0 grid-cols-3 gap-2 text-left">
        <div className="min-w-0 rounded-lg bg-sky-500/5 px-2 py-1.5"><span className="block text-[10px] font-bold text-sky-700 dark:text-sky-300">A</span><span className="block break-all font-mono text-xs font-semibold tabular-nums text-ink">{fmt(m.a)}</span></div>
        <div className="min-w-0 rounded-lg bg-violet-500/5 px-2 py-1.5"><span className="block text-[10px] font-bold text-violet-700 dark:text-violet-300">B</span><span className="block break-all font-mono text-xs font-semibold tabular-nums text-ink">{fmt(m.b)}</span></div>
        <div className="min-w-0 rounded-lg bg-muted/55 px-2 py-1.5"><span className="block text-[10px] font-bold text-ink-muted">B − A</span><span className="block break-all font-mono text-xs font-semibold tabular-nums text-ink">{signed(m.delta)}</span></div>
      </dd>
      {m.unavailable && <p className="text-[10px] leading-4 text-ink-muted">{m.unavailable === "not_executed" ? "No runtime delta: at least one node reports zero loops." : "No delta: at least one field is unavailable."}</p>}
    </div>)}
  </dl>;
}

function PlanBadge({ side, report }: { side: "A" | "B"; report: PlanReport }) {
  return <div className="min-w-0 rounded-xl border border-line bg-elevated/80 p-3">
    <div className="flex flex-wrap items-center gap-2">
      <Chip className={side === "A" ? aTone : bTone}>Plan {side}</Chip>
      <Chip className={neutral}>{evidence[report.evidence]}</Chip>
    </div>
    <div className="mt-2 grid grid-cols-2 gap-2">
      <div className="min-w-0"><b className="text-lg font-bold tabular-nums text-ink">{report.summary.operators}</b><p className="text-[11px] text-ink-muted">operators</p></div>
      <div className="min-w-0"><b className="text-lg font-bold tabular-nums text-ink">{report.summary.actualNodes}/{report.summary.operators}</b><p className="text-[11px] text-ink-muted">with actual counters</p></div>
    </div>
    <p className="mt-1 text-[11px] text-ink-muted">{report.summary.executedNodes} report executed · {report.summary.matchedNodes}/{report.summary.relationNodes} exact name matches</p>
  </div>;
}

function Unpaired({ side, entries }: { side: "A" | "B"; entries: UnpairedOperator[] }) {
  return <div aria-label={`Unpaired Plan ${side} operators`} className="min-w-0 rounded-xl border border-line bg-elevated p-3">
    <div className="mb-2 flex flex-wrap items-center gap-2"><Chip className={side === "A" ? aTone : bTone}>Plan {side}</Chip><span className="text-xs font-bold text-ink">{entries.length} unpaired</span></div>
    {entries.length ? <ul className="max-h-[360px] space-y-2 overflow-y-auto">
      {entries.map(({ node, reason }) => <li key={node.id} className="min-w-0 rounded-lg border border-line bg-muted/25 p-2.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1"><code className="text-[10px] text-ink-muted">{node.id}</code><b className="break-words text-xs text-ink">{node.operator}</b></div>
        {node.binding.status === "matched" && <code className="mt-1 block break-all text-[11px] text-ink">{node.binding.name}</code>}
        <p className="mt-1 text-[11px] leading-4 text-ink-muted">{reasons[reason]}</p>
      </li>)}
    </ul> : <p className="text-xs leading-5 text-ink-muted">All operators have a unique captured scan correspondence.</p>}
  </div>;
}

function PairDetails({ pair }: { pair: ScanPair }) {
  const metrics = compareScanPair(pair);
  return <div className="min-w-0 space-y-3" aria-label="Selected scan comparison">
    <div className="rounded-xl border border-line bg-muted/35 p-3">
      <p className="text-[10px] font-bold uppercase tracking-wider text-ink-muted">Unique captured entity name</p>
      <h4 className="mt-1 break-all font-mono text-sm font-bold text-ink">{pair.entityName}</h4>
      <div className="mt-3 grid grid-cols-2 gap-2">
        {([{ side: "A", node: pair.a }, { side: "B", node: pair.b }] as const).map(({ side, node }) => <div key={side} className="min-w-0 rounded-lg border border-line bg-elevated p-2.5">
          <Chip className={side === "A" ? aTone : bTone}>Plan {side} · {node.id}</Chip>
          <p className="mt-1.5 break-words text-xs font-bold text-ink">{node.operator}</p>
          <p className="mt-1 text-[11px] text-ink-muted">Captured index name: <span className="break-all font-mono text-ink">{node.capturedIndex ?? "—"}</span></p>
          <p className="mt-1 text-[11px] text-ink-muted">{!node.actual ? "Actual counters unavailable" : node.actual.loops === 0 ? "Reported · not executed" : "Reported execution counters"}</p>
        </div>)}
      </div>
      <p className="mt-2 text-[11px] leading-5 text-ink-muted">{pair.a.operator === pair.b.operator ? "Same allowlisted operator label." : "Different reported scan operators."} The matching captured name does not prove identical predicates, rows, index use or query context.</p>
    </div>
    <div className="grid min-w-0 gap-3 2xl:grid-cols-2">
      <div className="min-w-0"><h4 className="mb-2 flex items-center gap-1.5 text-xs font-bold text-sky-700 dark:text-sky-300"><Gauge size={14}/> Planner estimates</h4><Metrics metrics={metrics.estimates}/></div>
      <div className="min-w-0"><h4 className="mb-2 flex items-center gap-1.5 text-xs font-bold text-emerald-700 dark:text-emerald-300"><Activity size={14}/> Reported actuals</h4><Metrics metrics={metrics.runtime}/></div>
    </div>
    <p className="text-[11px] leading-5 text-ink-muted">Per-loop averages and approximate output across loops are separate. Inclusive elapsed time overlaps child work and is never added across nodes.</p>
  </div>;
}

export default function WorkloadComparisonView({ a, b, comparison }: { a: PlanReport; b: PlanReport; comparison: WorkloadComparison }) {
  const [selected, setSelected] = useState(comparison.pairs[0]?.a.id ?? "");
  const active = comparison.pairs.find(p => p.a.id === selected) ?? comparison.pairs[0];
  const partial = a.scope?.status === "partial" || b.scope?.status === "partial" ||
    comparison.onlyA.length > 0 || comparison.onlyB.length > 0 ||
    a.summary.executedNodes < a.summary.operators || b.summary.executedNodes < b.summary.operators ||
    comparison.estimates.some(m => m.unavailable) || comparison.runtime.some(m => m.unavailable) ||
    comparison.pairs.some(p => {
      const m = compareScanPair(p);
      return [...m.estimates, ...m.runtime].some(row => row.unavailable);
    });
  return <section aria-label="Plan comparison summary" className="space-y-4 min-w-0">
    <Card className="min-w-0">
      <CardHeader icon={GitCompare} title="Compare captured-plan artifacts" subtitle="Plan A and Plan B are local, unverified artifacts bound to the same selected capture by object names only."/>
      <div className="flex flex-wrap items-center gap-2">
        <Chip className="bg-amber-500/10 text-amber-700 ring-amber-500/25 dark:text-amber-300">Imported · unverified</Chip>
        <Chip className="bg-emerald-500/10 text-emerald-700 ring-emerald-500/25 dark:text-emerald-300"><ShieldCheck size={11}/> Same selected snapshot</Chip>
        {partial && <Chip className="bg-amber-500/10 text-amber-700 ring-amber-500/25 dark:text-amber-300">Partial evidence / correspondence</Chip>}
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <PlanBadge side="A" report={a}/><PlanBadge side="B" report={b}/>
      </div>
      <div className="mt-3 flex items-start gap-2 rounded-xl border border-amber-500/20 bg-amber-500/5 p-3 text-xs leading-5 text-ink-muted">
        <AlertTriangle size={15} className="mt-0.5 shrink-0 text-amber-600 dark:text-amber-300"/>
        <p>These artifacts do not prove the same query, source, schema state, privileges, planner settings, chronology or comparable workload. B − A is arithmetic on supplied fields, not a benchmark, speedup, causal finding or index recommendation. An absent counter is not zero.</p>
      </div>
    </Card>
    <div className="grid min-w-0 gap-4 xl:grid-cols-2">
      <Card className="min-w-0"><CardHeader icon={Gauge} title="Root planner estimates" subtitle="Per-invocation rows and unitless costs from each root node, not milliseconds."/><Metrics metrics={comparison.estimates}/></Card>
      <Card className="min-w-0"><CardHeader icon={Timer} title="Reported runtime" subtitle="Supplied top-level planning and execution times; never summed from operators."/><Metrics metrics={comparison.runtime}/></Card>
    </div>
    <Card className="min-w-0">
      <CardHeader icon={GitBranch} title="Operator correspondence" subtitle="Pair known scans only when exactly one node in each plan binds to the same captured entity. No position, alias, fuzzy-name or join matching."/>
      <div aria-label="Comparison correspondence counts" className="grid grid-cols-3 gap-2">
        {[{ label: "Paired scans", value: comparison.pairs.length, tone: "text-emerald-700 dark:text-emerald-300" }, { label: "Unpaired A", value: comparison.onlyA.length, tone: "text-sky-700 dark:text-sky-300" }, { label: "Unpaired B", value: comparison.onlyB.length, tone: "text-violet-700 dark:text-violet-300" }].map(s => <div key={s.label} className="min-w-0 rounded-xl border border-line bg-muted/30 p-3"><b className={`block text-xl font-bold tabular-nums ${s.tone}`}>{s.value}</b><span className="text-[10px] font-semibold leading-4 text-ink-muted">{s.label}</span></div>)}
      </div>
      {active ? <div className="mt-4 grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,0.75fr)_minmax(0,1.25fr)]">
        <div aria-label="Paired captured scans" className="min-w-0 max-h-[560px] space-y-2 overflow-y-auto">
          {comparison.pairs.map(pair => <button type="button" key={pair.a.id} aria-pressed={active.a.id === pair.a.id} aria-label={`Compare scans for ${pair.entityName}`} onClick={() => setSelected(pair.a.id)} className={`w-full min-w-0 rounded-xl border p-3 text-left transition focus-visible:outline-2 focus-visible:outline-indigo-500 ${active.a.id === pair.a.id ? "border-indigo-400/60 bg-indigo-500/10" : "border-line bg-elevated hover:bg-muted"}`}>
            <span className="flex items-start gap-2"><Database size={15} className="mt-0.5 shrink-0 text-indigo-600 dark:text-indigo-300"/><b className="min-w-0 break-all font-mono text-xs text-ink">{pair.entityName}</b></span>
            <span className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="font-semibold text-sky-700 dark:text-sky-300">{pair.a.operator}</span><ArrowRight size={12} className="shrink-0 text-ink-muted"/><span className="font-semibold text-violet-700 dark:text-violet-300">{pair.b.operator}</span>
            </span><span className="mt-1.5 block font-mono text-[10px] text-ink-muted">A {pair.a.id} · B {pair.b.id}</span>
          </button>)}
        </div>
        <PairDetails pair={active}/>
      </div> : <p className="mt-4 rounded-xl border border-dashed border-line bg-muted/20 p-4 text-xs leading-5 text-ink-muted">No unique paired scans. Individual plan inspectors remain available; no operator-level runtime comparison is inferred.</p>}
      <div className="mt-4 grid min-w-0 gap-3 sm:grid-cols-2"><Unpaired side="A" entries={comparison.onlyA}/><Unpaired side="B" entries={comparison.onlyB}/></div>
      <p className="mt-3 text-[11px] leading-5 text-ink-muted">Unpaired does not mean added, removed or slower. Repeated relations, unknown operators, missing names and non-scan operators are deliberately not forced into correspondence. Inspect either complete plan for its remaining details and review signals.</p>
    </Card>
  </section>;
}
