"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Activity, AlertTriangle, ArrowDownToLine, ArrowRight, Braces, Database, FileJson, FlaskConical, Gauge, GitBranch, GitCompare, Layers, Loader2, Search, ShieldCheck, Timer, Upload, X } from "lucide-react";
import { Card, CardHeader, Chip, EngineChip } from "@/components/ui";
import { analyzeWorkloadPlan, PLAN_MAX_BYTES, PLAN_MAX_DEPTH, PLAN_MAX_NODES, serializeWorkloadSummary, syntheticWorkloadPlan, WorkloadPlanError, type Binding, type OperatorGroup, type PlanNode, type PlanReport, type PlanSignal, type WorkloadScope } from "@/lib/workload-plan";
import { compareWorkloadPlans, importedInScope } from "@/lib/workload-comparison";
import WorkloadAggregateView from "./workload-aggregate-view";
import WorkloadComparisonView from "./workload-comparison";
import type { ModelT } from "./types";

const button="inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-indigo-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500 disabled:cursor-not-allowed disabled:opacity-45";
const quiet="inline-flex items-center justify-center gap-2 rounded-xl border border-line bg-elevated px-3 py-2.5 text-xs font-semibold text-ink transition hover:bg-muted focus-visible:outline-2 focus-visible:outline-indigo-500 disabled:opacity-45";
const field="min-w-0 rounded-xl border border-line bg-elevated px-3 py-2.5 text-xs text-ink outline-none focus:border-indigo-400 focus:ring-4 focus:ring-indigo-500/10";
const format=(n:number|null|undefined,digits=2)=>n===null||n===undefined?"—":new Intl.NumberFormat(undefined,{maximumFractionDigits:digits}).format(n);
const groupStyle:Record<OperatorGroup,{icon:typeof Database;label:string;bg:string;ink:string;bar:string}>={
  scan:{icon:Database,label:"Scan",bg:"bg-sky-500/10",ink:"text-sky-700 dark:text-sky-300",bar:"bg-sky-500"},
  join:{icon:GitBranch,label:"Join",bg:"bg-violet-500/10",ink:"text-violet-700 dark:text-violet-300",bar:"bg-violet-500"},
  aggregate:{icon:Layers,label:"Set & aggregate",bg:"bg-amber-500/10",ink:"text-amber-700 dark:text-amber-300",bar:"bg-amber-500"},
  flow:{icon:Activity,label:"Flow",bg:"bg-emerald-500/10",ink:"text-emerald-700 dark:text-emerald-300",bar:"bg-emerald-500"},
  other:{icon:Braces,label:"Other",bg:"bg-muted",ink:"text-ink-muted",bar:"bg-slate-400"},
};
const bindingLabels:Record<Binding["status"],string>={matched:"Exact name match",missing_schema:"Schema not supplied",unmatched:"Unmatched relation",ambiguous:"Ambiguous match",not_applicable:"No relation binding"};
function bindingName(b:Binding){return b.status==="matched"?b.name:bindingLabels[b.status];}
const evidenceLabels:Record<PlanSignal["evidence"],string>={estimated:"Estimated",reported_actual:"Reported actual",plan_structure:"Plan structure"};
function Signal({signal,onClick}:{signal:PlanSignal;onClick?:()=>void}){
  return <button type="button" onClick={onClick} className="group w-full rounded-xl border border-line bg-elevated p-3 text-left transition hover:border-amber-400/45 focus-visible:outline-2 focus-visible:outline-amber-500">
    <div className="flex items-start gap-2"><AlertTriangle size={15} className="mt-0.5 shrink-0 text-amber-600 dark:text-amber-300"/><div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-center gap-1.5"><h4 className="text-xs font-bold text-ink">{signal.title}</h4><Chip className={signal.evidence==="reported_actual"?"bg-emerald-500/10 text-emerald-700 ring-emerald-500/25 dark:text-emerald-300":"bg-amber-500/10 text-amber-700 ring-amber-500/25 dark:text-amber-300"}>{evidenceLabels[signal.evidence]}</Chip></div>
      <p className="mt-1.5 text-xs leading-5 text-ink-muted">{signal.detail}</p><span className="mt-2 inline-flex items-center gap-1 font-mono text-[10px] font-semibold text-indigo-600 dark:text-indigo-300">{signal.nodeId} <ArrowRight size={11}/></span>
    </div></div>
  </button>;
}
function MetricTile({label,value,sub,icon:Icon,tone}:{label:string;value:string|number;sub:string;icon:typeof Database;tone:OperatorGroup}){
  const s=groupStyle[tone];return <div className="surface min-w-0 p-4">
    <div className="flex items-center justify-between gap-2"><span className="text-[10px] font-bold uppercase tracking-[.12em] text-ink-muted">{label}</span><span className={`grid size-8 shrink-0 place-items-center rounded-lg ${s.bg} ${s.ink}`}><Icon size={16}/></span></div>
    <div className={`mt-2 min-w-0 break-words text-2xl font-bold tabular-nums tracking-tight ${s.ink}`}>{value}</div><div className="mt-1 text-[11px] leading-5 text-ink-muted">{sub}</div>
  </div>;
}
function VisualGuide(){
  return <div aria-label="Offline evidence workflow" className="grid gap-2 sm:grid-cols-3 xl:min-w-[380px]">
    {([{icon:FileJson,title:"Read artifact",detail:"Bounded JSON",tone:"scan"},{icon:Database,title:"Bind snapshot",detail:"Exact names",tone:"join"},{icon:Gauge,title:"Inspect signals",detail:"No execution",tone:"flow"}] as const).map(({icon:Icon,title,detail,tone},i)=>{
      const s=groupStyle[tone];return <div key={title} className="relative flex min-w-0 items-center gap-2 rounded-xl border border-line bg-muted/35 p-2.5 sm:flex-col sm:items-start">
        <span className={`grid size-8 shrink-0 place-items-center rounded-lg ${s.bg} ${s.ink}`}><Icon size={17}/></span><div className="min-w-0"><div className="text-[11px] font-bold text-ink">{title}</div><div className="text-[10px] leading-4 text-ink-muted">{detail}</div></div>
        {i!==2&&<ArrowRight size={12} className="ml-auto text-ink-muted sm:absolute sm:right-2 sm:top-3"/>}
      </div>;
    })}
  </div>;
}

