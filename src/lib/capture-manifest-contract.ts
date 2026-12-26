/** Portable, derived capture receipt contract. No server imports here so the
 * selected Explorer view can validate receipt identity without extra requests. */
export const CAPTURE_RECEIPT_FORMAT = "db-architect.capture-receipt";
export const CAPTURE_RECEIPT_VERSION = 1;
export const CAPTURE_STRUCTURE_PROFILE = "postgres-structure-subset/1";
export const PG_DDL_PRODUCER = { method:"postgres_ddl_subset", contractVersion:1 } as const;
export const CAPTURE_RECEIPT_LIMITATIONS=[
  "app_reported_not_attested",
  "processing_status_not_completeness",
  "modeled_namespaces_not_verified_selection",
  "adapter_exclusions_may_be_incomplete",
  "structure_fingerprint_covers_subset_only",
  "no_raw_definitions_defaults_comments_enum_values_or_samples",
  "no_actual_lineage_or_database_state_proof",
  "checksum_not_signature",
] as const;

export type ManifestScope = {
  projectId:string; storeId:string|null; scanId:string; versionId:string;
  engine:"postgres"; terminalStatus:"completed"|"partial";
  versionOrdinal:number|null; scanFinishedAt:string|null; versionRecordedAt:string|null;
};
export type CaptureSelection = Pick<ManifestScope,"projectId"|"storeId"|"scanId"|"versionId"|"engine"|"terminalStatus">;
export type ReportedNamespaces =
  | { state:"unknown"|"invalid"; count:null; labels:[]; notShown:null }
  | { state:"reported"|"limited"; count:number; labels:string[]; notShown:number };
export type FingerprintUnavailable = "unrecognized_model_version"|"invalid_structure"|"ambiguous_identity"|"unsupported_metadata"|"structure_limit";
export type CaptureFingerprint =
  | { status:"available"; profile:typeof CAPTURE_STRUCTURE_PROFILE; sha256:string;
      counts:{entities:number;fields:number;indexes:number;constraints:number;relationships:number};
      unmappedExpressionIndexes:number }
  | { status:"unavailable"; profile:typeof CAPTURE_STRUCTURE_PROFILE; reason:FingerprintUnavailable };
export type ManifestUnavailable = "capture_scope"|"non_terminal"|"ambiguous_version"|"unsupported_engine"|"unsupported_source"|"proposed_design"|"receipt_failed";
export type CaptureReceipt = {
  status:"ready"; format:typeof CAPTURE_RECEIPT_FORMAT; version:typeof CAPTURE_RECEIPT_VERSION;
  evidence:"app_reported_unverified_metadata"; scope:ManifestScope;
  modelVersion:"1.0.0"|null;
  source:{ method:"postgres_ddl_subset"|"postgres_catalog"|"recorded_upload"|"recorded_introspection"|"legacy_unknown";
    producer:{source:"app_reported";contractVersion:1}|null };
  coverage:{ status:"reported_limits"|"unknown"; representedMeaning:"modeled_namespaces_not_verified_selection";
    excludedMeaning:"reported_by_adapter_not_verified_complete";
    represented:ReportedNamespaces; excluded:ReportedNamespaces; warningCount:number|null; limitationCount:number|null };
  fingerprint:CaptureFingerprint;
  limitations:readonly string[];
  sha256:string;
};
export type CaptureManifest = CaptureReceipt | { status:"unavailable"; reason:ManifestUnavailable };
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function manifestUuid(v:unknown):string|null {
  return typeof v==="string"&&v.length===36&&uuid.test(v)?v.toLowerCase():null;
}

