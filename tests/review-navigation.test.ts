import { describe, expect, it } from "vitest";
import { acknowledgeReview, chooseReviewTarget, findingEntityLinks, reviewProgress, reviewTarget, uniqueEntityByName, uniqueFinding, type GuidedReview } from "../src/lib/review-navigation";
import { parseSqlDdl } from "../src/lib/dsl";
import { analyzeModel } from "../src/lib/analysis";
import { analyzeDependencyImpact } from "../src/lib/dependency-impact";
import { FIXTURE_MULTISCHEMA_SQL } from "../src/lib/fixtures-polyglot";
import type { EntityT, Finding, ModelT } from "../src/components/views/types";

const entity=(id:string,name:string,fields=["id"]):EntityT=>({id,name,shortName:name.split(".").at(-1)!,namespace:name.split(".")[0],kind:"table",fields:fields.map(name=>({name,type:"integer",nullable:false})),indexes:[{name:"ix",columns:["id"],unique:false}],constraints:[{name:"fk",kind:"foreign_key",columns:["id"],referencedEntity:"auth.users"}]});
const a=entity("a","auth.users"), b=entity("b","audit.users"), c=entity("c","audit.users.id",["nested"]);
const model=(entities=[a,b,c]):ModelT=>({database:"fixture",engine:"postgres",namespaces:["auth","audit"],entities,relationships:[],warnings:[],sourceMetadata:{limitations:[]}});
const finding=(id:string,ruleId:string,object:string):Finding=>({id,ruleId,object,title:"Fixture finding",category:"index",severity:"high",evidence:{},explanation:"Fixture",recommendation:"Review",confidence:80,requiresWorkload:false,limitations:[],evidenceLevel:"schema",status:"open"});

describe("exact finding to entity navigation",()=>{
  it("binds documented entity, field, index and FK-column rule shapes exactly, not by a split or prefix",()=>{
    const rows=[finding("1","PG-CONST-001","audit.users"),finding("2","PG-TYPE-004","audit.users.id"),finding("3","PG-INDEX-004","auth.users.ix"),finding("4","PG-INDEX-003","audit.users.id"),finding("5","PG-CONST-001","audit.users.id"),finding("6","MY-INDEX-001","auth.users")];
    const links=findingEntityLinks(model(),rows);
    expect([...links.values()].map(l=>l.status==="exact"?l.entityId:null)).toEqual(["b","b","a","b","c","a"]);
    expect(reviewTarget(rows,links,"2")?.entityId).toBe("b");
  });
  it.each([
    ["PG-CONST-001","users","missing"], ["PG-CONST-001","AUTH.users","missing"], ["PG-CONST-001","auth.users.extra","missing"],
    ["PG-CONST-002","auth.users.missing","missing"], ["PG-INDEX-006","auth.users.no_index","missing"],
    ["PG-SCHEMA-002","users","unsupported"], ["PG-SCHEMA-003","auth.users","unsupported"],
    ["MG-PERF-002","auth.users → audit.users","unsupported"], ["PG-REL-003","auth.users","unsupported"],
    ["FUTURE-RULE","auth.users","unsupported"], ["RD-EVICT-001","auth.users","unsupported"],
  ])("does not guess %s %s",(ruleId,object,reason)=>{
    expect(findingEntityLinks(model(),[finding("f",ruleId,object)]).get("f")).toEqual({status:"unavailable",reason});
  });
  it("rejects duplicate entity IDs, duplicate canonical names, field shape collisions and duplicate finding IDs",()=>{
    const f=finding("f","PG-CONST-001","auth.users");
    expect(findingEntityLinks(model([a,{...b,id:a.id}]),[f]).get("f")).toEqual({status:"unavailable",reason:"ambiguous"});
    expect(findingEntityLinks(model([a,{...c,name:a.name}]),[f]).get("f")).toEqual({status:"unavailable",reason:"ambiguous"});
    const clash=model([entity("x","a.b",["c.d"]),entity("y","a.b.c",["d"])]);
    expect(findingEntityLinks(clash,[finding("f","PG-CONST-002","a.b.c.d")]).get("f")).toEqual({status:"unavailable",reason:"ambiguous"});
    expect(findingEntityLinks(model(),[f,{...f,object:b.name}]).get("f")).toEqual({status:"unavailable",reason:"ambiguous"});
    expect(uniqueFinding([f,f],f.id)).toBeNull();expect(uniqueEntityByName(model([a,{...c,name:a.name}]),a.name)).toBeNull();
  });
  it("does not map SQLite's reused database-level rule ID to a coincidentally matching field path",()=>{
    const m=parseSqlDdl("CREATE TABLE users (id INTEGER);","main.users.id","sqlite").model;
    const rows=analyzeModel(m).findings.map((f,i)=>({...f,id:String(i),status:"open"}));
    const global=rows.find(f=>f.ruleId==="SQLITE-TYPE-001"&&f.object===m.database)!;
    expect(global.object).toBe(`${m.entities[0].name}.${m.entities[0].fields[0].name}`);
    expect(findingEntityLinks(m,rows).get(global.id)).toEqual({status:"unavailable",reason:"unsupported"});
  });
  it("the real commerce demo has an exact sales.orders finding and declared downstream paths",()=>{
    const m=parseSqlDdl(FIXTURE_MULTISCHEMA_SQL,"commerce_core","postgres").model;
    const fs=analyzeModel(m).findings.map((f,i)=>({...f,id:String(i),status:"open"}));
    const t=chooseReviewTarget(m,fs,findingEntityLinks(m,fs));
    expect(t?.entityName).toBe("sales.orders");
    const selected=m.entities.find(e=>e.id===t!.entityId)!;
    const report=analyzeDependencyImpact(m,selected);
    expect(report.status).toBe("ready");
    if(report.status==="ready")expect(report.dependents.paths.some(p=>p.entity.name==="sales.order_items")).toBe(true);
  });
});

