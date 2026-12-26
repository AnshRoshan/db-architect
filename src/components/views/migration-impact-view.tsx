"use client";

import { useState } from "react";
import { AlertTriangle, ArrowLeftRight, ArrowRight, GitBranch, ShieldCheck } from "lucide-react";
import { CardHeader, Chip } from "@/components/ui";
import type { ImpactGroup, MigrationImpactReview, ReviewChangeKind, ReviewSide, ReviewSnapshot, ReviewUnavailable, SideUnavailable } from "@/lib/migration-impact";

const beforeTone="bg-sky-500/10 text-sky-700 ring-sky-500/25 dark:text-sky-300";
const afterTone="bg-violet-500/10 text-violet-700 ring-violet-500/25 dark:text-violet-300";
const caution="bg-amber-500/10 text-amber-700 ring-amber-500/25 dark:text-amber-300";
const neutral="bg-muted text-ink-muted ring-line";
const unavailable: Record<ReviewUnavailable,string>={
  capture_scope:"One or both captured versions do not match the authorized selected project, scan, version, engine or terminal status.",
  different_store:"Impact review requires two captured versions of the same attached datastore. Cross-store or unattached schema diffs remain available without identity inference.",
  different_engine:"The two captured engines differ. An engine-conversion diff is not treated as the same captured dependency graph.",
  unsupported_engine:"This engine is not supported for migration dependency review.",
  same_capture:"Choose two different captured versions.",
  capture_limit:"The selected captures or change list exceed bounded migration-impact review limits. The existing schema diff is unchanged.",
  invalid_diff:"The comparison's change entries cannot be safely associated with captured entities.",
  review_failed:"The captured dependency review could not be produced. No impact is inferred.",
};
const sideUnavailable: Record<SideUnavailable,string>={
  not_present:"No exact entity of this name in this capture. This is captured absence, not proof of a physical add/drop; graph review is unavailable on this side.",
  rename_candidate:"Unconfirmed rename candidate; target identity and its impact review are withheld. Inspect the proposed object separately in Explorer.",
  identity_ambiguous:"Captured identity, name, ID or kind is ambiguous or inconsistent; no pairing or dependency review is inferred.",
  missing_identity:"The exact changed entity cannot be resolved in the expected capture.",
  graph_limit:"This captured graph exceeds bounded graph analysis limits.",
  invalid_graph:"The captured relationship graph could not be validated.",
};
const changeLabels:Record<ReviewChangeKind,string>={
  add_entity:"Add entity",drop_entity:"Drop entity",add_field:"Add field",drop_field:"Drop field",alter_field:"Alter field",
  add_index:"Add index",drop_index:"Drop index",add_constraint:"Add constraint",drop_constraint:"Drop constraint",rename_candidate:"Rename candidate",
};
const identityLabels:Record<ImpactGroup["identity"],string>={
  same_captured_name:"Same captured name / ID / kind",
  source_only:"Only in source capture",
  target_only:"Only in target capture",
  rename_candidate:"Unconfirmed rename candidate",
  identity_ambiguous:"Ambiguous identity · refused",
  missing_identity:"Missing exact identity · refused",
};
function SnapshotLabel({snapshot,side}:{snapshot:ReviewSnapshot;side:"before"|"after"}){
  const tone=side==="before"?beforeTone:afterTone;
  return <div className="min-w-0 rounded-xl border border-line bg-elevated p-3">
    <div className="flex flex-wrap items-center gap-1.5"><Chip className={tone}>{side==="before"?"Before · source":"After · target"}</Chip><Chip className={snapshot.status==="partial"?caution:neutral}>{snapshot.status}</Chip></div>
    <p className="mt-2 break-words text-xs font-semibold text-ink">{snapshot.label??"Captured schema"}{snapshot.version!=null?` · v${snapshot.version}`:""}</p>
    <p className="mt-1 text-[10px] leading-4 text-ink-muted">Scan <code>{snapshot.scanId.slice(0,8)}</code> · version <code>{snapshot.versionId.slice(0,8)}</code></p>
  </div>;
}
function SideReview({side,review}:{side:"before"|"after";review:ReviewSide}){
  const name=side==="before"?"Before dependency evidence":"After dependency evidence";
  const tone=side==="before"?beforeTone:afterTone;
  return <section aria-label={name} className="min-w-0 rounded-xl border border-line bg-elevated p-3">
    <div className="flex flex-wrap items-center gap-2"><Chip className={tone}>{side==="before"?"Before · source":"After · target"}</Chip><h4 className="text-xs font-bold text-ink">Declared dependents</h4></div>
    {review.status==="unavailable"?<p className="mt-3 rounded-lg border border-amber-500/20 bg-amber-500/5 p-3 text-xs leading-5 text-ink-muted">{sideUnavailable[review.reason]}</p>:<>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <div className="min-w-0 rounded-lg bg-muted/40 p-2.5"><b className="block text-xl font-bold tabular-nums text-ink">{review.directCount}</b><span className="text-[10px] font-semibold text-ink-muted">Direct declarations</span></div>
        <div className="min-w-0 rounded-lg bg-muted/40 p-2.5"><b className="block text-xl font-bold tabular-nums text-ink">{review.reachedCount}{review.depthLimited||review.nodeLimited?"+":""}</b><span className="text-[10px] font-semibold text-ink-muted">Distinct entities reached</span></div>
      </div>
      <h5 className="mt-3 text-xs font-bold text-ink">Direct referring fields</h5>
      {review.direct.length?<div aria-label={`${side} direct dependents`} className="mt-2 space-y-2">{review.direct.map((e,i)=><div key={i} className="min-w-0 rounded-lg border border-line bg-muted/20 p-2.5">
        <div className="flex flex-wrap items-center gap-1.5"><code className="min-w-0 break-all text-[11px] font-bold text-ink">{e.referrer}</code>{e.selfReference&&<Chip className={neutral}>Self-reference</Chip>}</div>
        <ol className="mt-1.5 space-y-1">{e.fields.map((c,i)=><li key={i} className="grid grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,1fr)] items-start gap-1.5 text-[10px] leading-4"><span className="text-ink-muted">{i+1}</span><code className="break-all text-sky-700 dark:text-sky-300">{c.from}</code><ArrowRight size={11} className="mt-0.5 text-ink-muted"/><code className="break-all text-violet-700 dark:text-violet-300">{c.to}</code></li>)}</ol>
        {e.columnCount>e.fields.length&&<p className="mt-1 text-[10px] text-ink-muted">{e.fields.length} of {e.columnCount} ordered field pairs shown.</p>}
      </div>)}</div>:<p className="mt-2 text-xs leading-5 text-ink-muted">No validated direct declaration displayed in this capture.</p>}
      {review.direct.length<review.directCount&&<p className="mt-1 text-[11px] text-ink-muted">Showing {review.direct.length} of {review.directCount} direct declarations.</p>}
      <h5 className="mt-3 text-xs font-bold text-ink">Indirect shortest paths <span className="font-normal text-ink-muted">({review.indirectCount} reached with 2+ hops)</span></h5>
      {review.indirect.length?<div aria-label={`${side} indirect paths`} className="mt-2 max-h-[350px] space-y-2 overflow-y-auto">{review.indirect.map(p=><div key={p.entity} className="rounded-lg border border-line bg-muted/20 p-2.5"><div className="flex flex-wrap items-center gap-1.5"><code className="break-all text-[11px] font-semibold text-ink">{p.entity}</code><Chip className={neutral}>{p.hops} hops</Chip></div>
        <div className="mt-1.5 flex flex-wrap items-center gap-1 text-[10px] leading-5 text-ink-muted">{p.chain.map((entity,i)=><span key={i} className="flex min-w-0 max-w-full items-center gap-1">{i>0&&<span aria-hidden className="shrink-0 text-indigo-500">←</span>}<code className="min-w-0 break-all">{entity}</code></span>)}</div>
      </div>)}</div>:<p className="mt-2 text-xs leading-5 text-ink-muted">No indirect shortest path displayed. Absence is not proof of no impact.</p>}
      {review.indirect.length<review.indirectCount&&<p className="mt-1 text-[11px] text-ink-muted">Showing {review.indirect.length} of {review.indirectCount} reached indirect paths.</p>}
      <div className="mt-3 rounded-lg border border-line bg-muted/30 p-2.5 text-[11px] leading-5 text-ink-muted">
        <p>{review.inferredExcluded} non-authoritative direct links excluded · {review.issueCount} graph-wide refused/omitted entries · {review.boundaryCount} nearby refused mappings.</p>
        <p>{review.excludedNamespaces} excluded namespaces · {review.captureWarnings} capture warnings.</p>
        {(review.depthLimited||review.nodeLimited||review.directLimited||review.projectionLimited)&&<p className="mt-1 font-semibold text-amber-700 dark:text-amber-300">Bounded/partial display. {review.depthLimited?"Depth limit reached. ":""}{review.nodeLimited?"Reach limit reached. ":""}{review.directLimited||review.projectionLimited?"Some mappings or paths are omitted.":""}</p>}
      </div>
    </>}
  </section>;
}

