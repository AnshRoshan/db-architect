"use client";

import { useState } from "react";
import { ArrowRight, BookOpen, Braces, Check, Clipboard, Database, GitBranch, KeyRound, ListFilter, MessageSquare, Play, Search, ShieldCheck, TableProperties } from "lucide-react";
import { Card, CardHeader, Chip, EmptyState, EngineChip } from "@/components/ui";
import { askMetadata, eligibleJoins, groupableFields, planAskData, projectableFields, PRACTICE_INPUTS, PRACTICE_RECIPES, runPractice, type AskAnswer, type AnswerTable, type AskRequest, type PracticeId, type Recipe } from "@/lib/ask-data";
import LiveCountPanel from "./ask-data-live-count";
import type { ModelT } from "./types";

const button = "inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-indigo-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500 disabled:cursor-not-allowed disabled:opacity-45";
const quiet = "inline-flex items-center justify-center gap-2 rounded-xl border border-line bg-elevated px-3 py-2 text-xs font-semibold text-ink transition hover:bg-muted focus-visible:outline-2 focus-visible:outline-indigo-500";
const field = "w-full min-w-0 rounded-xl border border-line bg-elevated px-3 py-2.5 text-sm text-ink outline-none focus:border-indigo-400 focus:ring-4 focus:ring-indigo-500/10";
const RECIPES: {id: Recipe; label: string; detail: string; icon: typeof Database}[] = [
  {id:"inventory",label:"Inventory",detail:"Namespaces, entities & fields",icon:Database},
  {id:"describe",label:"Describe entity",detail:"Fields, types & nullability",icon:TableProperties},
  {id:"keys",label:"Inspect keys",detail:"Recorded key constraints",icon:KeyRound},
  {id:"relationships",label:"Relationships",detail:"Declared vs candidate links",icon:GitBranch},
  {id:"count",label:"Count rows",detail:"Review-only SQL",icon:ListFilter},
  {id:"group",label:"Group by a field",detail:"Top 25 groups · SQL",icon:Braces},
  {id:"projection",label:"Preview fields",detail:"Explicit projection · SQL",icon:TableProperties},
  {id:"join",label:"Related row counts",detail:"Declared FK · SQL",icon:GitBranch},
];
export type AskScope = { project: string; store: string; scanId: string; label?: string | null; version?: number | null; status: string; projectId?:string; versionId?:string; liveCountReady?:boolean };
type Turn = { question: string; response: AskAnswer };

function EvidenceTable({ data }: { data: AnswerTable }) {
  return (
    <section aria-label={data.title} className="mt-4 min-w-0">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2"><h4 className="text-xs font-bold text-ink">{data.title}</h4><span className="font-mono text-[11px] text-ink-muted">{data.rows.length} of {data.total}</span></div>
      <div className="overflow-x-auto rounded-xl border border-line">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="bg-muted text-ink-muted"><tr>{data.columns.map(c=><th scope="col" key={c} className="px-3 py-2.5 font-semibold whitespace-nowrap">{c}</th>)}</tr></thead>
          <tbody className="divide-y divide-line">{data.rows.map((row,i)=><tr key={i} className="bg-elevated">{row.map((v,j)=><td key={j} className="min-w-24 max-w-[24rem] break-words px-3 py-2.5 text-ink">{v}</td>)}</tr>)}</tbody>
        </table>
        {!data.rows.length&&<p className="px-3 py-3 text-xs text-ink-muted">No matching evidence is recorded in this snapshot.</p>}
      </div>
      {data.rows.length<data.total&&<p className="mt-1.5 text-[11px] text-ink-muted">Showing the first {data.rows.length} entries. Inspect the selected schema in Explorer for more.</p>}
    </section>
  );
}

function SqlArtifact({ sql, label = "Review-only SQL" }: { sql: string; label?: string }) {
  const [copy,setCopy] = useState(false);
  const [copyError,setCopyError] = useState(false);
  async function copySql() {
    try { await navigator.clipboard.writeText(sql); setCopy(true);setCopyError(false); }
    catch {setCopy(false);setCopyError(true);}
  }
  return <section aria-label="SQL proposal" className="mt-4 overflow-hidden rounded-xl border border-line bg-muted/50">
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2.5">
      <span className="flex items-center gap-1.5 text-xs font-bold text-indigo-700 dark:text-indigo-300"><Braces size={14}/>{label}</span>
      <button type="button" onClick={()=>void copySql()} className={quiet}>{copy?<Check size={13}/>:<Clipboard size={13}/>} {copy?"Copied SQL":"Copy SQL"}</button>
    </div>
    <pre className="max-w-full overflow-x-auto whitespace-pre px-4 py-3.5 font-mono text-xs leading-6 text-ink"><code>{sql}</code></pre>
    {copyError&&<p role="status" className="px-3 pb-3 text-xs text-ink-muted">Clipboard unavailable; select the statement to copy manually.</p>}
  </section>;
}

