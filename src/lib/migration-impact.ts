/** Bounded, additive review for the existing authorized schema Compare.
 * Never compare raw SQL, infer a rename identity, execute a migration or
 * expose a complete captured model. Each side is independently derived from
 * its own validated declared-relationship graph. */
import { analyzeDependencyImpact, IMPACT_MAX_ENTITIES, IMPACT_MAX_RELATIONSHIPS, selectedImpactSnapshot, type ImpactModel } from "./dependency-impact";
import type { SchemaDiff } from "./diff-migrate";

export const MIGRATION_IMPACT_MAX_GROUPS = 16;
export const MIGRATION_IMPACT_MAX_CHANGE_ROWS = 20_000;
const MAX_ITEM_BYTES = 12_000;
const MAX_REVIEW_BYTES = 200_000;
const MAX_REVIEW_WORK = 1_200_000;
const MAX_LABEL = 512;
const MAX_DIRECT = 8;
const MAX_INDIRECT = 10;
const MAX_COLUMNS = 8;
const enc = new TextEncoder();
const size = (x: unknown) => enc.encode(JSON.stringify(x)).byteLength;
const label = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= MAX_LABEL;
const cmp = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const supportedEngines = new Set(["postgres","mysql","sqlite","mongodb"]);
const kinds = new Set(["table","view","materialized_view","foreign_table","collection","keyspace"]);
const changeKinds = ["drop_entity","drop_field","alter_field","drop_constraint","add_constraint","drop_index","add_index","add_field","add_entity","rename_candidate"] as const;
export type ReviewChangeKind = typeof changeKinds[number];
const knownKinds = new Set<string>(changeKinds);

type Model = ImpactModel & { engine: string; entities: (ImpactModel["entities"][number] & { kind?: string })[] };
type Version = { id?: string; scanId?: string; projectId?: string; engine?: string; model: Model; label?: string | null; version?: number | null };
type Capture = { scan: { id:string; projectId?:string; dataStoreId?:string|null; engine:string; status:string }; version:Version|null; store?: { id:string; engine?:string; name?:string }|null };
export type MigrationImpactSelection = { projectId:string; sourceScanId:string; targetScanId:string };
export type ReviewSnapshot = { scanId:string; versionId:string; version:number|null; label:string|null; status:"completed"|"partial" };
export type MigrationImpactScope = { projectId:string; storeId:string; store:string|null; engine:string; source:ReviewSnapshot; target:ReviewSnapshot };
export type ReviewUnavailable = "capture_scope"|"different_store"|"different_engine"|"unsupported_engine"|"same_capture"|"capture_limit"|"invalid_diff"|"review_failed";
export type SideUnavailable = "not_present"|"rename_candidate"|"identity_ambiguous"|"missing_identity"|"graph_limit"|"invalid_graph";
export type ReviewSide =
  | { status:"unavailable"; reason:SideUnavailable }
  | { status:"ready"; directCount:number; reachedCount:number; indirectCount:number;
      direct: { referrer:string; fields:{ from:string; to:string }[]; columnCount:number; selfReference:boolean }[];
      indirect: { entity:string; hops:number; chain:string[] }[];
      inferredExcluded:number; issueCount:number; boundaryCount:number; excludedNamespaces:number; captureWarnings:number;
      depthLimited:boolean; nodeLimited:boolean; directLimited:boolean; projectionLimited:boolean };
export type ImpactGroup = {
  name:string; changes:ReviewChangeKind[]; changeCount:number; destructive:boolean;
  identity:"same_captured_name"|"source_only"|"target_only"|"rename_candidate"|"identity_ambiguous"|"missing_identity";
  before:ReviewSide; after:ReviewSide;
};
export type MigrationImpactReview =
  | { status:"unavailable"; selection:MigrationImpactSelection; reason:ReviewUnavailable }
  | { status:"ready"; selection:MigrationImpactSelection; scope:MigrationImpactScope;
      groups:ImpactGroup[]; totalGroups:number; omittedGroups:number; skippedRows:number };

export function unavailableMigrationImpact(selection: MigrationImpactSelection, reason: ReviewUnavailable): MigrationImpactReview {
  return {status:"unavailable",selection:{...selection},reason};
}

/** Client-side stale-response check. The server independently performs auth
 * and exact linkage checks before deriving any review. */
