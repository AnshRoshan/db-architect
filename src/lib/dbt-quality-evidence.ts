/** Browser-local, deliberately partial dbt artifact reader. It consumes only
 * paired manifest v12 / run-results v6 metadata and reported data-test statuses,
 * not compiled/raw SQL, messages, failure counts, arbitrary external labels,
 * lineage, source data, or verified quality. No Node/network/persistence imports. */
import { manifestUuid } from "./capture-manifest-contract";

export const DBT_MANIFEST_SCHEMA="https://schemas.getdbt.com/dbt/manifest/v12.json";
export const DBT_RESULTS_SCHEMA="https://schemas.getdbt.com/dbt/run-results/v6.json";
export const QUALITY_MANIFEST_MAX_BYTES=5*1024*1024;
export const QUALITY_RESULTS_MAX_BYTES=1024*1024;
export const QUALITY_LIMITS={
  jsonDepth:48,jsonContainers:120_000,jsonKeys:300_000,manifestEntries:10_000,resultEntries:2000,
  capturedEntities:3000,capturedNamespaces:512,dependencyEntries:32,shownEntities:200,reportBytes:128*1024,
} as const;
export const QUALITY_REPORT_FORMAT="db-architect-dbt-quality/v1" as const;
export const QUALITY_STATUSES=["pass","fail","warn","error","skipped"] as const;
export type QualityStatus=typeof QUALITY_STATUSES[number];
export type QualityCounts=Record<QualityStatus,number>;
export type QualityScope={
  projectId:string;storeId:string;scanId:string;versionId:string;versionOrdinal:number;
  engine:"postgres";terminalStatus:"completed"|"partial";captureRecordedAt:string|null;
  captureTimeKind:"version_recorded"|"scan_finished"|null;captureReceiptSha256:string|null;
};
export type QualityModel={engine:string;database:string;namespaces:string[];entities:{id:string;name:string;namespace:string;shortName:string;kind:string}[]};
export const QUALITY_REASONS=[
  "duplicate_result","conflicting_results","missing_result_node","disabled_test","malformed_test_metadata","unsupported_test_status",
  "missing_dependency","multiple_dependencies","attached_dependency_conflict","unsupported_dependency",
  "missing_physical_identity","database_mismatch","ambiguous_artifact_relation","unmatched_capture",
  "ambiguous_capture","unsupported_captured_kind","capture_kind_mismatch",
] as const;
export type QualityReason=typeof QUALITY_REASONS[number];
export type QualityEntityKind="table"|"view"|"materialized_view"|"foreign_table";
export type QualityEntity={entityId:string;name:string;kind:QualityEntityKind;statuses:QualityCounts;reported:number};
export type QualityReport={
  format:typeof QUALITY_REPORT_FORMAT;evidence:"imported_unverified_reported_status";scope:QualityScope;
  artifacts:{manifestVersion:12;runResultsVersion:6;adapter:"postgres";invocation:"same_reported_invocation";
    manifestDbtVersion:string|null;runDbtVersion:string|null;manifestGeneratedAt:string|null;runGeneratedAt:string|null};
  chronology:"predates_capture"|"does_not_predate_capture"|"unknown";
  summary:{manifestDataTests:number;manifestTestsWithoutResult:number;resultEntries:number;distinctResultIds:number;
    matched:number;matchedEntities:number;ignoredNonDataTestEntries:number;unassignedEntries:number;omittedEntityGroups:number;statuses:QualityCounts};
  reasons:{reason:QualityReason;entries:number}[];entities:QualityEntity[];limitations:readonly string[];
};
export type QualityErrorCode="scope"|"size"|"json"|"duplicate_key"|"json_limit"|"artifact_version"|"pair"|
  "artifact_shape"|"manifest_identity"|"adapter"|"metadata"|"invocation_missing"|"invocation_mismatch"|"dbt_version_mismatch"|"structure_limit"|"report_limit";
