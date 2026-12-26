// @vitest-environment node
import {describe,expect,it} from "vitest";
import {parseSqlDdl} from "@/lib/dsl";
import {FIXTURE_MULTISCHEMA_SQL} from "@/lib/fixtures-polyglot";
import {type SchemaModel} from "@/lib/schema-model";
import {deriveCaptureManifest,captureManifestHash,CAPTURE_FINGERPRINT_LIMITS} from "@/lib/capture-manifest";
import {CAPTURE_RECEIPT_FORMAT,PG_DDL_PRODUCER,manifestMatchesSelection,type CaptureManifest,type CaptureReceipt,type CaptureSelection} from "@/lib/capture-manifest-contract";

const projectId="10000000-0000-4000-8000-000000000001";
const storeId="20000000-0000-4000-8000-000000000002";
const scanId="30000000-0000-4000-8000-000000000003";
const versionId="40000000-0000-4000-8000-000000000004";
const otherId="50000000-0000-4000-8000-000000000005";
const now=new Date("2026-01-02T03:04:05Z");
const clone=<T>(v:T):T=>JSON.parse(JSON.stringify(v));
const model=()=>{
  const legacy=parseSqlDdl(`
CREATE SCHEMA auth;
CREATE SCHEMA sales;
CREATE TABLE auth.accounts (
  tenant_id integer NOT NULL,
  account_id integer NOT NULL,
  PRIMARY KEY(tenant_id,account_id)
);
CREATE TABLE sales.orders (
  order_id integer PRIMARY KEY,
  tenant_id integer NOT NULL,
  account_id integer NOT NULL,
  total numeric(12,2),
  CONSTRAINT account_fk FOREIGN KEY(tenant_id,account_id) REFERENCES auth.accounts(tenant_id,account_id)
);
CREATE INDEX orders_account_idx ON sales.orders(tenant_id,account_id);
`,"fictional_shop","postgres").model;
  delete legacy.sourceMetadata.captureProducer;
  return legacy;
};
type Model=Omit<SchemaModel,"sourceMetadata"> & {sourceMetadata:Omit<SchemaModel["sourceMetadata"],"captureProducer"> & {captureProducer?:unknown}};
function capture(m:Model=model()){
  return {scan:{id:scanId,projectId,dataStoreId:storeId as string|null,engine:"postgres",source:"upload",status:"completed",finishedAt:now},
    version:{id:versionId,scanId,projectId,engine:"postgres",version:2,createdAt:now,model:m},
    versionCount:1,project:{id:projectId},store:{id:storeId,projectId,engine:"postgres"} as {id:string;projectId:string;engine:string}|null};
}
function ready(m:CaptureManifest):CaptureReceipt{
  expect(m.status).toBe("ready");if(m.status!=="ready")throw new Error("Expected receipt");
  return m;
}
function withModel(fn:(m:Model)=>void){
  const m=model() as Model;fn(m);return ready(deriveCaptureManifest(capture(m),projectId,scanId));
}
function fingerprint(m:CaptureReceipt){
  expect(m.fingerprint.status).toBe("available");
  if(m.fingerprint.status!=="available")throw new Error("Expected structure checksum");
  return m.fingerprint;
}

