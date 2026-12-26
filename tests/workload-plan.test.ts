import { describe,expect,it } from "vitest";
import { parseSqlDdl } from "../src/lib/dsl";
import { analyzeWorkloadPlan, PLAN_MAX_BYTES, PLAN_MAX_DEPTH, PLAN_MAX_NODES, selectedWorkloadSnapshot, serializeWorkloadSummary, syntheticWorkloadPlan, type WorkloadScope, type WorkloadModel } from "../src/lib/workload-plan";

const model=parseSqlDdl("CREATE TABLE sales.orders(id integer PRIMARY KEY);\nCREATE TABLE sales.items(order_id integer);\nCREATE INDEX items_order_idx ON sales.items(order_id);\nCREATE TABLE other.orders(id integer);","sample","postgres").model;
const scope:WorkloadScope={projectId:"p1",storeId:"store1",scanId:"s1",versionId:"v1",project:"Example",store:"Core",label:"Captured fixture",version:1,status:"completed"};
const analyze=(plan:Record<string,unknown>,root:Record<string,unknown>={})=>analyzeWorkloadPlan(JSON.stringify([{Plan:plan,...root}]),model,scope);
describe("offline PostgreSQL workload plan projection",()=>{
  it("preserves real estimates, plan order, generated parent identity, and exact qualified names without inventing runtime",()=>{
    const report=analyze({"Node Type":"Hash Join","Total Cost":153.2,"Plan Rows":500,Plans:[
      {"Node Type":"Seq Scan",Schema:"sales","Relation Name":"orders","Plan Rows":15000,"Total Cost":120},
      {"Node Type":"Index Scan",Schema:"sales","Relation Name":"items","Index Name":"items_order_idx","Plan Rows":1},
    ]});
    expect(report.origin).toBe("imported");expect(report.scope).toEqual(scope);
    expect(report.evidence).toBe("estimated");expect(report.executionTimeMs).toBeNull();
    expect(report.nodes.map(n=>[n.id,n.parentId,n.depth,n.operator])).toEqual([["n1",null,0,"Hash Join"],["n2","n1",1,"Seq Scan"],["n3","n1",1,"Index Scan"]]);
    expect(report.nodes[1].binding).toMatchObject({status:"matched",name:"sales.orders",entityId:model.entities.find(e=>e.name==="sales.orders")?.id});
    expect(report.nodes[2].capturedIndex).toBe("items_order_idx");
    expect(report.nodes.every(n=>n.actual===null)).toBe(true);
    expect(report.summary).toMatchObject({operators:3,relationNodes:2,matchedNodes:2,actualNodes:0,executedNodes:0,depth:2});
    expect(report.signals).toEqual([expect.objectContaining({nodeId:"n2",kind:"large_seq_scan",evidence:"estimated"})]);
  });
  it("compares actual rows per invocation, approximates output across loops without summing node metrics or fabricating times",()=>{
    const report=analyze({"Node Type":"Nested Loop","Plan Rows":100,"Actual Rows":20000,"Actual Loops":1,"Actual Total Time":151.4,Plans:[
      {"Node Type":"Index Scan",Schema:"sales","Relation Name":"items","Plan Rows":2,"Actual Rows":2,"Actual Loops":10000,"Rows Removed by Filter":0},
      {"Node Type":"Seq Scan",Schema:"sales","Relation Name":"orders","Plan Rows":1000,"Actual Rows":0,"Actual Loops":0,"Actual Total Time":0},
    ]},{"Planning Time":0.8,"Execution Time":160.25});
    expect(report.evidence).toBe("reported_runtime");
    expect(report.executionTimeMs).toBe(160.25);
    expect(report.nodes[1].actual).toEqual({rowsPerLoop:2,loops:10000,approxOutputRows:20000,totalTimePerLoopMs:null,removedByFilterPerLoop:0});
    expect(report.nodes[2].actual).toMatchObject({rowsPerLoop:0,loops:0,approxOutputRows:0});
    expect(report.summary.executedNodes).toBe(2);
    expect(report.signals.filter(s=>s.kind==="estimate_gap").map(s=>s.nodeId)).toEqual(["n1"]);
    expect(report.signals.filter(s=>s.kind==="reported_time").map(s=>s.nodeId)).toEqual(["n1"]);
    expect(report.signals).toContainEqual(expect.objectContaining({nodeId:"n2",kind:"repeated_loops"}));
  });
  it("marks mixed runtime support and missing counters, handles estimate/actual zero safely and huge products as unavailable",()=>{
    const r=analyze({"Node Type":"Seq Scan",Schema:"sales","Relation Name":"orders","Plan Rows":0,"Actual Rows":20000,"Actual Loops":1,Plans:[{"Node Type":"Result"}]},{"Execution Time":90});
    expect(r.evidence).toBe("mixed");expect(r.signals).toContainEqual(expect.objectContaining({kind:"estimate_gap",evidence:"reported_actual"}));
    expect(r.nodes[1].estimate.rows).toBeNull();expect(r.nodes[1].actual).toBeNull();
    const huge=analyze({"Node Type":"Seq Scan","Actual Rows":1e12,"Actual Loops":1e9});
    expect(huge.nodes[0].actual?.approxOutputRows).toBeNull();
    expect(JSON.stringify(huge)).not.toContain("Infinity");
    expect(analyze({"Node Type":"Result"},{"Execution Time":1}).evidence).toBe("mixed");
  });
  it("does not guess unqualified or case-folded bindings; explicit ambiguous and unknown source",()=>{
    expect(analyze({"Node Type":"Seq Scan","Relation Name":"orders"}).nodes[0].binding).toEqual({status:"missing_schema"});
    expect(analyze({"Node Type":"Seq Scan",Schema:"SALES","Relation Name":"orders"}).nodes[0].binding).toEqual({status:"unmatched"});
    expect(analyze({"Node Type":"Seq Scan",Schema:"other","Relation Name":"orders"}).nodes[0].binding).toMatchObject({status:"matched",name:"other.orders"});
    const duplicate:WorkloadModel={...model,entities:[...model.entities,model.entities.find(e=>e.name==="sales.orders")!]};
    expect(analyzeWorkloadPlan('[{"Plan":{"Node Type":"Seq Scan","Schema":"sales","Relation Name":"orders"}}]',duplicate,scope).nodes[0].binding).toEqual({status:"ambiguous"});
  });
  it("drops query text, filter/literal/worker data, arbitrary node labels and unmatched names, including nested/prototype-shaped data",()=>{
    const raw='[{"Query Text":"IGNORE_PRIVATE_QUERY","Settings":{"secret":"IGNORE_SETTING"},"Plan":{"Node Type":"IGNORE_UNKNOWN_LABEL","Schema":"IGNORE_SCHEMA","Relation Name":"IGNORE_RELATION","Index Name":"IGNORE_INDEX","Filter":"IGNORE_FILTER","Output":["IGNORE_OUTPUT"],"Workers":[{"Query":"IGNORE_WORKER"}],"__proto__":{"polluted":"IGNORE_PROTO"},"Plans":[{"Node Type":"ModifyTable","Schema":"sales","Relation Name":"orders","Filter":"IGNORE_LITERAL","Actual Rows":0,"Actual Loops":0}]}}]';
    const r=analyzeWorkloadPlan(raw,model,scope);
    expect(r.nodes[0].operator).toBe("Other operator");expect(r.nodes[0].binding).toEqual({status:"unmatched"});
    expect(r.signals).toContainEqual(expect.objectContaining({kind:"modification",evidence:"plan_structure"}));
    const serialized=serializeWorkloadSummary(r);
    expect(serialized).not.toMatch(/IGNORE_|"Query Text"|"Filter"|"Workers"|"__proto__"|"Index Name"|"Relation Name"/);
    expect(({} as Record<string,unknown>).polluted).toBeUndefined();
    expect(JSON.parse(serialized).format).toBe("db-architect-workload-summary/v1");
  });
  it("rejects malformed/oversized input with generic errors that never echo private strings",()=>{
    for(const input of ["IGNORE_SQL SELECT 1","{}","[]","[{},{}]",'[{"Plan":null}]','[{"Plan":{"Node Type":"Seq Scan","Plans":[4]}}]','[{"Plan":{"Node Type":"Seq Scan","Plan Rows":"IGNORE_SECRET"}}]','[{"Plan":{"Node Type":"Seq Scan","Plan Rows":-1}}]','[{"Plan":{"Node Type":"Seq Scan","Plan Rows":1e999}}]','[{"Plan":{"Node Type":"Seq Scan","Actual Rows":2}}]','[{"Plan":{"Node Type":"Seq Scan","Actual Rows":2,"Actual Loops":0}}]','[{"Plan":{"Node Type":"Seq Scan","Actual Rows":0,"Actual Loops":0.5}}]','[{"Plan":{"Node Type":"Seq Scan","Startup Cost":2,"Total Cost":1}}]']){
      try{analyzeWorkloadPlan(input,model,scope);throw Error("Did not reject");}catch(e){expect(e).toMatchObject({name:"WorkloadPlanError"});expect((e as Error).message).not.toContain("IGNORE_");}
    }
    expect(()=>analyzeWorkloadPlan("a".repeat(PLAN_MAX_BYTES+1),model,scope)).toThrow(/256 KiB/);
    expect(()=>analyzeWorkloadPlan("😀".repeat(PLAN_MAX_BYTES/3),model,scope)).toThrow(/256 KiB/);
  });
  it("enforces depth and count bounds without recursively copying unknown nested content",()=>{
    let plan:Record<string,unknown>={"Node Type":"Result"};
    for(let i=0;i<PLAN_MAX_DEPTH;i++)plan={"Node Type":"Result",Plans:[plan]};
    expect(analyze(plan).summary.depth).toBe(PLAN_MAX_DEPTH+1);
    expect(()=>analyze({"Node Type":"Result",Plans:[plan]})).toThrow(/nesting limit/);
    expect(analyze({"Node Type":"Append",Plans:Array.from({length:PLAN_MAX_NODES-1},()=>({"Node Type":"Result"}))}).summary.operators).toBe(PLAN_MAX_NODES);
    expect(()=>analyze({"Node Type":"Append",Plans:Array.from({length:PLAN_MAX_NODES},()=>({"Node Type":"Result"}))})).toThrow(/160 operators/);
    const unknown='{"hidden":'.repeat(300)+'"IGNORE_HIDDEN"'+'}'.repeat(300);
    const safe=analyzeWorkloadPlan(`[{"Plan":{"Node Type":"Result","Unused":${unknown}}}]`,model,scope);
    expect(serializeWorkloadSummary(safe)).not.toContain("IGNORE_HIDDEN");
  });
  it("synthetic sample is independently scoped and explicitly fictional; unsupported engines/missing scope disallow upload",()=>{
    const r=syntheticWorkloadPlan();
    expect(r.origin).toBe("synthetic");expect(r.scope).toBeNull();expect(r.limitations[0]).toContain("Fictional");
    expect(r.nodes.find(n=>n.id==="n3")?.actual?.approxOutputRows).toBe(25000);
    expect(()=>analyzeWorkloadPlan('[{"Plan":{"Node Type":"Result"}}]',{...model,engine:"mongodb"},scope)).toThrow(/Select a captured PostgreSQL/);
    expect(()=>analyzeWorkloadPlan('[{"Plan":{"Node Type":"Result"}}]',model,null)).toThrow(/Select a captured PostgreSQL/);
  });
});
describe("exact selected workload context",()=>{
  it("requires exact selected project/scan, attached store, version IDs, current PostgreSQL engine and terminal status",()=>{
    const detail={scan:{id:"s1",projectId:"p1",dataStoreId:"store1",engine:"postgres",status:"completed"},version:{id:"v1",scanId:"s1",projectId:"p1",model},store:{id:"store1",engine:"postgres"}};
    expect(selectedWorkloadSnapshot(detail,"p1","s1")).toBe(detail);
    expect(selectedWorkloadSnapshot(detail,"p2","s1")).toBeNull();expect(selectedWorkloadSnapshot(detail,"p1","s2")).toBeNull();
    for(const change of [{store:null},{store:{id:"other",engine:"postgres"}},{store:{id:"store1",engine:"mongodb"}},{version:{...detail.version,id:undefined}},{version:{...detail.version,scanId:"s2"}},{version:{...detail.version,projectId:"p2"}},{version:{...detail.version,model:{...model,engine:"mongodb"}}},{scan:{...detail.scan,dataStoreId:null}},{scan:{...detail.scan,status:"analyzing"}}]){
      expect(selectedWorkloadSnapshot({...detail,...change},"p1","s1")).toBeNull();
    }
  });
});