function AnswerCard({ turn }: { turn: Turn }) {
  const a=turn.response;
  const tone = a.status==="metadata" ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 ring-emerald-500/25" :
    a.status==="proposal" ? "bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 ring-indigo-500/25" :
    "bg-amber-500/10 text-amber-700 dark:text-amber-300 ring-amber-500/25";
  const status = a.status==="metadata" ? "Schema evidence" : a.status==="proposal" ? "SQL proposed · not executed" : a.status==="refused" ? "Refused · not executed" : "Clarification needed";
  return <div className="space-y-3">
    <div className="ml-auto w-fit max-w-full break-words rounded-2xl rounded-br-md bg-indigo-600 px-4 py-3 text-sm text-white">{turn.question}</div>
    <section aria-label="Ask Data answer" className="rounded-2xl border border-line bg-elevated p-4 sm:p-5">
      <div className="mb-3 flex flex-wrap items-center gap-2"><Chip className={tone}>{status}</Chip><Chip className="bg-muted text-ink-muted ring-line">Built-in planner</Chip></div>
      <h3 className="break-words text-lg font-bold tracking-tight text-ink">{a.title}</h3>
      <p className="mt-2 break-words text-sm leading-6 text-ink-muted">{a.explanation}</p>
      {a.sql&&<SqlArtifact key={a.sql} sql={a.sql}/>}
      {a.tables.map(t=><EvidenceTable key={t.title} data={t}/>)}
      {a.evidence.length>0&&<div className="mt-4 border-t border-line pt-3"><h4 className="text-xs font-bold text-ink">Captured evidence</h4><ul className="mt-2 space-y-1.5">{a.evidence.map((e,i)=><li key={i} className="break-words rounded-lg bg-muted/60 px-2.5 py-1.5 font-mono text-[11px] text-ink">{e}</li>)}</ul></div>}
      <div className="mt-4 border-t border-line pt-3"><h4 className="flex items-center gap-1.5 text-xs font-bold text-ink"><ShieldCheck size={14} className="text-emerald-600 dark:text-emerald-300"/> Limits</h4><ul className="mt-2 space-y-1 break-words text-xs leading-5 text-ink-muted">{a.limitations.map((l,i)=><li key={i}>• {l}</li>)}</ul></div>
    </section>
  </div>;
}

function Practice() {
  const [selected,setSelected]=useState<PracticeId>("orders");
  const [result,setResult]=useState<ReturnType<typeof runPractice>>(null);
  const recipe=PRACTICE_RECIPES.find(x=>x.id===selected)!;
  return <div className="grid gap-4 xl:grid-cols-[minmax(300px,0.9fr)_minmax(0,1.1fr)]">
    <Card>
      <CardHeader icon={BookOpen} title="Practice with a synthetic dataset" subtitle="Five fictional workshop orders. Independent of your selected schema."/>
      <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/5 p-3 text-xs leading-5 text-ink-muted"><ShieldCheck className="mb-1.5 text-emerald-600 dark:text-emerald-300" size={16}/>Nothing here uses your database or a model. An in-memory evaluator computes only two fixed recipes. The SQL shown is a reference, never executed.</div>
      <div className="mt-4 space-y-2">{PRACTICE_RECIPES.map(r=><button type="button" key={r.id} aria-pressed={selected===r.id} onClick={()=>{setSelected(r.id);setResult(null);}} className={`block w-full rounded-xl border px-4 py-3 text-left text-sm transition focus-visible:outline-2 focus-visible:outline-indigo-500 ${selected===r.id?"border-indigo-400/50 bg-indigo-500/10 text-ink":"border-line bg-muted/40 text-ink-muted hover:text-ink"}`}><strong className="block text-sm">{r.title}</strong><span className="mt-1 block text-xs text-ink-muted">{r.explanation}</span></button>)}</div>
      <details className="mt-4 rounded-xl border border-line p-3"><summary className="cursor-pointer text-xs font-semibold text-ink">Inspect all fixed input rows (5)</summary><EvidenceTable data={{title:"Synthetic workshop_orders",columns:["category","units"],rows:PRACTICE_INPUTS.map(r=>[r.category,String(r.units)]),total:PRACTICE_INPUTS.length}}/></details>
    </Card>
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2"><Chip className="bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 ring-indigo-500/25">Synthetic practice</Chip><Chip className="bg-muted text-ink-muted ring-line">No database</Chip></div>
      <h3 className="mt-4 text-xl font-bold tracking-tight text-ink">{recipe.title}</h3>
      <p className="mt-1 text-sm text-ink-muted">{recipe.explanation}</p>
      <SqlArtifact key={recipe.id} sql={recipe.sql} label="Reference SQL · not executed"/>
      <button type="button" className={`${button} mt-4`} onClick={()=>setResult(runPractice(selected))}><Play size={16}/> Run sample</button>
      {result?<div role="status" className="mt-4"><div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300"><Check size={15}/> Computed locally from synthetic rows · no SQL executed</div><EvidenceTable data={{title:"Synthetic result",columns:result.columns,rows:result.rows.map(row=>row.map(String)),total:result.rows.length}}/></div>:
        <p className="mt-4 rounded-xl border border-dashed border-line p-4 text-sm leading-6 text-ink-muted">No result yet. Choose Run sample to compute the result in memory.</p>}
    </Card>
  </div>;
}

