import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";
const m=vi.hoisted(()=>({drizzle:vi.fn(),decrypt:vi.fn(),execute:vi.fn(),pool:vi.fn()}));
vi.mock("drizzle-orm/node-postgres",()=>({drizzle:m.drizzle}));
vi.mock("pg",()=>({Pool:class{constructor(...args:unknown[]){m.pool(...args);}on(){}}}));
vi.mock("@/lib/secrets",()=>({decryptCredentials:m.decrypt}));
vi.mock("../src/lib/ask-data-live-postgres",()=>({executeApprovedCount:m.execute}));
import { auditLogs } from "../src/db/schema";
import { parseSqlDdl } from "../src/lib/dsl";
import { readLiveConfig,scanBinding,prepareCount,signReview,type ApprovedTarget,type CapturedScope,type LiveConfig } from "../src/lib/ask-data-live-policy";
import { reviewLiveCount,runLiveCount } from "../src/lib/ask-data-live-service";

const uid=(n:number)=>`00000000-0000-4000-a000-${String(n).padStart(12,"0")}`;
const target:ApprovedTarget={projectId:uid(1),storeId:uid(2),connectionId:uid(3),credentialRef:`local-kms:${uid(4)}`,host:"db.fixture.test",address:"127.0.0.1",port:5432,database:"ask_fixture",username:"ask_reader",tables:["sales.orders"]};
const actor={id:uid(7),email:"owner@fixture.test",name:"Owner"};
const model=parseSqlDdl("CREATE TABLE sales.orders (id integer);","ask_fixture","postgres").model;
model.entities[0].metadata={pgRelationOid:"12345",pgRelationKind:"r"};
const credentials={host:target.host,port:target.port,database:target.database,username:target.username,password:"fixture-secret",sslMode:"require"};
const conn={id:target.connectionId,projectId:target.projectId,secretRef:target.credentialRef,secretCiphertext:"cipher",engine:"postgres",host:target.host,port:target.port,database:target.database,username:target.username,sslMode:"require",status:"created",purpose:"ask_data_count",readOnly:true};
const base=():CapturedScope=>({scope:{projectId:target.projectId,scanId:uid(5),versionId:uid(6),entityId:model.entities[0].id},actorId:actor.id,role:"owner",demo:false,
  scan:{id:uid(5),projectId:target.projectId,dataStoreId:target.storeId,connectionId:target.connectionId,engine:"postgres",source:"introspection",status:"completed",finishedAt:new Date(Date.now()-1000),liveAnalysisBinding:scanBinding(target,conn)},
  version:{id:uid(6),projectId:target.projectId,scanId:uid(5),engine:"postgres",model},store:{id:target.storeId,projectId:target.projectId,connectionId:conn.id,databaseName:target.database,engine:"postgres"},conn:{...conn},latestScanId:uid(5)});
let captured:CapturedScope, config:LiveConfig, calls:string[], quota:unknown[], lock:boolean, inserted:boolean, auditFailure:boolean, updates:unknown[];
function select(fields:Record<string,unknown>){
  let table:unknown;
  function rows(){
    if(fields.scan)return [{scan:captured.scan,version:captured.version,conn:captured.conn,store:captured.store,role:captured.role,orgSlug:captured.demo?"demo-test":"workspace-test"}];
    if(table===auditLogs)return quota;
    return [{id:captured.latestScanId}];
  }
  const b={from:(t:unknown)=>{table=t;return b;},innerJoin:()=>b,where:()=>b,orderBy:()=>b,limit:()=>b,for:()=>Promise.resolve(rows()),then:(resolve:(v:unknown)=>unknown,reject:(e:unknown)=>unknown)=>Promise.resolve(rows()).then(resolve,reject)};
  return b;
}
const tx={select,execute:async()=>({rows:[{locked:lock}]})};
const fakeDb={select,transaction:async(fn:(x:typeof tx)=>Promise<unknown>)=>fn(tx),
  insert:()=>({values:(value:unknown)=>{calls.push("intent");updates.push(value);if(auditFailure)throw Error("audit down");return {onConflictDoNothing:()=>({returning:async()=>inserted?[{id:"nonce"}]:[]})};}}),
  update:()=>({set:(value:unknown)=>{calls.push("outcome");updates.push(value);return {where:()=>({returning:async()=>[{id:"nonce"}]})};}})};