export type CurrentReviewScan = { id:string; projectId?:string; dataStoreId?:string|null; engine:string; status:string; version?:number|null };
export function impactReviewMatchesSelection(review: MigrationImpactReview | null | undefined, selection: MigrationImpactSelection, currentScans?:readonly CurrentReviewScan[]): boolean {
  if (!review || !selection.projectId || !selection.sourceScanId || !selection.targetScanId ||
    review.selection?.projectId!==selection.projectId ||
    review.selection.sourceScanId!==selection.sourceScanId ||
    review.selection.targetScanId!==selection.targetScanId) return false;
  if(review.status==="unavailable")return true;
  const s=review.scope;
  if(!(review.status==="ready"&&s?.projectId===selection.projectId&&!!s.storeId&&
    s.source?.scanId===selection.sourceScanId&&s.target?.scanId===selection.targetScanId&&
    !!s.source.versionId&&!!s.target.versionId&&s.source.versionId!==s.target.versionId&&
    ["completed","partial"].includes(s.source.status)&&["completed","partial"].includes(s.target.status)&&supportedEngines.has(s.engine)))return false;
  // The dashboard may refresh the same scan IDs after a store attachment or
  // other capture state change. If supplied, current summaries must still
  // prove the ready review's exact known project/store/engine/status/ordinal.
  if(currentScans){
    for(const snapshot of [s.source,s.target]){
      const rows=currentScans.filter(row=>row.id===snapshot.scanId);
      if(rows.length!==1)return false;
      const row=rows[0];
      if(row.projectId!==s.projectId||row.dataStoreId!==s.storeId||row.engine!==s.engine||
        row.status!==snapshot.status||typeof row.version!=="number"||row.version!==snapshot.version)return false;
    }
  }
  return true;
}

function snapshot(detail: Capture): ReviewSnapshot {
  const version=detail.version!;
  return {scanId:detail.scan.id,versionId:version.id!,
    version:typeof version.version==="number"&&Number.isSafeInteger(version.version)&&version.version>0?version.version:null,
    label:label(version.label)?version.label:null,status:detail.scan.status as ReviewSnapshot["status"]};
}
type Entity = Model["entities"][number];
type EntityLookup = { names:Map<string,Entity[]>; ids:Map<string,number> };
// Cap cumulative work before repeating the already bounded graph analysis.
function graphWork(model:Model):number{
  let work=model.entities.length+model.relationships.length*4;
  for(const e of model.entities)if(e&&Array.isArray(e.fields))work+=e.fields.length;
  for(const r of model.relationships)if(r){
    if(Array.isArray(r.fromColumns))work+=r.fromColumns.length;
    if(Array.isArray(r.toColumns))work+=r.toColumns.length;
  }
  return work;
}
function index(model: Model): EntityLookup {
  const names=new Map<string,Entity[]>(),ids=new Map<string,number>();
  for(const e of model.entities){
    if(e&&label(e.name)){const found=names.get(e.name)??[];found.push(e);names.set(e.name,found);}
    if(e&&label(e.id))ids.set(e.id,(ids.get(e.id)??0)+1);
  }
  return {names,ids};
}
function resolve(lookup:EntityLookup,name:string): { status:"present"; entity:Entity }|{ status:"missing"|"ambiguous" } {
  const found=lookup.names.get(name)??[];
  if(!found.length)return {status:"missing"};
  const e=found[0];
  return found.length===1&&label(e.id)&&lookup.ids.get(e.id)===1&&typeof e.kind==="string"&&kinds.has(e.kind)
    ?{status:"present",entity:e}:{status:"ambiguous"};
}
const refused=(reason:SideUnavailable):ReviewSide=>({status:"unavailable",reason});
function side(model:Model, entity:Entity):ReviewSide{
  const graph=analyzeDependencyImpact(model,{id:entity.id,name:entity.name});
  if(graph.status!=="ready")return refused(graph.reason==="capture_limit"?"graph_limit":graph.reason==="ambiguous_selection"?"identity_ambiguous":"invalid_graph");
  const result=graph.dependents, indirect=result.paths.filter(p=>p.hops>1);
  const direct=result.direct.slice(0,MAX_DIRECT).map(e=>({
    referrer:e.from.name,fields:e.columns.slice(0,MAX_COLUMNS).map(c=>({from:c.from,to:c.to})),
    columnCount:e.columns.length,selfReference:e.from.id===e.to.id,
  }));
  return {
    status:"ready",directCount:result.directTotal,reachedCount:result.paths.length,indirectCount:indirect.length,
    direct,indirect:indirect.slice(0,MAX_INDIRECT).map(p=>({entity:p.entity.name,hops:p.hops,chain:[p.steps[0].to.name,...p.steps.map(edge=>edge.from.name)]})),
    inferredExcluded:graph.inferredTotal,issueCount:graph.issueTotal,boundaryCount:graph.boundaryTotal,
    excludedNamespaces:graph.excludedNamespaces,captureWarnings:graph.captureWarnings,
    depthLimited:result.depthLimited,nodeLimited:result.nodeLimited,directLimited:result.directLimited,
    projectionLimited:direct.length<result.directTotal||indirect.length>MAX_INDIRECT||direct.some(e=>e.fields.length<e.columnCount),
  };
}
type GroupInput={name:string; kinds:Set<ReviewChangeKind>; count:number; destructive:boolean; rename:boolean};
function projectGroup(input:GroupInput,before:Model,after:Model,beforeIndex:EntityLookup,afterIndex:EntityLookup):ImpactGroup{
  const a=resolve(beforeIndex,input.name),b=resolve(afterIndex,input.name);
  const common={name:input.name,changes:changeKinds.filter(k=>input.kinds.has(k)),changeCount:input.count,destructive:input.destructive};
  // The diff's rename entries are candidates, never authoritative identity.
  // Do not use from/to guesses or match a candidate's proposed target.
  if(input.rename)return {...common,identity:"rename_candidate",before:a.status==="present"?side(before,a.entity):refused(a.status==="ambiguous"?"identity_ambiguous":"missing_identity"),after:refused("rename_candidate")};
  if(a.status==="ambiguous"||b.status==="ambiguous")return {...common,identity:"identity_ambiguous",before:refused("identity_ambiguous"),after:refused("identity_ambiguous")};
  if(a.status==="present"&&b.status==="present"){
    if(a.entity.id!==b.entity.id||a.entity.kind!==b.entity.kind||input.kinds.has("add_entity")||input.kinds.has("drop_entity"))
      return {...common,identity:"identity_ambiguous",before:refused("identity_ambiguous"),after:refused("identity_ambiguous")};
    return {...common,identity:"same_captured_name",before:side(before,a.entity),after:side(after,b.entity)};
  }
  if(a.status==="present"&&b.status==="missing"&&input.kinds.has("drop_entity")&&!input.kinds.has("add_entity"))
    return {...common,identity:"source_only",before:side(before,a.entity),after:refused("not_present")};
  if(a.status==="missing"&&b.status==="present"&&input.kinds.has("add_entity")&&!input.kinds.has("drop_entity"))
    return {...common,identity:"target_only",before:refused("not_present"),after:side(after,b.entity)};
  return {...common,identity:"missing_identity",before:refused("missing_identity"),after:refused("missing_identity")};
}

