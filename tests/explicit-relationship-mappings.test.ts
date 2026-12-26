import { describe, expect, it } from "vitest";
import { deriveExplicitRelationships, parseDsl } from "../src/lib/dsl";
import { relId, type RelationshipModel, type SchemaModel } from "../src/lib/schema-model";
import { analyzeDependencyImpact } from "../src/lib/dependency-impact";
import { validateDiagramLayout } from "../src/lib/diagram";

// Fictional declared keys. The live MySQL conformance fixture exercises
// the same helper through the actual metadata adapter.
const from="sales.orders", to="auth.accounts";
const primary=["tenant_id","account_id"], billing=["billing_tenant","billing_account"];
const target=["tenant_id","account_id"];
const field=(name:string)=>({name,type:"integer",nullable:false});
const foreignKey=(name:string,columns:string[],referencedColumns:string[])=>({
  name,kind:"foreign_key",columns,referencedEntity:to,referencedColumns,onDelete:"RESTRICT",onUpdate:"CASCADE",
});
const declaration=(name:string,fromColumns:string[],toColumns:string[])=>({name,from,fromColumns,to,toColumns});
function model(options:{reverse?:boolean; explicit?:ReturnType<typeof declaration>[]; collision?:boolean; exactDuplicate?:boolean; single?:boolean}={}):SchemaModel {
  // The comma-containing pairs intentionally share the historical
  // relId encoding. Distinct ordered column arrays must never share a graph ID.
  const first=options.collision?["a,b"]:primary, second=options.collision?["a","b"]:billing;
  const firstTo=options.collision?["x,y"]:target, secondTo=options.collision?["x","y"]:target;
  const keys=[foreignKey("fk_first",first,firstTo),...(!options.single?[foreignKey("fk_second",second,secondTo)]:[])];
  if(options.exactDuplicate)keys.push(foreignKey("fk_duplicate",first,firstTo));
  const entities=[
    {name:from,fields:[...new Set([...first,...second])].map(field),constraints:options.reverse?keys.reverse():keys},
    {name:to,fields:[...new Set([...firstTo,...secondTo])].map(field),constraints:[]},
  ];
  return parseDsl(JSON.stringify({engine:"postgres",database:"fictional",namespaces:["sales","auth"],
    entities:options.reverse?entities.reverse():entities,relationships:options.explicit??[]}),"fictional.json").model;
}
const mapping=(r:RelationshipModel)=>JSON.stringify([r.fromEntity,r.fromColumns,r.toEntity,r.toColumns]);
const ids=(m:SchemaModel)=>m.relationships.map(r=>[mapping(r),r.id]).sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
const snapshot=(m:SchemaModel)=>JSON.stringify({relationships:m.relationships,dependencies:m.dependencies,
  constraints:m.entities.map(e=>e.constraints)});
const legacy=(cols:string[],refs:string[]=target)=>relId(from,cols,to,refs);

