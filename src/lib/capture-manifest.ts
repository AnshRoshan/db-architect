/** Derived from an already authorized, exact persisted capture. Does not
 * inspect a source database or attest origin/completeness. Keep this server
 * module separate from the browser contract. */
import { createHash } from "node:crypto";
import {
  CAPTURE_RECEIPT_FORMAT, CAPTURE_RECEIPT_VERSION, CAPTURE_STRUCTURE_PROFILE,
  PG_DDL_PRODUCER, CAPTURE_RECEIPT_LIMITATIONS, manifestUuid, type CaptureManifest, type CaptureReceipt,
  type CaptureFingerprint, type FingerprintUnavailable, type ManifestUnavailable,
  type ManifestScope, type ReportedNamespaces,
} from "./capture-manifest-contract";
import { SCHEMA_MODEL_VERSION } from "./schema-model";

export const CAPTURE_FINGERPRINT_LIMITS={namespaces:256,entities:1000,fields:20_000,indexes:10_000,
  constraints:10_000,relationships:12_000,perEntityFields:1000,perEntityKeys:1000,
  columnList:128,allColumnLabels:100_000,projectionBytes:2_000_000,receiptBytes:32_000} as const;
const NS_DISPLAY=32;
type Row=Record<string,unknown>;
type CaptureDetail={
  scan:{id:unknown;projectId:unknown;dataStoreId:unknown;engine:unknown;status:unknown;source:unknown;finishedAt?:unknown};
  version:{id:unknown;projectId:unknown;scanId:unknown;engine:unknown;version?:unknown;createdAt?:unknown;model:unknown}|null;
  versionCount:number;
  project:{id:unknown}|null;
  store:{id:unknown;projectId:unknown;engine:unknown}|null;
};
const cmp=(a:string,b:string)=>a<b?-1:a>b?1:0;
const byName=<T extends {name:string}>(a:T,b:T)=>cmp(a.name,b.name);
const encodedSize=(v:unknown)=>Buffer.byteLength(JSON.stringify(v),"utf8");
export const captureManifestHash=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const isRow=(v:unknown):v is Row=>!!v&&typeof v==="object"&&!Array.isArray(v);
const pgName=/^[A-Za-z_][A-Za-z0-9_$]{0,62}$/;
const pgQualified=/^[A-Za-z_][A-Za-z0-9_$]{0,62}\.[A-Za-z_][A-Za-z0-9_$]{0,62}$/;
const stableId=/^[0-9a-f]{16}$/;
const nameOK=(v:unknown):v is string=>typeof v==="string"&&v.length<=63&&v===v.trim()&&pgName.test(v);
const qualifiedOK=(v:unknown):v is string=>typeof v==="string"&&v.length<=127&&v===v.trim()&&pgQualified.test(v);
const entityKinds=new Set(["table","view","materialized_view","foreign_table"]);
const keyKinds=new Set(["primary_key","foreign_key","unique","check","exclusion","not_null"]);
const provenance=new Set(["explicit","inferred_schema","inferred_sample","user_confirmed"]);
const fkActions=new Set(["NO ACTION","RESTRICT","CASCADE","SET NULL","SET DEFAULT"]);
const typePattern=/^(?:[A-Za-z_][A-Za-z0-9_$]{0,62}(?:\.[A-Za-z_][A-Za-z0-9_$]{0,62})?|character varying|double precision|timestamp with time zone|timestamp without time zone|time with time zone|time without time zone)(?:\([0-9]{1,5}(?:, ?[0-9]{1,5})?\))?(?:\[\]){0,4}$/;
class FingerprintError extends Error{
  constructor(readonly reason:FingerprintUnavailable){super(reason);}
}
const refuse=(reason:FingerprintUnavailable):never=>{throw new FingerprintError(reason);};
const unavailableFingerprint=(reason:FingerprintUnavailable):CaptureFingerprint=>({status:"unavailable",profile:CAPTURE_STRUCTURE_PROFILE,reason});
const unavailable=(reason:ManifestUnavailable):CaptureManifest=>({status:"unavailable",reason});
const obj=(v:unknown):Row=>isRow(v)?v:refuse("invalid_structure");
function list(v:unknown,max:number):unknown[]{
  if(!Array.isArray(v))return refuse("invalid_structure");
  if(v.length>max)return refuse("structure_limit");
  return v;
}
function name(v:unknown):string{return nameOK(v)?v:refuse("unsupported_metadata");}
function qualified(v:unknown):string{return qualifiedOK(v)?v:refuse("unsupported_metadata");}
function typedValue(v:unknown,values:Set<string>):string{
  return typeof v==="string"&&values.has(v)?v:refuse("unsupported_metadata");
}
function boolean(v:unknown):boolean{return typeof v==="boolean"?v:refuse("invalid_structure");}
function maybeBoolean(v:unknown):boolean|null{return v==null?null:boolean(v);}
function maybeName(v:unknown):string|null{return v==null?null:name(v);}
function optionalAction(v:unknown):string|null{return v==null?null:typedValue(v,fkActions);}
function fieldType(v:unknown):string{
  // Only simple canonical identifiers and bounded known type spellings.
  // No arbitrary type modifiers, SQL fragments, expressions or comments.
  return typeof v==="string"&&v===v.trim()&&v.length<=160&&typePattern.test(v)?v:refuse("unsupported_metadata");
}
function unique<T>(a:T[]):T[]{return new Set(a).size===a.length?a:refuse("ambiguous_identity");}
function countNotes(v:unknown):number|null{return Array.isArray(v)?v.length:null;}
function namespaceReceipt(v:unknown):ReportedNamespaces{
  if(v===undefined||v===null)return {state:"unknown",count:null,labels:[],notShown:null};
  if(!Array.isArray(v))return {state:"invalid",count:null,labels:[],notShown:null};
  if(v.length>CAPTURE_FINGERPRINT_LIMITS.namespaces)return {state:"limited",count:v.length,labels:[],notShown:v.length};
  if(v.some(n=>!nameOK(n))||new Set(v).size!==v.length)return {state:"invalid",count:null,labels:[],notShown:null};
  const labels=(v as string[]).slice().sort(cmp).slice(0,NS_DISPLAY);
  return {state:v.length>labels.length?"limited":"reported",count:v.length,labels,notShown:v.length-labels.length};
}
function recordedTime(v:unknown):string|null{
  if(v instanceof Date&&Number.isFinite(v.valueOf()))return v.toISOString();
  if(typeof v==="string"&&v.length<=32){
    const date=new Date(v);
    if(Number.isFinite(date.valueOf())&&date.toISOString()===v)return v;
  }
  return null;
}
function captureSource(scanSource:string,model:Row):CaptureReceipt["source"]{
  const metadata=isRow(model.sourceMetadata)?model.sourceMetadata:null;
  if(scanSource==="upload"&&metadata?.source==="sql-ddl:postgres"){
    const p=metadata.captureProducer;
    const producer=isRow(p)&&Object.keys(p).length===2&&p.method===PG_DDL_PRODUCER.method&&p.contractVersion===PG_DDL_PRODUCER.contractVersion
      ?{source:"app_reported" as const,contractVersion:1 as const}:null;
    return {method:"postgres_ddl_subset",producer};
  }
  if(scanSource==="introspection"&&metadata?.source==="introspection:postgres")return {method:"postgres_catalog",producer:null};
  return {method:scanSource==="upload"?"recorded_upload":scanSource==="introspection"?"recorded_introspection":"legacy_unknown",producer:null};
}