function signed(){
  const clean=base(),plan=prepareCount(target,clean);
  return signReview(config.reviewSecret,actor.id,clean.scope,plan.fingerprint).token;
}
beforeEach(()=>{
  captured=base();calls=[];quota=[];lock=true;inserted=true;auditFailure=false;updates=[];
  vi.stubEnv("DATABASE_URL","postgres://app:password@127.0.0.1:5432/architect_meta");
  vi.stubEnv("DB_ARCHITECT_ASK_DATA_LIVE","true");vi.stubEnv("DB_ARCHITECT_ASK_DATA_TARGET",JSON.stringify(target));
  vi.stubEnv("DB_ARCHITECT_ASK_DATA_REVIEW_SECRET","synthetic-only-test-review-secret-1234567");vi.stubEnv("DB_ARCHITECT_HOST_ALLOWLIST","127.0.0.1");
  config=readLiveConfig()!;m.drizzle.mockReturnValue(fakeDb);m.decrypt.mockClear();m.decrypt.mockReturnValue(credentials);m.execute.mockReset();
  m.execute.mockImplementation(async()=>{calls.push("source");return "987654321";});
});
afterEach(()=>vi.unstubAllEnvs());
describe("live count orchestration",()=>{
  it("rejects role, wrong project/store/version, legacy/revoked binding without decrypting or dispatching",async()=>{
    for(const edit of [(c:CapturedScope)=>{c.role="viewer";},(c:CapturedScope)=>{c.demo=true;},(c:CapturedScope)=>{c.store.connectionId=uid(99);},(c:CapturedScope)=>{c.version.id=uid(99);},(c:CapturedScope)=>{c.scan.liveAnalysisBinding=null;},(c:CapturedScope)=>{c.conn.purpose="architecture";},(c:CapturedScope)=>{c.latestScanId=uid(99);}]) {
      captured=base();edit(captured);await expect(reviewLiveCount(config,base().scope,actor)).rejects.toThrow();
    }
    await expect(reviewLiveCount(config,{...base().scope,projectId:uid(99)},actor)).rejects.toThrow();
    expect(m.decrypt).not.toHaveBeenCalled();expect(m.execute).not.toHaveBeenCalled();
  });
  it("reviews without dispatch; commits durable intent before source and outcome after, never persists count or SQL",async()=>{
    const preview=await reviewLiveCount(config,captured.scope,actor);
    expect(preview.sql).toContain('FROM ONLY "sales"."orders"');expect(m.execute).not.toHaveBeenCalled();
    const result=await runLiveCount(config,preview.token,actor);
    expect(result.count).toBe("987654321");expect(calls).toEqual(["intent","source","outcome"]);
    expect(JSON.stringify(updates)).not.toMatch(/987654321|SELECT|fixture-secret|cipher|review-token/);
  });
  it("lock, quota, duplicate nonce, and failed durable audit refuse before dispatch",async()=>{
    lock=false;await expect(runLiveCount(config,signed(),actor)).rejects.toThrow(/busy/);
    lock=true;quota=Array(6).fill({id:"prior"});await expect(runLiveCount(config,signed(),actor)).rejects.toThrow(/busy/);
    quota=[];inserted=false;await expect(runLiveCount(config,signed(),actor)).rejects.toThrow(/already used/);
    inserted=true;auditFailure=true;await expect(runLiveCount(config,signed(),actor)).rejects.toThrow(/audited/);
    expect(m.execute).not.toHaveBeenCalled();
  });
  it("scope changed after observation suppresses result and records only stable failed outcome",async()=>{
    m.execute.mockImplementationOnce(async()=>{calls.push("source");captured.latestScanId=uid(99);return "987654321";});
    await expect(runLiveCount(config,signed(),actor)).rejects.toThrow(/changed/);
    expect(calls).toEqual(["intent","source","outcome"]);
    expect(JSON.stringify(updates)).toContain('"status":"failed"');expect(JSON.stringify(updates)).not.toContain("987654321");
  });
});
