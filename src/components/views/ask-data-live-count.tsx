"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowRight, Braces, CheckCircle2, Database, Loader2, ShieldCheck } from "lucide-react";
import { Card, CardHeader, Chip } from "@/components/ui";
import type { ModelT } from "./types";
import type { AskScope } from "./ask-data-view";

const main="inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500 disabled:cursor-not-allowed disabled:opacity-40";
const secondary="inline-flex items-center justify-center gap-2 rounded-xl border border-line bg-elevated px-3.5 py-2 text-xs font-semibold text-ink hover:bg-muted focus-visible:outline-2 focus-visible:outline-indigo-500";
type Preview={token:string;sql:string;expiresAt:number;note:string};
type Result={count:string;observedAt:string};

export default function LiveCountPanel({model,scope}:{model:ModelT;scope:AskScope}) {
  const tables=model.entities.filter(e=>e.kind==="table"&&e.metadata?.pgRelationKind==="r"&&typeof e.metadata.pgRelationOid==="string");
  const [entity,setEntity]=useState(tables[0]?.id??"");
  const [preview,setPreview]=useState<Preview|null>(null);
  const [result,setResult]=useState<Result|null>(null);
  const [consent,setConsent]=useState(false);
  const [used,setUsed]=useState(false);
  const [busy,setBusy]=useState<"review"|"run"|null>(null);
  const [error,setError]=useState("");
  const controller=useRef<AbortController|null>(null);
  useEffect(()=>()=>controller.current?.abort(),[]);
  const reset=()=>{controller.current?.abort();controller.current=null;setBusy(null);setPreview(null);setConsent(false);setUsed(false);setResult(null);setError("");};
  async function call(action:"review"|"run") {
    if(busy)return;
    if(action==="run"&&(!preview||!consent||used))return;
    const body=action==="review"?{action,scope:{projectId:scope.projectId,scanId:scope.scanId,versionId:scope.versionId,entityId:entity}}:
      {action,token:preview!.token,consent:true};
    if(action==="review")reset();else{setUsed(true);setConsent(false);setResult(null);}
    const ctrl=new AbortController();controller.current=ctrl;setBusy(action);setError("");
    try{
      const res=await fetch("/api/v1/ask-data/live-count",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body),cache:"no-store",signal:ctrl.signal});
      const data=await res.json();
      if(ctrl.signal.aborted||controller.current!==ctrl)return;
      if(!res.ok)throw new Error(typeof data.error==="string"?data.error:"Live count unavailable.");
      if(action==="review"&&data.kind==="review"&&typeof data.token==="string"&&typeof data.sql==="string"&&typeof data.expiresAt==="number") {
        setPreview({token:data.token,sql:data.sql,expiresAt:data.expiresAt,note:String(data.note??"")});
      }else if(action==="run"&&data.kind==="result"&&typeof data.count==="string"&&/^(0|[1-9][0-9]{0,18})$/.test(data.count)&&typeof data.observedAt==="string"){
        setResult({count:data.count,observedAt:data.observedAt});
      }else throw new Error("Unexpected response. Prepare a fresh review.");
    }catch(e){if(!ctrl.signal.aborted&&controller.current===ctrl)setError(e instanceof Error?e.message:"Live count unavailable.");}
    finally{if(controller.current===ctrl&&!ctrl.signal.aborted){controller.current=null;setBusy(null);}}
  }
  const selected=tables.find(e=>e.id===entity);
  return <div className="grid gap-4 xl:grid-cols-[minmax(300px,0.82fr)_minmax(0,1.18fr)]">
    <Card>
      <CardHeader icon={Database} title="Approved PostgreSQL count" subtitle="One captured ordinary table. The server verifies the current approval, role and source."/>
      <div className="rounded-xl border border-indigo-500/25 bg-indigo-500/5 p-3 text-xs leading-5 text-ink-muted">
        <ShieldCheck size={17} className="mb-1.5 text-indigo-600 dark:text-indigo-300"/> Opt-in pilot for workspace admins. No free-form SQL, projections, joins, external model or stored result rows. A count can still be expensive on large tables.
      </div>
      <label className="mb-1 mt-4 block text-xs font-bold text-ink" htmlFor="live-count-table">Captured table</label>
      <select id="live-count-table" value={entity} disabled={!!busy} onChange={e=>{reset();setEntity(e.target.value);}} className="w-full min-w-0 rounded-xl border border-line bg-elevated px-3 py-2.5 text-sm text-ink outline-none focus:border-indigo-400">
        <option value="">Choose table</option>{tables.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}
      </select>
      <p className="mt-2 text-xs leading-5 text-ink-muted">A captured table is not automatically approved. Only the exact deployment-approved table may be reviewed and counted.</p>
      <button type="button" disabled={!selected||!!busy} onClick={()=>void call("review")} className={`${main} mt-4 w-full`}>{busy==="review"?<Loader2 size={15} className="animate-spin"/>:<ArrowRight size={15}/>} Prepare live review</button>
      {error&&<div role="alert" className="mt-3 flex items-start gap-2 rounded-xl border border-amber-500/25 bg-amber-500/5 p-3 text-xs leading-5 text-ink"><AlertTriangle size={16} className="shrink-0 text-amber-600 dark:text-amber-300"/>{error}</div>}
    </Card>
    <Card className="min-w-0">
      <CardHeader icon={Braces} title="Review & consent" subtitle="No query reaches the source until you approve the exact server-compiled statement."/>
      {!preview?<div className="rounded-2xl border border-dashed border-line p-6 text-sm leading-6 text-ink-muted"><h3 className="mb-1 font-bold text-ink">No live query prepared</h3>Choose a table and prepare a review. Eligibility is confirmed on the server before showing a statement.</div>:<>
        <div className="flex flex-wrap items-center gap-2"><Chip className="bg-indigo-500/10 text-indigo-700 ring-indigo-500/25 dark:text-indigo-300">Server-compiled COUNT</Chip><Chip className="bg-muted text-ink-muted ring-line">{used?"Review used":"Not executed"}</Chip></div>
        <p className="mt-3 text-sm leading-6 text-ink-muted">{preview.note}</p>
        <pre aria-label="Approved SQL" className="mt-3 max-w-full overflow-x-auto rounded-xl border border-line bg-muted/40 p-4 font-mono text-xs leading-6 text-ink"><code>{preview.sql}</code></pre>
        <p className="mt-2 text-[11px] leading-5 text-ink-muted">One exact count · 3 s statement timeout · 500 ms lock timeout · one-use review expires after 2 minutes.</p>
        {!used&&<label className="mt-4 flex items-start gap-2.5 rounded-xl border border-line bg-elevated p-3 text-xs leading-5 text-ink"><input type="checkbox" className="mt-1" checked={consent} onChange={e=>setConsent(e.target.checked)}/> <span>I am authorized to read this aggregate from this exact connected database. I understand this count may scan the entire table and agree to run the displayed SQL once.</span></label>}
        <div className="mt-4 flex flex-wrap items-center gap-2">{!used&&<button type="button" disabled={!consent||!!busy} onClick={()=>void call("run")} className={main}>Run approved count <ArrowRight size={15}/></button>}
          {busy==="run"?<><span role="status" className="flex items-center gap-2 text-xs font-medium text-ink-muted"><Loader2 size={15} className="animate-spin"/> Bounded count in progress</span><button type="button" onClick={reset} className={secondary}>Cancel</button></>:<button type="button" disabled={!!busy} onClick={reset} className={secondary}>Clear review</button>}
        </div>
        {result&&<section aria-label="Live count result" role="status" className="mt-5 rounded-2xl border border-emerald-500/25 bg-emerald-500/5 p-4">
          <p className="flex items-center gap-2 text-xs font-semibold text-emerald-700 dark:text-emerald-300"><CheckCircle2 size={16}/> Observed on approved source</p>
          <div className="mt-2 break-all text-3xl font-bold tracking-tight text-ink">{result.count}</div><p className="mt-1 text-xs text-ink-muted">rows · exact count · {new Date(result.observedAt).toLocaleString()}</p>
          <p className="mt-2 text-xs leading-5 text-ink-muted">Transient result. No source rows or aggregate values are persisted by this feature.</p>
        </section>}
      </>}
    </Card>
  </div>;
}