function Workbench({ model }: { model: ModelT }) {
  const initial=model.entities.find(e=>e.kind==="table" && /orders$/i.test(e.name)) ?? model.entities.find(e=>e.kind==="table") ?? model.entities[0];
  const [recipe,setRecipe]=useState<Recipe>("inventory");
  const [entityId,setEntityId]=useState(initial?.id ?? "");
  const [fieldId,setFieldId]=useState("");
  const [projection,setProjection]=useState<string[]>([]);
  const [joinId,setJoinId]=useState("");
  const [question,setQuestion]=useState("");
  const [turn,setTurn]=useState<Turn|null>(null);
  const entity=model.entities.find(e=>e.id===entityId);
  const groups=entity? groupableFields(model,entity):[];
  const fields=entity? projectableFields(entity):[];
  const joins=eligibleJoins(model);
  const chosenField=groups.find(f=>f.name===fieldId) ?? groups[0];
  const chosenJoin=joins.find(r=>r.id===joinId) ?? joins[0];
  const qSuggestion=`Count rows in ${entity?.name??"schema.table"}`;
  function submitQuestion(text:string) {
    if(!text.trim())return;
    setQuestion(text);
    setTurn({question:text,response:askMetadata(model,text)});
  }
  function askRecipe() {
    let req:AskRequest;
    let prompt:string;
    if(recipe==="inventory") {req={kind:"inventory"};prompt="Summarize this schema";}
    else if(recipe==="join") {req={kind:"join",relationship:chosenJoin?.id??""};prompt=chosenJoin?`Count related rows via ${chosenJoin.fromEntity} → ${chosenJoin.toEntity}`:"Count related rows via a declared foreign key";}
    else if(recipe==="group") {req={kind:"group",entity:entityId,field:chosenField?.name??""};prompt=`Count rows by ${chosenField?.name??"…"} in ${entity?.name??"…"}`;}
    else if(recipe==="projection") {req={kind:"projection",entity:entityId,fields:projection};prompt=`Preview ${projection.join(", ")||"selected fields"} from ${entity?.name??"…"}`;}
    else {req={kind:recipe,entity:entityId};prompt=recipe==="describe"?`Describe ${entity?.name??"…"}`:recipe==="keys"?`Keys for ${entity?.name??"…"}`:recipe==="relationships"?`Relationships for ${entity?.name??"…"}`:qSuggestion;}
    setTurn({question:prompt,response:planAskData(model,req)});
  }
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(300px,0.82fr)_minmax(0,1.18fr)]">
      <div className="min-w-0 space-y-4">
        <Card>
          <CardHeader title="Ask a question" subtitle="Supports guided natural-language patterns, not unrestricted AI inference." icon={MessageSquare}/>
          <form onSubmit={e=>{e.preventDefault();submitQuestion(question);}}>
            <label htmlFor="ask-data-question" className="sr-only">Data question</label>
            <textarea id="ask-data-question" value={question} onChange={e=>setQuestion(e.target.value)} placeholder="Count rows in sales.orders" rows={3} maxLength={500} className={`${field} resize-y`}/>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2"><span className="text-[11px] text-ink-muted">Built-in only · no provider</span><button type="submit" disabled={!question.trim()} className={button}>Ask <ArrowRight size={15}/></button></div>
          </form>
          <div className="mt-4 border-t border-line pt-3"><p className="mb-2 text-xs font-bold text-ink">Try a supported question</p><div className="grid gap-1.5">
            {["Summarize this schema","List relationships",...(entity?[`Describe ${entity.name}`,qSuggestion]:[])].map(q=><button key={q} type="button" onClick={()=>submitQuestion(q)} className="flex items-center justify-between gap-2 rounded-lg border border-line bg-muted/30 px-3 py-2.5 text-left text-xs text-ink transition hover:border-indigo-400/40 hover:bg-indigo-500/5 focus-visible:outline-2 focus-visible:outline-indigo-500"><span className="min-w-0 break-words">{q}</span><ArrowRight className="shrink-0 text-indigo-500" size={13}/></button>)}
          </div></div>
        </Card>
        <Card>
          <CardHeader title="Guided planner" subtitle="Choose a recipe and exact schema objects." icon={Search}/>
          <div className="grid grid-cols-2 gap-2">{RECIPES.map(r=><button type="button" key={r.id} aria-pressed={recipe===r.id} onClick={()=>setRecipe(r.id)} className={`flex min-w-0 items-start gap-2 rounded-xl border p-2.5 text-left transition focus-visible:outline-2 focus-visible:outline-indigo-500 ${recipe===r.id?"border-indigo-400/50 bg-indigo-500/10":"border-line bg-muted/30 hover:bg-muted"}`}><r.icon className="mt-0.5 shrink-0 text-indigo-600 dark:text-indigo-300" size={14}/><span className="min-w-0"><span className="block text-xs font-bold text-ink">{r.label}</span><span className="mt-1 block text-[10px] leading-4 text-ink-muted">{r.detail}</span></span></button>)}</div>
          {recipe!=="inventory"&&recipe!=="join"&&<div className="mt-4"><label htmlFor="ask-entity" className="mb-1 block text-xs font-bold text-ink">Captured entity</label><select id="ask-entity" className={field} value={entityId} onChange={e=>{setEntityId(e.target.value);setFieldId("");setProjection([]);}}><option value="">Select entity</option>{model.entities.map(e=><option key={e.id} value={e.id}>{e.name} · {e.kind.replace("_"," ")}</option>)}</select></div>}
          {recipe==="group"&&<div className="mt-3"><label htmlFor="ask-column" className="mb-1 block text-xs font-bold text-ink">Group by</label><select id="ask-column" className={field} value={chosenField?.name??""} onChange={e=>setFieldId(e.target.value)}><option value="">Select scalar column</option>{groups.map(f=><option key={f.name} value={f.name}>{f.name} · {f.type}</option>)}</select>{!groups.length&&<p className="mt-2 text-xs text-ink-muted">No supported scalar, non-credential-named columns recorded.</p>}</div>}
          {recipe==="projection"&&<fieldset className="mt-3 min-w-0"><legend className="mb-1 text-xs font-bold text-ink">Project one to five fields ({projection.length}/5)</legend><div className="max-h-48 space-y-1 overflow-y-auto rounded-xl border border-line p-2">{fields.map(f=><label key={f.name} className="flex items-center gap-2 rounded-lg p-1.5 text-xs text-ink"><input type="checkbox" checked={projection.includes(f.name)} disabled={projection.length>=5&&!projection.includes(f.name)} onChange={e=>setProjection(x=>e.target.checked?[...x,f.name]:x.filter(c=>c!==f.name))}/><span className="min-w-0 break-words">{f.name} <span className="text-ink-muted">· {f.type}</span></span></label>)}{!fields.length&&<p className="text-xs text-ink-muted">No eligible fields.</p>}</div></fieldset>}
          {recipe==="join"&&<div className="mt-4"><label htmlFor="ask-rel" className="mb-1 block text-xs font-bold text-ink">Declared relationship</label><select id="ask-rel" value={chosenJoin?.id??""} onChange={e=>setJoinId(e.target.value)} className={field}><option value="">Select declared relationship</option>{joins.map(r=><option key={r.id} value={r.id}>{r.fromEntity} → {r.toEntity} ({r.fromColumns.join(", ")})</option>)}</select>{!joins.length&&<p className="mt-2 text-xs text-ink-muted">No complete declared relationship between relational tables is available. Inspect metadata instead.</p>}</div>}
          <button type="button" onClick={askRecipe} className={`${button} mt-4 w-full`}>Prepare answer <ArrowRight size={15}/></button>
        </Card>
      </div>
      <Card className="min-w-0">
        <CardHeader title="Answer & evidence" subtitle="Only the current captured schema is used. No database execution." icon={Braces} actions={turn?<button type="button" onClick={()=>{setTurn(null);setQuestion("");}} className={quiet}>Clear</button>:undefined}/>
        {turn?<AnswerCard turn={turn}/>:<div className="rounded-2xl border border-dashed border-line p-6 sm:p-8">
          <div className="grid size-12 place-items-center rounded-2xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-300"><Database size={23}/></div>
          <h3 className="mt-4 text-lg font-bold text-ink">Bring the question, keep the evidence.</h3>
          <p className="mt-2 max-w-md text-sm leading-6 text-ink-muted">Ask about captured metadata or use a reviewed SQL recipe. A proposal never represents actual database rows.</p>
          <ul className="mt-4 space-y-2 text-xs leading-5 text-ink-muted"><li className="flex items-center gap-2"><Check size={14} className="text-emerald-600 dark:text-emerald-300"/> Captured table and column evidence</li><li className="flex items-center gap-2"><Check size={14} className="text-emerald-600 dark:text-emerald-300"/> Exact identifier quoting and declared key relationships</li><li className="flex items-center gap-2"><ShieldCheck size={14} className="text-emerald-600 dark:text-emerald-300"/> No live rows, provider or execution</li></ul>
        </div>}
      </Card>
    </div>
  );
}

