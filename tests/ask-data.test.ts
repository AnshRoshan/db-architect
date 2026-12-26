import { describe,it,expect } from "vitest";
import { parseSqlDdl,parseMongoJson } from "../src/lib/dsl";
import { FIXTURE_MULTISCHEMA_SQL, FIXTURE_COMMERCE_MONGO_JSON } from "../src/lib/fixtures-polyglot";
import { askMetadata,eligibleJoins,groupableFields,planAskData,projectableFields,runPractice,selectedAskSnapshot,type AskDataModel,type PracticeId } from "../src/lib/ask-data";

const model = parseSqlDdl(FIXTURE_MULTISCHEMA_SQL,"commerce_core","postgres").model;
describe("captured-schema Ask Data planner",()=>{
  it("binds to exactly the authorized selected project and scan detail",()=>{
    const current={scan:{id:"s1",projectId:"p1"},version:{model}};
    expect(selectedAskSnapshot(current,"p1","s1")).toBe(current);
    expect(selectedAskSnapshot(current,"p2","s1")).toBeNull();
    expect(selectedAskSnapshot(current,"p1","s2")).toBeNull();
    expect(selectedAskSnapshot({...current,scan:{id:"s1"}},"p1","s1")).toBeNull();
    expect(selectedAskSnapshot({...current,version:null},"p1","s1")).toBeNull();
    expect(selectedAskSnapshot(null,"p1","s1")).toBeNull();
  });
  it("answers against actual recorded namespace/entity metadata, not rows",()=>{
    const r=askMetadata(model,"Summarize this schema");
    expect(r.status).toBe("metadata");
    expect(r.explanation).toContain(`${model.entities.length} entities`);
    expect(r.tables[0].rows.some(row=>row[0]==="sales")).toBe(true);
    expect(r.sql).toBeUndefined();
    expect(r.limitations.join(" ")).toMatch(/row counts.*not observed/i);
    const fields=askMetadata(model,"Describe sales.orders");
    expect(fields.tables[0].rows.some(row=>row[0]==="total_cents")).toBe(true);
    expect(fields.evidence.join(" ")).toContain("sales.orders");
    expect(askMetadata(model,"Keys for sales.orders").status).toBe("metadata");
    expect(askMetadata(model,"List relationships").tables[0].rows.some(row=>row[3]==="Declared")).toBe(true);
  });
  it("produces bounded typed proposals with exact engine-specific qualified identifiers",()=>{
    const count=askMetadata(model,"Count rows in sales.orders");
    expect(count.status).toBe("proposal");
    expect(count.sql).toBe('SELECT COUNT(*) AS "row_count"\nFROM "sales"."orders";');
    expect(count.tables).toEqual([]);
    expect(count.limitations.join(" ")).toContain("not executed");
    const group=askMetadata(model,"Count rows by status in sales.orders");
    expect(group.sql).toContain('GROUP BY "status"');
    expect(group.sql).toContain("LIMIT 25;");
    const projection=askMetadata(model,"Preview id, status from sales.orders");
    expect(projection.sql).toBe('SELECT "id", "status"\nFROM "sales"."orders"\nORDER BY "id"\nLIMIT 25;');
    for(const [dialect,expected] of [["mysql",'`app`.`orders`'],["sqlite",'"main"."orders"']] as const){
      const m=parseSqlDdl("CREATE TABLE orders (id integer PRIMARY KEY, status text);","sample",dialect).model;
      expect(askMetadata(m,"Count rows in orders").sql).toContain(expected);
    }
  });
  it("preserves recorded composite FK pairing and refuses inferred/incomplete joins",()=>{
    const joined=parseSqlDdl("CREATE TABLE public.parent (a integer, b integer, PRIMARY KEY (a,b));\nCREATE TABLE public.child (x integer, y integer, FOREIGN KEY (x,y) REFERENCES public.parent (a,b));","example","postgres").model;
    const relation=eligibleJoins(joined).find(r=>r.fromEntity==="public.child")!;
    expect(relation.fromColumns).toEqual(["x","y"]);
    const r=planAskData(joined,{kind:"join",relationship:relation.id});
    expect(r.sql).toContain('c."x" = p."a"\n AND c."y" = p."b"');
    expect(r.sql).toContain('GROUP BY p."a", p."b"');
    expect(r.tables[0].rows).toEqual([["public.child.x","public.parent.a"],["public.child.y","public.parent.b"]]);
    const mutated:AskDataModel={...joined,relationships:joined.relationships.map(r=>({...r,provenance:"inferred_schema"}))};
    expect(eligibleJoins(mutated)).toEqual([]);
    expect(planAskData(mutated,{kind:"join",relationship:relation.id}).status).toBe("refused");
    expect(eligibleJoins({...joined,relationships:joined.relationships.map(r=>({...r,toColumns:["a"]}))})).toEqual([]);
  });
  it("clarifies ambiguous objects and unsafe/unsupported input without producing SQL",()=>{
    const duplicate=parseSqlDdl("CREATE TABLE one.orders (id bigint);\nCREATE TABLE two.orders (id text);","demo","postgres").model;
    expect(askMetadata(duplicate,"Count rows in orders").status).toBe("clarify");
    expect(askMetadata(duplicate,"Count rows in one.orders").sql).toContain('"one"."orders"');
    for(const text of ["DELETE FROM sales.orders","Run SELECT * FROM sales.orders","How many live rows?","What was last month's revenue?","Count rows in made_up","Count rows by made_up in sales.orders","Count rows in sales.orders; DROP TABLE sales.orders","Preview password_hash from auth.users"]){
      const a=askMetadata(model,text);expect(["refused","clarify"]).toContain(a.status);expect(a.sql).toBeUndefined();
    }
    const users=model.entities.find(e=>e.name==="auth.users")!;
    expect(projectableFields(users).some(f=>f.name==="password_hash")).toBe(false);
    expect(groupableFields(model,users).some(f=>f.name==="password_hash")).toBe(false);
    const mongo=parseMongoJson(FIXTURE_COMMERCE_MONGO_JSON,"content").model;
    expect(askMetadata(mongo,"Summarize this schema").status).toBe("metadata");
    expect(planAskData(mongo,{kind:"count",entity:mongo.entities[0].id}).status).toBe("refused");
  });
  it("quotes identifiers even if imported names contain quotation or SQL punctuation",()=>{
    const entity={...model.entities.find(e=>e.name==="sales.orders")!,shortName:'weird"; DROP TABLE x; --',name:'sales.weird"; DROP TABLE x; --'};
    const odd={...model,entities:[entity]};
    const result=planAskData(odd,{kind:"count",entity:entity.id});
    expect(result.sql).toBe('SELECT COUNT(*) AS "row_count"\nFROM "sales"."weird""; DROP TABLE x; --";');
  });
});
describe("isolated synthetic practice",()=>{
  it("computes fixed counts and grouped sums without a database or arbitrary SQL input",()=>{
    expect(runPractice("orders")).toEqual({columns:["row_count"],rows:[[5]]});
    expect(runPractice("units")).toEqual({columns:["category","total_units"],rows:[["Pen",7],["Notebook",6],["Folder",3]]});
    expect(runPractice("SELECT * FROM users" as PracticeId)).toBeNull();
  });
});
