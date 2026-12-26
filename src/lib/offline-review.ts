/** Offline report over two explicitly supplied, strictly validated metadata
 * fixtures. No application IDs, connection context, raw SQL or DB side effects. */
import { analyzeModel } from "./analysis";
import { diffModels, type DiffChange } from "./diff-migrate";
import { projectMigrationImpact, type ImpactGroup, type ReviewSide } from "./migration-impact";
import { SCHEMA_MODEL_VERSION } from "./schema-model";
import {
  cmp, fail, prepareOfflineInput, sameOfflineScope, sha256,
  OFFLINE_INPUT_FORMAT, OFFLINE_INPUT_VERSION, type OfflineEntity,
  type OfflineField, type OfflineIndex, type OfflineConstraint, type PreparedOfflineInput,
} from "./offline-review-input";

export const OFFLINE_REPORT_FORMAT = "db-architect.pg-review";
export const OFFLINE_REPORT_VERSION = 1;
export const OFFLINE_REPORT_MAX_BYTES = 512 * 1024;
export const OFFLINE_POLICIES = ["report-only","require-review"] as const;
export type OfflinePolicy = typeof OFFLINE_POLICIES[number];
export type ReviewRequiredReason = "represented_changes" | "rename_candidates" | "partial_or_unknown_coverage" |
  "excluded_namespaces" | "excluded_references" | "ambiguous_impact" | "bounded_evidence" |
  "unrepresented_input_change";
const MAX_DIFF_ROWS=200,MAX_FINDINGS=80,MAX_DIFF_BYTES=120_000,MAX_FINDINGS_BYTES=48_000;
const size=(x:unknown)=>new TextEncoder().encode(JSON.stringify(x)).byteLength;

type StructuralValue = OfflineField | OfflineIndex | OfflineConstraint | {name:string};
type ChangeEntry = {
  id:string; kind:DiffChange["kind"]; entity:string; destructiveFlag:boolean;
  before:StructuralValue | null; after:StructuralValue | null;
};
/** Never expose diff.detail, riskReason, SQL, or full canonical objects. Read
 * the exact validated structure behind each projected subject instead. */
