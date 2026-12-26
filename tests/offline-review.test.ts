// @vitest-environment node
import { describe,expect,it } from "vitest";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { buildOfflineReview, OFFLINE_REPORT_MAX_BYTES } from "@/lib/offline-review";
import { OfflineReviewError, prepareOfflineInput, OFFLINE_INPUT_MAX_BYTES, OFFLINE_INPUT_LIMITS, sha256 } from "@/lib/offline-review-input";
import { diffModels } from "@/lib/diff-migrate";
import { buildMigrationImpact, projectMigrationImpact } from "@/lib/migration-impact";

const fixture=(file:string)=>readFileSync(new URL(`../examples/offline-review/${file}`,import.meta.url),"utf8");
const beforeText=fixture("before.json"),afterText=fixture("after.json");
const clone=<T>(x:T):T=>JSON.parse(JSON.stringify(x));
const before=()=>JSON.parse(beforeText);
const after=()=>JSON.parse(afterText);
const encode=JSON.stringify;
const mutate=(fn:(x:ReturnType<typeof before>)=>void)=>{const x=before();fn(x);return encode(x);};
function rejected(fn:()=>unknown,code:string){
  try{fn();throw new Error("expected rejection");}
  catch(e){expect(e).toBeInstanceOf(OfflineReviewError);expect((e as OfflineReviewError).code).toBe(code);expect((e as Error).message).toBe(code);}
}
function reverseKeys(x:unknown):unknown{
  if(Array.isArray(x))return x.map(reverseKeys);
  if(x&&typeof x==="object")return Object.fromEntries(Object.entries(x).reverse().map(([k,v])=>[k,reverseKeys(v)]));
  return x;
}
function reviewCli(args:string[]){
  return spawnSync("bun",["--no-install","--no-env-file","run","--silent","review",...args],{
    cwd:new URL("..",import.meta.url),encoding:"utf8",maxBuffer:OFFLINE_REPORT_MAX_BYTES+16_384,timeout:20_000,
    env:{NODE_ENV:"test",PATH:process.env.PATH,HOME:process.env.HOME,NO_PROXY:"*",DATABASE_URL:"DO_NOT_READ_SYNTHETIC_SECRET"},
  });
}