function NodeDetails({node,signals}:{node:PlanNode;signals:PlanSignal[]}){
  const actual=node.actual,s=groupStyle[node.group],Icon=s.icon;
  const metrics=[
    ["Plan rows (per invocation)",format(node.estimate.rows)],["Startup cost (planner units)",format(node.estimate.startupCost)],["Total cost (planner units)",format(node.estimate.totalCost)],
    ["Actual rows / loop",format(actual?.rowsPerLoop)],["Actual loops",format(actual?.loops,0)],["Approx. output rows across loops",format(actual?.approxOutputRows)],
    ["Actual total time / loop (ms)",format(actual?.totalTimePerLoopMs,3)],["Rows removed by filter / loop",format(actual?.removedByFilterPerLoop)],
  ];
  return <div className="min-w-0 space-y-4">
    <Card className="min-w-0">
      <CardHeader icon={Icon} title="Operator detail" subtitle="Exact fields retained from this sanitized artifact."/>
      <div className="flex flex-wrap items-center gap-2"><Chip className={`${s.bg} ${s.ink} ring-current/20`}>{s.label}</Chip><span className="font-mono text-xs text-ink-muted">{node.id} · depth {node.depth+1}</span></div>
      <h3 className="mt-2 break-words text-xl font-bold text-ink">{node.operator}</h3>
      <div className="mt-3 rounded-xl border border-line bg-muted/40 p-3">
        <span className="text-[10px] font-bold uppercase tracking-wider text-ink-muted">Captured object binding</span>
        <div className="mt-1 break-all font-mono text-xs font-semibold text-ink">{bindingName(node.binding)}</div>
        <p className="mt-1 text-[11px] leading-5 text-ink-muted">{node.binding.status==="matched"?"Qualified name found in the selected metadata. Artifact origin is unverified.":node.binding.status==="missing_schema"?"A Schema name is missing. No inference from aliases or search path.":node.binding.status==="not_applicable"?"No table attribution for this operator.": "No unique exact captured relation; imported identifiers remain hidden."}</p>
        {node.capturedIndex&&<div className="mt-2 text-[11px] leading-5 text-ink-muted">Captured index name match: <code className="break-all text-ink">{node.capturedIndex}</code></div>}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2"><Chip className="bg-sky-500/10 text-sky-700 ring-sky-500/25 dark:text-sky-300">Planner estimates</Chip>{actual&&<Chip className="bg-emerald-500/10 text-emerald-700 ring-emerald-500/25 dark:text-emerald-300">{actual.loops===0?"Reported · not executed":"Reported actual"}</Chip>}</div>
      <dl className="mt-2 divide-y divide-line overflow-hidden rounded-xl border border-line">
        {metrics.map(([name,value])=><div key={name} className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-2 bg-elevated px-3 py-2.5"><dt className="text-[11px] leading-4 text-ink-muted">{name}</dt><dd className="max-w-[10rem] break-all text-right font-mono text-xs font-semibold tabular-nums text-ink">{value}</dd></div>)}
      </dl>
      <p className="mt-2 text-[11px] leading-5 text-ink-muted">— = not available. Times include child work; output across loops is approximate. Never add node metrics into query totals.</p>
    </Card>
    <Card>
      <CardHeader title="Diagnostic signals" icon={AlertTriangle} subtitle="Conservative, artifact-derived checks, not schema rules or automatic recommendations."/>
      {signals.length?<div className="space-y-2">{signals.map(signal=><div key={signal.kind} className="rounded-xl border border-line bg-muted/35 p-3"><div className="flex flex-wrap items-center gap-2"><AlertTriangle size={14} className="text-amber-600 dark:text-amber-300"/><h4 className="text-xs font-bold text-ink">{signal.title}</h4><Chip className="bg-muted text-ink-muted ring-line">{evidenceLabels[signal.evidence]}</Chip></div><p className="mt-1.5 text-xs leading-5 text-ink-muted">{signal.detail}</p></div>)}</div>:<p className="rounded-xl border border-dashed border-line p-4 text-xs leading-5 text-ink-muted">No supported signal triggered on this operator. That does not establish good performance or correctness.</p>}
    </Card>
  </div>;
}
type Filter="all"|"signals"|"unbound"|"scan"|"join";
function PlanInspector({report}:{report:PlanReport}){
  const [selected,setSelected]=useState(report.nodes[0].id);
  const [filter,setFilter]=useState<Filter>("all");
  const [search,setSearch]=useState("");
  const detailsAnchor=useRef<HTMLDivElement|null>(null);
  const signalByNode=useMemo(()=>{
    const grouped=new Map<string,PlanSignal[]>();
    for(const s of report.signals)grouped.set(s.nodeId,[...(grouped.get(s.nodeId)??[]),s]);
    return grouped;
  },[report]);
  const visible=report.nodes.filter(n=>
    (filter==="all"||filter==="signals"&&signalByNode.has(n.id)||filter==="unbound"&&n.binding.status!=="matched"&&n.binding.status!=="not_applicable"||filter===n.group)&&
    (!search.trim()||`${n.id} ${n.operator} ${bindingName(n.binding)}`.toLowerCase().includes(search.trim().toLowerCase())));
  const node=report.nodes.find(n=>n.id===selected)??report.nodes[0];
  const summary=report.summary;
  const grouped=Object.entries(groupStyle).map(([k,s])=>({key:k,...s,count:report.nodes.filter(n=>n.group===k).length})).filter(g=>g.count>0);
  const evidence=report.origin==="synthetic"?"Illustrative runtime fields":report.evidence==="estimated"?"Estimates only":report.evidence==="mixed"?"Mixed / partial fields":"Reported runtime fields";
  return <div className="space-y-4" aria-label="Workload plan summary">
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-elevated px-4 py-3">
      <div className="flex flex-wrap items-center gap-2"><Chip className={report.origin==="synthetic"?"bg-violet-500/10 text-violet-700 ring-violet-500/25 dark:text-violet-300":"bg-amber-500/10 text-amber-700 ring-amber-500/25 dark:text-amber-300"}>{report.origin==="synthetic"?"Synthetic · fictional":"Imported · unverified"}</Chip><Chip className="bg-sky-500/10 text-sky-700 ring-sky-500/25 dark:text-sky-300">{evidence}</Chip><span className="text-xs text-ink-muted">{report.origin==="synthetic"?"Independent workshop example · not this datastore":"Bound to selected snapshot by names only"}</span></div>
      <span className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300"><ShieldCheck size={14}/> Sanitized locally · no execution</span>
    </div>
    <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
      <MetricTile label="Operators" value={summary.operators} sub={`${summary.depth} tree level${summary.depth===1?"":"s"}`} icon={GitBranch} tone="join"/>
      <MetricTile label="Exact name matches" value={`${summary.matchedNodes} / ${summary.relationNodes}`} sub="Relation-bearing nodes · not proof of source" icon={Database} tone="scan"/>
      <MetricTile label={report.origin==="synthetic"?"Illustrative execution":"Reported execution"} value={report.executionTimeMs===null?"—":`${format(report.executionTimeMs,3)} ms`} sub={`${summary.actualNodes}/${summary.operators} nodes supply actual counters`} icon={Timer} tone="flow"/>
      <MetricTile label="Review signals" value={summary.signals} sub="Potential investigation points · not severity" icon={AlertTriangle} tone="aggregate"/>
    </div>
    <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1.25fr)_minmax(0,0.85fr)]">
      <Card className="min-w-0">
        <CardHeader icon={GitBranch} title="Operator tree" subtitle="Parent before child, in plan order. Select a node to inspect its evidence."/>
        <div aria-label="Operator mix" className="rounded-xl border border-line bg-muted/30 p-3">
          <div className="flex h-2.5 gap-0.5 overflow-hidden rounded-full bg-muted">{grouped.map(g=><span key={g.key} className={g.bar} style={{width:`${g.count/summary.operators*100}%`}}/>)}</div>
          <div className="mt-2.5 flex flex-wrap gap-x-3 gap-y-1">{grouped.map(g=><span key={g.key} className="flex items-center gap-1.5 text-[11px] text-ink-muted"><span className={`size-2 rounded-full ${g.bar}`}/>{g.label} <b className="text-ink">{g.count}</b></span>)}</div>
        </div>
        <div className="mt-3 grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
          <label className="relative min-w-0"><Search size={14} className="pointer-events-none absolute left-3 top-3 text-ink-muted"/><input aria-label="Find operator" className={`${field} w-full pl-8`} placeholder="Find operator or captured entity…" value={search} onChange={e=>setSearch(e.target.value)} maxLength={100}/></label>
          <select aria-label="Filter operators" className={field} value={filter} onChange={e=>setFilter(e.target.value as Filter)}><option value="all">All operators</option><option value="signals">With signals</option><option value="unbound">Unbound relations</option><option value="scan">Scans</option><option value="join">Joins</option></select>
        </div>
        <div className="mb-1 mt-4 flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-ink-muted"><span>Operation / captured object</span><span>{visible.length} of {summary.operators}</span></div>
        <div aria-label="Plan operators" className="max-h-[700px] space-y-1.5 overflow-y-auto">
          {visible.map(n=>{
            const s=groupStyle[n.group],Icon=s.icon,active=node.id===n.id,sc=signalByNode.get(n.id)?.length??0;
            return <div key={n.id} style={{paddingLeft:Math.min(n.depth,5)*9}} className="min-w-0">
              <button type="button" aria-pressed={active} onClick={()=>setSelected(n.id)} aria-label={`${n.id} ${n.operator} ${bindingName(n.binding)}`} className={`group flex w-full min-w-0 items-start gap-2 rounded-xl border p-2.5 text-left transition focus-visible:outline-2 focus-visible:outline-indigo-500 ${active?"border-indigo-400/60 bg-indigo-500/10":"border-line bg-elevated hover:bg-muted"}`}>
                <span className={`grid size-8 shrink-0 place-items-center rounded-lg ${s.bg} ${s.ink}`}><Icon size={15}/></span>
                <span className="min-w-0 flex-1"><span className="flex flex-wrap items-center gap-x-2 gap-y-0.5"><span className="text-[11px] font-mono text-ink-muted">{n.id}</span><b className="break-words text-xs text-ink">{n.operator}</b>{sc>0&&<span className="inline-flex items-center gap-1 rounded-md bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300"><AlertTriangle size={10}/>{sc}</span>}</span>
                  <span className={`mt-0.5 block break-all text-[11px] leading-4 ${n.binding.status==="matched"?"font-mono text-ink":"text-ink-muted"}`}>{bindingName(n.binding)}</span>
                  <span className="mt-1.5 flex flex-wrap gap-x-2 gap-y-0.5 text-[10px] leading-4 text-ink-muted"><span><b className="font-mono text-sky-700 dark:text-sky-300">{format(n.estimate.rows)}</b> est./invocation</span>{n.actual&&n.actual.loops>0?<span><b className="font-mono text-emerald-700 dark:text-emerald-300">{format(n.actual.rowsPerLoop)}</b> actual/loop · ×{format(n.actual.loops,0)} loops</span>:n.actual?<span>0 loops · not executed</span>:<span>No actual counters</span>}</span>
                </span>
              </button>
            </div>;
          })}
          {!visible.length&&<p className="rounded-xl border border-dashed border-line p-4 text-sm text-ink-muted">No operators match these filters.</p>}
        </div>
      </Card>
      <div ref={detailsAnchor} className="min-w-0 scroll-mt-24"><NodeDetails node={node} signals={signalByNode.get(node.id)??[]}/></div>
    </div>
    <Card>
      <CardHeader title="Review queue" subtitle="All triggered checks across this one artifact. Click to inspect the associated operator." icon={AlertTriangle}/>
      {report.signals.length?<div className="grid max-h-[600px] gap-2 overflow-y-auto sm:grid-cols-2">{report.signals.map(s=><Signal key={`${s.nodeId}:${s.kind}`} signal={s} onClick={()=>{setSelected(s.nodeId);setFilter("all");setSearch("");detailsAnchor.current?.scrollIntoView({block:"start"});}}/>)}</div>:<p className="rounded-xl border border-dashed border-line p-4 text-xs text-ink-muted">No supported signals triggered. This one artifact cannot establish healthy workload behavior.</p>}
    </Card>
    <Card>
      <CardHeader icon={ShieldCheck} title="Evidence boundaries" subtitle="Not a workload profile, proof of performance, or instruction to change indexes."/>
      {report.planningTimeMs!==null&&<p className="mb-2 text-xs text-ink-muted">Reported planning time: <strong className="font-mono text-ink">{format(report.planningTimeMs,3)} ms</strong> (separate from execution time).</p>}
      <ul className="space-y-2 text-xs leading-5 text-ink-muted">{report.limitations.map((l,i)=><li key={i} className="flex items-start gap-2"><span className="mt-2 size-1.5 shrink-0 rounded-full bg-indigo-400"/><span>{l}</span></li>)}</ul>
      <p className="mt-3 border-t border-line pt-3 text-xs leading-5 text-ink-muted">Schema Analysis findings remain unchanged. Use verified measurements and controlled workload evidence before deciding on an index, migration or production change.</p>
    </Card>
  </div>;
}

