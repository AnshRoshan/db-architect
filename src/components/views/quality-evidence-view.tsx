"use client";

import {useEffect,useRef,useState} from "react";
import {AlertTriangle,ArrowRight,CheckCircle2,Database,Download,FileJson,FileCheck,FlaskConical,Loader2,ShieldCheck,Upload,X} from "lucide-react";
import {Card,CardHeader,Chip,EmptyState,SearchInput} from "@/components/ui";
import {
  analyzeDbtQuality,DbtQualityError,qualityError,qualityReportMatchesScope,qualityScopeKey,serializeQualitySummary,
  QUALITY_MANIFEST_MAX_BYTES,QUALITY_RESULTS_MAX_BYTES,QUALITY_STATUSES,QUALITY_LIMITS,
  type QualityCounts,type QualityEntity,type QualityModel,type QualityReason,type QualityReport,type QualityScope,type QualityStatus,
} from "@/lib/dbt-quality-evidence";

type DisplayScope={project:string;store:string;label?:string|null;version?:number|null};
const amber="bg-amber-500/10 text-amber-700 ring-amber-500/25 dark:text-amber-300";
const neutral="bg-muted text-ink-muted ring-line";
const colors:Record<QualityStatus,{label:string;tone:string}>={
  pass:{label:"Pass",tone:"bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"},
  fail:{label:"Fail",tone:"bg-red-500/10 text-red-700 dark:text-red-300"},
  warn:{label:"Warn",tone:"bg-amber-500/10 text-amber-700 dark:text-amber-300"},
  error:{label:"Error",tone:"bg-violet-500/10 text-violet-700 dark:text-violet-300"},
  skipped:{label:"Skipped",tone:"bg-muted text-ink-muted"},
};
const reasonLabels:Record<QualityReason,string>={
  duplicate_result:"Repeated result identity (not counted twice)",
  conflicting_results:"Conflicting results for one identity",
  missing_result_node:"No exact manifest resource for result",
  disabled_test:"Reported result on disabled test metadata",
  malformed_test_metadata:"Malformed supplied test configuration",
  unsupported_test_status:"Unsupported status for a data test",
  missing_dependency:"Missing declared dependency",
  multiple_dependencies:"Multiple or repeated dependencies; attribution withheld",
  attached_dependency_conflict:"Attached node contradicts declared dependency",
  unsupported_dependency:"Unsupported, ephemeral or deferred dependency",
  missing_physical_identity:"Physical database/schema/relation unspecified or unsupported",
  database_mismatch:"Declared database does not match selected capture",
  ambiguous_artifact_relation:"Multiple artifact resources declare the same physical relation",
  unmatched_capture:"No exact modeled relation in selected capture",
  ambiguous_capture:"Captured name or identity is ambiguous or inconsistent",
  unsupported_captured_kind:"Captured object kind is unsupported",
  capture_kind_mismatch:"Declared materialization and captured kind differ",
};
const contradiction=new Set<QualityReason>(["conflicting_results","disabled_test","attached_dependency_conflict"]);
const button="inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-indigo-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500 disabled:cursor-not-allowed disabled:opacity-45";
const secondary="inline-flex items-center justify-center gap-1.5 rounded-xl border border-line bg-elevated px-3 py-2 text-xs font-semibold text-ink hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500";
const number=(n:number)=>n.toLocaleString();