function lookupSubject(change:DiffChange,entry:OfflineEntity|undefined,side:"from"|"to"):StructuralValue|null{
  const v=change[side];
  if(!entry||!v||typeof v!=="object"||!("name" in v)||typeof v.name!=="string")return null;
  const name=v.name;
  if(change.kind.endsWith("_field"))return entry.fields.find(f=>f.name===name)??null;
  if(change.kind.endsWith("_index"))return entry.indexes.find(i=>i.name===name)??null;
  if(change.kind.endsWith("_constraint"))return entry.constraints.find(c=>c.name===name)??null;
  return null;
}
function changesOf(a:PreparedOfflineInput,b:PreparedOfflineInput,changes:DiffChange[],renames:DiffChange[]){
  const before=new Map(a.input.entities.map(e=>[e.name,e])),after=new Map(b.input.entities.map(e=>[e.name,e]));
  const rows:ChangeEntry[]=[];
  for(const c of [...changes,...renames]){
    const s=before.get(c.entity),t=after.get(c.entity);
    if(!s&&!t)return fail("internal_review_error");
    let from:StructuralValue|null=null,to:StructuralValue|null=null;
    if(c.kind==="rename_candidate"){
      if(typeof c.from!=="string"||typeof c.to!=="string")return fail("internal_review_error");
      // Table and column rename suggestions are unverified candidate labels,
      // never a matched identity. Require exact supplied values on each side.
      if(before.has(c.from)&&after.has(c.to)){
        from={name:c.from};to={name:c.to};
      }else{
        from=s?.fields.find(f=>f.name===c.from)??null;
        to=t?.fields.find(f=>f.name===c.to)??null;
      }
      if(!from||!to)return fail("internal_review_error");
    }else if(c.kind==="drop_entity"){
      if(!s)return fail("internal_review_error");
      from={name:s.name};
    }else if(c.kind==="add_entity"){
      if(!t)return fail("internal_review_error");
      to={name:t.name};
    }else{
      from=lookupSubject(c,s,"from");to=lookupSubject(c,t,"to");
      if((c.kind.startsWith("drop_")&&!from)||(c.kind.startsWith("add_")&&!to)||(c.kind==="alter_field"&&(!from||!to)))return fail("internal_review_error");
      // Exact validated names, columns and typed values only.
    }
    const body={kind:c.kind,entity:c.entity,destructiveFlag:c.destructive===true,before:from,after:to};
    rows.push({id:sha256(body),...body});
  }
  rows.sort((x,y)=>Number(y.destructiveFlag)-Number(x.destructiveFlag)||cmp(x.entity,y.entity)||cmp(x.kind,y.kind)||cmp(x.id,y.id));
  const shown:ChangeEntry[]=[];
  let used=2;
  for(const row of rows){
    const rowBytes=size(row)+1;
    if(shown.length>=MAX_DIFF_ROWS||used+rowBytes>MAX_DIFF_BYTES)break;
    shown.push(row);used+=rowBytes;
  }
  return {added:changes.filter(c=>c.kind.startsWith("add_")).length,removed:changes.filter(c=>c.kind.startsWith("drop_")).length,
    modified:changes.filter(c=>c.kind==="alter_field").length,renameCandidates:renames.length,
    destructiveFlags:changes.filter(c=>c.destructive).length,total:rows.length,omitted:rows.length-shown.length,entries:shown};
}
function findingsOf(input:PreparedOfflineInput){
  // Preserve rule identities and evidence category only. No free-text evidence,
  // recommendation, confidence, or design score is an offline proof.
  const observations=analyzeModel(input.model).findings.map(f=>({
    ruleId:f.ruleId,category:f.category,object:f.object,severity:f.severity,evidenceLevel:f.evidenceLevel,requiresWorkload:f.requiresWorkload,
  }));
  const grouped=new Map<string,{id:string;observation:typeof observations[number];occurrences:number}>();
  for(const item of observations){
    const hash=sha256(item),previous=grouped.get(hash);
    if(previous)previous.occurrences++;
    else grouped.set(hash,{id:hash,observation:item,occurrences:1});
  }
  const order={critical:0,high:1,medium:2,low:3,info:4};
  const ordered=[...grouped.values()].sort((a,b)=>order[a.observation.severity]-order[b.observation.severity]||
    cmp(a.observation.ruleId,b.observation.ruleId)||cmp(a.observation.object,b.observation.object)||cmp(a.id,b.id));
  const entries:typeof ordered=[];
  let used=2;
  for(const row of ordered){
    const rowBytes=size(row)+1;
    if(entries.length>=MAX_FINDINGS||used+rowBytes>MAX_FINDINGS_BYTES)break;
    entries.push(row);used+=rowBytes;
  }
  return {total:observations.length,distinct:ordered.length,omitted:ordered.length-entries.length,entries};
}
const partialSide=(side:ReviewSide)=>side.status==="ready"&&(
  side.projectionLimited||side.directLimited||side.depthLimited||side.nodeLimited);
const ambiguousSide=(side:ReviewSide)=>side.status==="unavailable"?side.reason!=="not_present":side.issueCount>0;
function describe(input:PreparedOfflineInput){
  return {sha256:input.hash,coverage:input.input.scope.coverage,counts:input.stats,
    excludedReferences:input.excludedReferences};
}
function impactSummary(groups:ImpactGroup[]){
  return {
    ambiguous:groups.some(g=>ambiguousSide(g.before)||ambiguousSide(g.after)),
    limited:groups.some(g=>partialSide(g.before)||partialSide(g.after)||
      (g.before.status==="unavailable"&&g.before.reason==="graph_limit")||
      (g.after.status==="unavailable"&&g.after.reason==="graph_limit")),
  };
}

/** Fixed limitations apply even to unchanged complete-subset assertions.
 * Distinguish caller-supplied evidence from live facts, and review policy from
 * an actual safety verdict. */
