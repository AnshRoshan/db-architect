import { describe, expect, it } from "vitest";
import { parseSqlDdl } from "../src/lib/dsl";
import { analyzeWorkloadPlan, syntheticWorkloadPlan, type WorkloadScope } from "../src/lib/workload-plan";
import { compareScanPair, compareWorkloadPlans, importedInScope } from "../src/lib/workload-comparison";

const model = parseSqlDdl("CREATE TABLE sales.orders(id integer PRIMARY KEY);\nCREATE TABLE sales.items(order_id integer);\nCREATE INDEX items_order_idx ON sales.items(order_id);\nCREATE TABLE other.orders(id integer);", "fixture", "postgres").model;
const scope: WorkloadScope = { projectId:"p", storeId:"store", scanId:"scan", versionId:"version", project:"Synthetic project", store:"Synthetic store", status:"completed" };
const plan = (root: Record<string,unknown>, top: Record<string,unknown> = {}, selected = scope) => analyzeWorkloadPlan(JSON.stringify([{Plan:root,...top}]),model,selected);
const scan = (name = "orders", operator = "Seq Scan", fields: Record<string,unknown> = {}) => ({"Node Type":operator,Schema:"sales","Relation Name":name,...fields});

describe("offline exact-snapshot plan comparison", () => {
  it("pairs unique captured scans, not tree order or operator label; shows only root estimates and supplied top-level times", () => {
    const a = plan({"Node Type":"Nested Loop","Plan Rows":400,"Total Cost":300,"Actual Total Time":80,"Actual Rows":50,"Actual Loops":1,Plans:[
      scan("orders","Seq Scan",{"Plan Rows":1000,"Actual Rows":20,"Actual Loops":2,"Actual Total Time":40}),
      scan("items","Index Scan",{"Index Name":"items_order_idx","Actual Rows":4,"Actual Loops":50,"Actual Total Time":3}),
    ]},{"Planning Time":2,"Execution Time":90});
    const b = plan({"Node Type":"Hash Join","Plan Rows":300,"Total Cost":170,"Actual Total Time":120,"Actual Rows":100,"Actual Loops":1,Plans:[
      scan("items","Bitmap Heap Scan",{"Actual Rows":5,"Actual Loops":40,"Actual Total Time":2}),
      scan("orders","Index Scan",{"Plan Rows":800,"Actual Rows":80,"Actual Loops":1,"Actual Total Time":20}),
    ]},{"Planning Time":1,"Execution Time":100});
    const result = compareWorkloadPlans(a,b,scope);
    expect(result.pairs.map(p=>[p.entityName,p.a.id,p.a.operator,p.b.id,p.b.operator])).toEqual([
      ["sales.orders","n2","Seq Scan","n3","Index Scan"],
      ["sales.items","n3","Index Scan","n2","Bitmap Heap Scan"],
    ]);
    expect(result.onlyA.map(x=>[x.node.id,x.reason])).toEqual([["n1","not_scan"]]);
    expect(result.onlyB.map(x=>[x.node.id,x.reason])).toEqual([["n1","not_scan"]]);
    expect(result.estimates[0]).toMatchObject({a:400,b:300,delta:-100,unit:"rows"});
    expect(result.estimates[2]).toMatchObject({a:300,b:170,delta:-130,unit:"planner units"});
    expect(result.runtime[0]).toMatchObject({a:2,b:1,delta:-1,unit:"ms"});
    expect(result.runtime[1]).toMatchObject({a:90,b:100,delta:10,unit:"ms"});
    const pair = compareScanPair(result.pairs[0]);
    expect(pair.estimates[0]).toMatchObject({a:1000,b:800,delta:-200});
    expect(pair.runtime[0]).toMatchObject({a:20,b:80,delta:60});
    expect(pair.runtime[1]).toMatchObject({a:2,b:1,delta:-1});
    expect(pair.runtime[2]).toMatchObject({a:40,b:80,delta:40});
    expect(pair.runtime[3]).toMatchObject({a:40,b:20,delta:-20});
  });
  it("never imputes absent metrics, out-of-range approximate output or zero-loop execution; zero measured value is not absent", () => {
    const a=plan(scan("orders","Seq Scan",{"Plan Rows":0,"Actual Rows":0,"Actual Loops":0,"Actual Total Time":0}),{"Planning Time":0});
    const b=plan(scan("orders","Index Scan",{"Plan Rows":10,"Actual Rows":20,"Actual Loops":2}),{"Planning Time":1,"Execution Time":8});
    const c=compareWorkloadPlans(a,b,scope);
    expect(c.estimates[0]).toMatchObject({a:0,b:10,delta:10,unavailable:null});
    expect(c.runtime[0]).toMatchObject({a:0,b:1,delta:1,unavailable:null});
    expect(c.runtime[1]).toMatchObject({a:null,b:8,delta:null,unavailable:"missing"});
    const detail=compareScanPair(c.pairs[0]);
    expect(detail.runtime.every(x=>x.delta===null&&x.unavailable==="not_executed")).toBe(true);
    const estimatesOnly=plan(scan("orders","Seq Scan",{"Plan Rows":10}));
    expect(compareScanPair(compareWorkloadPlans(estimatesOnly,b,scope).pairs[0]).runtime.every(x=>x.delta===null&&x.unavailable==="missing")).toBe(true);
    const unsafe=plan(scan("orders","Index Scan",{"Actual Rows":1e12,"Actual Loops":1e9}));
    expect(compareScanPair(compareWorkloadPlans(unsafe,b,scope).pairs[0]).runtime[2]).toMatchObject({a:null,b:40,delta:null,unavailable:"missing"});
  });
  it("refuses repeated, unqualified, unmatched, unsupported and non-scan correspondence without leaking unmatched input", () => {
    const a=plan({"Node Type":"Nested Loop",Plans:[
      scan("orders"),scan("orders","Index Scan"),scan("items","Custom Scan"),
      scan("PRIVATE_UNKNOWN_RELATION","PRIVATE_OPERATOR",{Schema:"PRIVATE_SCHEMA","Filter":"PRIVATE_LITERAL"}),
      scan("orders","Seq Scan",{Schema:""}),scan("orders","Seq Scan",{Schema:"other"}),
      scan("items","Function Scan"),scan("orders","ModifyTable"),
    ]},{"Query Text":"PRIVATE_QUERY"});
    const b=plan({"Node Type":"Result",Plans:[scan("orders"),scan("items"),scan("orders","Index Scan",{Schema:"other"}),scan("PRIVATE_MISSING")]});
    const c=compareWorkloadPlans(a,b,scope);
    expect(c.pairs.map(p=>p.entityName)).toEqual(["other.orders"]);
    expect(c.onlyA.map(u=>u.reason)).toEqual(["not_scan","repeated_relation","repeated_relation","unsupported_scan","unsupported_operator","missing_schema","unsupported_scan","not_scan"]);
    expect(c.onlyB.map(u=>u.reason)).toEqual(["not_scan","repeated_relation","repeated_relation","unmatched_relation"]);
    expect(c.pairs.length+c.onlyA.length).toBe(a.summary.operators);
    expect(c.pairs.length+c.onlyB.length).toBe(b.summary.operators);
    expect(JSON.stringify(c)).not.toMatch(/PRIVATE_|"Query Text"|"Filter"/);
    const ambiguousModel={...model,entities:[...model.entities,model.entities.find(e=>e.name==="sales.orders")!]};
    const amb=analyzeWorkloadPlan(JSON.stringify([{Plan:scan("orders")}]),ambiguousModel,scope);
    expect(compareWorkloadPlans(amb,plan(scan()),scope).onlyA[0].reason).toBe("ambiguous_relation");
  });
  it("does not pair a fallback non-relation captured entity even if the scan label and ID match",()=>{
    const unsupported={...model,entities:model.entities.map(e=>e.name==="sales.orders"?{...e,kind:"collection"}:e)};
    const a=plan(scan());const b=analyzeWorkloadPlan(JSON.stringify([{Plan:scan()}]),unsupported,scope);
    expect(b.nodes[0].binding).toMatchObject({status:"matched",kind:"entity"});
    for(const [left,right] of [[a,b],[b,a],[b,b]]){
      const c=compareWorkloadPlans(left,right,scope);
      expect(c.pairs).toHaveLength(0);
      expect(c.onlyA[0].reason).toBe("unsupported_relation_kind");
      expect(c.onlyB[0].reason).toBe("unsupported_relation_kind");
    }
  });
  it("rejects changed project/store/scan/version, stale status and fictional samples; allows partial captured metadata", () => {
    const a=plan(scan());
    for(const key of ["projectId","storeId","scanId","versionId"] as const) {
      const changed={...scope,[key]:"changed"};
      expect(importedInScope(a,changed)).toBe(false);
      expect(()=>compareWorkloadPlans(a,plan(scan(),{},changed),scope)).toThrow(/same selected captured/);
      expect(()=>compareWorkloadPlans(a,a,changed)).toThrow(/same selected captured/);
    }
    expect(()=>compareWorkloadPlans(a,syntheticWorkloadPlan(),scope)).toThrow(/same selected captured/);
    expect(importedInScope(a,{...scope,status:"failed"})).toBe(false);
    const partial={...scope,status:"partial"};
    expect(compareWorkloadPlans(plan(scan(),{},partial),plan(scan(),{},partial),partial).pairs).toHaveLength(1);
    expect(importedInScope(null,scope)).toBe(false);
  });
  it("keeps every operator in the bounded reports accounted for without inferring cross-plan identity",()=>{
    const tree={"Node Type":"Append",Plans:Array.from({length:159},()=>scan())};
    const a=plan(tree),b=plan(tree);const c=compareWorkloadPlans(a,b,scope);
    expect(c.pairs).toHaveLength(0);
    expect(c.onlyA).toHaveLength(160);expect(c.onlyB).toHaveLength(160);
  });
});