describe("exact declared relationship mappings",()=>{
  it("preserves the two distinct ordered FKs and ordinary legacy IDs, independent of declaration order",()=>{
    const a=model(), b=model({reverse:true});
    expect(a.relationships).toHaveLength(2);
    expect(a.relationships).toEqual(b.relationships);
    expect(ids(a)).toEqual(ids(b));
    expect(a.relationships).toEqual(expect.arrayContaining([
      expect.objectContaining({id:legacy(primary),fromColumns:primary,toColumns:target,provenance:"explicit",constraintName:"fk_first"}),
      expect.objectContaining({id:legacy(billing),fromColumns:billing,toColumns:target,provenance:"explicit",constraintName:"fk_second"}),
    ]));
    expect(new Set(a.relationships.map(r=>r.id)).size).toBe(2);
    const single=model({single:true});
    expect(single.relationships[0].id).toBe(legacy(primary));
    expect(single.relationships).toHaveLength(1);
  });

  it("deduplicates exact supplied explicit mappings and identical FK declarations without mutating constraints",()=>{
    const manual=declaration("existing_explicit",primary,target);
    const a=model({explicit:[manual,manual],exactDuplicate:true});
    const source=a.entities.find(e=>e.name===from)!;
    expect(source.constraints.filter(c=>c.kind==="foreign_key")).toHaveLength(3);
    expect(a.relationships).toHaveLength(2);
    expect(a.relationships.find(r=>r.id===legacy(primary))).toMatchObject({name:manual.name,fromColumns:primary,toColumns:target});
    const before=snapshot(a);
    deriveExplicitRelationships(a);
    expect(snapshot(a)).toBe(before);
    expect(source.constraints).toHaveLength(3);
  });

  it("reserves stable IDs and separates colliding legacy delimiter mappings in derived and explicit input",()=>{
    expect(legacy(["a,b"],["x,y"])).toBe(legacy(["a","b"],["x","y"]));
    const a=model({collision:true}), b=model({collision:true,reverse:true});
    expect(a.relationships).toHaveLength(2);
    expect(new Set(a.relationships.map(r=>r.id)).size).toBe(2);
    expect(ids(a)).toEqual(ids(b));
    expect(a.relationships.some(r=>r.id===legacy(["a,b"],["x,y"]))).toBe(true);
    expect(a.relationships.map(r=>r.fromColumns)).toEqual(expect.arrayContaining([["a,b"],["a","b"]]));
    const explicit=[declaration("single_label",["a,b"],["x,y"]),declaration("pair",["a","b"],["x","y"])];
    const c=model({collision:true,explicit}), d=model({collision:true,reverse:true,explicit:[...explicit].reverse()});
    expect(c.relationships).toHaveLength(2);
    expect(new Set(c.relationships.map(r=>r.id)).size).toBe(2);
    expect(ids(c)).toEqual(ids(d));
    expect(c.relationships.map(r=>r.name).sort()).toEqual(["pair","single_label"]);
    const before=snapshot(c);deriveExplicitRelationships(c);expect(snapshot(c)).toBe(before);
  });

  it("keeps unrelated inferred and confirmed evidence separate from declared FKs and their IDs",()=>{
    for(const [provenance,kind] of [["inferred_schema","inferred"],["inferred_sample","inferred"],["user_confirmed","reference"]] as const){
      const a=model({single:true});
      const observed:RelationshipModel={...a.relationships[0],provenance,name:"existing_hint"};
      a.relationships=[observed];
      deriveExplicitRelationships(a);
      expect(a.relationships).toHaveLength(2);
      expect(a.relationships[0]).toBe(observed);
      expect(a.relationships[0].id).toBe(legacy(primary));
      expect(a.relationships[1]).toMatchObject({provenance:"explicit",fromColumns:primary,toColumns:target});
      expect(new Set(a.relationships.map(r=>r.id)).size).toBe(2);
      expect(a.dependencies.map(d=>d.kind)).toEqual([kind,"fk"]);
      const before=snapshot(a);deriveExplicitRelationships(a);expect(snapshot(a)).toBe(before);
    }
  });

  it("preserves both exact paths for existing dependency-impact and diagram validation",()=>{
    const a=model();
    const account=a.entities.find(e=>e.name===to)!;
    const impact=analyzeDependencyImpact(a,{id:account.id,name:account.name});
    expect(impact.status).toBe("ready");
    if(impact.status==="ready"){
      expect(impact.dependents.directTotal).toBe(2);
      expect(impact.dependents.direct.map(r=>r.columns.map(c=>[c.from,c.to]))).toEqual(expect.arrayContaining([
        [["tenant_id","tenant_id"],["account_id","account_id"]],
        [["billing_tenant","tenant_id"],["billing_account","account_id"]],
      ]));
      expect(impact.issueTotal).toBe(0);
    }
    const layout=validateDiagramLayout(a,{
      width:900,height:600,nodes:a.entities.map((e,i)=>({id:e.name,x:i*300,y:20,width:230,height:180})),
      edges:a.relationships.map(r=>({id:r.id,from:r.fromEntity,to:r.toEntity})),
    });
    expect(layout?.edges.map(e=>e.id).sort()).toEqual(a.relationships.map(r=>r.id).sort());
  });
});
