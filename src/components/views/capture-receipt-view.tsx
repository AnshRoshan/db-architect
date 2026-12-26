"use client";

import { ChevronDown, Download, Fingerprint, FileCheck, Info } from "lucide-react";
import { Chip } from "@/components/ui";
import {
  manifestMatchesSelection,type CaptureManifest,type CaptureSelection,
  type CaptureReceipt,type FingerprintUnavailable,type ManifestUnavailable,type ReportedNamespaces,
} from "@/lib/capture-manifest-contract";

const sourceNames:Record<CaptureReceipt["source"]["method"],string>={
  postgres_ddl_subset:"PostgreSQL DDL subset",
  postgres_catalog:"Recorded PostgreSQL catalog",
  recorded_upload:"Recorded metadata upload",
  recorded_introspection:"Recorded introspection",
  legacy_unknown:"Legacy metadata · method unknown",
};
const unavailableReasons:Record<ManifestUnavailable,string>={
  capture_scope:"The capture or its current datastore cannot be linked exactly.",
  non_terminal:"The scan has not produced a terminal capture.",
  ambiguous_version:"A unique recorded version is unavailable.",
  unsupported_engine:"The v1 receipt currently supports PostgreSQL captures.",
  unsupported_source:"This capture source is outside the receipt contract.",
  proposed_design:"A proposed design is not a captured source.",
  receipt_failed:"The bounded receipt could not be produced.",
};
const hashReasons:Record<FingerprintUnavailable,string>={
  unrecognized_model_version:"Unknown canonical model version",
  invalid_structure:"Invalid or unresolved structural mapping",
  ambiguous_identity:"Duplicate or ambiguous structural identity",
  unsupported_metadata:"Identifier, type or key outside the v1 fingerprint subset",
  structure_limit:"Capture exceeds the bounded fingerprint limits",
};
const neutral="bg-muted text-ink-muted ring-line";
const amber="bg-amber-500/10 text-amber-700 ring-amber-500/25 dark:text-amber-300";
const count=(n:number|null)=>n===null?"Unknown":n.toLocaleString();
function NamespaceList({title,value}:{title:string;value:ReportedNamespaces}){
  return <div className="min-w-0">
    <div className="text-xs font-bold text-ink">{title} · {count(value.count)}</div>
    {value.labels.length>0&&<div className="mt-1.5 flex flex-wrap gap-1.5">{value.labels.map(n=><code key={n} className="max-w-full break-all rounded-md bg-muted px-2 py-1 text-[11px] text-ink">{n}</code>)}</div>}
    {value.state==="unknown"&&<p className="mt-1 text-xs text-ink-muted">Not recorded.</p>}
    {value.state==="invalid"&&<p className="mt-1 text-xs text-ink-muted">Recorded labels could not be represented safely.</p>}
    {value.notShown!==null&&value.notShown>0&&<p className="mt-1 text-xs text-ink-muted">{value.notShown} label{value.notShown!==1?"s":""} not shown in this bounded receipt.</p>}
  </div>;
}
function ScopeValue({label,value}:{label:string;value:string|null}){
  return <div className="min-w-0"><dt className="text-[10px] font-semibold uppercase tracking-wide text-ink-muted">{label}</dt><dd className="mt-1 break-all font-mono text-[11px] leading-5 text-ink">{value??"Unknown"}</dd></div>;
}
function downloadReceipt(receipt:CaptureReceipt){
  const url=URL.createObjectURL(new Blob([JSON.stringify(receipt)+"\n"],{type:"application/json"}));
  const revoke=URL.revokeObjectURL.bind(URL);
  const a=document.createElement("a");
  a.href=url;a.download=`db-architect-capture-${receipt.scope.scanId.slice(0,8)}.json`;
  document.body.appendChild(a);
  try{a.click();}finally{a.remove();window.setTimeout(()=>revoke(url),1000);}
}

