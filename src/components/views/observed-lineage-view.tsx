"use client";

import {useEffect,useRef,useState} from "react";
import {ChevronDown,GitBranch,Download} from "lucide-react";
import {inspectLineage, exportLineage, lineageScope, LIMIT, LineageError, type LineageModel, type LineageReport, type LineageRun} from "@/lib/openlineage-evidence";
import type {CaptureManifest, CaptureSelection} from "@/lib/capture-manifest-contract";

type Props={model:LineageModel;manifest:CaptureManifest|null;selection:CaptureSelection|null};
const button="rounded-lg border border-line px-3 py-2 text-xs font-semibold text-ink hover:bg-muted";
const field="min-w-0 rounded-lg border border-line bg-elevated px-2 py-2 text-xs text-ink";
const reasons={otherNamespace:"Different external namespace",otherDatabase:"Different database",missingObject:"Missing captured object",
  unsupportedName:"Unsupported name",ambiguousObject:"Ambiguous captured identity",unsupportedKind:"Unsupported entity kind"};
const ages={earlier_than_capture:"Earlier than capture (potentially stale)",spans_capture_time:"Reported times span the capture record time",
  at_or_after_capture:"At or after capture (freshness unverified)",unknown:"Capture record time unknown"};
function RunPanel({run}:{run:LineageRun}){
  return <article className="space-y-3 rounded-xl border border-line p-3">
    <header className="flex flex-wrap items-center gap-2"><b>{run.run}</b>
      <span className="rounded-full bg-violet-500/10 px-2 py-1 text-violet-700 dark:text-violet-300">{run.status}</span>
      <span className="text-ink-muted">{run.job??"Conflicting jobs"} · {run.producer??"Conflicting producers"}</span>
    </header>
    <p className="break-words text-ink-muted">Reported transitions: {run.states.join(", ")}. {run.firstAt} to {run.lastAt}. {ages[run.chronology]}.</p>
    {run.status!=="complete"?<p>No links drawn: the supplied lifecycle is {run.status}.</p>:<div className="grid gap-2 sm:grid-cols-2">
      {(["input","output"] as const).map(side=>{
        const links=run.edges.filter(e=>e.direction===side),reported=side==="input"?run.inputsReported:run.outputsReported;
        return <div key={side} className="min-w-0 rounded-lg bg-muted/45 p-2.5">
          <h4 className="font-semibold">{side==="input"?"Inputs → run":"Run → outputs"}</h4>
          {links.length?<ul className="mt-1 space-y-1">{links.map(e=><li className="break-all font-mono text-ink" key={e.entityId}>{e.name}</li>)}</ul>
            :<p className="mt-1 text-ink-muted">{reported?"No bound objects reported":"Not supplied; unknown"}</p>}
        </div>;
      })}
    </div>}
    {Object.entries(run.unbound).length>0&&<ul className="text-amber-700 dark:text-amber-300" aria-label="Unbound references">
      {Object.entries(run.unbound).map(([reason,count])=><li key={reason}>{reasons[reason as keyof typeof reasons]}: {count}</li>)}
    </ul>}
  </article>;
}
function LocalReview({model,manifest,selection}:Props){
  const [namespace,setNamespace]=useState(""),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false);
  const [report,setReport]=useState<LineageReport|null>(null),[error,setError]=useState(""),[current,setCurrent]=useState(0);
  const generation=useRef(0);
  useEffect(()=>()=>{generation.current++;},[]);
  function clear(){generation.current++;setReport(null);setNamespace("");setConfirmed(false);setCurrent(0);setBusy(false);setError("");}
  async function load(file:File){
    if(!confirmed||!namespace)return;
    const binding=namespace, op=++generation.current;setReport(null);setCurrent(0);setError("");setBusy(true);
    setNamespace("");setConfirmed(false);
    try{
      if(file.size>LIMIT.bytes)throw new LineageError("Select a JSON file of at most 1 MiB.");
      const buffer=await file.arrayBuffer();if(op!==generation.current)return;
      if(buffer.byteLength>LIMIT.bytes)throw new LineageError("Select a JSON file of at most 1 MiB.");
      const text=new TextDecoder("utf-8",{fatal:true}).decode(buffer);
      const result=inspectLineage(text,binding,model,manifest,selection);
      if(op===generation.current)setReport(result);
    }catch(e){if(op===generation.current)setError(e instanceof LineageError?e.message:"Could not read a valid local UTF-8 evidence file.");}
    finally{if(op===generation.current)setBusy(false);}
  }
  function download(){
    if(!report)return;
    const url=URL.createObjectURL(new Blob([exportLineage(report,manifest,selection)],{type:"application/json"}));
    const a=document.createElement("a");a.href=url;a.download="db-architect-observed-lineage.json";document.body.append(a);
    try{a.click();}finally{a.remove();window.setTimeout(()=>URL.revokeObjectURL(url),1000);}
  }
  return <details className="surface group min-w-0 px-4 py-3 sm:px-5">
    <summary className="flex min-w-0 flex-wrap cursor-pointer list-none items-center gap-2 text-sm font-bold text-ink">
      <GitBranch size={17} className="shrink-0 text-teal-600 dark:text-teal-300"/><span className="min-w-0">Observed lineage evidence</span>
      <span className="rounded-full bg-teal-500/10 px-2 py-0.5 text-[10px] text-teal-700 dark:text-teal-300">Local import</span>
      <ChevronDown size={15} className="ml-auto shrink-0 group-open:rotate-180"/>
    </summary>
    <div className="mt-3 space-y-3 text-xs leading-5 text-ink">
      <p className="text-ink-muted">Compare reported job inputs and outputs with this captured PostgreSQL catalog. These are separate from Explorer’s declared relationships. No database access, row movement, column lineage or completeness is established.</p>
      {!report&&!busy&&<>
        <label className="flex max-w-md flex-col gap-1 font-semibold">External dataset namespace
          <input className={field} autoComplete="off" spellCheck={false} maxLength={512} placeholder="Exact namespace in your event file" value={namespace} onChange={e=>{setNamespace(e.target.value);setConfirmed(false);}}/>
        </label>
        <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={confirmed} disabled={!namespace||namespace!==namespace.trim()} onChange={e=>setConfirmed(e.target.checked)}/>
          <span>I confirm this external namespace identifies <b>{model.database}</b> in the selected project {selection?.projectId.slice(0,8)}, store {selection?.storeId?.slice(0,8)}, version {selection?.versionId.slice(0,8)}.</span>
        </label>
        <label className="flex flex-wrap items-center gap-2 font-semibold">Choose RunEvents JSON
          <input type="file" disabled={!confirmed} accept=".json,application/json" className="max-w-full text-xs file:mr-2 file:rounded-lg file:border file:border-line file:px-2 file:py-1"
            onChange={e=>{const f=e.currentTarget.files?.[0];e.currentTarget.value="";if(f)void load(f);}}/>
        </label>
        <p className="text-ink-muted">One UTF-8 array, up to 128 events and 1 MiB. Only the supported RunEvent 1-0-5 subset is read; no files are uploaded or retained.</p>
      </>}
      {busy&&<p role="status">Reading local events…</p>}
      {error&&<p role="alert" className="text-amber-700 dark:text-amber-300">{error}</p>}
      {report&&<section aria-label="Observed lineage report" className="space-y-2">
        <p><b>{report.directLinks} direct links</b> · {report.runs.length} reported runs · {report.events} supplied events · {report.duplicates} repeated projections. External reports are unverified.</p>
        <label className="flex flex-wrap items-center gap-2 font-semibold">Inspect reported run
          <select className={field} value={current} onChange={e=>setCurrent(Number(e.target.value))}>
            {report.runs.map((r,i)=><option value={i} key={r.run}>{r.run} · {r.status} · {r.edges.length} direct links</option>)}
          </select>
        </label>
        <RunPanel run={report.runs[current]}/>
        <p className="text-ink-muted">Labels for jobs, producers and runs are local to this report. The download contains capture identifiers, UTC event times and matched object names. Review before sharing.</p>
        <button type="button" className={button} onClick={download}><Download size={13} className="mr-1 inline"/>Download lineage summary</button>
      </section>}
      {(busy||report||error)&&<button type="button" className={button} onClick={clear}>Clear lineage evidence</button>}
    </div>
  </details>;
}
export default function ObservedLineageView(props:Props){
  const scope=lineageScope(props.manifest,props.selection);
  return scope&&props.model.engine==="postgres"?<LocalReview key={JSON.stringify(scope)} {...props}/>:null;
}