const messages:Record<QualityErrorCode,string>={
  scope:"Select an exact, currently attached PostgreSQL capture first.",
  size:"Choose one manifest no larger than 5 MiB and one run-results file no larger than 1 MiB.",
  json:"Choose valid UTF-8 JSON artifact files.",
  duplicate_key:"An artifact contains a duplicate JSON key; it cannot be associated safely.",
  json_limit:"An artifact exceeds the supported JSON nesting or structure limit.",
  artifact_version:"Only dbt manifest schema v12 and run-results schema v6 are supported.",
  pair:"Choose exactly one manifest and one run-results artifact.",
  artifact_shape:"A required artifact record is malformed or missing.",
  manifest_identity:"Manifest node identities are missing, contradictory or duplicated.",
  adapter:"The manifest must explicitly report PostgreSQL; a supplied run adapter must agree.",
  metadata:"A supplied artifact version or timestamp is malformed or unsupported.",
  invocation_missing:"Both artifacts must report the same valid invocation UUID. Missing or malformed invocation identity cannot be bound.",
  invocation_mismatch:"The artifacts report different invocations. No results were associated.",
  dbt_version_mismatch:"The paired artifacts report different dbt versions. No results were associated.",
  structure_limit:"The artifacts or selected capture exceed the supported entry limits.",
  report_limit:"A bounded quality-evidence summary could not be produced.",
};
export class DbtQualityError extends Error{
  constructor(public readonly code:QualityErrorCode){super(messages[code]);this.name="DbtQualityError";}
}
export const qualityError=(code:QualityErrorCode):never=>{throw new DbtQualityError(code);};
type Row=Record<string,unknown>;
const record=(v:unknown):v is Row=>!!v&&typeof v==="object"&&!Array.isArray(v);
const own=(o:Row,k:string)=>Object.hasOwn(o,k);
const cmp=(a:string,b:string)=>a<b?-1:a>b?1:0;
const emptyCounts=():QualityCounts=>({pass:0,fail:0,warn:0,error:0,skipped:0});
const statusSet=new Set<string>(QUALITY_STATUSES);
const allowedKinds=new Set<string>(["table","view","materialized_view","foreign_table"]);
const pgIdentifier=/^[A-Za-z_][A-Za-z0-9_$]{0,62}$/;
const simpleName=(v:unknown):v is string=>typeof v==="string"&&v.length<=63&&v===v.trim()&&pgIdentifier.test(v);
const identity=(v:unknown):v is string=>typeof v==="string"&&v.length>0&&v.length<=512&&v===v.trim()&&!/[\u0000-\u001f\u007f]/.test(v);
const capturedId=(v:unknown):v is string=>typeof v==="string"&&v.length===16&&/^[0-9a-f]{16}$/.test(v);
const checksum=(v:unknown):v is string=>typeof v==="string"&&v.length===64&&/^[0-9a-f]{64}$/.test(v);
const utf8Bytes=(v:string)=>new TextEncoder().encode(v).byteLength;

function validScope(scope:QualityScope|null):scope is QualityScope{
  if(!scope||scope.engine!=="postgres"||!(scope.terminalStatus==="completed"||scope.terminalStatus==="partial")||
    !Number.isSafeInteger(scope.versionOrdinal)||scope.versionOrdinal<1||
    ![scope.projectId,scope.storeId,scope.scanId,scope.versionId].every(v=>!!manifestUuid(v)&&manifestUuid(v)===v)||
    !(scope.captureReceiptSha256===null||checksum(scope.captureReceiptSha256)))return false;
  if(scope.captureRecordedAt===null)return scope.captureTimeKind===null;
  const time=scope.captureRecordedAt;
  return (scope.captureTimeKind==="version_recorded"||scope.captureTimeKind==="scan_finished")&&
    typeof time==="string"&&time.length===24&&Number.isFinite(Date.parse(time))&&new Date(time).toISOString()===time;
}
export function qualityScopeKey(scope:QualityScope|null):string|null{
  if(!validScope(scope))return null;
  return JSON.stringify([scope.projectId,scope.storeId,scope.scanId,scope.versionId,scope.versionOrdinal,scope.engine,scope.terminalStatus,
    scope.captureRecordedAt,scope.captureTimeKind,scope.captureReceiptSha256]);
}
export function qualityReportMatchesScope(report:QualityReport|null|undefined,scope:QualityScope|null):boolean{
  const key=qualityScopeKey(scope);
  return !!key&&report?.format===QUALITY_REPORT_FORMAT&&qualityScopeKey(report.scope)===key;
}

/** Validate standard JSON syntax, then inspect tokenized structure to refuse
 * duplicate object keys (including escaped equivalent keys) and pathological
 * nesting/containers/keys even in ignored fields. Nothing from ignored fields
 * is copied into the report or an error. */
