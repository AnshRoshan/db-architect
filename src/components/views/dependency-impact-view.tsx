"use client";

import { useMemo, useState } from "react";
import { AlertTriangle, ArrowDownLeft, ArrowRight, ArrowUpRight, GitBranch, Link2, Network, ShieldCheck } from "lucide-react";
import { CardHeader, Chip } from "@/components/ui";
import {
  analyzeDependencyImpact, IMPACT_MAX_DEPTH, IMPACT_MAX_ENTITIES, IMPACT_MAX_FIELDS,
  IMPACT_MAX_MAPPING_CHARS, IMPACT_MAX_REACHED, IMPACT_MAX_RELATIONSHIPS,
  type ImpactDirection, type ImpactEdge, type ImpactEntity, type ImpactIssueCode,
  type ImpactModel, type ImpactPath, type ImpactScope,
} from "@/lib/dependency-impact";

const tones = {
  dependencies: "bg-sky-500/10 text-sky-700 ring-sky-500/25 dark:text-sky-300",
  dependents: "bg-violet-500/10 text-violet-700 ring-violet-500/25 dark:text-violet-300",
};
const warn = "bg-amber-500/10 text-amber-700 ring-amber-500/25 dark:text-amber-300";
const neutral = "bg-muted text-ink-muted ring-line";
const reasons: Record<ImpactIssueCode,string> = {
  invalid_entity: "Invalid captured entity",
  ambiguous_entity: "Duplicate or ambiguous entity identity",
  invalid_relationship: "Invalid relationship identity",
  duplicate_relationship: "Duplicate declaration omitted",
  ambiguous_relationship: "Repeated relationship ID refused",
  missing_endpoint: "Endpoint outside or missing from capture",
  ambiguous_endpoint: "Ambiguous endpoint refused",
  invalid_mapping: "Missing, ambiguous or invalid ordered field mapping",
  unknown_provenance: "Unsupported relationship provenance",
};
const provenance = {
  explicit: "Declared",
  inferred_schema: "Inferred · schema",
  inferred_sample: "Inferred · sample",
  user_confirmed: "User-confirmed · not declared",
} as const;

function Mapping({ edge }: { edge: ImpactEdge }) {
  return <div className="min-w-0 rounded-xl border border-line bg-elevated/70 p-3">
    <div className="flex flex-wrap items-center gap-1.5">
      <Chip className={edge.provenance === "explicit" ? neutral : warn}>{provenance[edge.provenance]}</Chip>
      {edge.from.id === edge.to.id && <Chip className={warn}>Self-reference</Chip>}
      {edge.columns.length > 1 && <Chip className={neutral}>{edge.columns.length} ordered fields</Chip>}
    </div>
    <div className="mt-2 grid min-w-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-start gap-1.5 font-mono text-[11px] font-semibold text-ink">
      <span className="break-all text-sky-700 dark:text-sky-300">{edge.from.name}</span><ArrowRight size={13} className="mt-0.5 shrink-0 text-indigo-500"/><span className="break-all text-violet-700 dark:text-violet-300">{edge.to.name}</span>
    </div>
    <ol className="mt-2 space-y-1.5">
      {edge.columns.map((column,i)=><li key={i} className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,1fr)] items-start gap-1.5 rounded-lg bg-muted/40 px-2 py-1.5 text-[10px] leading-4">
        <span className="text-ink-muted">{i+1}</span><code className="break-all text-ink">{column.from}</code><ArrowRight size={11} className="mt-0.5 text-ink-muted"/><code className="break-all text-ink">{column.to}</code>
      </li>)}
    </ol>
  </div>;
}
function PathDetail({ path, root, direction }: { path: ImpactPath; root: ImpactEntity; direction: ImpactDirection }) {
  return <div aria-label="Selected declared path" className="min-w-0 rounded-xl border border-indigo-400/25 bg-indigo-500/[.035] p-3 sm:p-4">
    <div className="flex flex-wrap items-center gap-2"><div className="grid size-8 place-items-center rounded-lg bg-indigo-500/10 text-indigo-600 dark:text-indigo-300"><GitBranch size={15}/></div><h4 className="text-xs font-bold text-ink">One shortest declared path</h4><Chip className={neutral}>{path.hops} hop{path.hops!==1?"s":""}</Chip></div>
    <div className="mt-3 flex min-w-0 flex-wrap items-center gap-1.5">
      <code className="max-w-full break-all rounded-lg bg-indigo-500/10 p-1.5 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300">{root.name}</code>
      {path.steps.map((step,i)=><span key={i} className="flex min-w-0 max-w-full items-center gap-1.5"><span aria-hidden className="shrink-0 text-indigo-500">{direction==="dependencies"?"→":"←"}</span><code className="min-w-0 break-all rounded-lg border border-line bg-elevated p-1.5 text-[11px] text-ink">{direction==="dependencies"?step.to.name:step.from.name}</code></span>)}
    </div>
    <p className="mt-2 text-[11px] leading-5 text-ink-muted">Arrows always represent captured referring → referenced direction, not data movement. Each step is an entity dependency; ordered field pairs are direct declarations, not transitive column lineage.</p>
    <div className="mt-3 space-y-2">{path.steps.map((edge,i)=><div key={i}><p className="mb-1 text-[10px] font-bold uppercase tracking-wider text-ink-muted">Step {i+1}</p><Mapping edge={edge}/></div>)}</div>
  </div>;
}

