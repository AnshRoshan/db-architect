import { describe,expect,it } from "vitest";
import { parseSqlDdl } from "../src/lib/dsl";
import {
  analyzeDependencyImpact, impactScopeKey, selectedImpactSnapshot, IMPACT_MAX_DEPTH, IMPACT_MAX_ENTITIES,
  IMPACT_MAX_FIELDS, IMPACT_MAX_REACHED, IMPACT_MAX_RELATIONSHIPS,
  type ImpactModel, type ImpactResult, type ImpactScope,
} from "../src/lib/dependency-impact";

const entity=(name:string,fields=["id","tenant","ref","tenant_ref"],id=name)=>({id,name,fields:fields.map(name=>({name}))});
const rel=(id:string,from:string,to:string,fromColumns=["ref"],toColumns=["id"],provenance="explicit")=>({id,fromEntity:from,toEntity:to,fromColumns,toColumns,provenance});
const ready=(result:ImpactResult)=>{
  expect(result.status).toBe("ready");
  if(result.status!=="ready")throw Error("Expected ready graph");
  return result;
};
const selected=(name:string)=>({id:name,name});
describe("captured dependency graph",()=>{
  it("uses directed shortest paths, exact composite mappings and no false diamond cycles",()=>{
    const model:ImpactModel={entities:["s.a","s.b","s.c","s.d"].map(n=>entity(n)),relationships:[
      rel("ac","s.a","s.c"),rel("cd","s.c","s.d"),
      rel("ab","s.a","s.b",["tenant_ref","ref"],["tenant","id"]),rel("bd","s.b","s.d"),
    ]};
    const outgoing=ready(analyzeDependencyImpact(model,selected("s.a")));
    expect(outgoing.dependencies.directTotal).toBe(2);
    expect(outgoing.dependencies.paths.map(p=>[p.entity.name,p.hops])).toEqual([["s.b",1],["s.c",1],["s.d",2]]);
    expect(outgoing.dependencies.paths[2].steps.map(e=>[e.from.name,e.to.name])).toEqual([["s.a","s.b"],["s.b","s.d"]]);
    expect(outgoing.dependencies.direct[0].columns).toEqual([{from:"tenant_ref",to:"tenant"},{from:"ref",to:"id"}]);
    expect(outgoing.dependents.paths).toHaveLength(0);expect(outgoing.cycleCount).toBe(0);
    const incoming=ready(analyzeDependencyImpact({...model,relationships:[...model.relationships].reverse()},selected("s.d")));
    expect(incoming.dependents.paths.map(p=>[p.entity.name,p.hops])).toEqual([["s.b",1],["s.c",1],["s.a",2]]);
    expect(incoming.dependents.paths[2].steps.map(e=>[e.from.name,e.to.name])).toEqual([["s.b","s.d"],["s.a","s.b"]]);
    expect(incoming.dependencies.paths).toHaveLength(0);expect(incoming.cycleCount).toBe(0);
  });
  it("detects real length-three cycles and self-loops, excludes root from reach and never traverses an inferred cycle",()=>{
    const model:ImpactModel={entities:["a","b","c","d","e","f"].map(n=>entity(n)),relationships:[
      rel("ab","a","b"),rel("bc","b","c"),rel("ca","c","a"),rel("cd","c","d"),rel("dd","d","d"),
      rel("ef","e","f"),rel("fe","f","e",["ref"],["id"],"inferred_schema"),
    ]};
    const result=ready(analyzeDependencyImpact(model,selected("a")));
    expect(result.dependencies.paths.map(p=>[p.entity.name,p.hops])).toEqual([["b",1],["c",2],["d",3]]);
    expect(result.dependents.paths.map(p=>[p.entity.name,p.hops])).toEqual([["c",1],["b",2]]);
    expect(result.cycleCount).toBe(2);
    const groups=result.cycles.map(c=>[c.members.map(m=>m.name).join(","),c.selfLoop]).sort();
    expect(groups).toEqual([["a,b,c",false],["d",true]]);
    const self=ready(analyzeDependencyImpact(model,selected("d")));
    expect(self.dependencies.directTotal).toBe(1);
    expect(self.dependencies.paths).toHaveLength(0);
    const inferredCycle=ready(analyzeDependencyImpact(model,selected("e")));
    expect(inferredCycle.cycleCount).toBe(0);
  });
  it("shows only direct non-authoritative inferred and user-confirmed links, not tainted transitive paths",()=>{
    const model:ImpactModel={entities:["a","b","c","d","e"].map(n=>entity(n)),relationships:[
      rel("ab","a","b"),rel("bc","b","c",["ref"],["id"],"inferred_schema"),
      rel("ad","a","d",["ref"],["id"],"inferred_sample"),rel("ea","e","a",["ref"],["id"],"user_confirmed"),
      rel("da","d","a",["ref"],["id"],"inferred_sample"),
    ]};
    const result=ready(analyzeDependencyImpact(model,selected("a")));
    expect(result.dependencies.paths.map(p=>p.entity.name)).toEqual(["b"]);
    expect(result.dependents.paths).toHaveLength(0);expect(result.cycleCount).toBe(0);
    expect(result.inferredTotal).toBe(3);
    expect(result.inferred.map(e=>[e.from.name,e.to.name,e.provenance])).toEqual([
      ["a","d","inferred_sample"],["d","a","inferred_sample"],["e","a","user_confirmed"],
    ]);
  });
  it("refuses duplicate identities and relationship IDs, unresolved endpoints, malformed/ambiguous fields, unknown provenance, and duplicate mappings",()=>{
    const model:ImpactModel={entities:[entity("a"),entity("b"),entity("dup"),entity("dup",["id"],"dup2"),entity("other",["id"],"shared"),entity("another",["id"],"shared"),entity("fields",["id","id"])],relationships:[
      rel("okay","a","b"),rel("same-structure","a","b"),
      rel("collide","a","b",["tenant_ref"],["tenant"]),rel("collide","b","a"),
      rel("amb","a","dup"),rel("amb2","a","other"),
      rel("missing","a","PRIVATE_MISSING_ENDPOINT"),
      rel("mismatch","a","b",["ref","tenant_ref"],["id"]),
      rel("field","a","b",["PRIVATE_UNKNOWN_COLUMN"],["id"]),
      rel("ambfield","a","fields",["ref"],["id"]),
      rel("unknown","a","b",["ref"],["id"],"PRIVATE_PROVENANCE"),
      rel("invalid","","b"),
    ]};
    const result=ready(analyzeDependencyImpact(model,selected("a")));
    expect(result.dependencies.paths.map(p=>p.entity.name)).toEqual(["b"]);
    expect(result.dependencies.directTotal).toBe(1);
    expect(result.issues).toMatchObject({ambiguous_entity:4,duplicate_relationship:1,ambiguous_relationship:2,ambiguous_endpoint:2,missing_endpoint:1,invalid_mapping:3,unknown_provenance:1,invalid_relationship:1});
    expect(result.boundaries.some(b=>b.code==="missing_endpoint"&&b.from?.name==="a"&&b.to===null)).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE_/);
    expect(analyzeDependencyImpact(model,selected("dup"))).toEqual({status:"unavailable",reason:"ambiguous_selection"});
    expect(analyzeDependencyImpact(model,{id:"shared",name:"other"})).toEqual({status:"unavailable",reason:"ambiguous_selection"});
    expect(analyzeDependencyImpact(model,{id:"wrong",name:"a"})).toEqual({status:"unavailable",reason:"missing_selection"});
  });
  it("does not case-fold endpoints or use unqualified names, and never projects raw fields or metadata",()=>{
    const m={entities:[{...entity("sales.orders"),metadata:{sampleValues:["PRIVATE_ROW"]}},entity("other.orders")],relationships:[
      {...rel("a","sales.orders","orders"),name:"PRIVATE_RAW_LABEL"},
      rel("b","sales.orders","SALES.ORDERS"),rel("c","sales.orders","other.orders"),
    ],catalog:{excludedNamespaces:["PRIVATE_OUTSIDE_NAMESPACE"]},warnings:["PRIVATE_WARNING"]};
    const r=ready(analyzeDependencyImpact(m,selected("sales.orders")));
    expect(r.dependencies.paths.map(p=>p.entity.name)).toEqual(["other.orders"]);
    expect(r.issues.missing_endpoint).toBe(2);expect(r.excludedNamespaces).toBe(1);expect(r.captureWarnings).toBe(1);
    expect(JSON.stringify(r)).not.toMatch(/PRIVATE_/);
  });
  it("caps path depth, distinct reach, and direct edges with explicit limit flags",()=>{
    const chain:ImpactModel={entities:Array.from({length:11},(_,i)=>entity(`e${i}`)),relationships:Array.from({length:10},(_,i)=>rel(`r${i}`,`e${i}`,`e${i+1}`))};
    const c=ready(analyzeDependencyImpact(chain,selected("e0")));
    expect(c.dependencies.paths).toHaveLength(IMPACT_MAX_DEPTH);expect(c.dependencies.depthLimited).toBe(true);
    expect(c.dependencies.nodeLimited).toBe(false);expect(c.cycleCount).toBe(0);
    const names=Array.from({length:260},(_,i)=>`n${String(i).padStart(3,"0")}`);
    const fan:ImpactModel={entities:[entity("root"),...names.map(n=>entity(n))],relationships:names.map(n=>rel(n,"root",n))};
    const f=ready(analyzeDependencyImpact(fan,selected("root")));
    expect(f.dependencies.directTotal).toBe(260);expect(f.dependencies.direct).toHaveLength(80);expect(f.dependencies.directLimited).toBe(true);
    expect(f.dependencies.paths).toHaveLength(IMPACT_MAX_REACHED);expect(f.dependencies.nodeLimited).toBe(true);
    expect(f.dependencies.paths[0].entity.name).toBe("n000");expect(f.dependencies.paths.at(-1)?.entity.name).toBe("n239");
  });
  it("preserves distinct same-endpoint declarations without implying complete capture coverage",()=>{
    const m=parseSqlDdl("CREATE TABLE s.parent(id integer PRIMARY KEY);\nCREATE TABLE s.child(id integer PRIMARY KEY, first_id integer REFERENCES s.parent(id), second_id integer REFERENCES s.parent(id));","fixture","postgres").model;
    const child=m.entities.find(e=>e.name==="s.child")!;
    expect(child.constraints.filter(c=>c.kind==="foreign_key")).toHaveLength(2);
    const captured=m.relationships.filter(r=>r.fromEntity==="s.child"&&r.toEntity==="s.parent");
    expect(captured).toHaveLength(2);
    expect(new Set(captured.map(r=>r.id)).size).toBe(2);
    const r=ready(analyzeDependencyImpact(m,{id:child.id,name:child.name}));
    expect(r.dependencies.directTotal).toBe(captured.length);
    expect(r.dependencies.direct.map(e=>e.columns)).toEqual(expect.arrayContaining([
      [{from:"first_id",to:"id"}],[{from:"second_id",to:"id"}],
    ]));
    expect(r.dependencies.paths.map(p=>p.entity.name)).toEqual(["s.parent"]);
  });
  it("fails closed at input, field and normalized mapping budgets rather than sampling a graph",()=>{
    const a=entity("a"),b=entity("b");
    expect(analyzeDependencyImpact({entities:Array(IMPACT_MAX_ENTITIES+1).fill(a),relationships:[]},selected("a"))).toMatchObject({status:"unavailable",reason:"capture_limit"});
    expect(analyzeDependencyImpact({entities:[a,b],relationships:Array(IMPACT_MAX_RELATIONSHIPS+1).fill(rel("x","a","b"))},selected("a"))).toMatchObject({status:"unavailable",reason:"capture_limit"});
    expect(analyzeDependencyImpact({entities:[{...a,fields:Array(IMPACT_MAX_FIELDS+1).fill({name:"id"})}],relationships:[]},selected("a"))).toMatchObject({status:"unavailable",reason:"capture_limit"});
    const fields=Array.from({length:64},(_,i)=>`f${i}_${"x".repeat(490)}`);
    const many={entities:[entity("a",fields),entity("b",fields)],relationships:Array.from({length:40},(_,i)=>rel(String(i),"a","b",fields,fields))};
    expect(analyzeDependencyImpact(many,selected("a"))).toMatchObject({status:"unavailable",reason:"capture_limit"});
  });
});
describe("exact selected captured scope",()=>{
  const detail={scan:{id:"s",projectId:"p",engine:"postgres",status:"completed",dataStoreId:"store"},version:{id:"v",scanId:"s",projectId:"p",model:{engine:"postgres"}},store:{id:"store",engine:"postgres"}};
  const scope:ImpactScope={projectId:"p",storeId:"store",scanId:"s",versionId:"v",project:"Fixture project",store:"Fixture store",status:"completed"};
  it("requires current project, scan, linked captured version, terminal status, matching store and engine",()=>{
    expect(selectedImpactSnapshot(detail,"p","s")).toBe(detail);
    expect(selectedImpactSnapshot(detail,"other","s")).toBeNull();
    expect(selectedImpactSnapshot(detail,"p","other")).toBeNull();
    for(const change of [{scan:{...detail.scan,status:"analyzing"}},{scan:{...detail.scan,dataStoreId:undefined}},{version:{...detail.version,id:undefined}},{version:{...detail.version,scanId:"other"}},{version:{...detail.version,projectId:"other"}},{version:{...detail.version,model:{engine:"mysql"}}},{store:{...detail.store,id:"other"}},{store:{...detail.store,engine:"mysql"}},{store:null}]){
      expect(selectedImpactSnapshot({...detail,...change},"p","s")).toBeNull();
    }
    expect(selectedImpactSnapshot({...detail,scan:{...detail.scan,dataStoreId:null},store:null},"p","s")).not.toBeNull();
    expect(selectedImpactSnapshot({...detail,scan:{...detail.scan,dataStoreId:null}},"p","s")).toBeNull();
    expect(selectedImpactSnapshot({...detail,scan:{...detail.scan,status:"partial"}},"p","s")).not.toBeNull();
    for(const key of ["projectId","storeId","scanId","versionId"] as const) expect(impactScopeKey({...scope,[key]:"changed"})).not.toBe(impactScopeKey(scope));
  });
});
