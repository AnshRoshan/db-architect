// @vitest-environment node
import {readFileSync} from "node:fs";
import {describe,expect,it} from "vitest";
import {parseSqlDdl} from "@/lib/dsl";
import {FIXTURE_MULTISCHEMA_SQL} from "@/lib/fixtures-polyglot";
import {entityId} from "@/lib/schema-model";
import {
  analyzeDbtQuality,DbtQualityError,qualityReportMatchesScope,serializeQualitySummary,
  QUALITY_MANIFEST_MAX_BYTES,QUALITY_RESULTS_MAX_BYTES,QUALITY_LIMITS,type QualityScope,type QualityModel,type QualityReport,
} from "@/lib/dbt-quality-evidence";

const example=(path:string)=>readFileSync(new URL(`../examples/dbt-quality/${path}`,import.meta.url),"utf8");
const manifestText=example("manifest.json"),resultsText=example("run_results.json");
const manifest=()=>JSON.parse(manifestText),results=()=>JSON.parse(resultsText);
const encode=JSON.stringify;
const model=()=>parseSqlDdl(FIXTURE_MULTISCHEMA_SQL,"commerce_core","postgres").model;
const scope:QualityScope={projectId:"10000000-0000-4000-8000-000000000001",storeId:"20000000-0000-4000-8000-000000000002",
  scanId:"30000000-0000-4000-8000-000000000003",versionId:"40000000-0000-4000-8000-000000000004",versionOrdinal:1,
  engine:"postgres",terminalStatus:"completed",captureRecordedAt:"2026-01-03T00:00:00.000Z",captureTimeKind:"version_recorded",captureReceiptSha256:"a".repeat(64)};
const run=(m=manifestText,r=resultsText,c:QualityModel=model(),s=scope)=>analyzeDbtQuality(m,r,c,s);
const changeManifest=(fn:(m:ReturnType<typeof manifest>)=>void)=>{const m=manifest();fn(m);return encode(m);};
const changeResults=(fn:(r:ReturnType<typeof results>)=>void)=>{const r=results();fn(r);return encode(r);};
const reasons=(r:QualityReport)=>Object.fromEntries(r.reasons.map(x=>[x.reason,x.entries]));
function refused(fn:()=>unknown,code:string){
  try{fn();throw new Error("Expected refusal");}catch(e){expect(e).toBeInstanceOf(DbtQualityError);expect((e as DbtQualityError).code).toBe(code);expect((e as Error).message).not.toMatch(/SECRET_|example\.invalid|compiled_code/);}
}
const orders="model.shop.orders",pass="test.shop.orders_not_null.1",fail="test.shop.orders_unique.2",users="source.shop.auth.users";

