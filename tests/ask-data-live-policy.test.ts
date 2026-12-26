import { describe,expect,it } from "vitest";
import { parseSqlDdl } from "../src/lib/dsl";
import { readLiveConfig,parseLiveRequest,approvedCredentials,prepareCount,scanBinding,signReview,openReview,hasExplicitLiveSession,MAX_SCAN_AGE_MS,type CapturedScope,type ApprovedTarget,type ConnectionIdentity } from "../src/lib/ask-data-live-policy";

const uuid=(n:number)=>`00000000-0000-4000-a000-${String(n).padStart(12,"0")}`;
const target:ApprovedTarget={projectId:uuid(1),storeId:uuid(2),connectionId:uuid(3),credentialRef:`local-kms:${uuid(4)}`,host:"db.fixture.test",address:"127.0.0.1",port:5432,database:"ask_fixture",username:"ask_reader",tables:["sales.orders"]};
const env={NODE_ENV:"test",DATABASE_URL:"postgres://app:password@127.0.0.1:5432/architect_meta",DB_ARCHITECT_ASK_DATA_LIVE:"true",DB_ARCHITECT_ASK_DATA_TARGET:JSON.stringify(target),DB_ARCHITECT_ASK_DATA_REVIEW_SECRET:"test-fixture-secret-not-production-1234567890",DB_ARCHITECT_HOST_ALLOWLIST:"127.0.0.1"} as NodeJS.ProcessEnv;
const model=parseSqlDdl("CREATE TABLE sales.orders (id integer PRIMARY KEY);","ask_fixture","postgres").model;
const entity=model.entities[0];entity.metadata.pgRelationOid="18430";entity.metadata.pgRelationKind="r";
const conn:ConnectionIdentity={id:target.connectionId,projectId:target.projectId,secretRef:target.credentialRef,secretCiphertext:"opaque-ciphertext",engine:"postgres",host:target.host,port:target.port,database:target.database,username:target.username,sslMode:"require",status:"created",purpose:"ask_data_count",readOnly:true};
const credentials={host:target.host,port:target.port,database:target.database,username:target.username,sslMode:"require",password:"fixture-password"};
function captured():CapturedScope{
  const scanId=uuid(5),versionId=uuid(6);
  return {scope:{projectId:target.projectId,scanId,versionId,entityId:entity.id},actorId:uuid(7),latestScanId:scanId,role:"owner",demo:false,
    scan:{id:scanId,projectId:target.projectId,dataStoreId:target.storeId,connectionId:target.connectionId,engine:"postgres",source:"introspection",status:"completed",finishedAt:new Date(Date.now()-1000),liveAnalysisBinding:scanBinding(target,conn)},
    version:{id:versionId,projectId:target.projectId,scanId,engine:"postgres",model:structuredClone(model)},
    store:{id:target.storeId,projectId:target.projectId,engine:"postgres",connectionId:target.connectionId,databaseName:target.database},conn:{...conn}};
}
describe("live count strict operator policy",()=>{
  it("defaults off and strictly pins a single approved destination rather than accepting host input",()=>{
    expect(readLiveConfig({...env,DB_ARCHITECT_ASK_DATA_LIVE:"false"})).toBeNull();
    expect(readLiveConfig(env)?.target).toEqual(target);
    for(const edit of [{address:"169.254.169.254"},{address:"::ffff:127.0.0.1"},{address:"0.0.0.0"},{address:"224.0.0.2"},{host:"metadata.google.internal"},{host:"127.0.0.1"},{port:0},{database:"architect_meta"},{tables:["sales.orders;DROP"]},{tables:["sales.orders","sales.orders"]},{extra:true}]){
      expect(readLiveConfig({...env,DB_ARCHITECT_ASK_DATA_TARGET:JSON.stringify({...target,...edit})})).toBeNull();
    }
    expect(readLiveConfig({...env,DB_ARCHITECT_HOST_ALLOWLIST:""})).toBeNull();
    expect(readLiveConfig({...env,DB_ARCHITECT_ASK_DATA_REVIEW_SECRET:"short"})).toBeNull();
  });
  it("rejects client-supplied SQL, expressions, names, host, missing consent and malformed IDs",()=>{
    const scope=captured().scope;
    expect(parseLiveRequest({action:"review",scope})).toEqual({action:"review",scope});
    for(const body of [{action:"review",scope,sql:"SELECT * FROM users"},{action:"review",scope:{...scope,entityId:"sales.orders"}},{action:"review",scope:{...scope,fieldId:"x"}},{action:"run",token:"example",consent:false},{action:"run",token:"example"},{action:"run",token:"example",consent:true,sql:"SELECT 1"},{action:"review",scope:{...scope,projectId:"not-a-uuid"}}])expect(()=>parseLiveRequest(body)).toThrow();
  });
  it("requires a real explicit session header; cookie and tab-separated Bearer are not enough",()=>{
    expect(hasExplicitLiveSession(new Headers({cookie:"dba_session=abc"}))).toBe(false);
    expect(hasExplicitLiveSession(new Headers({authorization:`Bearer\t${"a".repeat(43)}`}))).toBe(false);
    expect(hasExplicitLiveSession(new Headers({authorization:`Bearer ${"a".repeat(43)}`}))).toBe(true);
    expect(hasExplicitLiveSession(new Headers({"x-dba-session":"a".repeat(43)}))).toBe(true);
  });
  it("rejects non-dedicated, altered, revoked, unapproved credentials before dispatch",()=>{
    expect(approvedCredentials(target,conn,credentials).host).toBe(target.host);
    for(const edit of [{purpose:"architecture"},{status:"revoked"},{secretRef:"changed"},{host:"other.fixture.test"},{sslMode:"prefer"},{readOnly:false},{database:"other"}])
      expect(()=>approvedCredentials(target,{...conn,...edit},credentials)).toThrow();
    expect(()=>approvedCredentials(target,conn,{...credentials,host:"other.fixture.test"})).toThrow();
  });
  it("generates one fixed exact count of one server-approved relation with captured OID",()=>{
    const plan=prepareCount(target,captured());
    expect(plan.sql).toBe('SELECT pg_catalog.count(*)::pg_catalog.text AS row_count\nFROM ONLY "sales"."orders";');
    expect(plan.oid).toBe("18430");
  });
  it("fails closed for cross-tenant, wrong role, demo, stale/partial/legacy or mismatched scope, rotation, unsafe/ambiguous objects",()=>{
    const changes:Array<(c:CapturedScope)=>void>=[
      c=>{c.role="developer";},c=>{c.role="viewer";},c=>{c.demo=true;},c=>{c.scope.projectId=uuid(90);},
      c=>{c.scan.projectId=uuid(90);},c=>{c.scan.connectionId=uuid(90);},c=>{c.scan.dataStoreId=uuid(90);},
      c=>{c.version.id=uuid(90);},c=>{c.version.scanId=uuid(90);},c=>{c.version.projectId=uuid(90);},
      c=>{c.store.connectionId=uuid(90);},c=>{c.store.projectId=uuid(90);},c=>{c.store.databaseName="other";},
      c=>{c.conn.secretRef="rotated";},c=>{c.conn.secretCiphertext="rotated";},c=>{c.conn.purpose="architecture";},
      c=>{c.scan.source="upload";},c=>{c.scan.status="partial";},c=>{c.scan.liveAnalysisBinding=null;},c=>{c.latestScanId=uuid(90);},
      c=>{c.scan.finishedAt=new Date(Date.now()-MAX_SCAN_AGE_MS-1);},c=>{c.version.model.database="other";},
      c=>{c.version.model.entities[0].metadata.pgRelationKind="p";},c=>{delete c.version.model.entities[0].metadata.pgRelationOid;},
      c=>{c.version.model.entities.push(c.version.model.entities[0]);},c=>{c.version.model.entities[0].shortName='orders"; DROP';},
      c=>{c.scope.entityId="a".repeat(16);},
    ];
    for(const change of changes){const c=captured();change(c);expect(()=>prepareCount(target,c)).toThrow();}
  });
  it("signs time-limited reviews to exact actor, scope and plan; tampering/refreshed actor/expired refused",()=>{
    const c=captured(),time=Date.now(),secret=env.DB_ARCHITECT_ASK_DATA_REVIEW_SECRET!;
    const plan=prepareCount(target,c,time);
    const signed=signReview(secret,c.actorId,c.scope,plan.fingerprint,time);
    expect(openReview(secret,signed.token,c.actorId,time).scope).toEqual(c.scope);
    expect(()=>openReview(secret,signed.token,uuid(9),time)).toThrow();
    expect(()=>openReview(secret,signed.token,c.actorId,signed.expiresAt)).toThrow();
    expect(()=>openReview(secret,"x"+signed.token,c.actorId,time)).toThrow();
    expect(()=>openReview("different",signed.token,c.actorId,time)).toThrow();
  });
});