export default function WorkloadView({model,scope,onConnect,onAnalysis}:{model:ModelT|null;scope:WorkloadScope|null;onConnect:()=>void;onAnalysis?:()=>void}){
  const [report,setReport]=useState<PlanReport|null>(null);
  const [second,setSecond]=useState<PlanReport|null>(null);
  const [view,setView]=useState<"a"|"b"|"compare">("a");
  const [revision,setRevision]=useState(0);
  const [error,setError]=useState("");
  const [pending,setPending]=useState<"a"|"b"|null>(null);
  const busy=pending!==null;
  const fileInput=useRef<HTMLInputElement|null>(null);
  const secondInput=useRef<HTMLInputElement|null>(null);
  const request=useRef(0);
  const activeScope=model?.engine==="postgres"&&scope!==null?scope:null;
  const key=activeScope?JSON.stringify([activeScope.projectId,activeScope.storeId,activeScope.scanId,activeScope.versionId]):"none";
  // Parent key changes on selected source/version; a local request generation
  // invalidates both import slots when clearing, replacing or switching scope.
  const scopeKey=useRef(key);
  const invalidate=useCallback(()=>{request.current++;},[]);
  useEffect(()=>{scopeKey.current=key;invalidate();setReport(null);setSecond(null);setView("a");setError("");setPending(null);return invalidate;},[key,invalidate]);
  function clear(){invalidate();setReport(null);setSecond(null);setView("a");setError("");setPending(null);setRevision(x=>x+1);}
  function clearSecond(){invalidate();setSecond(null);setView("a");setError("");setPending(null);}
  function sample(){clear();setReport(syntheticWorkloadPlan());}
  // Render guards prevent either previous capture from being shown before the
  // scope-change cleanup effect runs. Synthetic practice is independent.
  const result=report?.origin==="synthetic"?report:importedInScope(report,activeScope)?report:null;
  const eligible=importedInScope(result,activeScope);
  const resultB=eligible&&importedInScope(second,activeScope)?second:null;
  const comparison=result&&resultB&&activeScope?compareWorkloadPlans(result,resultB,activeScope):null;
  async function importFile(file:File,side:"a"|"b"){
    if(side==="a")clear();else clearSecond();
    const prefix=side==="b"?"Plan B: ":"";
    if(!activeScope||!model||side==="b"&&!eligible){setError(prefix+"Select a captured PostgreSQL datastore and version first.");return;}
    if(file.size>PLAN_MAX_BYTES){setError(prefix+"Plan file exceeds 256 KiB. Export a smaller single plan.");return;}
    const seq=request.current,currentKey=key;
    setPending(side);
    try{
      // File text stays transient; neither original file nor name enters React
      // state, logs, storage, a provider, request body or exported projection.
      const text=await file.text();
      if(request.current!==seq||scopeKey.current!==currentKey)return;
      const parsed=analyzeWorkloadPlan(text,model,activeScope);
      if(side==="a")setReport(parsed);
      else{setSecond(parsed);setView("compare");}
    }catch(e){if(request.current===seq&&scopeKey.current===currentKey)setError(prefix+(e instanceof WorkloadPlanError?e.message:"Could not read this plan file. Choose a valid PostgreSQL EXPLAIN JSON document."));}
    finally{if(request.current===seq&&scopeKey.current===currentKey)setPending(null);}
  }
  function download(plan:PlanReport|null,side?:"a"|"b"){
    if(!plan)return;
    const url=URL.createObjectURL(new Blob([serializeWorkloadSummary(plan)],{type:"application/json"}));
    const a=document.createElement("a");a.href=url;a.download=side?`db-architect-workload-plan-${side}-summary.json`:"db-architect-workload-summary.json";document.body.appendChild(a);a.click();a.remove();window.setTimeout(()=>URL.revokeObjectURL(url),0);
  }
  return <div className="space-y-4">
    <section aria-label="Workload source scope" className="surface min-w-0 p-4 sm:p-5">
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_auto] xl:items-center">
        <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><span className="grid size-10 shrink-0 place-items-center rounded-xl bg-violet-500/10 text-violet-700 dark:text-violet-300"><Gauge size={20}/></span><div className="min-w-0"><h2 className="font-bold text-ink">Workload evidence lab</h2><p className="text-xs text-ink-muted">PostgreSQL query-plan diagnostics</p></div><Chip className="bg-emerald-500/10 text-emerald-700 ring-emerald-500/25 dark:text-emerald-300"><ShieldCheck size={11}/> Offline · local only</Chip></div>
          <p className="mt-3 max-w-2xl text-sm leading-6 text-ink-muted">Inspect an existing EXPLAIN JSON artifact or compare two in the same captured snapshot. Distinguish planner estimates from reported runtime and bind exact captured names. Workload Plans runs nothing against your database.</p>
        </div>
        <VisualGuide/>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1.5 border-t border-line pt-3 text-xs text-ink-muted">
        <span className="font-bold text-ink">Selected captured source</span>
        {activeScope?<><EngineChip engine="postgres"/><span className="break-words font-medium text-ink">{activeScope.project} / {activeScope.store}</span><span className="break-words">{activeScope.label??"Captured schema"}{activeScope.version!=null?` · v${activeScope.version}`:""}</span><span className="font-mono text-[10px]">scan {activeScope.scanId.slice(0,8)}</span><Chip className="bg-muted text-ink-muted ring-line">{activeScope.status}</Chip></>:<span>No eligible attached PostgreSQL version selected. Imports are disabled; the independent example is still available.</span>}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <input ref={fileInput} type="file" accept=".json,application/json" aria-label="Import PostgreSQL EXPLAIN JSON" className="sr-only" disabled={!activeScope||busy} onChange={e=>{const file=e.currentTarget.files?.[0];e.currentTarget.value="";if(file)void importFile(file,"a");}}/>
        <button type="button" className={button} disabled={!activeScope||busy} onClick={()=>fileInput.current?.click()}>{pending==="a"?<Loader2 size={16} className="animate-spin"/>:<Upload size={16}/>} Import EXPLAIN JSON</button>
        <button type="button" className={quiet} onClick={sample}><FlaskConical size={14}/> Try synthetic plan</button>
        {eligible&&<><input ref={secondInput} type="file" accept=".json,application/json" aria-label="Import second PostgreSQL EXPLAIN JSON" className="sr-only" disabled={busy} onChange={e=>{const file=e.currentTarget.files?.[0];e.currentTarget.value="";if(file)void importFile(file,"b");}}/><button type="button" className={quiet} disabled={busy} onClick={()=>secondInput.current?.click()}>{pending==="b"?<Loader2 size={14} className="animate-spin"/>:<GitCompare size={14}/>} {resultB?"Replace Plan B":"Compare a second plan"}</button></>}
        {result&&<><button type="button" onClick={()=>download(result,resultB?"a":undefined)} className={quiet} aria-describedby="workload-export-note"><ArrowDownToLine size={14}/> {resultB?"Download Plan A sanitized summary":"Download sanitized summary"}</button>{resultB&&<button type="button" onClick={()=>download(resultB,"b")} className={quiet} aria-describedby="workload-export-note"><ArrowDownToLine size={14}/> Download Plan B sanitized summary</button>}{(resultB||pending==="b")&&<button type="button" className={quiet} onClick={clearSecond}><X size={14}/> Clear comparison</button>}<button type="button" className={quiet} onClick={clear}><X size={14}/> {resultB?"Clear both plans":"Clear plan"}</button></>}
        {!activeScope&&<button type="button" className={quiet} onClick={onConnect}><Database size={14}/> Connect / import schema</button>}
        {onAnalysis&&<button type="button" className={`${quiet} sm:ml-auto`} onClick={onAnalysis}>Schema Analysis <ArrowRight size={13}/></button>}
      </div>
      <p className="mt-2 text-[11px] leading-5 text-ink-muted">Up to two existing single-plan PostgreSQL FORMAT JSON files · each ≤256 KiB · ≤{PLAN_MAX_NODES} operators · ≤{PLAN_MAX_DEPTH+1} tree levels. Query text, raw identifiers, literals, filters and parameters are discarded. Do not generate or run a new plan here.</p>
      {result&&<p id="workload-export-note" className="mt-1.5 text-[11px] leading-5 text-ink-muted">{result.origin==="imported"?"The sanitized summary includes selected project, store, scan and version IDs/labels, exact matched schema/table/index names and reported metrics. These may be sensitive; review before sharing.":"The synthetic summary contains fictional fixture names and illustrative metrics only, not the selected source. Review before sharing."}</p>}
      {error&&<div role="alert" className="mt-3 flex items-start gap-2 rounded-xl border border-amber-500/25 bg-amber-500/5 p-3 text-xs leading-5 text-ink"><AlertTriangle size={16} className="shrink-0 text-amber-600 dark:text-amber-300"/>{error}</div>}
    </section>
    {comparison&&resultB&&<div role="group" aria-label="Plan view" className="flex flex-wrap gap-1 rounded-xl border border-line bg-muted/40 p-1.5">
      {([{ id:"compare", label:"Comparison", icon:GitCompare },{ id:"a",label:"Plan A",icon:FileJson },{ id:"b",label:"Plan B",icon:FileJson }] as const).map(item=><button key={item.id} type="button" aria-pressed={view===item.id} onClick={()=>setView(item.id)} className={`flex min-w-0 items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold focus-visible:outline-2 focus-visible:outline-indigo-500 ${view===item.id?"bg-elevated text-ink shadow-sm ring-1 ring-line":"text-ink-muted hover:text-ink"}`}><item.icon size={14} className={item.id==="a"?"text-sky-600 dark:text-sky-300":item.id==="b"?"text-violet-600 dark:text-violet-300":"text-indigo-600 dark:text-indigo-300"}/>{item.label}</button>)}
    </div>}
    {result?(comparison&&resultB&&view==="compare"?<WorkloadComparisonView a={result} b={resultB} comparison={comparison}/>:<PlanInspector key={`${revision}-${view}`} report={view==="b"&&resultB?resultB:result}/>):<div className="grid gap-4 lg:grid-cols-[1.1fr_0.9fr]">
      <Card>
        <div className="grid size-12 place-items-center rounded-2xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-300"><FileJson size={24}/></div>
        <h3 className="mt-4 text-lg font-bold tracking-tight text-ink">Inspect evidence, not assumptions.</h3>
        <p className="mt-2 max-w-lg text-sm leading-6 text-ink-muted">Start with a previously exported PostgreSQL JSON plan and the matching captured schema, or explore a fictional sample. Plan origin is unverified even when object names match.</p>
        <div className="mt-4 grid gap-2 sm:grid-cols-2"><div className="rounded-xl border border-line bg-sky-500/5 p-3"><Gauge size={18} className="text-sky-700 dark:text-sky-300"/><h4 className="mt-2 text-xs font-bold text-ink">Planner estimates</h4><p className="mt-1 text-xs leading-5 text-ink-muted">Rows and costs, not time or production workload measurements.</p></div><div className="rounded-xl border border-line bg-emerald-500/5 p-3"><Activity size={18} className="text-emerald-700 dark:text-emerald-300"/><h4 className="mt-2 text-xs font-bold text-ink">Reported actuals</h4><p className="mt-1 text-xs leading-5 text-ink-muted">Only when present, including rows per loop, loops and optional elapsed time.</p></div></div>
      </Card>
      <Card>
        <CardHeader title="Before importing" subtitle="Use an existing authorized plan file." icon={ShieldCheck}/>
        <ol className="space-y-3">{["Select its captured PostgreSQL datastore and schema version.","Choose a local standard single-plan EXPLAIN JSON file. Qualified Schema and Relation Name fields are needed for an exact relation match.","Review the sanitized operators and bounded signals. Nothing leaves this page unless you explicitly download the sanitized summary."].map((s,i)=><li key={s} className="flex items-start gap-2.5 text-xs leading-5 text-ink-muted"><span className="grid size-6 shrink-0 place-items-center rounded-lg bg-muted font-mono font-bold text-ink">{i+1}</span>{s}</li>)}</ol>
        <p className="mt-4 rounded-xl border border-amber-500/20 bg-amber-500/5 p-3 text-xs leading-5 text-ink-muted">An estimate is not a measured result. A reported actual does not establish verified origin, workload frequency, causal bottlenecks or an index recommendation.</p>
      </Card>
    </div>}
    {activeScope && <WorkloadAggregateView key={key} scopeKey={key}/>}
  </div>;
}