export default function DependencyImpactView({ model, scope, entity, onAcknowledge, acknowledged }: { model: ImpactModel; scope: ImpactScope | null; entity: ImpactEntity; onAcknowledge?: ()=>void; acknowledged?: boolean }) {
  const report=useMemo(()=>scope?analyzeDependencyImpact(model,entity):null,[model,scope,entity]);
  const [direction,setDirection]=useState<ImpactDirection>("dependents");
  const [selected,setSelected]=useState("");
  if (!scope || !report || report.status==="unavailable") {
    const reason=report?.status==="unavailable"?report.reason:null;
    return <section aria-label="Dependency impact unavailable" className="p-4 sm:p-5">
      <CardHeader icon={AlertTriangle} title="Dependency & change impact unavailable" subtitle={!scope?"Select an exact authorized captured version. Previous or unmatched snapshots are not used.":reason==="capture_limit"?"This capture exceeds the bounded dependency-analysis limits. Select a narrower schema capture.":reason==="ambiguous_selection"?"The selected captured entity name or ID is ambiguous; no dependency path is inferred.":"The selected capture or entity cannot be resolved uniquely."}/>
      {reason==="capture_limit"&&<p className="rounded-xl border border-line bg-muted/30 p-3 text-xs leading-5 text-ink-muted">Limits: {IMPACT_MAX_ENTITIES.toLocaleString()} entities, {IMPACT_MAX_RELATIONSHIPS.toLocaleString()} relationships, {IMPACT_MAX_FIELDS.toLocaleString()} fields and {IMPACT_MAX_MAPPING_CHARS.toLocaleString()} normalized mapping characters. No partial result is fabricated from oversized input.</p>}
    </section>;
  }
  const current=report[direction], active=current.paths.find(p=>p.entity.id===selected)??current.paths[0];
  const limited=current.depthLimited||current.nodeLimited||current.directLimited;
  const anyLimited=[report.dependencies,report.dependents].some(r=>r.depthLimited||r.nodeLimited||r.directLimited);
  const partial=scope.status==="partial"||report.captureWarnings>0||report.excludedNamespaces>0||report.issueTotal>0||anyLimited;
  return <section aria-label="Dependency and change impact" className="min-w-0 space-y-4 p-4 sm:p-5">
    <div className="min-w-0 space-y-3">
      <CardHeader title="Dependency & change impact" icon={Network} subtitle="Review captured entities that refer to this object, directly or through other declared relationships."/>
      <div className="flex flex-wrap items-center gap-2"><Chip className="bg-emerald-500/10 text-emerald-700 ring-emerald-500/25 dark:text-emerald-300"><ShieldCheck size={11}/> Captured metadata only</Chip><Chip className={neutral}>No execution</Chip>{partial&&<Chip className={warn}>Partial / bounded evidence</Chip>}</div>
      <div className="rounded-xl border border-line bg-muted/25 p-3">
        <div className="text-[10px] font-bold uppercase tracking-wider text-ink-muted">Selected capture</div>
        <p className="mt-1 text-xs font-semibold break-words text-ink">{scope.project} / {scope.store}</p>
        <p className="mt-0.5 text-[11px] leading-5 text-ink-muted">{scope.label??"Captured schema"}{scope.version!=null?` · v${scope.version}`:""} · {scope.status} · scan <code>{scope.scanId.slice(0,8)}</code></p>
        <p className="mt-2 border-t border-line pt-2 font-mono text-sm font-bold break-all text-ink">{report.root.name}</p>
      </div>
      <p className="text-[11px] leading-5 text-ink-muted">Only exact declared relationship entries with unique captured endpoints and ordered field mappings are traversed. A declaration is not proof of enforcement, actual migration impact, cascade behavior or observed lineage.</p>
    </div>
    <div className="grid min-w-0 grid-cols-2 gap-2">
      {([{id:"dependents",label:"Referenced by",hint:"Review if this entity changes",icon:ArrowDownLeft},{id:"dependencies",label:"References",hint:"Objects this entity depends on",icon:ArrowUpRight}] as const).map(({id,label,hint,icon:Icon})=>{
        const data=report[id];
        return <button key={id} type="button" aria-label={`${label}: ${data.paths.length}${data.depthLimited||data.nodeLimited?"+":""} reached, ${data.directTotal} direct declarations`} aria-pressed={id===direction} onClick={()=>{setDirection(id);setSelected("");}} className={`min-w-0 rounded-xl border p-3 text-left transition focus-visible:outline-2 focus-visible:outline-indigo-500 ${direction===id?"border-indigo-400/55 bg-indigo-500/[.07]":"border-line bg-elevated hover:bg-muted/50"}`}>
          <span className="flex flex-wrap items-center gap-1.5"><Icon size={15} className={id==="dependencies"?"text-sky-600 dark:text-sky-300":"text-violet-600 dark:text-violet-300"}/><span className="text-xs font-bold text-ink">{label}</span></span>
          <span className="mt-2 block text-xl font-bold tabular-nums text-ink">{data.paths.length}{data.depthLimited||data.nodeLimited?"+":""}<span className="ml-1 text-[10px] font-semibold text-ink-muted">reached</span></span>
          <span className="mt-1 block text-[11px] leading-4 text-ink-muted">{data.directTotal} direct declaration{data.directTotal!==1?"s":""} · {hint}</span>
        </button>;
      })}
    </div>
    <div className="rounded-xl border border-line bg-elevated/70 p-3 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2"><h4 className="flex items-center gap-1.5 text-sm font-bold text-ink"><Link2 size={15} className="text-indigo-600 dark:text-indigo-300"/>Direct declarations</h4><Chip className={tones[direction]}>{current.directTotal} in this direction</Chip></div>
      <p className="mt-1 text-[11px] text-ink-muted">Each validated referring → referenced mapping, including self-loops; no inferred edges.</p>
      {current.direct.length?<div aria-label="Direct declared relationships" className="mt-3 grid min-w-0 max-h-[480px] gap-2 overflow-y-auto xl:grid-cols-2">{current.direct.map(edge=><Mapping key={edge.key} edge={edge}/>)}</div>:<p className="mt-3 rounded-xl border border-dashed border-line p-3 text-xs text-ink-muted">No validated direct declaration in this direction in the captured graph.</p>}
      {current.directLimited&&<p className="mt-2 text-xs text-amber-700 dark:text-amber-300">Direct list is truncated: {current.direct.length} of {current.directTotal} declarations.</p>}
    </div>
    <div className="rounded-xl border border-line bg-elevated/70 p-3 sm:p-4">
      <div className="flex flex-wrap items-center gap-2"><h4 className="text-sm font-bold text-ink">Transitive review paths</h4><Chip className={tones[direction]}>{current.paths.length} distinct {current.paths.length===1?"entity":"entities"}{current.depthLimited||current.nodeLimited?" · bounded":""}</Chip></div>
      <p className="mt-1 text-[11px] leading-5 text-ink-muted">One deterministic shortest path per reached entity, including direct neighbors. The selected root is excluded. Alternative paths are not enumerated.</p>
      {limited&&<p className="mt-2 rounded-lg bg-amber-500/5 p-2 text-xs leading-5 text-amber-700 dark:text-amber-300">{current.depthLimited?`Depth limit (${IMPACT_MAX_DEPTH} hops) reached. `:""}{current.nodeLimited?`Distinct-entity limit (${IMPACT_MAX_REACHED}) reached. `:""}{current.directLimited?"Direct list capped. ":""}The displayed neighborhood is not exhaustive.</p>}
      {active?<div className="mt-3 grid min-w-0 items-start gap-3 xl:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
        <div aria-label="Reached captured entities" className="min-w-0 max-h-[440px] space-y-1.5 overflow-y-auto">
          {current.paths.map(path=><button key={path.entity.id} type="button" aria-pressed={active.entity.id===path.entity.id} aria-label={`Inspect path to ${path.entity.name}`} onClick={()=>setSelected(path.entity.id)} className={`flex w-full min-w-0 items-center gap-2 rounded-xl border px-3 py-2.5 text-left transition focus-visible:outline-2 focus-visible:outline-indigo-500 ${active.entity.id===path.entity.id?"border-indigo-400/55 bg-indigo-500/10":"border-line bg-muted/25 hover:bg-muted"}`}>
            <span className="min-w-0 flex-1 break-all font-mono text-[11px] font-semibold text-ink">{path.entity.name}</span><Chip className={neutral}>{path.hops} {path.hops===1?"hop":"hops"}</Chip>
          </button>)}
        </div><PathDetail path={active} root={report.root} direction={direction}/>
      </div>:<p className="mt-3 rounded-xl border border-dashed border-line p-3 text-xs text-ink-muted">No other captured entity reached by validated declared paths. This does not establish that no real dependency exists.</p>}
    </div>
    <div className="min-w-0 rounded-xl border border-line bg-elevated/70 p-3 sm:p-4">
      <div className="flex flex-wrap items-center gap-2"><h4 className="text-sm font-bold text-ink">Declared cycles</h4><Chip className={report.cycleCount?warn:neutral}>{report.cycleCount} group{report.cycleCount!==1?"s":""} in reach</Chip></div>
      <p className="mt-1 text-[11px] leading-5 text-ink-muted">Actual graph cycles or self-references among validated declarations that intersect either inspected neighborhood; not evidence of runtime loops or unsafe cascade.</p>
      {report.cycles.length?<div aria-label="Detected declared cycles" className="mt-3 space-y-2">{report.cycles.map((group,i)=><div key={i} className="rounded-xl border border-amber-500/20 bg-amber-500/5 p-3"><div className="flex flex-wrap items-center gap-1.5"><Chip className={warn}>{group.memberCount===1?"Self-reference":`${group.memberCount} mutually reachable entities`}</Chip>{group.memberCount>1&&group.selfLoop&&<Chip className={neutral}>Includes self-reference</Chip>}</div><div className="mt-2 flex flex-wrap gap-1.5">{group.members.map(m=><code key={m.id} className="max-w-full break-all rounded-md bg-muted p-1.5 text-[11px] text-ink">{m.name}</code>)}</div>{group.members.length<group.memberCount&&<p className="mt-1 text-[11px] text-ink-muted">Showing {group.members.length} of {group.memberCount} members.</p>}</div>)}</div>:<p className="mt-3 text-xs text-ink-muted">No declared cycle intersects the inspected neighborhood within this capture.</p>}
      {report.cycles.length<report.cycleCount&&<p className="mt-2 text-xs text-amber-700 dark:text-amber-300">Showing {report.cycles.length} of {report.cycleCount} cycle groups.</p>}
    </div>
    <div className="min-w-0 rounded-xl border border-line bg-elevated/70 p-3 sm:p-4">
      <div className="flex flex-wrap items-center gap-2"><h4 className="text-sm font-bold text-ink">Non-authoritative direct links</h4><Chip className={warn}>{report.inferredTotal} on this entity</Chip></div>
      <p className="mt-1 text-[11px] leading-5 text-ink-muted">Inferred or user-confirmed relationships are shown separately, never included in declared transitive paths/cycles.</p>
      {report.inferred.length?<div aria-label="Non-authoritative links" className="mt-3 grid min-w-0 max-h-[420px] gap-2 overflow-y-auto xl:grid-cols-2">{report.inferred.map(edge=><Mapping key={edge.key} edge={edge}/>)}</div>:<p className="mt-3 text-xs text-ink-muted">No validated non-authoritative direct mapping for this object.</p>}
      {report.inferred.length<report.inferredTotal&&<p className="mt-2 text-xs text-amber-700 dark:text-amber-300">Showing {report.inferred.length} of {report.inferredTotal} direct links.</p>}
    </div>
    <div className="min-w-0 rounded-xl border border-line bg-muted/30 p-3 sm:p-4">
      <div className="flex flex-wrap items-center gap-2"><h4 className="flex items-center gap-1.5 text-sm font-bold text-ink"><AlertTriangle size={15} className="text-amber-600 dark:text-amber-300"/>Capture boundaries</h4><Chip className={partial?warn:neutral}>{report.issueTotal} refused / omitted entries</Chip></div>
      <p className="mt-1 text-[11px] leading-5 text-ink-muted">{report.entities} unique valid entities · {report.declaredEdges} validated declared mappings · {report.excludedNamespaces} excluded namespaces · {report.captureWarnings} capture warnings. Counts describe captured metadata, not the full database.</p>
      {Object.keys(report.issues).length>0&&<ul aria-label="Graph-wide omitted evidence" className="mt-3 space-y-1.5">{Object.entries(report.issues).sort(([a],[b])=>a.localeCompare(b)).map(([code,count])=><li key={code} className="flex items-start justify-between gap-2 rounded-lg border border-line bg-elevated p-2.5 text-[11px]"><span className="text-ink-muted">{reasons[code as ImpactIssueCode]}</span><b className="tabular-nums text-ink">{count}</b></li>)}</ul>}
      {report.boundaries.length>0&&<div className="mt-3"><h5 className="mb-2 text-xs font-bold text-ink">Refused mappings touching inspected entities</h5><ul aria-label="Nearby refused links" className="space-y-1.5">{report.boundaries.map((b,i)=><li key={i} className="rounded-lg border border-line bg-elevated p-2.5 text-[11px] text-ink-muted"><p>{reasons[b.code]}</p><p className="mt-1 break-all font-mono text-ink">{b.from?.name??"Unresolved endpoint"} → {b.to?.name??"Unresolved endpoint"}</p></li>)}</ul>{report.boundaries.length<report.boundaryTotal&&<p className="mt-1 text-[11px] text-ink-muted">Showing {report.boundaries.length} of {report.boundaryTotal} nearby omissions.</p>}</div>}
      <p className="mt-3 text-[11px] leading-5 text-ink-muted">The canonical relationship list can omit multiple declarations between the same entity pair. Unselected schemas, malformed/ambiguous endpoints, application queries, views, jobs, CDC and other stores can hide real dependencies. No execution, migration plan, cascade prediction, row values, or observed data/column lineage is produced.</p>
    </div>
    {onAcknowledge && <div className="rounded-xl border border-indigo-400/30 bg-indigo-500/5 p-3"><p className="text-xs leading-5 text-ink-muted">After reviewing these captured paths and boundaries, acknowledge the evidence for this guide only. This does not mark a finding fixed or certify the change.</p><button type="button" disabled={acknowledged} onClick={onAcknowledge} className="mt-3 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-500 focus-visible:outline-2 focus-visible:outline-indigo-500 disabled:opacity-60">{acknowledged ? "Dependency evidence acknowledged" : "Acknowledge dependency evidence"}</button></div>}
    <div className="text-[11px] text-ink-muted">Use the existing Diff & Migrate workflow for reviewable schema changes; this view is only supporting dependency evidence.</div>
  </section>;
}