/** Only hashes a bounded, reconstructed inventory of structural fields. No
 * raw model JSON, comments, expressions/defaults, predicate/definition, enum
 * values, arbitrary metadata, OIDs, note text, estimates or samples enter it.
 * Names/order are exact; unrepresentable input fails visibly. */
function fingerprint(model:Row):CaptureFingerprint{
  try{
    if(model.schemaModelVersion!==SCHEMA_MODEL_VERSION)return unavailableFingerprint("unrecognized_model_version");
    const lim=CAPTURE_FINGERPRINT_LIMITS;
    const namespaces=unique(list(model.namespaces,lim.namespaces).map(name)).sort(cmp);
    const namespaceSet=new Set(namespaces);
    const ids=new Set<string>();
    const addId=(v:unknown)=>{
      if(typeof v!=="string"||v.length!==16||!stableId.test(v))return refuse("invalid_structure");
      if(ids.has(v))return refuse("ambiguous_identity");
      ids.add(v);
    };
    let fieldCount=0,indexCount=0,constraintCount=0,columnLabels=0,unmappedExpressionIndexes=0;
    const columns=(v:unknown,local?:Set<string>,allowEmpty=false)=>{
      const a=unique(list(v,lim.columnList).map(name));
      columnLabels+=a.length;
      if(columnLabels>lim.allColumnLabels)return refuse("structure_limit");
      if(!allowEmpty&&!a.length)return refuse("invalid_structure");
      if(local&&a.some(n=>!local.has(n)))return refuse("invalid_structure");
      return a;
    };
    const rawEntities=list(model.entities,lim.entities).map(obj);
    const entityFields=new Map<string,Set<string>>();
    const baseEntities=rawEntities.map(e=>{
      const namespace=name(e.namespace),shortName=name(e.shortName),fullName=qualified(e.name);
      if(e.engine!=="postgres"||fullName!==`${namespace}.${shortName}`||!namespaceSet.has(namespace))return refuse("invalid_structure");
      if(entityFields.has(fullName))return refuse("ambiguous_identity");
      addId(e.id);
      const kind=typedValue(e.kind,entityKinds);
      const rawFields=list(e.fields,lim.perEntityFields).map(obj);
      fieldCount+=rawFields.length;
      if(fieldCount>lim.fields)return refuse("structure_limit");
      const fields=rawFields.map(f=>{
        addId(f.id);
        return {name:name(f.name),type:fieldType(f.type),nullable:boolean(f.nullable),
          primaryKey:maybeBoolean(f.isPrimaryKey),unique:maybeBoolean(f.isUnique)};
      }).sort(byName);
      entityFields.set(fullName,new Set(unique(fields.map(f=>f.name))));
      return {raw:e,name:fullName,namespace,kind,fields};
    }).sort(byName);
    const entities=baseEntities.map(e=>{
      const local=entityFields.get(e.name)!;
      const rawIndexes=list(e.raw.indexes,lim.perEntityKeys).map(obj);
      const rawConstraints=list(e.raw.constraints,lim.perEntityKeys).map(obj);
      indexCount+=rawIndexes.length;constraintCount+=rawConstraints.length;
      if(indexCount>lim.indexes||constraintCount>lim.constraints)return refuse("structure_limit");
      const indexes=rawIndexes.map(ix=>{
        addId(ix.id);
        const expression=maybeBoolean(ix.expression);
        // An identified expression index is represented by its safe label and
        // flags, not by any potentially SQL-bearing expression/column text.
        // Even omitted mapping arrays must obey size/shape caps.
        let mapping:{columns:string[];includeColumns:string[]|null}|null=null;
        if(expression===true){
          const omitted=list(ix.columns,lim.columnList);
          const omittedIncludes=ix.includeColumns==null?[]:list(ix.includeColumns,lim.columnList);
          if(!omitted.length||[...omitted,...omittedIncludes].some(v=>typeof v!=="string"))return refuse("invalid_structure");
          columnLabels+=omitted.length+omittedIncludes.length;
          if(columnLabels>lim.allColumnLabels)return refuse("structure_limit");
          unmappedExpressionIndexes++;
        }else{
          mapping={columns:columns(ix.columns,local),includeColumns:ix.includeColumns==null?null:columns(ix.includeColumns,local,true)};
        }
        return {name:name(ix.name),method:maybeName(ix.method),unique:boolean(ix.unique),partial:maybeBoolean(ix.partial),expression,mapping};
      }).sort(byName);
      unique(indexes.map(ix=>ix.name));
      const constraints=rawConstraints.map(k=>{
        addId(k.id);
        const kind=typedValue(k.kind,keyKinds);
        const cols=columns(k.columns,local,kind==="check"||kind==="exclusion");
        let reference:{entity:string;columns:string[];onDelete:string|null;onUpdate:string|null}|null=null;
        if(kind==="foreign_key"){
          const target=qualified(k.referencedEntity),targetFields=entityFields.get(target);
          // Outside/missing target is an explicit evidence boundary, never an
          // exact modeled field mapping in this checksum profile.
          if(!targetFields)return refuse("invalid_structure");
          const targetCols=columns(k.referencedColumns,targetFields);
          if(targetCols.length!==cols.length)return refuse("invalid_structure");
          reference={entity:target,columns:targetCols,onDelete:optionalAction(k.onDelete),onUpdate:optionalAction(k.onUpdate)};
        }
        return {name:name(k.name),kind,columns:cols,reference};
      }).sort(byName);
      unique(constraints.map(k=>k.name));
      return {name:e.name,namespace:e.namespace,kind:e.kind,fields:e.fields,indexes,constraints};
    });
    const rawRelationships=list(model.relationships,lim.relationships).map(obj);
    const relationships=rawRelationships.map(r=>{
      addId(r.id);
      const from=qualified(r.fromEntity),to=qualified(r.toEntity);
      const sourceFields=entityFields.get(from),targetFields=entityFields.get(to);
      if(!sourceFields||!targetFields)return refuse("invalid_structure");
      const fromColumns=columns(r.fromColumns,sourceFields),toColumns=columns(r.toColumns,targetFields);
      if(fromColumns.length!==toColumns.length)return refuse("invalid_structure");
      return {from,fromColumns,to,toColumns,provenance:typedValue(r.provenance,provenance)};
    }).sort((a,b)=>cmp(JSON.stringify(a),JSON.stringify(b)));
    unique(relationships.map(r=>JSON.stringify(r)));
    const projection={profile:CAPTURE_STRUCTURE_PROFILE,engine:"postgres",modelVersion:SCHEMA_MODEL_VERSION,namespaces,entities,relationships};
    if(encodedSize(projection)>lim.projectionBytes)return unavailableFingerprint("structure_limit");
    return {status:"available",profile:CAPTURE_STRUCTURE_PROFILE,sha256:captureManifestHash(projection),
      counts:{entities:entities.length,fields:fieldCount,indexes:indexCount,constraints:constraintCount,relationships:relationships.length},
      unmappedExpressionIndexes};
  }catch(e){return unavailableFingerprint(e instanceof FingerprintError?e.reason:"invalid_structure");}
}