export default function CaptureReceiptView({manifest,selection}:{manifest:CaptureManifest|null;selection:CaptureSelection|null}){
  // Backward-compatible omitted receipt data has no downloadable snapshot.
  // A mismatched ready receipt is never rendered, even during an async switch.
  if(!manifest)return null;
  if(!manifestMatchesSelection(manifest,selection)){
    const reason=manifest.status==="unavailable"
      ? typeof manifest.reason==="string"&&Object.hasOwn(unavailableReasons,manifest.reason)?unavailableReasons[manifest.reason]:"The receipt is unavailable."
      : "The receipt does not match the selected capture.";
    return <section aria-label="Capture receipt unavailable" className="surface flex min-w-0 items-start gap-3 px-4 py-3">
      <Info size={17} className="mt-0.5 shrink-0 text-ink-muted"/><div className="min-w-0"><h3 className="text-xs font-bold text-ink">Capture receipt unavailable</h3><p className="mt-0.5 text-xs leading-5 text-ink-muted">{reason}</p></div>
    </section>;
  }
  const {scope,coverage,fingerprint}=manifest;
  return <section aria-label="Capture receipt" className="surface min-w-0 overflow-hidden">
    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-4 py-3 sm:px-5">
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <div className="grid size-9 shrink-0 place-items-center rounded-xl bg-violet-500/10 text-violet-700 dark:text-violet-300"><FileCheck size={18}/></div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5"><h3 className="text-sm font-bold text-ink">Capture receipt</h3><Chip className="bg-violet-500/10 text-violet-700 ring-violet-500/25 dark:text-violet-300">v{manifest.version}</Chip><Chip className={neutral}>App-reported · unverified</Chip><Chip className={amber}>{coverage.status==="unknown"?"Coverage unknown":"Reported limits"}</Chip></div>
          <p className="mt-1 text-xs leading-5 text-ink-muted">{sourceNames[manifest.source.method]} · {scope.terminalStatus==="partial"?"Partial processing":"Processing completed"} · {manifest.source.producer?`Producer contract v${manifest.source.producer.contractVersion}`:"Producer revision unknown"}</p>
        </div>
      </div>
      <button type="button" onClick={()=>{if(manifestMatchesSelection(manifest,selection))downloadReceipt(manifest);}} className="flex shrink-0 items-center gap-1.5 rounded-xl border border-violet-500/25 bg-violet-500/10 px-3 py-2 text-xs font-bold text-violet-700 hover:bg-violet-500/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-500 dark:text-violet-300"><Download size={14}/>Download receipt</button>
    </div>
    <div className="grid min-w-0 grid-cols-2 gap-x-3 gap-y-3 px-4 py-3 sm:grid-cols-4 sm:px-5">
      <div><div className="text-[10px] font-semibold uppercase tracking-wide text-ink-muted">Modeled namespaces</div><div className="mt-0.5 text-base font-bold tabular-nums text-ink">{count(coverage.represented.count)}</div></div>
      <div><div className="text-[10px] font-semibold uppercase tracking-wide text-ink-muted">Reported excluded</div><div className="mt-0.5 text-base font-bold tabular-nums text-ink">{count(coverage.excluded.count)}</div></div>
      <div><div className="text-[10px] font-semibold uppercase tracking-wide text-ink-muted">Recorded warnings / limits</div><div className="mt-0.5 text-base font-bold tabular-nums text-ink">{count(coverage.warningCount)} / {count(coverage.limitationCount)}</div></div>
      <div className="min-w-0"><div className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-ink-muted"><Fingerprint size={12}/>Structure fingerprint</div><div className="mt-0.5 break-all font-mono text-sm font-bold text-ink">{fingerprint.status==="available"?fingerprint.sha256.slice(0,12)+"…":"Unavailable"}</div>{fingerprint.status==="unavailable"&&<p className="text-[10px] leading-4 text-ink-muted">{hashReasons[fingerprint.reason]}</p>}</div>
    </div>
    <details className="group border-t border-line px-4 py-3 sm:px-5">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-bold text-ink marker:hidden"><span>Exact scope, checksum & evidence limits</span><ChevronDown size={15} className="shrink-0 text-ink-muted transition group-open:rotate-180"/></summary>
      <div className="mt-3 space-y-4 text-xs leading-5 text-ink-muted">
        <p>This receipt describes recorded metadata, not the original source, current database state or completeness. Completed processing does not prove that every object was captured.</p>
        <div className="grid min-w-0 gap-4 rounded-xl bg-muted/35 p-3 sm:grid-cols-2"><NamespaceList title="Modeled namespaces" value={coverage.represented}/><NamespaceList title="Reported excluded namespaces" value={coverage.excluded}/></div>
        <dl className="grid min-w-0 gap-3 rounded-xl border border-line p-3 sm:grid-cols-2">
          <ScopeValue label="Project ID" value={scope.projectId}/><ScopeValue label="Current attached store ID" value={scope.storeId??"Explicitly unattached"}/><ScopeValue label="Scan ID" value={scope.scanId}/><ScopeValue label="Version ID" value={scope.versionId}/><ScopeValue label="App scan finished at" value={scope.scanFinishedAt}/><ScopeValue label="Version recorded at" value={scope.versionRecordedAt}/>
        </dl>
        <dl className="grid min-w-0 gap-3 sm:grid-cols-2"><ScopeValue label="Structure subset SHA-256" value={fingerprint.status==="available"?fingerprint.sha256:null}/><ScopeValue label="Receipt SHA-256" value={manifest.sha256}/></dl>
        {fingerprint.status==="available"&&fingerprint.unmappedExpressionIndexes>0&&<p>{fingerprint.unmappedExpressionIndexes} recorded expression index mapping{fingerprint.unmappedExpressionIndexes!==1?"s are":" is"} outside the fingerprint subset.</p>}
        <p>The structure fingerprint covers only supported names, kinds, types and key/mapping metadata. Raw definitions, defaults, comments, expressions, enum values and samples are excluded; identical hashes do not establish identical databases. The receipt checksum is an integrity fingerprint, not a signature or attestation.</p>
        <p>Downloaded JSON includes the exact scope IDs and modeled or reported-excluded namespace labels. Review for sensitivity before sharing.</p>
      </div>
    </details>
  </section>;
}