describe("exact authorized capture receipt scope",()=>{
  it("binds one current scope, recorded app timestamps and deterministic checksums",()=>{
    const c=capture();const r=ready(deriveCaptureManifest(c,projectId,scanId.toUpperCase()));
    expect(r).toMatchObject({format:CAPTURE_RECEIPT_FORMAT,version:1,evidence:"app_reported_unverified_metadata",
      scope:{projectId,storeId,scanId,versionId,engine:"postgres",terminalStatus:"completed",versionOrdinal:2,
        scanFinishedAt:now.toISOString(),versionRecordedAt:now.toISOString()},
      source:{method:"postgres_ddl_subset",producer:null}});
    expect(r.coverage.represented.labels).toEqual(["auth","public","sales"]);
    expect(r.coverage.excluded).toEqual({state:"unknown",count:null,labels:[],notShown:null});
    expect(r.coverage.status).toBe("unknown");
    expect(fingerprint(r).counts).toEqual({entities:2,fields:6,indexes:1,constraints:3,relationships:1});
    const {sha256,...body}=r;expect(sha256).toBe(captureManifestHash(body));
    expect(deriveCaptureManifest(c,projectId,scanId)).toEqual(r);
    const selection:CaptureSelection={projectId,storeId,scanId,versionId,engine:"postgres",terminalStatus:"completed"};
    expect(manifestMatchesSelection(r,selection)).toBe(true);
    for(const patch of [{projectId:otherId},{storeId:otherId},{scanId:otherId},{versionId:otherId},{terminalStatus:"partial" as const}])
      expect(manifestMatchesSelection(r,{...selection,...patch})).toBe(false);
    expect(manifestMatchesSelection(r,null)).toBe(false);
  });

  it("refuses unauthorized, ambiguous, stale, mismatched, proposed and nonterminal inputs without leaking IDs",()=>{
    const cases=[
      [{...capture(),project:{id:otherId}}, "capture_scope"],
      [{...capture(),scan:{...capture().scan,projectId:otherId}},"capture_scope"],
      [{...capture(),scan:{...capture().scan,id:otherId}},"capture_scope"],
      [{...capture(),versionCount:2},"ambiguous_version"],
      [{...capture(),versionCount:0},"ambiguous_version"],
      [{...capture(),version:{...capture().version,projectId:otherId}},"capture_scope"],
      [{...capture(),version:{...capture().version,scanId:otherId}},"capture_scope"],
      [{...capture(),store:{id:storeId,projectId:otherId,engine:"postgres"}},"capture_scope"],
      [{...capture(),store:null},"capture_scope"],
      [{...capture(),store:{id:storeId,projectId,engine:"mysql"}},"capture_scope"],
      [{...capture(),scan:{...capture().scan,status:"analyzing"}},"non_terminal"],
      [{...capture(),scan:{...capture().scan,engine:"mongodb"}},"unsupported_engine"],
      [{...capture(),scan:{...capture().scan,source:"transform"}},"proposed_design"],
      [{...capture(),scan:{...capture().scan,source:"DO_NOT_ECHO"}},"unsupported_source"],
    ] as const;
    for(const [c,reason] of cases)expect(deriveCaptureManifest(c,projectId,scanId)).toEqual({status:"unavailable",reason});
    expect(deriveCaptureManifest(capture(),otherId,scanId)).toEqual({status:"unavailable",reason:"capture_scope"});
    expect(deriveCaptureManifest(capture(),projectId,scanId+"\n")).toEqual({status:"unavailable",reason:"capture_scope"});
  });

  it("allows explicitly unattached legacy metadata and keeps unknown times/coverage honest",()=>{
    const c=capture();c.scan.dataStoreId=null;c.store=null;
    c.scan.finishedAt=new Date(NaN);c.version.createdAt=new Date(NaN);
    c.scan.source="dsl";
    const r=ready(deriveCaptureManifest(c,projectId,scanId));
    expect(r.scope).toMatchObject({storeId:null,scanFinishedAt:null,versionRecordedAt:null});
    expect(r.source).toEqual({method:"legacy_unknown",producer:null});
    expect(r.coverage.status).toBe("unknown");
  });
});