export default function MigrationImpactView({review}:{review:MigrationImpactReview}){
  const [selected,setSelected]=useState("");
  if(review.status==="unavailable")return <section aria-label="Migration impact review unavailable" className="mt-4 rounded-xl border border-amber-500/20 bg-amber-500/5 p-4">
    <CardHeader title="Migration impact review unavailable" icon={AlertTriangle} subtitle={unavailable[review.reason]}/>
    <p className="text-xs leading-5 text-ink-muted">This does not block the existing schema diff or validate migration safety. No dependent identity is guessed.</p>
  </section>;
  const group=review.groups.find(g=>g.name===selected)??review.groups[0];
  const partial=review.scope.source.status==="partial"||review.scope.target.status==="partial"||review.omittedGroups>0||review.skippedRows>0||
    review.groups.some(g=>g.identity!=="same_captured_name"||[g.before,g.after].some(s=>s.status==="unavailable"||s.issueCount>0||s.excludedNamespaces>0||s.captureWarnings>0||s.depthLimited||s.nodeLimited||s.directLimited||s.projectionLimited));
  return <section aria-label="Migration change impact review" className="mt-4 min-w-0 space-y-3 rounded-2xl border border-line bg-muted/20 p-3 sm:p-4">
    <CardHeader icon={GitBranch} title="Migration change-impact review" subtitle="Which captured entities reference the changed object? Compare source and target declared dependencies independently."/>
    <div className="flex flex-wrap items-center gap-2"><Chip className="bg-emerald-500/10 text-emerald-700 ring-emerald-500/25 dark:text-emerald-300"><ShieldCheck size={11}/> Captured metadata only</Chip><Chip className={neutral}>No execution</Chip>{partial&&<Chip className={caution}>Partial / bounded evidence</Chip>}</div>
    <div className="rounded-xl border border-line bg-elevated/70 p-3"><span className="text-[10px] font-bold uppercase tracking-wider text-ink-muted">Same attached datastore</span><p className="mt-1 break-words text-xs font-bold text-ink">{review.scope.store??"Captured datastore"} · {review.scope.engine}</p></div>
    <div className="grid min-w-0 gap-2 sm:grid-cols-2"><SnapshotLabel snapshot={review.scope.source} side="before"/><SnapshotLabel snapshot={review.scope.target} side="after"/></div>
    <div className="flex items-start gap-2 rounded-xl border border-amber-500/20 bg-amber-500/5 p-3 text-[11px] leading-5 text-ink-muted"><AlertTriangle size={15} className="mt-0.5 shrink-0 text-amber-600 dark:text-amber-300"/><p>Exact captured name, ID and kind are metadata matches, not proof of the same live object. A declaration is not enforcement. These paths are candidates for review, not affected rows, actual cascade/lineage, migration safety or a promise that an absent dependency no longer exists.</p></div>
    <div className="flex flex-wrap items-center justify-between gap-2"><h4 className="text-sm font-bold text-ink">Changed captured entities</h4><Chip className={neutral}>{review.groups.length} of {review.totalGroups} groups</Chip></div>
    {review.omittedGroups>0||review.skippedRows>0?<p className="text-[11px] leading-5 text-amber-700 dark:text-amber-300">{review.omittedGroups} group{review.omittedGroups===1?"":"s"} omitted by bounded review or unresolved names; {review.skippedRows} change row{review.skippedRows===1?"":"s"} could not be associated. Destructive changes are shown first. Existing diff rows remain available above.</p>:null}
    {group?<><div aria-label="Changed entity groups" className="grid min-w-0 max-h-[360px] gap-2 overflow-y-auto sm:grid-cols-2">
      {review.groups.map(g=><button key={g.name} type="button" aria-label={`Review impact for ${g.name}`} aria-pressed={group.name===g.name} onClick={()=>setSelected(g.name)} className={`min-w-0 rounded-xl border px-3 py-2.5 text-left transition focus-visible:outline-2 focus-visible:outline-indigo-500 ${group.name===g.name?"border-indigo-400/60 bg-indigo-500/10":"border-line bg-elevated hover:bg-muted"}`}>
        <span className="block break-all font-mono text-xs font-bold text-ink">{g.name}</span><span className="mt-1.5 flex flex-wrap items-center gap-1.5"><Chip className={g.destructive?caution:neutral}>{g.changeCount} change{g.changeCount!==1?"s":""}{g.destructive?" · destructive diff":""}</Chip>{g.identity!=="same_captured_name"&&<Chip className={caution}>{identityLabels[g.identity]}</Chip>}</span>
      </button>)}
    </div>
    <div className="min-w-0 rounded-xl border border-line bg-elevated/60 p-3">
      <CardHeader title={<code className="break-all">{group.name}</code>} icon={ArrowLeftRight} subtitle={identityLabels[group.identity]}/>
      <div className="flex flex-wrap gap-1.5">{group.changes.map(k=><Chip key={k} className={k==="rename_candidate"?caution:neutral}>{changeLabels[k]}</Chip>)}</div>
      <p className="mt-2 text-[11px] leading-5 text-ink-muted">Before and after are independent captured graphs. Arrows in indirect paths point from referring to referenced objects. No transitive column mapping, count delta, or pass/fail safety score is inferred.</p>
      <div className="mt-3 grid min-w-0 items-start gap-3 xl:grid-cols-2"><SideReview side="before" review={group.before}/><SideReview side="after" review={group.after}/></div>
    </div></>:<p className="rounded-xl border border-dashed border-line p-4 text-xs leading-5 text-ink-muted">No changed entities are available for review from this diff. This is not proof that the captures or migration are complete or safe.</p>}
    <p className="text-[11px] leading-5 text-ink-muted">Only validated canonical declared mappings are used; capture ingestion can omit multiple declarations between the same entities. Unselected schemas, application queries, jobs, views, CDC and other stores may hide dependencies. Use Explorer → Impact for full bounded per-capture paths and review scripts separately.</p>
  </section>;
}