const obj=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
const exact=(v:unknown,keys:string[]):v is Record<string,unknown>=>obj(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const number=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;
const maybeNumber=(v:unknown)=>v===null||number(v);
const hash=(v:unknown)=>typeof v==="string"&&v.length===64&&/^[0-9a-f]{64}$/.test(v);
const utcTime=(v:unknown)=>v===null||typeof v==="string"&&v.length===24&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
function namespaceShape(v:unknown):boolean{
  if(!exact(v,["state","count","labels","notShown"])||!Array.isArray(v.labels)||v.labels.length>32||
    v.labels.some(n=>typeof n!=="string"||n.length>63||n!==n.trim()||!/^[A-Za-z_][A-Za-z0-9_$]{0,62}$/.test(n))||
    new Set(v.labels).size!==v.labels.length)return false;
  if(v.state==="unknown"||v.state==="invalid")return v.count===null&&v.notShown===null&&v.labels.length===0;
  return (v.state==="reported"||v.state==="limited")&&number(v.count)&&number(v.notShown)&&v.notShown+v.labels.length===v.count&&
    (v.state==="limited"?v.notShown>0:v.notShown===0);
}
function fingerprintShape(v:unknown):boolean{
  if(!obj(v)||v.profile!==CAPTURE_STRUCTURE_PROFILE)return false;
  if(v.status==="unavailable")return exact(v,["status","profile","reason"])&&
    typeof v.reason==="string"&&["unrecognized_model_version","invalid_structure","ambiguous_identity","unsupported_metadata","structure_limit"].includes(v.reason);
  return v.status==="available"&&exact(v,["status","profile","sha256","counts","unmappedExpressionIndexes"])&&hash(v.sha256)&&
    exact(v.counts,["entities","fields","indexes","constraints","relationships"])&&Object.values(v.counts).every(number)&&
    number(v.unmappedExpressionIndexes)&&number(v.counts.indexes)&&v.unmappedExpressionIndexes<=v.counts.indexes;
}
/** Validate the additive response before rendering or downloading. In
 * particular do not serialize an unknown extra field from a malformed or
 * incompatible response. This is shape validation, not source attestation. */
function receiptShape(v:unknown):v is CaptureReceipt{
  if(!exact(v,["status","format","version","evidence","scope","modelVersion","source","coverage","fingerprint","limitations","sha256"])||
    v.status!=="ready"||v.format!==CAPTURE_RECEIPT_FORMAT||v.version!==CAPTURE_RECEIPT_VERSION||
    v.evidence!=="app_reported_unverified_metadata"||!(v.modelVersion===null||v.modelVersion==="1.0.0")||!hash(v.sha256)||
    !Array.isArray(v.limitations)||v.limitations.length!==CAPTURE_RECEIPT_LIMITATIONS.length||v.limitations.some((item,i)=>item!==CAPTURE_RECEIPT_LIMITATIONS[i]))return false;
  const s=v.scope,p=v.source,c=v.coverage;
  if(!exact(s,["projectId","storeId","scanId","versionId","engine","terminalStatus","versionOrdinal","scanFinishedAt","versionRecordedAt"])||
    !manifestUuid(s.projectId)||!manifestUuid(s.scanId)||!manifestUuid(s.versionId)||!(s.storeId===null||!!manifestUuid(s.storeId))||
    s.engine!=="postgres"||!(s.terminalStatus==="completed"||s.terminalStatus==="partial")||
    !(s.versionOrdinal===null||number(s.versionOrdinal)&&s.versionOrdinal>0)||!utcTime(s.scanFinishedAt)||!utcTime(s.versionRecordedAt))return false;
  if(!exact(p,["method","producer"])||typeof p.method!=="string"||!["postgres_ddl_subset","postgres_catalog","recorded_upload","recorded_introspection","legacy_unknown"].includes(p.method)||
    !(p.producer===null||p.method==="postgres_ddl_subset"&&exact(p.producer,["source","contractVersion"])&&p.producer.source==="app_reported"&&p.producer.contractVersion===1))return false;
  return exact(c,["status","representedMeaning","excludedMeaning","represented","excluded","warningCount","limitationCount"])&&
    (c.status==="reported_limits"||c.status==="unknown")&&c.representedMeaning==="modeled_namespaces_not_verified_selection"&&
    c.excludedMeaning==="reported_by_adapter_not_verified_complete"&&namespaceShape(c.represented)&&namespaceShape(c.excluded)&&
    maybeNumber(c.warningCount)&&maybeNumber(c.limitationCount)&&fingerprintShape(v.fingerprint);
}

/** Called with the already scope-checked selected detail. A receipt from an
 * earlier async selection/store attachment cannot be rendered or downloaded. */
export function manifestMatchesSelection(manifest:CaptureManifest|null|undefined, selection:CaptureSelection|null):manifest is CaptureReceipt {
  if(!selection||!receiptShape(manifest))return false;
  const s=manifest.scope;
  return !!s&&selection.engine==="postgres"&&["completed","partial"].includes(selection.terminalStatus)&&
    !!manifestUuid(selection.projectId)&&!!manifestUuid(selection.scanId)&&!!manifestUuid(selection.versionId)&&
    (selection.storeId===null||!!manifestUuid(selection.storeId))&&
    s.projectId===selection.projectId&&s.storeId===selection.storeId&&s.scanId===selection.scanId&&s.versionId===selection.versionId&&
    s.engine===selection.engine&&s.terminalStatus===selection.terminalStatus;
}
