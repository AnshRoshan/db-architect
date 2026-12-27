/** A deliberately narrow, offline RunEvent reader. No schema or producer URL is fetched. */
import {manifestMatchesSelection, manifestUuid, type CaptureManifest, type CaptureSelection} from "./capture-manifest-contract";

export const SCHEMA = "https://openlineage.io/spec/1-0-5/OpenLineage.json";
export const LIMIT = {bytes: 1_048_576, depth: 32, keys: 24000, containers: 12000, events: 128, datasetsPerSide: 64, references: 2048, edges: 512, entities: 1000};
type Entity = {id:string; name:string; namespace:string; shortName:string; kind:string};
export type LineageModel = {engine:string; database:string; namespaces:string[]; entities:Entity[]};
type Obj = Record<string, unknown>;
const obj = (x:unknown):x is Obj => x !== null && typeof x === "object" && !Array.isArray(x);
const label = (x:unknown):x is string => typeof x === "string" && x.length > 0 && x.length <= 512 && x === x.trim() && !/[\u0000-\u001f\u007f]/.test(x);
const simple = (x:unknown):x is string => typeof x === "string" && x.length <= 63 && x === x.trim() && /^[a-zA-Z_][a-zA-Z0-9_$]{0,62}$/.test(x);
const cmp = (a:string,b:string) => a < b ? -1 : a > b ? 1 : 0;
export class LineageError extends Error {}
const refuse = (message:string):never => { throw new LineageError(message); };
const bound = ():never => refuse("The evidence exceeds a supported size, graph or structural limit.");
const shape = ():never => refuse("Unsupported RunEvent metadata. Check the pinned schema, identities, datasets and timestamp.");
const scopeError = ():never => refuse("The selected capture or receipt is unavailable or incompatible.");
export function lineageScope(manifest:CaptureManifest|null, selection:CaptureSelection|null) {
  if (!manifestMatchesSelection(manifest,selection) || !manifest.scope.storeId) return null;
  const s=manifest.scope;
  return {projectId:s.projectId,storeId:s.storeId,scanId:s.scanId,versionId:s.versionId,versionOrdinal:s.versionOrdinal,
    engine:s.engine,terminalStatus:s.terminalStatus,recordedAt:s.versionRecordedAt ?? s.scanFinishedAt,receiptSha256:manifest.sha256};
}
type Scope = NonNullable<ReturnType<typeof lineageScope>>;