/** The caller must already authorize the request. Recheck exact persisted
 * identity, unique version row and current same-project store attachment before
 * returning any receipt contents. Nothing reads a source or creates records. */
export function deriveCaptureManifest(detail:CaptureDetail|null,projectId:string,requestedScanId:string):CaptureManifest{
  try{
    const project=manifestUuid(projectId),scanId=manifestUuid(requestedScanId);
    if(!detail||!project||!scanId||manifestUuid(detail.project?.id)!==project||
      manifestUuid(detail.scan.id)!==scanId||manifestUuid(detail.scan.projectId)!==project)return unavailable("capture_scope");
    if(detail.scan.status!=="completed"&&detail.scan.status!=="partial")return unavailable("non_terminal");
    if(detail.versionCount!==1||!detail.version)return unavailable("ambiguous_version");
    const version=detail.version,versionId=manifestUuid(version.id);
    if(!versionId||manifestUuid(version.scanId)!==scanId||manifestUuid(version.projectId)!==project)return unavailable("capture_scope");
    if(detail.scan.engine!=="postgres"||version.engine!=="postgres")return unavailable("unsupported_engine");
    if(detail.scan.source==="transform")return unavailable("proposed_design");
    if(detail.scan.source!=="upload"&&detail.scan.source!=="introspection"&&detail.scan.source!=="dsl")return unavailable("unsupported_source");
    let storeId:string|null=null;
    if(detail.scan.dataStoreId===null){
      if(detail.store!==null)return unavailable("capture_scope");
    }else{
      storeId=manifestUuid(detail.scan.dataStoreId);
      if(!storeId||manifestUuid(detail.store?.id)!==storeId||manifestUuid(detail.store?.projectId)!==project||detail.store?.engine!=="postgres")
        return unavailable("capture_scope");
    }
    if(!isRow(version.model)||version.model.engine!=="postgres")return unavailable("capture_scope");
    const model=version.model,metadata=isRow(model.sourceMetadata)?model.sourceMetadata:null,catalog=isRow(model.catalog)?model.catalog:null;
    const represented=namespaceReceipt(model.namespaces);
    let excluded=namespaceReceipt(catalog?.excludedNamespaces);
    // Contradictory modeled/excluded labels cannot both describe this receipt.
    // Check only bounded valid lists; never repair or infer the intended scope.
    if(Array.isArray(model.namespaces)&&model.namespaces.length<=CAPTURE_FINGERPRINT_LIMITS.namespaces&&
      Array.isArray(catalog?.excludedNamespaces)&&catalog.excludedNamespaces.length<=CAPTURE_FINGERPRINT_LIMITS.namespaces&&
      represented.count!==null&&excluded.count!==null&&model.namespaces.some(n=>(catalog.excludedNamespaces as unknown[]).includes(n)))
      excluded={state:"invalid",count:null,labels:[],notShown:null};
    const warningCount=countNotes(model.warnings),limitationCount=countNotes(metadata?.limitations);
    const structure=fingerprint(model);
    const scope:ManifestScope={projectId:project,storeId,scanId,versionId,engine:"postgres",terminalStatus:detail.scan.status,
      versionOrdinal:typeof version.version==="number"&&Number.isSafeInteger(version.version)&&version.version>0?version.version:null,
      scanFinishedAt:recordedTime(detail.scan.finishedAt),versionRecordedAt:recordedTime(version.createdAt)};
    const body:Omit<CaptureReceipt,"sha256">={
      status:"ready",format:CAPTURE_RECEIPT_FORMAT,version:CAPTURE_RECEIPT_VERSION,evidence:"app_reported_unverified_metadata",
      scope,modelVersion:model.schemaModelVersion===SCHEMA_MODEL_VERSION?SCHEMA_MODEL_VERSION:null,
      source:captureSource(detail.scan.source,model),
      coverage:{status:detail.scan.status==="partial"||represented.state==="limited"||represented.state==="invalid"||
          excluded.state==="limited"||excluded.state==="invalid"||(excluded.count??0)>0||(warningCount??0)>0||(limitationCount??0)>0||
          structure.status==="unavailable"||(structure.status==="available"&&structure.unmappedExpressionIndexes>0)?"reported_limits":"unknown",
        representedMeaning:"modeled_namespaces_not_verified_selection",excludedMeaning:"reported_by_adapter_not_verified_complete",
        represented,excluded,warningCount,limitationCount},
      fingerprint:structure,limitations:CAPTURE_RECEIPT_LIMITATIONS,
    };
    const receipt={...body,sha256:captureManifestHash(body)};
    return encodedSize(receipt)<=CAPTURE_FINGERPRINT_LIMITS.receiptBytes?receipt:unavailable("receipt_failed");
  }catch{return unavailable("receipt_failed");}
}