/** Cap presentation bytes independently of graph limits. Keep every retained
 * direct field pair or complete path intact; trim entries, not identifiers.
 * Summary counts/partial flags survive the presentation cap. */
function boundItem(group:ImpactGroup):ImpactGroup{
  while(size(group)>MAX_ITEM_BYTES){
    const sides=[group.before,group.after].filter((s):s is Extract<ReviewSide,{status:"ready"}>=>s.status==="ready");
    const choices=sides.flatMap(s=>[{s,list:s.direct},{s,list:s.indirect}]).filter(x=>x.list.length>0)
      .sort((a,b)=>size(b.list.at(-1))-size(a.list.at(-1)));
    if(!choices.length)break;
    choices[0].list.pop();choices[0].s.projectionLimited=true;
  }
  return group;
}

export type MigrationImpactGroups = { groups:ImpactGroup[]; totalGroups:number; omittedGroups:number; skippedRows:number };
export type MigrationImpactProjectionUnavailable = { status:"unavailable"; reason:ReviewUnavailable };
export type MigrationImpactProjection = ({status:"ready"} & MigrationImpactGroups) | MigrationImpactProjectionUnavailable;
const unavailableProjection=(reason:ReviewUnavailable):MigrationImpactProjectionUnavailable=>({status:"unavailable",reason});

/** Pure bounded projection. Receives only already validated, same-scope models.
 * The authenticated Compare wrapper below retains its separate authorization
 * and capture-linkage checks. The envelope is included in the byte budget. */