// Syntax is validated before scanning; string tokens are skipped atomically so punctuation in ignored facets is literal.
function parse(text:string):unknown[] {
  if (typeof text !== "string" || text.length > LIMIT.bytes || new TextEncoder().encode(text).length > LIMIT.bytes) return bound();
  let data:unknown;
  try { data=JSON.parse(text); } catch { return refuse("Expected a UTF-8 JSON array of RunEvents."); }
  const stack:(Set<string>|null)[]=[]; let keys=0, containers=0;
  for(let i=0;i<text.length;i++) {
    const ch=text[i];
    if(ch==="{" || ch==="[") { stack.push(ch==="{"?new Set():null); if(++containers>LIMIT.containers || stack.length>LIMIT.depth) bound(); }
    else if(ch==="}" || ch==="]") stack.pop();
    else if(ch==='"') {
      const start=i;
      for(i++;i<text.length;i++){if(text[i]==="\\"){i++;continue;}if(text[i]==='"')break;}
      let j=i+1;while(j<text.length && " \n\t\r".includes(text[j])) j++;
      if(text[j]!==":")continue;
      const seen=stack.at(-1), key=JSON.parse(text.slice(start,i+1)) as string;
      if(!seen || seen.has(key))return refuse("Duplicate JSON keys make this evidence ambiguous.");
      if(++keys>LIMIT.keys)bound(); seen.add(key);
    }
  }
  if(!Array.isArray(data) || !data.length)return refuse("Provide a nonempty JSON array of RunEvents.");
  if(data.length>LIMIT.events)bound();
  return data;
}
type Ref=readonly [string,string];
const states=["START","RUNNING","COMPLETE","ABORT","FAIL","OTHER"] as const;
type State=typeof states[number];
function time(value:unknown):string {
  // Deliberately millisecond precision. Do not silently collapse higher precision transitions.
  if(typeof value!=="string" || value.length>29 || value!==value.trim())return shape();
  const match=/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?)(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
  if(!match || match[2]==="-00:00")return shape();
  const local=Date.parse(match[1]+"Z"),ms=Date.parse(value);
  if(!Number.isFinite(local)||!Number.isFinite(ms)||new Date(local).toISOString().slice(0,19)!==value.slice(0,19))return shape();
  const iso=new Date(ms).toISOString();
  return iso.length===24?iso:shape();
}
function refs(value:unknown):Ref[]|null {
  if(value===undefined)return null;
  if(!Array.isArray(value))return shape();
  if(value.length>LIMIT.datasetsPerSide)return bound();
  const set=new Map<string,Ref>();
  for(const x of value){
    if(!obj(x)||!label(x.namespace)||!label(x.name))return shape();
    const ref=[x.namespace,x.name] as const;set.set(JSON.stringify(ref),ref);
  }
  return [...set].sort(([a],[b])=>cmp(a,b)).map(([,v])=>v);
}
function project(value:unknown){
  if(!obj(value) || (value.schemaURL!==SCHEMA && value.schemaURL!==SCHEMA+"#/$defs/RunEvent" && value.schemaURL!==SCHEMA+"#/definitions/RunEvent"))return refuse("Only the pinned OpenLineage RunEvent 1-0-5 subset is accepted.");
  const {job,run,eventType,producer}=value;
  if(!obj(job)||!label(job.namespace)||!label(job.name)||!obj(run)||!label(producer)||typeof eventType!=="string"||
      !states.includes(eventType as State)||!manifestUuid(run.runId)||!URL.canParse(producer))return shape();
  return {run:manifestUuid(run.runId)!,job:JSON.stringify([job.namespace,job.name]),producer,state:eventType as State,
    at:time(value.eventTime),inputs:refs(value.inputs),outputs:refs(value.outputs)};
}
type Event=ReturnType<typeof project>;
const inc=(map:Map<string,number>,key:string)=>map.set(key,(map.get(key)??0)+1);
function index(model:LineageModel){
  if(model.engine!=="postgres"||!simple(model.database)||!Array.isArray(model.entities)||!Array.isArray(model.namespaces))return scopeError();
  if(model.entities.length>LIMIT.entities||model.namespaces.length>256)return bound();
  const namespaces=new Set(model.namespaces);
  if(namespaces.size!==model.namespaces.length)return scopeError();
  const ids=new Map<string,number>(), byName=new Map<string,Entity[]>(),qualified=new Map<string,number>();
  for(const e of model.entities){
    if(!obj(e)||!label(e.id)||!label(e.name)||!label(e.namespace)||!label(e.shortName))return scopeError();
    inc(ids,e.id); const same=byName.get(e.name)??[];same.push(e);byName.set(e.name,same);
    if(simple(e.namespace)&&simple(e.shortName))inc(qualified,e.namespace+"."+e.shortName);
  }
  return {ids,byName,qualified,namespaces,database:model.database};
}
type Unknown="otherNamespace"|"unsupportedName"|"otherDatabase"|"missingObject"|"ambiguousObject"|"unsupportedKind";
function bind(ref:Ref,namespace:string,c:ReturnType<typeof index>):Entity|Unknown {
  if(ref[0]!==namespace)return "otherNamespace";
  const parts=ref[1].split(".");
  if(parts.length!==3||!parts.every(simple))return "unsupportedName";
  const [db,ns,name]=parts;if(db!==c.database)return "otherDatabase";
  const full=ns+"."+name, matches=c.byName.get(full);
  if(!c.namespaces.has(ns)||!matches?.length)return "missingObject";
  const e=matches[0];
  if(matches.length!==1||e.namespace!==ns||e.shortName!==name||c.qualified.get(full)!==1||c.ids.get(e.id)!==1||!/^[a-f0-9]{16}$/.test(e.id))return "ambiguousObject";
  if(!["table","view","materialized_view","foreign_table"].includes(e.kind))return "unsupportedKind";
  return e;
}
const ordinals=(xs:string[],prefix:string)=>new Map([...new Set(xs)].sort(cmp).map((x,i)=>[x,prefix+(i+1)]));
type Status="complete"|"incomplete"|"conflicting"|"unsupported";
type Chronology="earlier_than_capture"|"spans_capture_time"|"at_or_after_capture"|"unknown";
export type LineageRun={
  run:string;job:string|null;producer:string|null;status:Status;firstAt:string;lastAt:string;chronology:Chronology;
  states:State[];events:number;inputsReported:boolean;outputsReported:boolean;
  edges:{direction:"input"|"output";entityId:string;name:string}[];unbound:Partial<Record<Unknown,number>>;
};
export type LineageReport={format:"db-architect.observed-lineage/v1";evidence:"external_report_unverified";scope:Scope;
  events:number;duplicates:number;runs:LineageRun[];directLinks:number};

