import { describe,expect,it } from "vitest";
import { parseSqlDdl } from "../src/lib/dsl";
import { diffModels, type DiffChange, type SchemaDiff } from "../src/lib/diff-migrate";
import { buildMigrationImpact, impactReviewMatchesSelection, MIGRATION_IMPACT_MAX_CHANGE_ROWS, MIGRATION_IMPACT_MAX_GROUPS, type MigrationImpactReview } from "../src/lib/migration-impact";
import type { SchemaModel } from "../src/lib/schema-model";

const selection={projectId:"p",sourceScanId:"before",targetScanId:"after"};
const sourceModel=parseSqlDdl(`CREATE TABLE auth.users(id integer PRIMARY KEY, tenant integer, status text);
CREATE TABLE sales.orders(id integer PRIMARY KEY, user_id integer REFERENCES auth.users(id));
CREATE TABLE sales.items(id integer PRIMARY KEY, order_id integer REFERENCES sales.orders(id));
CREATE TABLE catalog.products(id integer PRIMARY KEY);
`,"fixture","postgres").model;
const targetModel=parseSqlDdl(`CREATE TABLE auth.users(id integer PRIMARY KEY, tenant integer, status varchar(30));
CREATE TABLE sales.orders(id integer PRIMARY KEY, user_id integer REFERENCES auth.users(id));
CREATE TABLE sales.items(id integer PRIMARY KEY, order_id integer);
CREATE TABLE catalog.products(id integer PRIMARY KEY, note text);
`,"fixture","postgres").model;
function capture(side:"before"|"after",model:SchemaModel=side==="before"?sourceModel:targetModel) {
  return {scan:{id:side,projectId:"p",dataStoreId:"store",engine:model.engine,status:"completed"},version:{id:`v-${side}`,scanId:side,projectId:"p",engine:model.engine,label:`Synthetic ${side}`,version:side==="before"?1:2,model},store:{id:"store",name:"Fixture store",engine:model.engine}};
}
const change=(entity:string,kind:DiffChange["kind"]="drop_field",destructive=true):DiffChange=>({entity,kind,detail:"PRIVATE_SQL_OR_DEFAULT",destructive,risk:"high",riskReason:"PRIVATE_RISK"});
const diff=(changes:DiffChange[],renames:DiffChange[]=[]):SchemaDiff=>({sourceLabel:"PRIVATE_DB",targetLabel:"PRIVATE_DB_2",added:0,removed:0,modified:0,changes,renames});
const ready=(r:MigrationImpactReview)=>{expect(r.status).toBe("ready");if(r.status!=="ready")throw Error("Expected ready");return r;};
describe("bounded migration change-impact review",()=>{
  it("uses the real diff and independently derives source/target direct and transitive captured dependents",()=>{
    const actual=diffModels(sourceModel,targetModel);
    const r=ready(buildMigrationImpact(selection,capture("before"),capture("after"),actual));
    expect(r.scope).toMatchObject({projectId:"p",storeId:"store",engine:"postgres",source:{scanId:"before",versionId:"v-before"},target:{scanId:"after",versionId:"v-after"}});
    const user=r.groups.find(g=>g.name==="auth.users")!;
    expect(user.changes).toContain("alter_field");
    expect(user.identity).toBe("same_captured_name");
    expect(user.before).toMatchObject({status:"ready",directCount:1,reachedCount:2,indirectCount:1,
      direct:[{referrer:"sales.orders",fields:[{from:"user_id",to:"id"}],columnCount:1}],indirect:[{entity:"sales.items",hops:2,chain:["auth.users","sales.orders","sales.items"]}]});
    expect(user.after).toMatchObject({status:"ready",directCount:1,reachedCount:1,indirectCount:0});
    expect(r.groups.map(g=>g.name)).toEqual(expect.arrayContaining(["catalog.products","sales.items","auth.users"]));
  });
  it("shows exact source-only drop and target-only add without inferring physical absence, refuses inconsistent or missing anchors",()=>{
    const after=parseSqlDdl("CREATE TABLE sales.orders(id integer PRIMARY KEY);\nCREATE TABLE new_schema.new_entity(id integer PRIMARY KEY);","fixture","postgres").model;
    const r=ready(buildMigrationImpact(selection,capture("before"),capture("after",after),diff([
      change("auth.users","drop_entity"),change("new_schema.new_entity","add_entity",false),
      change("sales.items","alter_field"),change("sales.orders","drop_entity"),change("PRIVATE_UNRESOLVED"),
    ])));
    expect(r.groups.find(g=>g.name==="auth.users")).toMatchObject({identity:"source_only",before:{status:"ready",reachedCount:2},after:{status:"unavailable",reason:"not_present"}});
    expect(r.groups.find(g=>g.name==="new_schema.new_entity")).toMatchObject({identity:"target_only",before:{status:"unavailable",reason:"not_present"},after:{status:"ready"}});
    expect(r.groups.find(g=>g.name==="sales.items")).toMatchObject({identity:"missing_identity",before:{status:"unavailable",reason:"missing_identity"},after:{status:"unavailable",reason:"missing_identity"}});
    expect(r.groups.find(g=>g.name==="sales.orders")).toMatchObject({identity:"identity_ambiguous",before:{status:"unavailable"},after:{status:"unavailable"}});
    expect(r.skippedRows).toBe(1);expect(JSON.stringify(r)).not.toMatch(/PRIVATE_/);
  });
  it("withholds candidate renames; never uses proposed target names or different IDs/kinds as identity",()=>{
    const candidate=change("auth.users","rename_candidate",false);
    candidate.from="auth.users";candidate.to="catalog.products";
    const r=ready(buildMigrationImpact(selection,capture("before"),capture("after"),diff([change("auth.users"),change("catalog.products","add_field",false)],[candidate])));
    expect(r.groups.find(g=>g.name==="auth.users")).toMatchObject({identity:"rename_candidate",before:{status:"ready"},after:{status:"unavailable",reason:"rename_candidate"}});
    expect(r.groups.find(g=>g.name==="catalog.products")).toMatchObject({identity:"rename_candidate",after:{status:"unavailable",reason:"rename_candidate"}});
    for(const modified of [
      {...targetModel,entities:targetModel.entities.map(e=>e.name==="auth.users"?{...e,id:"changed-id"}:e)},
      {...targetModel,entities:targetModel.entities.map(e=>e.name==="auth.users"?{...e,kind:"view" as const}:e)},
      {...targetModel,entities:[...targetModel.entities,targetModel.entities.find(e=>e.name==="auth.users")!]},
      {...targetModel,entities:targetModel.entities.map(e=>e.name==="catalog.products"?{...e,id:targetModel.entities.find(x=>x.name==="auth.users")!.id}:e)},
    ]){
      const r=ready(buildMigrationImpact(selection,capture("before"),capture("after",modified),diff([change("auth.users")])));
      expect(r.groups[0]).toMatchObject({identity:"identity_ambiguous",before:{status:"unavailable"},after:{status:"unavailable"}});
    }
  });
  it("only returns minimal declared projection; excludes inferred links, invalid endpoints, raw SQL/defaults, samples, comments and full models",()=>{
    const modified=structuredClone(sourceModel);
    const user=modified.entities.find(e=>e.name==="auth.users")!;
    user.comment="PRIVATE_COMMENT";user.fields[0].sampleValues=["PRIVATE_ROW"];user.metadata={secret:"PRIVATE_METADATA"};
    const declared=modified.relationships.find(r=>r.fromEntity==="sales.orders"&&r.toEntity==="auth.users")!;
    expect(declared).toBeDefined();
    modified.relationships.push({...declared,id:"inferred",provenance:"inferred_schema",name:"PRIVATE_INFERRED_LABEL"});
    modified.relationships.push({...declared,id:"missing",fromEntity:"PRIVATE_UNKNOWN_ENDPOINT",toEntity:"auth.users",name:"PRIVATE_RAW_LABEL"});
    const r=ready(buildMigrationImpact(selection,capture("before",modified),capture("after"),diff([change("auth.users")])));
    const a=r.groups[0].before;
    expect(a).toMatchObject({status:"ready",inferredExcluded:1,issueCount:1,directCount:1,boundaryCount:1});
    expect(JSON.stringify(r)).not.toMatch(/PRIVATE_|sampleValues|metadata|constraints|rawSql|riskReason|defaultValue|secret/);
  });
  it("refuses unsafe or unsupported capture scope without inventing before/after",()=>{
    const a=capture("before"),b=capture("after"),d=diff([change("auth.users")]);
    for(const bad of [
      {...b,scan:{...b.scan,projectId:"other"}},
      {...b,scan:{...b.scan,id:"other"}},
      {...b,version:{...b.version,projectId:"other"}},
      {...b,version:{...b.version,scanId:"other"}},
      {...b,version:{...b.version,id:undefined}},
      {...b,version:{...b.version,engine:"mysql"}},
      {...b,scan:{...b.scan,status:"analyzing"}},
      {...b,store:{...b.store,id:"different"}},
    ]) expect(buildMigrationImpact(selection,a,bad,d)).toMatchObject({status:"unavailable",reason:"capture_scope"});
    expect(buildMigrationImpact(selection,a,{...b,scan:{...b.scan,dataStoreId:"other"},store:{...b.store,id:"other"}},d)).toMatchObject({status:"unavailable",reason:"different_store"});
    expect(buildMigrationImpact(selection,a,{...b,scan:{...b.scan,dataStoreId:null},store:null},d)).toMatchObject({status:"unavailable",reason:"different_store"});
    const mysql={...targetModel,engine:"mysql" as const};
    expect(buildMigrationImpact(selection,a,capture("after",mysql),d)).toMatchObject({status:"unavailable",reason:"different_engine"});
    const redis={...sourceModel,engine:"redis" as const};
    expect(buildMigrationImpact(selection,capture("before",redis),capture("after",redis),d)).toMatchObject({status:"unavailable",reason:"unsupported_engine"});
    expect(buildMigrationImpact({...selection,targetScanId:"before"},a,a,d)).toMatchObject({status:"unavailable",reason:"same_capture"});
    expect(ready(buildMigrationImpact(selection,a,{...b,scan:{...b.scan,status:"partial"}},d)).scope.target.status).toBe("partial");
  });
  it("caps reviewed groups, prioritizes destructive entities and caps response bytes; oversize rows refuse",()=>{
    const names=Array.from({length:26},(_,i)=>`public.t${String(i).padStart(2,"0")}`);
    const model=parseSqlDdl(names.map(n=>`CREATE TABLE ${n}(id integer PRIMARY KEY);`).join("\n"),"fixture","postgres").model;
    const rows=names.map((n,i)=>change(n,i===25?"drop_field":"add_field",i===25));
    const r=ready(buildMigrationImpact(selection,capture("before",model),capture("after",model),diff(rows)));
    expect(r.totalGroups).toBe(26);expect(r.groups).toHaveLength(MIGRATION_IMPACT_MAX_GROUPS);expect(r.omittedGroups).toBe(26-MIGRATION_IMPACT_MAX_GROUPS);
    expect(r.groups[0].name).toBe(names[25]);
    expect(new TextEncoder().encode(JSON.stringify(r)).byteLength).toBeLessThanOrEqual(200_000);
    expect(buildMigrationImpact(selection,capture("before",model),capture("after",model),diff(Array(MIGRATION_IMPACT_MAX_CHANGE_ROWS+1).fill(rows[0])))).toMatchObject({status:"unavailable",reason:"capture_limit"});
  });
  it("trims complete direct entries at the byte budget while retaining counts and explicit projection limits",()=>{
    const model=structuredClone(sourceModel);
    const root=model.entities.find(e=>e.name==="auth.users")!;
    const names=Array.from({length:8},(_,i)=>`col${i}_${"x".repeat(480)}`);
    root.fields=names.map((name,i)=>({id:`field${i}`,name,type:"text",nullable:false}));
    model.entities=[root];model.relationships=[];
    for(let i=0;i<12;i++){
      const e={...root,id:`entity-${i}`,name:`s.ref_${i}_${"y".repeat(450)}`,shortName:`ref_${i}`};
      model.entities.push(e);
      model.relationships.push({id:`rel-${i}`,name:"PRIVATE_LABEL",fromEntity:e.name,toEntity:root.name,fromColumns:[...names],toColumns:[...names],optionality:"required",cardinality:"one-to-many",provenance:"explicit"});
    }
    const r=ready(buildMigrationImpact(selection,capture("before",model),capture("after",model),diff([change(root.name)])));
    const item=r.groups[0];expect(item.before).toMatchObject({status:"ready",directCount:12,projectionLimited:true});
    expect(item.after).toMatchObject({status:"ready",directCount:12,projectionLimited:true});
    expect(new TextEncoder().encode(JSON.stringify(item)).byteLength).toBeLessThanOrEqual(12_000);
    expect(JSON.stringify(item)).not.toContain("PRIVATE_LABEL");
  });
  it("matches only current exact Compare selection and rejects stale or inconsistent returned scope",()=>{
    const r=ready(buildMigrationImpact(selection,capture("before"),capture("after"),diff([change("auth.users")])));
    expect(impactReviewMatchesSelection(r,selection)).toBe(true);
    const rows=[{id:"before",projectId:"p",dataStoreId:"store",engine:"postgres",status:"completed",version:1},{id:"after",projectId:"p",dataStoreId:"store",engine:"postgres",status:"completed",version:2}];
    expect(impactReviewMatchesSelection(r,selection,rows)).toBe(true);
    for(const mutation of [{projectId:"other"},{dataStoreId:"other"},{engine:"mysql"},{status:"partial"},{version:3},{version:undefined},{dataStoreId:null}]){
      expect(impactReviewMatchesSelection(r,selection,[rows[0],{...rows[1],...mutation}])).toBe(false);
    }
    expect(impactReviewMatchesSelection(r,selection,[rows[0]])).toBe(false);
    expect(impactReviewMatchesSelection(r,selection,[rows[0],rows[1],rows[1]])).toBe(false);
    for(const key of ["projectId","sourceScanId","targetScanId"] as const)expect(impactReviewMatchesSelection(r,{...selection,[key]:"other"})).toBe(false);
    expect(impactReviewMatchesSelection({...r,scope:{...r.scope,source:{...r.scope.source,scanId:"other"}}},selection)).toBe(false);
    expect(impactReviewMatchesSelection({...r,scope:{...r.scope,target:{...r.scope.target,versionId:r.scope.source.versionId}}},selection)).toBe(false);
    expect(impactReviewMatchesSelection(null,selection)).toBe(false);
  });
});