describe("paired dbt quality evidence",()=>{
  it("binds actual fictional inputs to exact captured PostgreSQL demo metadata, separates statuses and unreported/non-test/unassigned entries",()=>{
    const report=run();
    expect(report.evidence).toBe("imported_unverified_reported_status");
    expect(report.artifacts).toEqual({manifestVersion:12,runResultsVersion:6,adapter:"postgres",invocation:"same_reported_invocation",
      manifestDbtVersion:"1.11.6",runDbtVersion:"1.11.6",manifestGeneratedAt:"2026-01-02T03:04:05.123Z",runGeneratedAt:"2026-01-02T03:04:05.123Z"});
    expect(report.chronology).toBe("predates_capture");
    expect(report.summary).toEqual({manifestDataTests:8,manifestTestsWithoutResult:1,resultEntries:9,distinctResultIds:9,
      matched:5,matchedEntities:2,ignoredNonDataTestEntries:2,unassignedEntries:2,omittedEntityGroups:0,
      statuses:{pass:1,fail:1,warn:1,error:1,skipped:1}});
    expect(report.entities).toEqual([
      {entityId:entityId("postgres","auth","users"),name:"auth.users",kind:"table",reported:3,statuses:{pass:0,fail:0,warn:1,error:1,skipped:1}},
      {entityId:entityId("postgres","sales","orders"),name:"sales.orders",kind:"table",reported:2,statuses:{pass:1,fail:1,warn:0,error:0,skipped:0}},
    ]);
    expect(reasons(report)).toEqual({multiple_dependencies:1,unmatched_capture:1});
    expect(report.summary.resultEntries).toBe(report.summary.matched+report.summary.ignoredNonDataTestEntries+report.summary.unassignedEntries);
    expect(run(resultsText,manifestText)).toEqual(report);
  });

  it("is deterministic across artifact resource/result order and does not retain raw inputs, ids, failures or arbitrary metadata",()=>{
    const m=manifest(),r=results();
    m.nodes=Object.fromEntries(Object.entries(m.nodes).reverse());r.results.reverse();
    const marker="SECRET_RAW_DBT";
    m.metadata.env={marker};m.metadata.project_name=marker;
    m.macros={macro:{macro_sql:marker}};
    m.nodes[orders].compiled_code=marker;m.nodes[pass].test_metadata={kwargs:{secret:marker}};
    for(const item of r.results){item.message=marker;item.compiled_code=marker;item.adapter_response={rows_affected:900,marker};item.failures=12345;item.relation_name=marker;}
    r.args={profiles_dir:marker};r.metadata.env={marker};
    const result=run(encode(m),encode(r));
    expect(result).toEqual(run());
    const artifact=serializeQualitySummary(result,scope);
    expect(artifact).not.toContain(marker);
    expect(artifact).not.toContain("test.shop");
    expect(artifact).not.toContain("model.shop");
    expect(artifact).not.toContain("60000000-0000-4000-8000-000000000006");
    expect(JSON.parse(artifact)).toEqual(result);
  });

  it("reports age chronology only, not verified freshness or capture origin",()=>{
    expect(run(manifestText,resultsText,model(),{...scope,captureRecordedAt:"2025-01-01T00:00:00.000Z"}).chronology).toBe("does_not_predate_capture");
    expect(run(manifestText,resultsText,model(),{...scope,captureRecordedAt:null,captureTimeKind:null,captureReceiptSha256:null}).chronology).toBe("unknown");
    expect(run(manifestText,changeResults(r=>delete r.metadata.generated_at)).chronology).toBe("unknown");
    expect(run(changeManifest(m=>delete m.metadata.dbt_version)).artifacts.manifestDbtVersion).toBeNull();
  });

  it("fails closed on mismatched invocation, versions/adapter, wrong file pair and missing exact scope",()=>{
    const cases:[()=>unknown,string][]=[
      [()=>run(changeManifest(m=>m.metadata.dbt_schema_version="https://example.invalid/SECRET_"),resultsText),"artifact_version"],
      [()=>run(manifestText,changeResults(r=>r.metadata.dbt_schema_version="https://schemas.getdbt.com/dbt/run-results/v5.json")),"artifact_version"],
      [()=>run(manifestText,manifestText),"pair"],
      [()=>run(changeManifest(m=>m.metadata.adapter_type="mysql")),"adapter"],
      [()=>run(manifestText,changeResults(r=>r.metadata.adapter_type="mysql")),"adapter"],
      [()=>run(changeManifest(m=>m.metadata.invocation_id=null)),"invocation_missing"],
      [()=>run(manifestText,changeResults(r=>r.metadata.invocation_id="SECRET_UNKNOWN")),"invocation_missing"],
      [()=>run(manifestText,changeResults(r=>r.metadata.invocation_id="90000000-0000-4000-8000-000000000009")),"invocation_mismatch"],
      [()=>run(manifestText,changeResults(r=>r.metadata.dbt_version="1.12.0")),"dbt_version_mismatch"],
      [()=>run(changeManifest(m=>m.metadata.dbt_version="SECRET_VERSION")),"metadata"],
      [()=>run(manifestText,changeResults(r=>r.metadata.generated_at="2026-02-30T03:04:05Z")),"metadata"],
      [()=>run(manifestText,resultsText,model(),{...scope,storeId:""}),"scope"],
      [()=>run(manifestText,resultsText,model(),{...scope,captureRecordedAt:null}),"scope"],
      [()=>run(manifestText,resultsText,model(),{...scope,versionOrdinal:0}),"scope"],
      [()=>run(manifestText,resultsText,{...model(),engine:"mysql"}),"scope"],
      [()=>run(manifestText,resultsText,{...model(),database:"SECRET\nDATABASE"}),"scope"],
    ];
    for(const [fn,code] of cases)refused(fn,code);
  });

  it("refuses malformed/duplicate/deep/oversized artifacts and inconsistent manifest identities without raw messages",()=>{
    const cases:[()=>unknown,string][]=[
      [()=>run("{SECRET_INPUT",resultsText),"json"],
      [()=>run("[]",resultsText),"artifact_shape"],
      [()=>run(manifestText.replace('"dbt_version": "1.11.6"','"dbt_version": "1.11.6","dbt_ver\\u0073ion":"SECRET"')),"duplicate_key"],
      [()=>run(changeManifest(m=>{let nested:unknown="SECRET";for(let i=0;i<QUALITY_LIMITS.jsonDepth;i++)nested=[nested];m.extra=nested;})),"json_limit"],
      [()=>run(" ".repeat(QUALITY_MANIFEST_MAX_BYTES+1),resultsText),"size"],
      [()=>run(manifestText,changeResults(r=>r.extra="x".repeat(QUALITY_RESULTS_MAX_BYTES))),"size"],
      [()=>run(changeManifest(m=>m.nodes[orders].unique_id="model.shop.other")),"manifest_identity"],
      [()=>run(changeManifest(m=>m.sources[orders]={...m.nodes[orders],resource_type:"source"})),"manifest_identity"],
      [()=>run(changeManifest(m=>delete m.sources)),"artifact_shape"],
      [()=>run(manifestText,changeResults(r=>r.results[0].status={SECRET:true})),"artifact_shape"],
      [()=>run(manifestText,changeResults(r=>r.results=Array(QUALITY_LIMITS.resultEntries+1).fill(r.results[0]))),"structure_limit"],
      [()=>run(changeManifest(m=>{m.nodes={};for(let i=0;i<=QUALITY_LIMITS.manifestEntries;i++)m.nodes[`model.fixture.${i}`]={unique_id:`model.fixture.${i}`,resource_type:"model"};})),"structure_limit"],
    ];
    for(const [fn,code] of cases)refused(fn,code);
  });
});