function boundedJson(text:string):{doc:Row;bytes:number}{
  if(typeof text!=="string"||text.length>QUALITY_MANIFEST_MAX_BYTES)return qualityError("size");
  const bytes=utf8Bytes(text);
  if(bytes>QUALITY_MANIFEST_MAX_BYTES)return qualityError("size");
  let raw:unknown;
  try{raw=JSON.parse(text);}catch{return qualityError("json");}
  if(!record(raw))return qualityError("artifact_shape");
  const stack:(Set<string>|null)[]=[];
  let containers=0,keys=0;
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(c==="{"||c==="["){
      stack.push(c==="{"?new Set<string>():null);containers++;
      if(stack.length>QUALITY_LIMITS.jsonDepth||containers>QUALITY_LIMITS.jsonContainers)return qualityError("json_limit");
    }else if(c==="}"||c==="]")stack.pop();
    else if(c==='"'){
      const start=i;
      for(i++;i<text.length;i++){if(text[i]==="\\"){i++;continue;}if(text[i]==='"')break;}
      let next=i+1;
      while(next<text.length&&/[ \r\n\t]/.test(text[next]))next++;
      if(text[next]===":"){
        if(++keys>QUALITY_LIMITS.jsonKeys)return qualityError("json_limit");
        const seen=stack.at(-1),key=JSON.parse(text.slice(start,i+1)) as string;
        if(!seen||seen.has(key))return qualityError("duplicate_key");
        seen.add(key);
      }
    }
  }
  return {doc:raw,bytes};
}
type Header={kind:"manifest"|"results";version:string|null;generatedAt:string|null;invocation:string|null;adapter:unknown};
function artifactVersion(v:unknown):string|null{
  if(v===undefined||v===null)return null;
  // Exact bounded conventional release/prerelease spellings only; never copy
  // arbitrary version text or build/environment comments.
  if(typeof v!=="string"||v.length>48||v!==v.trim()||!/^\d{1,3}\.\d{1,3}\.\d{1,3}(?:(?:a|b|rc)\d{1,4}|-(?:alpha|beta|rc|preview)(?:[.-]?\d{1,4})?)?(?:\.dev\d{1,6})?$/.test(v))
    return qualityError("metadata");
  return v;
}
function artifactTime(v:unknown):string|null{
  if(v===undefined||v===null)return null;
  if(typeof v!=="string"||v.length>40||v!==v.trim()||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|\+00:00)$/.test(v))
    return qualityError("metadata");
  const ms=Date.parse(v);
  if(!Number.isFinite(ms))return qualityError("metadata");
  const iso=new Date(ms).toISOString();
  if(iso.slice(0,19)!==v.slice(0,19))return qualityError("metadata");
  return iso;
}
function header(doc:Row,bytes:number):Header{
  if(!record(doc.metadata))return qualityError("artifact_shape");
  const m=doc.metadata;
  const kind=m.dbt_schema_version===DBT_MANIFEST_SCHEMA?"manifest":m.dbt_schema_version===DBT_RESULTS_SCHEMA?"results":null;
  if(!kind)return qualityError("artifact_version");
  if(kind==="results"&&bytes>QUALITY_RESULTS_MAX_BYTES)return qualityError("size");
  return {kind,version:artifactVersion(m.dbt_version),generatedAt:artifactTime(m.generated_at),invocation:manifestUuid(m.invocation_id),adapter:m.adapter_type};
}
type Node={type:string;raw:Row;origin:"node"|"source"};
type Physical={database:string;schema:string;identifier:string;key:string};
function physical(n:Node):Physical|null{
  const r=n.raw;
  if(n.type!=="model"&&n.type!=="source"&&n.type!=="seed"&&n.type!=="snapshot")return null;
  if(n.type!=="source"&&record(r.config)&&r.config.materialized==="ephemeral")return null;
  const identifier=n.type==="source"?r.identifier:r.alias;
  if(!simpleName(r.database)||!simpleName(r.schema)||!simpleName(identifier))return null;
  return {database:r.database,schema:r.schema,identifier,key:JSON.stringify([r.database,r.schema,identifier])};
}
function manifestIndex(doc:Row){
  if(!record(doc.nodes)||!record(doc.sources))return qualityError("artifact_shape");
  const nodes=Object.entries(doc.nodes),sources=Object.entries(doc.sources);
  if(nodes.length+sources.length>QUALITY_LIMITS.manifestEntries)return qualityError("structure_limit");
  const byId=new Map<string,Node>(),physicalCounts=new Map<string,number>();
  const add=(id:string,value:unknown,origin:Node["origin"])=>{
    if(!identity(id)||!record(value)||value.unique_id!==id||typeof value.resource_type!=="string"||
      !/^[a-z_]{1,32}$/.test(value.resource_type)||!id.startsWith(value.resource_type+".")||byId.has(id)||
      (origin==="source"?value.resource_type!=="source":value.resource_type==="source"))return qualityError("manifest_identity");
    const n={type:value.resource_type,raw:value,origin};
    byId.set(id,n);
    const p=physical(n);if(p)physicalCounts.set(p.key,(physicalCounts.get(p.key)??0)+1);
  };
  for(const [id,v] of nodes)add(id,v,"node");
  for(const [id,v] of sources)add(id,v,"source");
  return {byId,physicalCounts};
}
function resultIndex(doc:Row){
  if(!Array.isArray(doc.results))return qualityError("artifact_shape");
  if(doc.results.length>QUALITY_LIMITS.resultEntries)return qualityError("structure_limit");
  const byId=new Map<string,string[]>();
  for(const r of doc.results){
    if(!record(r)||!identity(r.unique_id)||typeof r.status!=="string"||r.status.length>64||r.status!==r.status.trim()||!r.status)
      return qualityError("artifact_shape");
    const list=byId.get(r.unique_id)??[];
    list.push(r.status);byId.set(r.unique_id,list);
  }
  return {byId,total:doc.results.length};
}
type CaptureIndex={database:string;namespaces:Set<string>;byName:Map<string,QualityModel["entities"]>;idCounts:Map<string,number>;qualifiedCounts:Map<string,number>};
function captureIndex(model:QualityModel):CaptureIndex{
  if(model.engine!=="postgres"||!simpleName(model.database)||!Array.isArray(model.namespaces)||!Array.isArray(model.entities))return qualityError("scope");
  if(model.namespaces.length>QUALITY_LIMITS.capturedNamespaces||model.entities.length>QUALITY_LIMITS.capturedEntities)return qualityError("structure_limit");
  if(model.namespaces.some(n=>!identity(n))||new Set(model.namespaces).size!==model.namespaces.length)return qualityError("scope");
  const byName=new Map<string,QualityModel["entities"]>(),idCounts=new Map<string,number>(),qualifiedCounts=new Map<string,number>();
  for(const e of model.entities){
    if(!record(e)||!identity(e.name)||!identity(e.id)||!identity(e.namespace)||!identity(e.shortName)||!identity(e.kind))
      return qualityError("scope");
    const found=byName.get(e.name)??[];found.push(e);byName.set(e.name,found);
    idCounts.set(e.id,(idCounts.get(e.id)??0)+1);
    if(simpleName(e.namespace)&&simpleName(e.shortName)){
      const qualified=`${e.namespace}.${e.shortName}`;
      qualifiedCounts.set(qualified,(qualifiedCounts.get(qualified)??0)+1);
    }
  }
  return {database:model.database,namespaces:new Set(model.namespaces),byName,idCounts,qualifiedCounts};
}
type Binding={entityId:string;name:string;kind:QualityEntityKind}|QualityReason;
function bindTest(test:Node,manifest:ReturnType<typeof manifestIndex>,capture:CaptureIndex):Binding{
  const r=test.raw;
  if(r.config!=null&&(!record(r.config)||own(r.config,"enabled")&&typeof r.config.enabled!=="boolean"))return "malformed_test_metadata";
  if(record(r.config)&&r.config.enabled===false)return "disabled_test";
  if(!record(r.depends_on)||!Array.isArray(r.depends_on.nodes)||!r.depends_on.nodes.length)return "missing_dependency";
  const dependencies=r.depends_on.nodes;
  // Cross-target and repeated dependency lists cannot be attributed to one
  // entity. Never choose the attached node as a guess about actual SQL.
  if(dependencies.length>1||dependencies.length>QUALITY_LIMITS.dependencyEntries)return "multiple_dependencies";
  const targetId=dependencies[0];
  if(!identity(targetId))return "missing_dependency";
  if(r.attached_node!==undefined&&r.attached_node!==null&&r.attached_node!==targetId)return "attached_dependency_conflict";
  const target=manifest.byId.get(targetId);
  if(!target)return "missing_dependency";
  let expectedKind:QualityEntityKind|null=null;
  if(target.type==="model"){
    const config=target.raw.config;
    if(!record(config)||own(config,"enabled")&&typeof config.enabled!=="boolean"||config.enabled===false||
      target.raw.deferred!=null&&target.raw.deferred!==false||target.raw.defer_relation!=null)return "unsupported_dependency";
    const materialized=config.materialized;
    if(materialized==="table"||materialized==="incremental")expectedKind="table";
    else if(materialized==="view"||materialized==="materialized_view")expectedKind=materialized;
    else return "unsupported_dependency";
  }else if(target.type!=="source"||target.raw.config!=null&&(!record(target.raw.config)||
    own(target.raw.config,"enabled")&&typeof target.raw.config.enabled!=="boolean"||target.raw.config.enabled===false))return "unsupported_dependency";
  const relation=physical(target);
  if(!relation)return "missing_physical_identity";
  if(relation.database!==capture.database)return "database_mismatch";
  if((manifest.physicalCounts.get(relation.key)??0)!==1)return "ambiguous_artifact_relation";
  if(!capture.namespaces.has(relation.schema))return "unmatched_capture";
  const name=`${relation.schema}.${relation.identifier}`,matches=capture.byName.get(name)??[];
  if(!matches.length)return "unmatched_capture";
  if(matches.length!==1||capture.qualifiedCounts.get(name)!==1)return "ambiguous_capture";
  const e=matches[0];
  if(e.namespace!==relation.schema||e.shortName!==relation.identifier||!capturedId(e.id)||capture.idCounts.get(e.id)!==1)
    return "ambiguous_capture";
  if(!allowedKinds.has(e.kind))return "unsupported_captured_kind";
  if(expectedKind&&e.kind!==expectedKind)return "capture_kind_mismatch";
  return {entityId:e.id,name:e.name,kind:e.kind as QualityEntityKind};
}
const LIMITATIONS=[
  "Only caller-provided dbt manifest v12 and run-results v6 reported metadata/statuses in the supported subset are interpreted. Same reported invocation is not attested provenance.",
  "Binding is a single declared dependency's exact database/schema/physical name and compatible kind in the selected captured metadata; not proof of the actual executed relation, current database state or quality.",
  "Only pass/fail/warn/error/skipped status labels are counted for uniquely bound data tests. No result for a declared test means not reported, not failed, skipped or executed; counts are not test coverage or a pass-rate estimate.",
  "Multiple/unsupported targets, ambiguous identities, duplicate/contradictory results, non-data-test results and mismatched metadata remain separate; no arbitrary primary target is inferred.",
  "Artifact timestamps and app capture times describe reported chronology, not verified source freshness or current quality. A reported pass does not establish safety or enforcement.",
  "No raw test/resource identifiers, file names, SQL, failures/count calculations, messages, adapter response, timings, credentials, rows, arbitrary configuration or raw artifacts are retained in this summary.",
] as const;