describe("capture evidence, provenance and bounded privacy",()=>{
  it("recognizes only the exact app-reported PG DDL marker in matching source context",()=>{
    const marked=withModel(m=>{m.sourceMetadata.captureProducer=PG_DDL_PRODUCER;});
    expect(marked.source).toEqual({method:"postgres_ddl_subset",producer:{source:"app_reported",contractVersion:1}});
    const malformed=withModel(m=>{m.sourceMetadata.captureProducer={...PG_DDL_PRODUCER,secret:"DO_NOT_ECHO"};});
    expect(malformed.source.producer).toBeNull();
    const legacy=withModel(m=>{m.sourceMetadata.source="dsl:DO_NOT_ECHO";m.sourceMetadata.captureProducer=PG_DDL_PRODUCER;});
    expect(legacy.source).toEqual({method:"recorded_upload",producer:null});
    expect(JSON.stringify(legacy)).not.toContain("DO_NOT_ECHO");
    const c=capture();c.scan.source="introspection";c.version.model.sourceMetadata.source="introspection:postgres";
    (c.version.model as Model).sourceMetadata.captureProducer=PG_DDL_PRODUCER;
    expect(ready(deriveCaptureManifest(c,projectId,scanId)).source).toEqual({method:"postgres_catalog",producer:null});
  });

  it("reports partial state, known exclusions and note counts without copying raw notes",()=>{
    const c=capture();c.scan.status="partial";
    c.version.model.catalog={namespaces:[],excludedNamespaces:["external"]};
    c.version.model.warnings=["SECRET_WARNING_SQL"];
    c.version.model.sourceMetadata.limitations=["SECRET_LIMITATION_CONNECTION"];
    const r=ready(deriveCaptureManifest(c,projectId,scanId));
    expect(r.coverage).toMatchObject({status:"reported_limits",warningCount:1,limitationCount:1,excluded:{state:"reported",count:1,labels:["external"],notShown:0}});
    expect(r.scope.terminalStatus).toBe("partial");expect(JSON.stringify(r)).not.toMatch(/SECRET_|SQL|CONNECTION/);
    const unknown=withModel(m=>{(m as unknown as Record<string,unknown>).warnings=null;});
    expect(unknown.coverage.warningCount).toBeNull();
    const contradictory=withModel(m=>{m.catalog={namespaces:[],excludedNamespaces:["auth"]};});
    expect(contradictory.coverage.excluded).toEqual({state:"invalid",count:null,labels:[],notShown:null});
    expect(contradictory.coverage.status).toBe("reported_limits");
  });

  it("provides the actual built-in PG demo fingerprint without inventing full capture coverage",()=>{
    const pg=parseSqlDdl(FIXTURE_MULTISCHEMA_SQL,"commerce_core","postgres").model;
    expect(pg.sourceMetadata.captureProducer).toEqual(PG_DDL_PRODUCER);
    expect(parseSqlDdl("CREATE TABLE demo (id integer);","demo","mysql").model.sourceMetadata.captureProducer).toBeUndefined();
    const receipt=ready(deriveCaptureManifest(capture(pg),projectId,scanId));
    expect(receipt.source.producer).toEqual({source:"app_reported",contractVersion:1});
    expect(fingerprint(receipt).counts.entities).toBeGreaterThan(10);
    expect(["unknown","reported_limits"]).toContain(receipt.coverage.status);
  });

  it("sorts inventory deterministically while retaining ordered composite mappings",()=>{
    const a=withModel(()=>{});
    const reordered=withModel(m=>{
      m.namespaces.reverse();m.entities.reverse();m.relationships.reverse();
      for(const e of m.entities){e.fields.reverse();e.indexes.reverse();e.constraints.reverse();}
    });
    expect(reordered).toEqual(a);
    const b=withModel(m=>{const fk=m.entities[1].constraints.find(c=>c.kind==="foreign_key")!;fk.columns.reverse();fk.referencedColumns!.reverse();});
    expect(fingerprint(b).sha256).not.toBe(fingerprint(a).sha256);
    const field=withModel(m=>{m.entities[1].fields.find(f=>f.name==="total")!.type="numeric(14,2)";});
    expect(fingerprint(field).sha256).not.toBe(fingerprint(a).sha256);
  });

  it("excludes raw SQL/defaults/predicates/comments/enum values/samples and secrets from both report and structure hash",()=>{
    const a=withModel(()=>{});
    const b=withModel(m=>{
      m.database="postgres://secret_user:SECRET_VALUE@example.invalid/database";
      m.version="RAW_VERSION_TEXT";m.sourceMetadata.importedAt="SECRET_TIMESTAMP";
      m.entities[0].comment="SECRET_COMMENT";m.entities[0].metadata={password:"SECRET_VALUE",pgRelationOid:"123"};
      m.entities[0].rowEstimate=999;m.entities[0].fields[0].defaultValue="SECRET_SQL_DEFAULT";
      m.entities[0].fields[0].sampleValues=[{secret:"SECRET_ROW"}];
      m.entities[1].indexes[0].predicate="SECRET_SQL_PREDICATE";m.entities[1].indexes[0].definition="SECRET_SQL_DEFINITION";
      m.entities[1].constraints[0].definition="SECRET_SQL_CONSTRAINT";
      m.catalog={namespaces:[],enums:[{namespace:"auth",name:"status",values:["SECRET_ENUM"]}]};
    });
    expect(b).toEqual(a);
    expect(JSON.stringify(b)).not.toMatch(/SECRET_|postgres:\/\/|RAW_VERSION_TEXT/);
  });

  it("represents known expression indexes without their raw expression text, and refuses malformed omissions",()=>{
    const change=(expr:string)=>withModel(m=>{const i=m.entities[1].indexes[0];i.expression=true;i.columns=[expr];});
    const a=change("SECRET_EXPRESSION(x)"),b=change("OTHER_SQL(x)");
    expect(fingerprint(a).unmappedExpressionIndexes).toBe(1);
    expect(fingerprint(a).sha256).toEqual(fingerprint(b).sha256);
    expect(a.coverage.status).toBe("reported_limits");
    expect(JSON.stringify(a)).not.toMatch(/SECRET_EXPRESSION|OTHER_SQL/);
    expect(withModel(m=>{const i=m.entities[1].indexes[0];i.expression=true;i.columns=[null as unknown as string];}).fingerprint)
      .toMatchObject({status:"unavailable",reason:"invalid_structure"});
  });

  it("refuses duplicate/unsupported malformed identities and bounds with no partial hash or unsafe labels",()=>{
    const cases:[((m:Model)=>void),string][]=[
      [m=>m.entities.push(clone(m.entities[0])),"ambiguous_identity"],
      [m=>m.entities[0].fields[0].name="SECRET\nSQL","unsupported_metadata"],
      [m=>m.entities[0].fields[0].type="text; SELECT SECRET","unsupported_metadata"],
      [m=>m.entities[0].fields[0].nullable="false" as unknown as boolean,"invalid_structure"],
      [m=>m.entities[1].indexes[0].columns=["missing"],"invalid_structure"],
      [m=>m.relationships[0].toColumns=["missing","account_id"],"invalid_structure"],
      [m=>{m.entities[1].constraints.find(c=>c.kind==="foreign_key")!.referencedEntity="external.missing";m.catalog={namespaces:[],excludedNamespaces:["external"]};},"invalid_structure"],
      [m=>m.relationships[0].toEntity="external.missing","invalid_structure"],
      [m=>m.schemaModelVersion="SECRET_VERSION","unrecognized_model_version"],
      [m=>m.entities=Array(CAPTURE_FINGERPRINT_LIMITS.entities+1).fill(m.entities[0]),"structure_limit"],
      [m=>m.namespaces=["auth","sales","public","SECRET\nNAMESPACE"],"unsupported_metadata"],
    ];
    for(const [fn,reason] of cases){
      const r=withModel(fn);expect(r.fingerprint).toEqual({status:"unavailable",profile:"postgres-structure-subset/1",reason});
      expect(r.coverage.status).toBe("reported_limits");expect(JSON.stringify(r)).not.toContain("SECRET");
    }
    const r=withModel(m=>{m.catalog={namespaces:[],excludedNamespaces:Array.from({length:80},(_,i)=>`excluded_${i}`)};});
    expect(r.coverage.excluded).toMatchObject({state:"limited",count:80,notShown:48});
    expect(r.coverage.excluded.labels).toHaveLength(32);
    expect(JSON.stringify(r).length).toBeLessThan(CAPTURE_FINGERPRINT_LIMITS.receiptBytes);
  });
});