describe("conservative quality matching and contradictions",()=>{
  it("never turns duplicate/conflicting results or unsupported statuses into passing tests",()=>{
    const r=run(manifestText,changeResults(x=>{
      x.results.push({unique_id:pass,status:"pass"},{unique_id:fail,status:"pass"},{unique_id:"test.shop.SECRET_MISSING",status:"fail"});
      x.results.find((i:{unique_id:string})=>i.unique_id==="test.shop.users_warn.3").status="success";
    }));
    expect(reasons(r)).toMatchObject({duplicate_result:2,conflicting_results:2,missing_result_node:1,unsupported_test_status:1});
    expect(r.summary.statuses).toEqual({pass:0,fail:0,warn:0,error:1,skipped:1});
    expect(r.summary.resultEntries).toBe(r.summary.matched+r.summary.ignoredNonDataTestEntries+r.summary.unassignedEntries);
    expect(encode(r)).not.toContain("SECRET_MISSING");
  });

  it("does not attribute an attached-node conflict, disabled test, ephemeral/deferred/unknown or multiple target",()=>{
    const conflicting=run(changeManifest(m=>m.nodes[pass].attached_node=users));
    expect(reasons(conflicting).attached_dependency_conflict).toBe(1);
    expect(conflicting.summary.statuses.pass).toBe(0);
    expect(reasons(run(changeManifest(m=>m.nodes[pass].config.enabled=false))).disabled_test).toBe(1);
    expect(reasons(run(changeManifest(m=>m.nodes[pass].config.enabled="false"))).malformed_test_metadata).toBe(1);
    expect(reasons(run(changeManifest(m=>m.nodes[orders].config.enabled="false"))).unsupported_dependency).toBe(2);
    expect(reasons(run(changeManifest(m=>m.nodes[orders].config.materialized="ephemeral"))).unsupported_dependency).toBe(2);
    expect(reasons(run(changeManifest(m=>m.nodes[orders].defer_relation={database:"SECRET"}))).unsupported_dependency).toBe(2);
    expect(reasons(run(changeManifest(m=>m.nodes[pass].depends_on.nodes=[]))).missing_dependency).toBe(1);
    expect(reasons(run(changeManifest(m=>{m.nodes[pass].depends_on.nodes=["model.shop.missing"];m.nodes[pass].attached_node=null;}))).missing_dependency).toBe(1);
    expect(reasons(run(changeManifest(m=>m.nodes[pass].depends_on.nodes=[orders,orders]))).multiple_dependencies).toBe(2);
  });

  it("requires exact physical database/schema/alias/source identifier, unique physical resource and compatible captured relation",()=>{
    const wrongDb=run(changeManifest(m=>m.nodes[orders].database="other_database"));
    expect(reasons(wrongDb).database_mismatch).toBe(2);
    expect(encode(wrongDb)).not.toContain("other_database");
    expect(reasons(run(changeManifest(m=>m.nodes[orders].alias="Orders"))).unmatched_capture).toBe(3);
    expect(reasons(run(changeManifest(m=>m.nodes[orders].alias=null))).missing_physical_identity).toBe(2);
    expect(reasons(run(changeManifest(m=>m.sources[users].identifier="SECRET_INVALID"))).unmatched_capture).toBe(4);
    const duplicate=run(changeManifest(m=>m.nodes["model.shop.alias_collision"]={...m.nodes[orders],unique_id:"model.shop.alias_collision"}));
    expect(reasons(duplicate).ambiguous_artifact_relation).toBe(2);
    const duplicateCapture=model();duplicateCapture.entities.push({...duplicateCapture.entities.find(e=>e.name==="sales.orders")!,id:entityId("postgres","sales","other")});
    expect(reasons(run(manifestText,resultsText,duplicateCapture)).ambiguous_capture).toBe(2);
    const inconsistent=model();inconsistent.entities.push({...inconsistent.entities.find(e=>e.name==="sales.orders")!,id:entityId("postgres","sales","other"),name:"sales.other"});
    expect(reasons(run(manifestText,resultsText,inconsistent)).ambiguous_capture).toBe(2);
    const kindMismatch=model();kindMismatch.entities.find(e=>e.name==="sales.orders")!.kind="view";
    expect(reasons(run(manifestText,resultsText,kindMismatch)).capture_kind_mismatch).toBe(2);
    const kindUnsupported=model();kindUnsupported.entities.find(e=>e.name==="auth.users")!.kind="collection";
    expect(reasons(run(manifestText,resultsText,kindUnsupported)).unsupported_captured_kind).toBe(3);
  });

  it("keeps empty result sets and bounded entity omissions explicit without assigning unreported tests",()=>{
    const zero=run(manifestText,changeResults(r=>r.results=[]));
    expect(zero.summary).toMatchObject({manifestDataTests:8,manifestTestsWithoutResult:8,matched:0,resultEntries:0});
    expect(zero.entities).toEqual([]);
    const m=manifest(),r=results();
    m.nodes={};m.sources={};r.results=[];
    const capture:QualityModel={engine:"postgres",database:"commerce_core",namespaces:["public"],entities:[]};
    for(let i=0;i<QUALITY_LIMITS.shownEntities+5;i++){
      const name=`t_${i}`,id=`model.fixture.${i}`,test=`test.fixture.${i}`;
      m.nodes[id]={unique_id:id,resource_type:"model",database:"commerce_core",schema:"public",alias:name,config:{materialized:"table"}};
      m.nodes[test]={unique_id:test,resource_type:"test",depends_on:{nodes:[id]}};
      r.results.push({unique_id:test,status:"pass"});
      capture.entities.push({id:entityId("postgres","public",name),name:`public.${name}`,namespace:"public",shortName:name,kind:"table"});
    }
    const report=run(encode(m),encode(r),capture);
    expect(report.summary).toMatchObject({matched:205,matchedEntities:205,omittedEntityGroups:5,statuses:{pass:205}});
    expect(report.entities).toHaveLength(200);
    expect(Buffer.byteLength(serializeQualitySummary(report,scope))).toBeLessThanOrEqual(QUALITY_LIMITS.reportBytes);
  });

  it("prevents stale selected-scope exports and reloads from identical receipt identity only",()=>{
    const report=run();
    expect(qualityReportMatchesScope(report,scope)).toBe(true);
    for(const next of [{...scope,storeId:"90000000-0000-4000-8000-000000000009"},{...scope,versionOrdinal:2},
      {...scope,terminalStatus:"partial" as const},{...scope,captureReceiptSha256:"b".repeat(64)}]){
      expect(qualityReportMatchesScope(report,next)).toBe(false);
      refused(()=>serializeQualitySummary(report,next),"scope");
    }
  });
});