/** Parse the two caller-selected files synchronously after bounded local reads.
 * Every returned label is fixed or taken from a uniquely matched captured
 * entity; arbitrary external ids remain transient map keys only. */
export function analyzeDbtQuality(first:string,second:string,model:QualityModel,scope:QualityScope):QualityReport{
  if(!validScope(scope))return qualityError("scope");
  const capture=captureIndex(model);
  const a=boundedJson(first),b=boundedJson(second);
  const ah=header(a.doc,a.bytes),bh=header(b.doc,b.bytes);
  if(ah.kind===bh.kind)return qualityError("pair");
  const manifestDoc=ah.kind==="manifest"?a.doc:b.doc,manifestHeader=ah.kind==="manifest"?ah:bh;
  const resultsDoc=ah.kind==="results"?a.doc:b.doc,resultsHeader=ah.kind==="results"?ah:bh;
  if(manifestHeader.adapter!=="postgres"||(resultsHeader.adapter!=null&&resultsHeader.adapter!=="postgres"))return qualityError("adapter");
  if(!manifestHeader.invocation||!resultsHeader.invocation)return qualityError("invocation_missing");
  if(manifestHeader.invocation!==resultsHeader.invocation)return qualityError("invocation_mismatch");
  if(manifestHeader.version&&resultsHeader.version&&manifestHeader.version!==resultsHeader.version)return qualityError("dbt_version_mismatch");
  const manifest=manifestIndex(manifestDoc),results=resultIndex(resultsDoc);
  let manifestDataTests=0,manifestTestsWithoutResult=0,matched=0,ignoredNonDataTestEntries=0,unassignedEntries=0;
  const counts=emptyCounts(),reasons=new Map<QualityReason,number>(),entities=new Map<string,QualityEntity>();
  const unassigned=(reason:QualityReason,entries=1)=>{reasons.set(reason,(reasons.get(reason)??0)+entries);unassignedEntries+=entries;};
  for(const [id,node] of manifest.byId){
    if(node.type!=="test")continue;
    manifestDataTests++;
    if(!results.byId.has(id))manifestTestsWithoutResult++;
  }
  for(const [id,statuses] of results.byId){
    if(statuses.length!==1){unassigned(new Set(statuses).size>1?"conflicting_results":"duplicate_result",statuses.length);continue;}
    const node=manifest.byId.get(id);
    if(!node){unassigned("missing_result_node");continue;}
    if(node.type!=="test"){ignoredNonDataTestEntries++;continue;}
    const status=statuses[0];
    if(!statusSet.has(status)){unassigned("unsupported_test_status");continue;}
    const binding=bindTest(node,manifest,capture);
    if(typeof binding==="string"){unassigned(binding);continue;}
    const s=status as QualityStatus;
    let entity=entities.get(binding.entityId);
    if(!entity){entity={...binding,statuses:emptyCounts(),reported:0};entities.set(binding.entityId,entity);}
    entity.statuses[s]++;entity.reported++;counts[s]++;matched++;
  }
  const ordered=[...entities.values()].sort((a,b)=>cmp(a.name,b.name)||cmp(a.entityId,b.entityId));
  const shown=ordered.slice(0,QUALITY_LIMITS.shownEntities);
  const chronology=scope.captureRecordedAt&&resultsHeader.generatedAt
    ?Date.parse(resultsHeader.generatedAt)<Date.parse(scope.captureRecordedAt)?"predates_capture":"does_not_predate_capture":"unknown";
  // Reconstruct exact scope keys, never spread arbitrary caller data.
  const report:QualityReport={
    format:QUALITY_REPORT_FORMAT,evidence:"imported_unverified_reported_status",
    scope:{projectId:scope.projectId,storeId:scope.storeId,scanId:scope.scanId,versionId:scope.versionId,versionOrdinal:scope.versionOrdinal,
      engine:"postgres",terminalStatus:scope.terminalStatus,captureRecordedAt:scope.captureRecordedAt,captureTimeKind:scope.captureTimeKind,
      captureReceiptSha256:scope.captureReceiptSha256},
    artifacts:{manifestVersion:12,runResultsVersion:6,adapter:"postgres",invocation:"same_reported_invocation",
      manifestDbtVersion:manifestHeader.version,runDbtVersion:resultsHeader.version,manifestGeneratedAt:manifestHeader.generatedAt,runGeneratedAt:resultsHeader.generatedAt},
    chronology,summary:{manifestDataTests,manifestTestsWithoutResult,resultEntries:results.total,distinctResultIds:results.byId.size,
      matched,matchedEntities:ordered.length,ignoredNonDataTestEntries,unassignedEntries,omittedEntityGroups:ordered.length-shown.length,statuses:counts},
    reasons:QUALITY_REASONS.filter(r=>reasons.has(r)).map(reason=>({reason,entries:reasons.get(reason)!})),entities:shown,limitations:LIMITATIONS,
  };
  if(utf8Bytes(JSON.stringify(report))+1>QUALITY_LIMITS.reportBytes)return qualityError("report_limit");
  return report;
}

export function serializeQualitySummary(report:QualityReport,scope:QualityScope):string{
  if(!qualityReportMatchesScope(report,scope))return qualityError("scope");
  const text=JSON.stringify(report)+"\n";
  if(utf8Bytes(text)>QUALITY_LIMITS.reportBytes)return qualityError("report_limit");
  return text;
}
