"use client";

import { useEffect, useRef, useState } from "react";
import { Activity, Download, Upload, X } from "lucide-react";
import { Card, CardHeader } from "@/components/ui";
import {
  compareWindows, importWindow, MAX_WINDOW_BYTES, METRICS, reasonText, serializeAggregate,
  WindowInputError, type AggregateWindow,
} from "@/lib/workload-aggregate";

type Side = "A" | "B";
type Slot = { window: AggregateWindow | null; error: string; pending: boolean };
const blank: Slot = { window: null, error: "", pending: false };
const button = "inline-flex items-center gap-2 rounded-lg border border-line bg-elevated px-3 py-2 text-xs font-semibold text-ink hover:bg-muted focus-visible:outline-2 focus-visible:outline-indigo-500";

export default function WorkloadAggregateView({ scopeKey }: { scopeKey: string }) {
  const [slots, setSlots] = useState<Record<Side, Slot>>({ A: blank, B: blank });
  const generations = useRef({ A: 0, B: 0 });
  useEffect(() => {
    const g = generations.current;
    return () => { g.A++; g.B++; };
  }, []);
  const update = (side: Side, slot: Slot) => setSlots(prev => ({ ...prev, [side]: slot }));
  const a = slots.A.window, b = slots.B.window;
  const comparison = a && b ? compareWindows(a, b, scopeKey) : null;
  function clear(side: Side) {
    generations.current[side]++;
    update(side, blank);
  }
  async function read(side: Side, file: File) {
    const generation = ++generations.current[side];
    update(side, { ...blank, pending: true });
    try {
      if (file.size > MAX_WINDOW_BYTES) throw new WindowInputError("Window exceeds 16 KiB.");
      const text = await file.text();
      if (generations.current[side] !== generation) return;
      update(side, { ...blank, window: importWindow(text, scopeKey) });
    } catch (error) {
      if (generations.current[side] === generation)
        update(side, { ...blank, error: error instanceof WindowInputError ? error.message : "Could not read this file." });
    }
  }
  function download() {
    if (!a) return;
    const url = URL.createObjectURL(new Blob([serializeAggregate(a, b, scopeKey)], { type: "application/json" }));
    const link = document.createElement("a"); link.href = url; link.download = "workload-window-summary.json";
    document.body.appendChild(link);
    try { link.click(); } finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 0); }
  }
  return <section aria-label="Database activity windows" className="min-w-0">
    <Card>
      <CardHeader icon={Activity} title="Database activity windows" subtitle="See how much a database-wide counter changed between two supplied snapshots. No query plans or database connection needed."/>
      <p className="mb-3 text-xs leading-5 text-ink-muted">Select up to two local pg_stat_database window files (v1, 16 KiB each). Their origin is unverified. A matching declared database OID is not proof of the same database or cluster.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {(["A", "B"] as const).map(side => {
          const slot = slots[side], w = slot.window;
          return <div key={side} className="min-w-0 rounded-xl border border-line bg-muted/30 p-3">
            <h4 className="text-sm font-semibold text-ink">Window {side}</h4>
            {w ? <><p className="mt-1 break-words font-mono text-xs text-ink-muted">{w.start} to {w.end}</p>
              <p className="mt-1 text-xs text-ink">{w.covered} of {METRICS.length} counter deltas available</p></> :
              <p className="mt-1 text-xs text-ink-muted">{slot.pending ? "Reading locally…" : side === "A" ? "Choose a baseline window." : "Optional comparison window."}</p>}
            <div className="mt-2 flex flex-wrap gap-2">
              <label className={button + " relative cursor-pointer focus-within:outline-2 focus-within:outline-indigo-500"}>
                <Upload size={14} aria-hidden="true"/>{w ? "Replace" : "Import"} window {side}
                <input className="sr-only" type="file" aria-label={`Import aggregate window ${side}`} accept=".json,application/json"
                  onChange={e => { const file = e.currentTarget.files?.[0]; e.currentTarget.value = ""; if (file) void read(side, file); }}/>
              </label>
              {(w || slot.error || slot.pending) && <button className={button} type="button" onClick={() => clear(side)}><X size={14}/>Clear window {side}</button>}
            </div>
            {slot.error && <p role="alert" className="mt-2 text-xs text-amber-700 dark:text-amber-300">Window {side}: {slot.error}</p>}
          </div>;
        })}
      </div>
      {comparison && <p role="status" className="mt-3 text-sm font-semibold text-ink">
        {comparison.reason ? "Not comparable: " + reasonText[comparison.reason] + "." :
          `Matched window conditions · ${comparison.covered} of ${METRICS.length} counters comparable.${comparison.withheld ? " Conflicting or unavailable cumulative boundaries withhold the affected differences." : ""}`}
      </p>}
      {(a || b) && <div role="region" aria-label="Window counter table scroll area" tabIndex={0} className="relative mt-3 min-w-0 max-w-full overflow-x-auto focus-visible:outline-2 focus-visible:outline-indigo-500">
        <table className="w-full text-left text-xs text-ink"><caption className="sr-only">Window counter deltas and neutral differences</caption>
          <thead><tr>{["Counter", "A: end − start", "B: end − start", "Difference B − A"].map(s => <th className="p-2" scope="col" key={s}>{s}</th>)}</tr></thead>
          <tbody>{METRICS.map(key => <tr key={key} className="border-t border-line">
            <th scope="row" className="break-all p-2 font-mono font-medium">{key}</th>
            {[a, b].map((w, i) => <td key={i} className="p-2 tabular-nums">{!w ? "Not imported" :
              w.metrics[key].reason ? reasonText[w.metrics[key].reason] : w.metrics[key].value}</td>)}
            <td className="p-2 tabular-nums">{comparison?.differences[key] ?? (comparison?.withheld?.[key] ? reasonText[comparison.withheld[key]!] : "Unavailable")}</td>
          </tr>)}</tbody>
        </table>
      </div>}
      {a && <div className="mt-3"><button type="button" className={button} onClick={download} aria-describedby="window-export-note"><Download size={14}/>Download window summary</button>
        <p id="window-export-note" className="mt-1 text-xs leading-5 text-ink-muted">Review timestamps and aggregate changes before sharing. No source counters, OID, capture IDs, reset timestamps or filenames are exported.</p></div>}
      <p className="mt-3 text-xs leading-5 text-ink-muted">No per-query attribution, rates, causal conclusions or index advice. Unavailable is not zero. Switching captures or leaving this view clears these files.</p>
    </Card>
  </section>;
}