export default function AskDataView({ model, scope, onConnect }: { model: ModelT|null; scope: AskScope|null; onConnect:()=>void }) {
  const [mode,setMode]=useState<"schema"|"practice"|"live">("schema");
  return <div className="space-y-4">
    <section className="surface rounded-2xl p-4 sm:p-5" aria-label="Ask Data scope">
      <div className="flex flex-wrap items-center justify-between gap-3"><div className="flex min-w-0 items-center gap-3"><span className="grid size-10 shrink-0 place-items-center rounded-xl bg-indigo-500/10 text-indigo-700 dark:text-indigo-300"><MessageSquare size={20}/></span><div className="min-w-0"><h2 className="text-base font-bold text-ink">DataTalker · Ask Data</h2><p className="text-xs leading-5 text-ink-muted">Native, metadata-first conversational data workbench</p></div></div><Chip className="bg-emerald-500/10 text-emerald-700 ring-emerald-500/25 dark:text-emerald-300"><ShieldCheck size={12}/> {mode==="live"?"Explicit live review":"No database execution"}</Chip></div>
      {mode!=="practice"&&scope&&model&&<div className="mt-4 flex min-w-0 flex-wrap items-center gap-2 border-t border-line pt-3 text-xs text-ink-muted">
        <span className="font-bold text-ink">Captured source</span><EngineChip engine={model.engine}/><span className="break-words font-medium text-ink">{scope.project} / {scope.store}</span>
        <span className="break-words">{scope.label??model.database}{scope.version!=null? ` · v${scope.version}`:""}</span><span className="break-all font-mono text-[10px]">scan {scope.scanId.slice(0,8)}</span><Chip className="bg-muted text-ink-muted ring-line">{scope.status}</Chip>
      </div>}
      <div className="mt-4 flex flex-wrap gap-1 rounded-xl border border-line bg-muted p-1 w-fit" role="group" aria-label="Ask Data workspace">
        <button type="button" aria-pressed={mode==="schema"} onClick={()=>setMode("schema")} className={`rounded-lg px-3 py-2 text-xs font-semibold focus-visible:outline-2 focus-visible:outline-indigo-500 ${mode==="schema"?"bg-elevated text-ink ring-1 ring-line shadow-sm":"text-ink-muted hover:text-ink"}`}>Captured schema</button>
        <button type="button" aria-pressed={mode==="practice"} onClick={()=>setMode("practice")} className={`rounded-lg px-3 py-2 text-xs font-semibold focus-visible:outline-2 focus-visible:outline-indigo-500 ${mode==="practice"?"bg-elevated text-ink ring-1 ring-line shadow-sm":"text-ink-muted hover:text-ink"}`}>Synthetic practice</button>
        {scope?.liveCountReady&&scope.projectId&&scope.versionId&&model?.engine==="postgres"&&<button type="button" aria-pressed={mode==="live"} onClick={()=>setMode("live")} className={`rounded-lg px-3 py-2 text-xs font-semibold focus-visible:outline-2 focus-visible:outline-indigo-500 ${mode==="live"?"bg-elevated text-ink ring-1 ring-line shadow-sm":"text-ink-muted hover:text-ink"}`}>Live count · opt-in</button>}
      </div>
    </section>
    {mode==="practice"?<Practice/>:mode==="live"&&model&&scope?.liveCountReady?<LiveCountPanel model={model} scope={scope}/>:model&&scope?<Workbench model={model}/>:<EmptyState icon={Database} title="Select a captured schema" hint="Choose a version in the workspace header. If no version exists, import a synthetic schema or start with Synthetic practice." action={<button type="button" onClick={onConnect} className={button}>Open Connect <ArrowRight size={15}/></button>}/>}
  </div>;
}