function WorkflowGuide(){
  return <div className="grid min-w-0 gap-2 sm:grid-cols-3" aria-label="Offline quality evidence workflow">
    {([{icon:FileJson,title:"Pair artifacts",description:"v12 manifest + v6 results",tone:"bg-sky-500/10 text-sky-700 dark:text-sky-300"},
      {icon:Database,title:"Bind snapshot",description:"Exact declared names",tone:"bg-violet-500/10 text-violet-700 dark:text-violet-300"},
      {icon:FileCheck,title:"Review statuses",description:"Reported, not verified",tone:"bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"}] as const).map(({icon:Icon,title,description,tone},i)=><div key={title} className="relative flex min-w-0 items-center gap-2 rounded-xl border border-line bg-muted/35 p-3 sm:flex-col sm:items-start"><span className={`grid size-8 shrink-0 place-items-center rounded-lg ${tone}`}><Icon size={17}/></span><div className="min-w-0"><div className="text-xs font-bold text-ink">{title}</div><p className="text-[11px] leading-4 text-ink-muted">{description}</p></div>{i<2&&<ArrowRight size={13} className="ml-auto shrink-0 text-ink-muted sm:absolute sm:right-2 sm:top-3"/>}</div>)}
  </div>;
}
function StatusGrid({counts,compact=false}:{counts:QualityCounts;compact?:boolean}){
  return <div aria-label="Reported statuses" className={`grid min-w-0 grid-cols-5 gap-1.5 ${compact?"":"sm:gap-3"}`}>
    {QUALITY_STATUSES.map(s=><div key={s} className={`min-w-0 rounded-lg ${colors[s].tone} ${compact?"px-1.5 py-2":"px-2 py-3 sm:p-4"}`}><div className="break-words text-[10px] font-semibold uppercase tracking-wide">{colors[s].label}</div><div className={`mt-1 break-words font-bold tabular-nums ${compact?"text-sm":"text-lg sm:text-2xl"}`}>{number(counts[s])}</div></div>)}
  </div>;
}
function Tile({label,value,detail}:{label:string;value:number;detail:string}){
  return <div className="surface min-w-0 p-3 sm:p-4"><div className="text-[10px] font-bold uppercase tracking-wide text-ink-muted">{label}</div><div className="mt-1 text-2xl font-bold tabular-nums text-ink">{number(value)}</div><p className="mt-1 text-[11px] leading-5 text-ink-muted">{detail}</p></div>;
}
function EntityCard({entity}:{entity:QualityEntity}){
  return <div className="min-w-0 rounded-xl border border-line bg-elevated p-3">
    <div className="mb-2 flex flex-wrap items-center justify-between gap-1.5"><code className="min-w-0 break-all text-xs font-semibold text-ink">{entity.name}</code><div className="flex flex-wrap gap-1.5"><Chip className={neutral}>{entity.kind.replace("_"," ")}</Chip><Chip className={neutral}>{number(entity.reported)} reported</Chip></div></div>
    <StatusGrid counts={entity.statuses} compact/>
  </div>;
}
function Chronology({report}:{report:QualityReport}){
  const text=report.chronology==="predates_capture"
    ?"The reported run artifact predates the app-recorded capture. Treat it as earlier evidence, not current quality verification."
    :report.chronology==="does_not_predate_capture"
    ?"The reported run artifact does not predate the app-recorded capture. This does not establish freshness or the executed relation."
    :"Chronology is unknown: an artifact or recorded capture timestamp is unavailable.";
  return <div className="flex min-w-0 items-start gap-2 rounded-xl border border-amber-500/25 bg-amber-500/5 p-3 text-xs leading-5 text-ink"><AlertTriangle size={15} className="mt-0.5 shrink-0 text-amber-600 dark:text-amber-300"/><p><b>{report.chronology==="predates_capture"?"Earlier reported evidence. ":report.chronology==="unknown"?"Age unknown. ":"Chronology only. "}</b>{text}</p></div>;
}
function ReportView({report,onDownload,onClear}:{report:QualityReport;onDownload:()=>void;onClear:()=>void}){
  const [search,setSearch]=useState("");
  const [filter,setFilter]=useState<"all"|"attention"|"pass"|"skipped">("all");
  const s=report.summary,a=report.artifacts;
  const shown=report.entities.filter(e=>
    (filter==="all"||filter==="attention"&&e.statuses.fail+e.statuses.warn+e.statuses.error>0||filter==="pass"&&e.statuses.pass>0||filter==="skipped"&&e.statuses.skipped>0)&&
    e.name.toLowerCase().includes(search.trim().toLowerCase()));
  return <section aria-label="Quality evidence summary" className="min-w-0 space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-elevated p-3 sm:px-4">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5"><Chip className={amber}>Imported · unverified</Chip><Chip className="bg-sky-500/10 text-sky-700 ring-sky-500/25 dark:text-sky-300">Same reported invocation</Chip><Chip className={neutral}>Selected metadata only</Chip></div>
      <div className="flex flex-wrap gap-2"><button type="button" onClick={onDownload} className={secondary}><Download size={14}/>Download summary</button><button type="button" onClick={onClear} className={secondary}><X size={14}/>Clear evidence</button></div>
    </div>
    <Chronology report={report}/>
    <Card className="min-w-0"><CardHeader icon={FileCheck} title="Bound reported data-test statuses" subtitle="Only uniquely attributable, supported data-test result entries. Error and skipped are distinct from pass or fail."/><StatusGrid counts={s.statuses}/></Card>
    <div className="grid min-w-0 grid-cols-2 gap-3 xl:grid-cols-4">
      <Tile label="Bound results" value={s.matched} detail={`Across ${number(s.matchedEntities)} captured object${s.matchedEntities===1?"":"s"}`}/>
      <Tile label="Unassigned entries" value={s.unassignedEntries} detail="Unresolved, unsupported or contradictory"/>
      <Tile label="Other result entries" value={s.ignoredNonDataTestEntries} detail="Non-data-test resources; never counted as tests"/>
      <Tile label="Not reported" value={s.manifestTestsWithoutResult} detail={`Of ${number(s.manifestDataTests)} manifest test records; not coverage`}/>
    </div>
    <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,1.25fr)_minmax(0,0.85fr)]">
      <Card className="min-w-0">
        <CardHeader icon={Database} title="Captured object observations" subtitle="Aggregate reported statuses only. No individual test SQL, external test identifiers or failure counts are retained."/>
        <div className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
          <SearchInput value={search} onChange={setSearch} placeholder="Search captured objects…"/>
          <select aria-label="Filter captured quality observations" value={filter} onChange={e=>setFilter(e.target.value as typeof filter)} className="min-w-0 rounded-xl border border-line bg-elevated px-3 py-2 text-xs text-ink"><option value="all">All objects</option><option value="attention">Reported fail / warn / error</option><option value="pass">Has reported pass</option><option value="skipped">Has reported skipped</option></select>
        </div>
        <p className="my-2 text-[11px] text-ink-muted">{number(shown.length)} of {number(report.entities.length)} shown groups{s.omittedEntityGroups>0?` · ${number(s.omittedEntityGroups)} additional groups omitted by bounds`:""}</p>
        <div className="max-h-[700px] min-w-0 space-y-2 overflow-y-auto" aria-label="Matched quality objects">{shown.map(e=><EntityCard key={e.entityId} entity={e}/>)}</div>
        {!shown.length&&<p className="rounded-xl border border-dashed border-line p-4 text-xs text-ink-muted">{s.matched?"Nothing matches this filter.":"No reported data-test statuses could be bound to a unique captured object. This is missing evidence, not a quality result."}</p>}
      </Card>
      <div className="min-w-0 space-y-4">
        <Card className="min-w-0"><CardHeader icon={AlertTriangle} title="Unassigned and contradictory evidence" subtitle="Counts are result entries withheld from the bound status totals, not additional failed tests."/>
          {report.reasons.length?<div aria-label="Unassigned result reasons" className="space-y-2">{report.reasons.map(x=><div key={x.reason} className="flex min-w-0 items-start justify-between gap-2 rounded-xl border border-line bg-muted/35 p-3"><div className="min-w-0"><div className="text-xs font-semibold leading-5 text-ink">{reasonLabels[x.reason]}</div><Chip className={contradiction.has(x.reason)?amber:neutral}>{contradiction.has(x.reason)?"Contradictory":"Unassigned"}</Chip></div><span className="shrink-0 font-bold tabular-nums text-ink">{number(x.entries)}</span></div>)}</div>:<p className="rounded-lg bg-muted/35 p-3 text-xs leading-5 text-ink-muted">No supported unassigned result signal. This is not proof all tests or dependencies were captured.</p>}
        </Card>
        <Card className="min-w-0"><CardHeader icon={FileJson} title="Reported artifact metadata" subtitle="Versions and UTC artifact times; original filenames, external invocation ID and raw configuration are not kept."/>
          <dl className="divide-y divide-line rounded-xl border border-line">
            {[
              ["Manifest schema / dbt version",`v${a.manifestVersion} / ${a.manifestDbtVersion??"Unknown"}`],
              ["Run-results schema / dbt version",`v${a.runResultsVersion} / ${a.runDbtVersion??"Unknown"}`],
              ["Manifest generated",a.manifestGeneratedAt??"Unknown"],["Run-results generated",a.runGeneratedAt??"Unknown"],
              ["App capture record time",report.scope.captureRecordedAt??"Unknown"],
              ["Supplied result entries",number(s.resultEntries)],
            ].map(([label,value])=><div key={label} className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2 p-2.5"><dt className="text-[11px] leading-5 text-ink-muted">{label}</dt><dd className="break-all text-right font-mono text-[11px] leading-5 text-ink">{value}</dd></div>)}
          </dl>
        </Card>
      </div>
    </div>
    <Card className="min-w-0"><CardHeader icon={ShieldCheck} title="Evidence boundaries" subtitle="External artifacts do not assert the selected database's actual state."/><ul className="space-y-1.5 text-xs leading-5 text-ink-muted">{report.limitations.map(l=><li key={l} className="flex gap-2"><span aria-hidden className="mt-1.5 size-1.5 shrink-0 rounded-full bg-indigo-400"/>{l}</li>)}</ul><p className="mt-3 text-xs font-semibold leading-5 text-ink-muted">The downloadable summary includes exact app capture IDs and matched captured object names. Review those for sensitivity before sharing.</p></Card>
  </section>;
}

function download(report:QualityReport,scope:QualityScope){
  const content=serializeQualitySummary(report,scope),url=URL.createObjectURL(new Blob([content],{type:"application/json"}));
  const revoke=URL.revokeObjectURL.bind(URL),a=document.createElement("a");
  a.href=url;a.download=`db-architect-dbt-quality-${scope.scanId.slice(0,8)}.json`;
  document.body.appendChild(a);
  try{a.click();}finally{a.remove();window.setTimeout(()=>revoke(url),1000);}
}
function ImportWorkspace({model,scope,display}:{model:QualityModel;scope:QualityScope;display:DisplayScope|null}){
  const [report,setReport]=useState<QualityReport|null>(null);
  const [error,setError]=useState<string|null>(null);
  const [reportKey,setReportKey]=useState(0);
  const [busy,setBusy]=useState(false);
  const generation=useRef(0);
  useEffect(()=>()=>{generation.current++;},[]);
  function clear(){generation.current++;setReport(null);setError(null);setBusy(false);}
  async function importFiles(files:File[]){
    const operation=++generation.current;
    setReport(null);setError(null);setBusy(true);
    try{
      if(files.length!==2)qualityError("pair");
      if(files.some(f=>f.size>QUALITY_MANIFEST_MAX_BYTES)||files[0].size+files[1].size>QUALITY_MANIFEST_MAX_BYTES+QUALITY_RESULTS_MAX_BYTES)qualityError("size");
      const buffers=await Promise.all(files.map(f=>f.arrayBuffer()));
      if(operation!==generation.current)return;
      if(buffers.some(b=>b.byteLength>QUALITY_MANIFEST_MAX_BYTES)||buffers[0].byteLength+buffers[1].byteLength>QUALITY_MANIFEST_MAX_BYTES+QUALITY_RESULTS_MAX_BYTES)qualityError("size");
      let text:string[];
      try{text=buffers.map(b=>new TextDecoder("utf-8",{fatal:true}).decode(b));}
      catch{return qualityError("json");}
      const result=analyzeDbtQuality(text[0],text[1],model,scope);
      if(operation===generation.current&&qualityReportMatchesScope(result,scope)){setReportKey(operation);setReport(result);}
    }catch(e){if(operation===generation.current)setError(e instanceof DbtQualityError?e.message:"Could not read the two local artifacts.");}
    finally{if(operation===generation.current)setBusy(false);}
  }
  const current=qualityReportMatchesScope(report,scope)?report:null;
  return <div className="min-w-0 space-y-4">
    <Card className="min-w-0">
      <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]">
        <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><span className="grid size-10 shrink-0 place-items-center rounded-xl bg-violet-500/10 text-violet-700 dark:text-violet-300"><FlaskConical size={20}/></span><div className="min-w-0"><h2 className="font-bold text-ink">dbt quality evidence</h2><p className="text-xs text-ink-muted">Recorded test status review</p></div><Chip className="bg-emerald-500/10 text-emerald-700 ring-emerald-500/25 dark:text-emerald-300"><ShieldCheck size={11}/> Local only</Chip></div>
          <p className="mt-3 text-sm leading-6 text-ink-muted">Select existing manifest and run-results JSON files from the same reported dbt invocation. Review supported data-test statuses against the selected captured PostgreSQL objects; nothing is run against your database.</p>
        </div>
        <WorkflowGuide/>
      </div>
      <div aria-label="Quality evidence scope" className="mt-4 flex min-w-0 flex-wrap items-center gap-2 rounded-xl border border-line bg-muted/35 p-3 text-xs leading-5 text-ink-muted">
        <Database size={15} className="shrink-0 text-indigo-500"/><span className="min-w-0 break-all font-semibold text-ink">{display?.project??"Selected project"} · {display?.store??"Selected datastore"} · {display?.label??`Version ${scope.versionOrdinal}`}</span><Chip className={scope.terminalStatus==="partial"?amber:neutral}>{scope.terminalStatus==="partial"?"Partial capture":"Captured PostgreSQL"}</Chip><span className="break-all font-mono">v{scope.versionOrdinal} · {scope.scanId.slice(0,8)}</span>
      </div>
      <div className="mt-4 flex min-w-0 flex-wrap items-center gap-2">
        <label className={`${button} relative cursor-pointer focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-indigo-500 ${busy?"pointer-events-none opacity-50":""}`}>
          {busy?<Loader2 size={16} className="animate-spin"/>:<Upload size={16}/>}<span>{busy?"Reading locally…":"Choose artifact pair"}</span>
          <input type="file" multiple accept=".json,application/json" aria-label="Choose dbt manifest and run results JSON files" disabled={busy} className="sr-only" onChange={e=>{const files=Array.from(e.currentTarget.files??[]);e.currentTarget.value="";if(files.length)void importFiles(files);}}/>
        </label>
        {(busy||error)&&<button type="button" className={secondary} onClick={clear}><X size={14}/>Clear evidence</button>}
        <span className="min-w-0 text-xs leading-5 text-ink-muted">Exactly two JSON files · manifest v12 ≤ 5 MiB · run-results v6 ≤ 1 MiB</span>
      </div>
      <p className="mt-2 text-xs leading-5 text-ink-muted">Only metadata identifying the paired invocation, declared exact relation names, and supported reported statuses are interpreted. Files and filenames are not retained; no upload or provider is used.</p>
      {error&&<div role="alert" className="mt-3 flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-xs leading-5 text-ink"><AlertTriangle size={15} className="mt-0.5 shrink-0 text-amber-600 dark:text-amber-300"/>{error}</div>}
    </Card>
    {current?<ReportView key={reportKey} report={current} onDownload={()=>download(current,scope)} onClear={clear}/>:!busy&&!error&&<Card><EmptyState icon={FileJson} title="No quality artifact pair loaded" hint="Choose two existing, authorized dbt JSON artifacts from the same invocation. Missing results are not evidence of quality, and source data is never read."/></Card>}
  </div>;
}
export default function QualityEvidenceView({model,scope,display}:{model:QualityModel|null;scope:QualityScope|null;display:DisplayScope|null}){
  const key=qualityScopeKey(scope);
  if(!model||!scope||!key)return <Card><CardHeader icon={FlaskConical} title="Quality evidence" subtitle="Read-only local dbt artifact review"/><EmptyState icon={Database} title="Select an exact PostgreSQL capture" hint="An attached, uniquely identified current PostgreSQL schema version is needed before reported quality evidence can be associated. No previous report is retained."/></Card>;
  return <ImportWorkspace key={key} model={model} scope={scope} display={display}/>;
}