describe("strict offline PostgreSQL fixture",()=>{
  it("validates exact normalized structural identities including multiple distinct composite foreign keys to one target",()=>{
    const p=prepareOfflineInput(beforeText);
    expect(p.input.scope.includedNamespaces).toEqual(["auth","public","sales"]);
    expect(p.model.engine).toBe("postgres");
    expect(p.model.relationships.filter(r=>r.fromEntity==="sales.orders"&&r.toEntity==="auth.accounts"))
      .toEqual(expect.arrayContaining([
        expect.objectContaining({fromColumns:["tenant_id","account_id"],toColumns:["tenant_id","account_id"],provenance:"explicit"}),
        expect.objectContaining({fromColumns:["billing_tenant","billing_account"],toColumns:["tenant_id","account_id"],provenance:"explicit"}),
      ]));
    expect(p.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(p.model.sourceMetadata.importedAt).toBe("");
  });

  it("normalizes object and non-semantic array order, preserving ordered key columns",()=>{
    const x=before();x.scope.includedNamespaces.reverse();x.entities.reverse();
    for(const e of x.entities){e.fields.reverse();e.constraints.reverse();e.indexes.reverse();}
    const reordered=JSON.stringify(reverseKeys(x),null,2);
    expect(prepareOfflineInput(reordered).hash).toBe(prepareOfflineInput(beforeText).hash);
    expect(buildOfflineReview(reordered,afterText)).toEqual(buildOfflineReview(beforeText,afterText));
    const changed=mutate(x=>x.entities[0].constraints[0].columns.reverse());
    expect(prepareOfflineInput(changed).hash).not.toBe(prepareOfflineInput(beforeText).hash);
  });

  it("refuses malformed, duplicate, deeply nested, unsupported and oversize input with fixed non-echoing codes",()=>{
    const cases:[string,string][]=[
      ["{DO_NOT_ECHO","invalid_json"],
      [beforeText.replace('"version": 1','"version": 1, "ver\\u0073ion": 2'),"duplicate_json_key"],
      [beforeText.replace('"name": "tenant_id"','"name": "tenant_id","name":"secret_marker"'),"duplicate_json_key"],
      [mutate(x=>x.version=2),"unsupported_format"],[mutate(x=>x.engine="mysql"),"unsupported_format"],
      [mutate(x=>x.entities[0].fields[0].default="DO_NOT_ECHO"),"unsupported_metadata"],
      [mutate(x=>x.entities[0].metadata={password:"DO_NOT_ECHO"}),"unsupported_metadata"],
      [mutate(x=>x.entities[0].kind="view"),"unsupported_metadata"],
      [mutate(x=>x.entities[0].fields[0].type="varchar(4);drop table x"),"unsupported_type"],
      [mutate(x=>x.entities[0].fields[0].type="numeric(1,9)"),"unsupported_type"],
      [mutate(x=>x.entities[0].fields[0].type="varchar(10)\n"),"unsupported_type"],
      [mutate(x=>x.entities[0].fields[0].name="tenant_id\n"),"invalid_identifier"],
      [mutate(x=>x.entities[0].name="AUTH.accounts"),"invalid_identifier"],
      [mutate(x=>x.entities[0].fields[0].nullable="false"),"invalid_shape"],
      [mutate(x=>delete x.entities[0].constraints),"invalid_shape"],
      [mutate(x=>x.entities[1].indexes[0].method="gin"),"unsupported_metadata"],
      [mutate(x=>x.entities[1].constraints[1].onDelete="DROP TABLE"),"unsupported_metadata"],
      ["[".repeat(13)+"0"+"]".repeat(13),"input_limit"],
      [" ".repeat(OFFLINE_INPUT_MAX_BYTES+1),"input_limit"],
      [mutate(x=>x.entities=Array(OFFLINE_INPUT_LIMITS.tables+1).fill(x.entities[0])),"input_limit"],
    ];
    for(const [input,code] of cases)rejected(()=>prepareOfflineInput(input),code);
  });

  it("refuses ambiguous identities and invalid mappings rather than silently coercing them",()=>{
    const cases:[string,string][]=[
      [mutate(x=>x.entities.push(clone(x.entities[0]))),"ambiguous_identity"],
      [mutate(x=>x.entities[0].fields.push(clone(x.entities[0].fields[0]))),"ambiguous_identity"],
      [mutate(x=>x.entities[1].constraints.push({...clone(x.entities[1].constraints[1]),name:"duplicate_mapping"})),"ambiguous_identity"],
      [mutate(x=>x.scope.excludedNamespaces=["sales"]),"ambiguous_identity"],
      [mutate(x=>x.entities[0].fields[0].nullable=true),"invalid_reference"],
      [mutate(x=>x.entities[1].indexes[0].columns=["not_present"]),"invalid_reference"],
      [mutate(x=>x.entities[1].constraints[1].referencedEntity="public.missing"),"invalid_reference"],
      [mutate(x=>x.entities[1].constraints[1].referencedEntity="unlisted.accounts"),"invalid_reference"],
      [mutate(x=>x.entities[1].constraints[1].referencedColumns=["tenant_id","missing"]),"invalid_reference"],
      [mutate(x=>x.entities[1].constraints[1].referencedColumns=["tenant_id"]),"invalid_reference"],
    ];
    for(const [input,code] of cases)rejected(()=>prepareOfflineInput(input),code);
  });

  it("allows only explicitly excluded-namespace unresolved foreign references, reporting unknown coverage",()=>{
    const input=mutate(x=>{x.scope.excludedNamespaces=["external"];x.entities[1].constraints[1].referencedEntity="external.accounts";});
    const p=prepareOfflineInput(input);
    expect(p.excludedReferences).toBe(1);
    const r=buildOfflineReview(input,input,"require-review");
    expect(r.policy.exitCode).toBe(2);
    expect(r.policy.reasons).toEqual(["excluded_namespaces","excluded_references"]);
    expect(r.before.excludedReferences).toBe(1);
  });
});

describe("deterministic offline review artifact",()=>{
  it("uses shared diff and bounded dependency projection for real additions/drops/type/key changes",()=>{
    const r=buildOfflineReview(beforeText,afterText);
    const kinds=r.changes.entries.map(c=>c.kind);
    expect(kinds).toEqual(expect.arrayContaining(["add_entity","drop_entity","drop_field","add_field","alter_field","drop_constraint","add_constraint","drop_index"]));
    const changed=r.changes.entries.find(c=>c.kind==="alter_field");
    expect(changed).toMatchObject({entity:"sales.orders",before:{name:"total",type:"numeric(12,2)"},after:{name:"total",type:"numeric(14,2)"}});
    const accounts=r.impact.groups.find(g=>g.name==="auth.accounts")!;
    expect(accounts.identity).toBe("same_supplied_name");
    expect(accounts.before).toMatchObject({status:"ready",directCount:2,indirectCount:1});
    expect(accounts.after).toMatchObject({status:"ready",directCount:1,indirectCount:2});
    if(accounts.before.status==="ready")expect(accounts.before.direct.map(d=>d.fields)).toEqual(expect.arrayContaining([
      [{from:"tenant_id",to:"tenant_id"},{from:"account_id",to:"account_id"}],
      [{from:"billing_tenant",to:"tenant_id"},{from:"billing_account",to:"account_id"}],
    ]));
    expect(r.findings.before.total).toBeGreaterThan(0);
    expect(r.policy).toMatchObject({name:"report-only",outcome:"review_required",exitCode:0});
    const {sha256:hash,...body}=r;expect(hash).toBe(sha256(body));
    const text=encode(r);
    expect(text).not.toMatch(/importedAt|projectId|scanId|dataStoreId|riskReason|designScore|sampleValues|defaultValue|rawSql|recommendation/);
  });

  it("keeps authenticated capture scope wrapper behavior and pure projection identical",()=>{
    const source=prepareOfflineInput(beforeText),target=prepareOfflineInput(afterText);
    const diff=diffModels(source.model,target.model);
    const capture=(id:string,model:typeof source.model)=>({
      scan:{id,projectId:"fixture-project",dataStoreId:"fixture-store",engine:"postgres",status:"completed"},
      version:{id:`${id}-version`,scanId:id,projectId:"fixture-project",engine:"postgres",version:1,model},
      store:{id:"fixture-store",engine:"postgres",name:"Fixture"},
    });
    const a=capture("before",source.model),b=capture("after",target.model);
    const selection={projectId:"fixture-project",sourceScanId:"before",targetScanId:"after"};
    const online=buildMigrationImpact(selection,a,b,diff);
    expect(online.status).toBe("ready");
    if(online.status==="ready"){
      const {selection:sel,scope,...pure}=online;
      expect(sel).toEqual(selection);expect(scope.storeId).toBe("fixture-store");
      expect(pure).toEqual(projectMigrationImpact(source.model,target.model,diff));
    }
    expect(buildMigrationImpact(selection,a,{...b,scan:{...b.scan,dataStoreId:"other"}},diff).status).toBe("unavailable");
  });

  it("handles unchanged complete-subset assertions and explicit review policies honestly",()=>{
    const same=buildOfflineReview(beforeText,beforeText,"require-review");
    expect(same.changes.total).toBe(0);
    expect(same.policy).toEqual({name:"require-review",outcome:"no_review_trigger_detected",reasons:[],exitCode:0});
    expect(same.evidence).toBe("caller_supplied_unverified_metadata");
    expect(buildOfflineReview(beforeText,afterText,"require-review").policy.exitCode).toBe(2);
    const partial=mutate(x=>x.scope.coverage="unknown");
    expect(buildOfflineReview(partial,partial,"require-review").policy).toMatchObject({exitCode:2,reasons:["partial_or_unknown_coverage"]});
    const empty=mutate(x=>x.entities=[]);
    expect(buildOfflineReview(empty,empty,"require-review").changes.total).toBe(0);
  });

  it("refuses mismatched store or namespace scope and exposes uncertain rename candidates",()=>{
    rejected(()=>buildOfflineReview(beforeText,mutate(x=>x.scope.store="another_store")),"scope_mismatch");
    rejected(()=>buildOfflineReview(beforeText,mutate(x=>x.scope.includedNamespaces.push("another_schema"))),"scope_mismatch");
    rejected(()=>buildOfflineReview(beforeText,mutate(x=>x.scope.excludedNamespaces=["other"])),"scope_mismatch");
    const renamed=mutate(x=>{x.entities[3].name="public.archived_batches";});
    const r=buildOfflineReview(beforeText,renamed,"require-review");
    expect(r.changes.renameCandidates).toBe(1);
    expect(r.changes.entries.find(c=>c.kind==="rename_candidate")).toMatchObject({before:{name:"public.archived_imports"},after:{name:"public.archived_batches"}});
    expect(r.impact.groups.find(g=>g.name==="public.archived_imports")?.after).toEqual({status:"unavailable",reason:"rename_candidate"});
    expect(r.policy.reasons).toContain("rename_candidates");
  });

  it("keeps omitted represented changes and bounded impact visible under the output cap",()=>{
    const x=before(),y=after();
    x.entities=[];y.entities=[];
    for(let i=0;i<30;i++){
      const t={name:`public.t_${i}`,kind:"table",fields:Array.from({length:10},(_,j)=>({name:`f_${j}`,type:"integer",nullable:true})),indexes:[],constraints:[]};
      x.entities.push(t);const other=clone(t);other.fields.forEach(f=>{f.type="bigint";});y.entities.push(other);
    }
    const r=buildOfflineReview(encode(x),encode(y),"require-review");
    expect(r.changes.total).toBe(300);expect(r.changes.entries.length).toBe(200);expect(r.changes.omitted).toBe(100);
    expect(r.impact.omittedGroups).toBeGreaterThan(0);expect(r.policy.reasons).toContain("bounded_evidence");
    expect(Buffer.byteLength(encode(r)+"\n")).toBeLessThanOrEqual(OFFLINE_REPORT_MAX_BYTES);
  });
});

describe("actual Bun command",()=>{
  const command=["--before","examples/offline-review/before.json","--after","examples/offline-review/after.json"];
  it("matches golden byte-for-byte via package command and produces documented 0/2 exits",()=>{
    const report=reviewCli(command);
    expect(report.error).toBeUndefined();expect(report.status).toBe(0);expect(report.stderr).toBe("");
    expect(report.stdout).toBe(fixture("review.json"));
    const gate=reviewCli([...command,"--policy","require-review"]);
    expect(gate.status).toBe(2);expect(gate.stdout).toBe(encode(buildOfflineReview(beforeText,afterText,"require-review"))+"\n");
    expect(gate.stdout).not.toContain("DO_NOT_READ_SYNTHETIC_SECRET");
    const unchanged=reviewCli(["--before",command[1],"--after",command[1],"--policy","require-review"]);
    expect(unchanged.status).toBe(0);
  },70_000);

  it("rejects raw/malformed/oversized/nonregular inputs and bad arguments without echoes or artifacts",()=>{
    const dir=mkdtempSync(join(tmpdir(),"offline-review-test-"));
    try{
      const marker="DO_NOT_ECHO_SYNTHETIC";
      const bad=join(dir,`${marker}.json`),oversize=join(dir,"big.json"),badUtf8=join(dir,"utf8.json");
      writeFileSync(bad,`{"invalid":"${marker}"`);
      writeFileSync(oversize," ".repeat(OFFLINE_INPUT_MAX_BYTES+1));
      writeFileSync(badUtf8,Buffer.from([0xc3,0x28]));
      for(const [input,code] of [[bad,"invalid_json"],[oversize,"input_limit"],[badUtf8,"invalid_json"],[dir,"input_unavailable"]]){
        const r=reviewCli(["--before",input,"--after",command[3]]);
        expect(r.status).toBe(1);expect(r.stdout).toBe("");expect(r.stderr).toContain(`"error":"${code}"`);
        expect(r.stderr).not.toContain(marker);expect(r.stderr).not.toContain(dir);
      }
      const invalid=reviewCli([...command,"--policy",marker]);
      expect(invalid.status).toBe(1);expect(invalid.stdout).toBe("");expect(invalid.stderr).not.toContain(marker);
    }finally{rmSync(dir,{recursive:true,force:true});}
  },100_000);
});