const limitations=[
  "Same logical store and namespace labels are caller assertions; provenance, database identity and completeness are not verified.",
  "This is a narrow PostgreSQL table/column/plain btree index/named key subset. Defaults, expressions, predicates, views, functions, triggers, privileges, column order and other unsupported metadata are outside this format.",
  "Only supplied structural differences and uncertain rename candidates are shown; no SQL validity, migration execution, deployment, actual cascade, row impact, lineage or performance is proven.",
  "Declared paths are bounded exact fixture relationships only; excluded or unobserved dependencies may exist.",
  "Findings are independent schema observations and heuristics, not proof of production violations or a before/after performance comparison.",
  "The report includes supplied labels and structural metadata; review it for sensitivity before sharing. Hashes identify normalized data, not a signature or assertion of origin.",
] as const;

export function buildOfflineReview(beforeText:string,afterText:string,policy:OfflinePolicy="report-only"){
  if(!OFFLINE_POLICIES.includes(policy))return fail("invalid_arguments");
  const a=prepareOfflineInput(beforeText),b=prepareOfflineInput(afterText);
  if(!sameOfflineScope(a.input.scope,b.input.scope))return fail("scope_mismatch");
  const diff=diffModels(a.model,b.model);
  const changes=changesOf(a,b,diff.changes,diff.renames);
  const impact=projectMigrationImpact(a.model,b.model,diff);
  if(impact.status!=="ready")return fail("internal_review_error");
  const impactStatus=impactSummary(impact.groups);
  // The shared projection's online identity wording refers to captures. This
  // report compares only asserted fixture metadata, so do not call these captures.
  const suppliedImpact={...impact,groups:impact.groups.map(g=>({...g,
    identity:g.identity==="same_captured_name"?"same_supplied_name" as const:g.identity}))};
  const findings={before:findingsOf(a),after:findingsOf(b)};
  const reasons:ReviewRequiredReason[]=[];
  if(diff.changes.length)reasons.push("represented_changes");
  if(diff.renames.length)reasons.push("rename_candidates");
  if(a.input.scope.coverage!=="complete_subset"||b.input.scope.coverage!=="complete_subset")reasons.push("partial_or_unknown_coverage");
  if(a.input.scope.excludedNamespaces.length)reasons.push("excluded_namespaces");
  if(a.excludedReferences||b.excludedReferences)reasons.push("excluded_references");
  if(impactStatus.ambiguous)reasons.push("ambiguous_impact");
  if(changes.omitted||impact.omittedGroups||impact.skippedRows||impactStatus.limited||findings.before.omitted||findings.after.omitted)
    reasons.push("bounded_evidence");
  // A normalized content change without any reported difference never receives
  // an unchanged-content outcome, even if a canonical diff aliases two values.
  if(!changes.total&&sha256(a.input.entities)!==sha256(b.input.entities))reasons.push("unrepresented_input_change");
  const body={
    format:OFFLINE_REPORT_FORMAT,version:OFFLINE_REPORT_VERSION,modelVersion:SCHEMA_MODEL_VERSION,
    inputFormat:OFFLINE_INPUT_FORMAT,inputVersion:OFFLINE_INPUT_VERSION,engine:"postgres" as const,
    evidence:"caller_supplied_unverified_metadata" as const,
    scope:{store:a.input.scope.store,includedNamespaces:a.input.scope.includedNamespaces,excludedNamespaces:a.input.scope.excludedNamespaces},
    before:describe(a),after:describe(b),changes,impact:suppliedImpact,findings,
    policy:{name:policy,outcome:reasons.length?"review_required" as const:"no_review_trigger_detected" as const,
      reasons,exitCode:policy==="require-review"&&reasons.length?2 as const:0 as const},
    limitations,
  };
  const report={...body,sha256:sha256(body)};
  if(size(report)+1>OFFLINE_REPORT_MAX_BYTES)return fail("internal_review_error");
  return report;
}
export type OfflineReviewReport=ReturnType<typeof buildOfflineReview>;