function projectGroups<Envelope extends {status:"ready"}>(before:Model,after:Model,diff:SchemaDiff,envelope:Envelope): (Envelope & MigrationImpactGroups)|MigrationImpactProjectionUnavailable {
  if(!Array.isArray(before.entities)||!Array.isArray(after.entities)||!Array.isArray(before.relationships)||!Array.isArray(after.relationships))
    return unavailableProjection("capture_scope");
  if([before,after].some(m=>m.entities.length>IMPACT_MAX_ENTITIES||m.relationships.length>IMPACT_MAX_RELATIONSHIPS))
    return unavailableProjection("capture_limit");
  if(!diff||!Array.isArray(diff.changes)||!Array.isArray(diff.renames))return unavailableProjection("invalid_diff");
  if(diff.changes.length+diff.renames.length>MIGRATION_IMPACT_MAX_CHANGE_ROWS)return unavailableProjection("capture_limit");
  const work=graphWork(before)+graphWork(after);
  if(work>MAX_REVIEW_WORK)return unavailableProjection("capture_limit");
  const groupLimit=Math.min(MIGRATION_IMPACT_MAX_GROUPS,Math.max(1,Math.floor(MAX_REVIEW_WORK/Math.max(1,work))));
  const beforeIndex=index(before),afterIndex=index(after),groups=new Map<string,GroupInput>();
  let skippedRows=0;
  const mark=(name:string,kind:ReviewChangeKind,destructive:boolean)=>{
    const group=groups.get(name)??{name,kinds:new Set<ReviewChangeKind>(),count:0,destructive:false,rename:false};
    group.kinds.add(kind);group.count++;group.destructive||=destructive;group.rename||=kind==="rename_candidate";groups.set(name,group);
  };
  for(const change of diff.changes){
    if(!change||!label(change.entity)||!knownKinds.has(change.kind)){skippedRows++;continue;}
    mark(change.entity,change.kind as ReviewChangeKind,change.destructive===true);
  }
  const candidateTargets=new Set<string>();
  for(const candidate of diff.renames){
    if(!candidate||candidate.kind!=="rename_candidate"||!label(candidate.entity)){skippedRows++;continue;}
    mark(candidate.entity,"rename_candidate",false);
    if(label(candidate.to)&&candidate.to!==candidate.entity&&afterIndex.names.has(candidate.to))candidateTargets.add(candidate.to);
  }
  // Never treat a name nominated by an unverified rename as an independent
  // added/changed identity in a group that already exists.
  for(const name of candidateTargets){const group=groups.get(name);if(group){group.rename=true;group.kinds.add("rename_candidate");}}
  const ordered=[...groups.values()].sort((a,b)=>Number(b.destructive)-Number(a.destructive)||cmp(a.name,b.name));
  const result:Envelope & MigrationImpactGroups={...envelope,groups:[],totalGroups:ordered.length,omittedGroups:ordered.length,skippedRows};
  for(const group of ordered.slice(0,groupLimit)){
    // Change names must be exact captured names on at least one side. If an
    // inconsistent diff names no captured object, don't echo the string.
    if(!beforeIndex.names.has(group.name)&&!afterIndex.names.has(group.name)){result.skippedRows+=group.count;continue;}
    const item=boundItem(projectGroup(group,before,after,beforeIndex,afterIndex));
    result.groups.push(item);result.omittedGroups=ordered.length-result.groups.length;
    if(size(result)>MAX_REVIEW_BYTES){result.groups.pop();result.omittedGroups=ordered.length-result.groups.length;break;}
  }
  return result;
}

/** For an offline, strictly validated metadata fixture. This does not prove
 * that caller-supplied models are an authorized or real application capture. */
export function projectMigrationImpact(before:Model,after:Model,diff:SchemaDiff):MigrationImpactProjection {
  try { return projectGroups(before,after,diff,{status:"ready"}); }
  catch { return unavailableProjection("review_failed"); }
}

/** Called only after both reads have already been independently authorized
 * by the existing Compare route. It validates their concrete capture linkage
 * again and returns fixed unavailable reasons without logging raw metadata. */
export function buildMigrationImpact(selection:MigrationImpactSelection,source:Capture,target:Capture,diff:SchemaDiff):MigrationImpactReview{
  try{
    const a=selectedImpactSnapshot(source,selection.projectId,selection.sourceScanId);
    const b=selectedImpactSnapshot(target,selection.projectId,selection.targetScanId);
    if(!a?.version||!b?.version||a.version.engine!==a.scan.engine||b.version.engine!==b.scan.engine||
      !label(a.version.id)||!label(b.version.id)||!label(a.scan.id)||!label(b.scan.id)||!label(selection.projectId))
      return unavailableMigrationImpact(selection,"capture_scope");
    if(a.scan.id===b.scan.id||a.version.id===b.version.id)return unavailableMigrationImpact(selection,"same_capture");
    if(!label(a.scan.dataStoreId)||!label(b.scan.dataStoreId)||a.scan.dataStoreId!==b.scan.dataStoreId)
      return unavailableMigrationImpact(selection,"different_store");
    if(a.scan.engine!==b.scan.engine)return unavailableMigrationImpact(selection,"different_engine");
    if(!supportedEngines.has(a.scan.engine))return unavailableMigrationImpact(selection,"unsupported_engine");
    const before=a.version.model,after=b.version.model;
    const scope:MigrationImpactScope={projectId:selection.projectId,storeId:a.scan.dataStoreId,
      store:label(a.store?.name)?a.store.name:null,engine:a.scan.engine,source:snapshot(a),target:snapshot(b)};
    const projection=projectGroups(before,after,diff,{status:"ready" as const,selection:{...selection},scope});
    return projection.status==="ready"?projection:unavailableMigrationImpact(selection,projection.reason);
  }catch{
    return unavailableMigrationImpact(selection,"review_failed");
  }
}