export function inspectLineage(text:string,namespace:string,model:LineageModel,manifest:CaptureManifest|null,selection:CaptureSelection|null):LineageReport {
  const scope=lineageScope(manifest,selection);
  if(!scope)return scopeError();
  if(!label(namespace))return refuse("Confirm an exact, nonempty external dataset namespace for this capture.");
  const capture=index(model),raw=parse(text),events=raw.map(project);
  if(events.reduce((n,e)=>n+(e.inputs?.length??0)+(e.outputs?.length??0),0)>LIMIT.references)return bound();
  const jobIds=ordinals(events.map(e=>e.job),"job-"),producerIds=ordinals(events.map(e=>e.producer),"producer-");
  const grouped=new Map<string,Map<string,Event>>();let duplicates=0;
  for(const e of events){const group=grouped.get(e.run)??new Map(),key=JSON.stringify(e);
    if(group.has(key))duplicates++;else group.set(key,e);grouped.set(e.run,group);}
  const runs:LineageRun[]=[];let directLinks=0;
  for(const [,rows] of [...grouped].sort(([a],[b])=>cmp(a,b))){
    const items=[...rows.values()].sort((a,b)=>cmp(a.at,b.at)),firstAt=items[0].at,lastAt=items.at(-1)!.at;
    const jobs=new Set(items.map(e=>e.job)),producers=new Set(items.map(e=>e.producer));
    const starts=items.filter(e=>e.state==="START"),ends=items.filter(e=>e.state==="COMPLETE");
    const unsupported=items.some(e=>["ABORT","FAIL","OTHER"].includes(e.state));
    // Equal boundary timestamps cannot establish that RUNNING occurred between
    // the reported transitions. Do not pick an order using input array position.
    const ambiguousRunning=starts.length===1&&ends.length===1&&items.some(e=>e.state==="RUNNING"&&(e.at<=starts[0].at||e.at>=ends[0].at));
    const conflicting=jobs.size!==1 || producers.size!==1 || starts.length>1 || ends.length>1 ||
      starts.some(e=>e.at!==firstAt) || ends.some(e=>e.at!==lastAt) || ambiguousRunning ||
      (ends.length>0 && items.some(e=>e.state==="FAIL"||e.state==="ABORT"));
    const status:Status=conflicting?"conflicting":unsupported?"unsupported":starts.length!==1||ends.length!==1?"incomplete":"complete";
    const run:LineageRun={run:"run-"+(runs.length+1),job:jobs.size===1?jobIds.get(items[0].job)!:null,producer:producers.size===1?producerIds.get(items[0].producer)!:null,
      status,firstAt,lastAt,chronology:!scope.recordedAt?"unknown":lastAt<scope.recordedAt?"earlier_than_capture":firstAt<scope.recordedAt?"spans_capture_time":"at_or_after_capture",
      states:states.filter(s=>items.some(e=>e.state===s)),events:items.length,
      inputsReported:items.some(e=>e.inputs!==null),outputsReported:items.some(e=>e.outputs!==null),edges:[],unbound:{}};
    if(status==="complete"){
      for(const side of ["inputs","outputs"] as const){
        const unique=new Map<string,Ref>();
        for(const e of items)for(const r of e[side]??[])unique.set(JSON.stringify(r),r);
        for(const r of unique.values()){
          const target=bind(r,namespace,capture);
          if(typeof target==="string")run.unbound[target]=(run.unbound[target]??0)+1;
          else {if(++directLinks>LIMIT.edges)return bound();
            run.edges.push({direction:side==="inputs"?"input":"output",entityId:target.id,name:target.name});}
        }
      }
      run.edges.sort((a,b)=>cmp(a.direction,b.direction)||cmp(a.name,b.name));
    }
    // Canonicalize optional keys even when source events with the same time are permuted.
    run.unbound=Object.fromEntries(Object.entries(run.unbound).sort(([a],[b])=>cmp(a,b)));
    runs.push(run);
  }
  return {format:"db-architect.observed-lineage/v1",evidence:"external_report_unverified",scope,events:raw.length,duplicates,runs,directLinks};
}
export function exportLineage(report:LineageReport,manifest:CaptureManifest|null,selection:CaptureSelection|null):string {
  const scope=lineageScope(manifest,selection);
  if(!scope||JSON.stringify(scope)!==JSON.stringify(report.scope))return scopeError();
  return JSON.stringify(report,null,2);
}