describe("explicit local review completion",()=>{
  const target={findingId:"f1",entityId:"e1",entityName:"sales.orders",title:"Fixture",object:"sales.orders"};
  const review:GuidedReview={scope:"one-exact-capture",token:1,target,findingRead:false,impactRead:false,artifactPrepared:false};
  it("does not progress from wrong scope/guide/target or out-of-order actions",()=>{
    for(const action of [{scope:"other",token:1,step:"finding",targetId:"f1"},{scope:review.scope,token:2,step:"finding",targetId:"f1"},{scope:review.scope,token:1,step:"finding",targetId:"other"},{scope:review.scope,token:1,step:"impact",targetId:"e1"},{scope:review.scope,token:1,step:"artifact"}] as const){
      expect(acknowledgeReview(review,action)).toEqual(review);
    }
    expect(reviewProgress(review)).toBe(0);
  });
  it("progresses only for acknowledged finding and dependency then prepared artifact",()=>{
    const findingRead=acknowledgeReview(review,{scope:review.scope,token:1,step:"finding",targetId:"f1"})!;expect(reviewProgress(findingRead)).toBe(1);
    expect(acknowledgeReview(findingRead,{scope:review.scope,token:1,step:"impact",targetId:"alien"})).toEqual(findingRead);
    expect(acknowledgeReview(findingRead,{scope:review.scope,token:1,step:"artifact"})).toEqual(findingRead);
    const impactRead=acknowledgeReview(findingRead,{scope:review.scope,token:1,step:"impact",targetId:"e1"})!;expect(reviewProgress(impactRead)).toBe(2);
    const complete=acknowledgeReview(impactRead,{scope:review.scope,token:1,step:"artifact"})!;expect(reviewProgress(complete)).toBe(3);
    expect(acknowledgeReview(null,{scope:review.scope,token:1,step:"artifact"})).toBeNull();
    expect(reviewProgress({...review,token:2})).toBe(0);
  });
});
