import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";
import { NextResponse } from "next/server";

const marker="SYNTHETIC_LEGACY_URI_SECRET";
const id="00000000-0000-4000-a000-000000000001", projectId="00000000-0000-4000-a000-000000000002";
const uri=`mongodb://fixture:${marker}@127.0.0.1:27017/fixture?authSource=admin`;
const malformed=`mongodb://fixture:${marker}`;
const state=vi.hoisted(()=>({rows:[] as Record<string,unknown>[],insert:vi.fn(),update:vi.fn(),encrypt:vi.fn(),decrypt:vi.fn(),audit:vi.fn(),apiError:vi.fn(),detail:vi.fn(),persist:vi.fn()}));
vi.mock("@/db",()=>({
  db:{
    select:()=>({from:()=>({where:()=>({limit:async()=>state.rows,orderBy:()=>({limit:async()=>state.rows})})})}),
    insert:()=>({values:(v:Record<string,unknown>)=>{state.insert(v);return {returning:async()=>[{id:"created",createdAt:null,lastTestResult:null,lastTestedAt:null,...v}]};}}),
    update:()=>({set:(v:Record<string,unknown>)=>{state.update(v);return {where:()=>{const out=[{...state.rows[0],...v}];return {returning:async()=>out,then:(resolve:(v:unknown)=>unknown,reject:(e:unknown)=>unknown)=>Promise.resolve(out).then(resolve,reject)};}};}}),
  }
}));
vi.mock("@/lib/auth",()=>{
  class HttpError extends Error {constructor(public status:number,message:string){super(message);}}
  return {HttpError,requireUser:async()=>({id:"user",email:"synthetic@test.invalid"}),requireProject:async()=>({project:{id:"00000000-0000-4000-a000-000000000002"},role:"owner",organization:{slug:"fixture"}}),
    requireScan:async()=>({project:{id:"00000000-0000-4000-a000-000000000002"},role:"owner"}),apiError:(e:Error&{status?:number})=>{state.apiError(e);return NextResponse.json({error:e.message},{status:e.status??500});}};
});
vi.mock("@/lib/secrets",()=>({encryptCredentials:state.encrypt,decryptCredentials:state.decrypt}));
vi.mock("@/lib/server",()=>({audit:state.audit}));
vi.mock("@/lib/scan",()=>({getScanDetail:state.detail,persistScan:state.persist}));
import { MongoClient } from "mongodb";
import { getAdapter } from "../src/lib/connectors";
import { mongoPublicMetadata } from "../src/lib/mongo-privacy";
import { parseMongoJson } from "../src/lib/dsl";
import { FIXTURE_COMMERCE_MONGO_JSON } from "../src/lib/fixtures-polyglot";
import { GET as getConnections,POST as createConnection,PATCH as patchConnection } from "../src/app/api/v1/connections/route";
import { POST as testConnection } from "../src/app/api/v1/connections/test/route";
import { POST as discover } from "../src/app/api/v1/connections/schemas/route";
import { POST as scan } from "../src/app/api/v1/scans/route";
import { POST as transform } from "../src/app/api/v1/transform/route";

const rawRow=()=>({
  id,projectId,name:"Fixture Mongo",engine:"mongodb",host:uri,port:1234,database:"fixture",username:marker,
  maskedConnection:uri,status:"error",purpose:"architecture",readOnly:true,schemaSelection:"",sslMode:"prefer",
  secretCiphertext:"encrypted-fixture",secretRef:"fixture-ref",lastTestedAt:null,createdAt:null,
  lastTestResult:{ok:false,latencyMs:3,error:uri,version:marker,unknown:{uri},cause:{message:marker}},
});
const req=(body:unknown,method="POST")=>new Request("http://127.0.0.1/api/v1/connections",{method,headers:{"content-type":"application/json"},body:JSON.stringify(body)});
const noMarker=(v:unknown)=>expect(JSON.stringify(v)).not.toContain(marker);
beforeEach(()=>{
  vi.clearAllMocks();
  state.rows=[rawRow()];
  state.encrypt.mockReturnValue({secretCiphertext:"encrypted-new",secretRef:"new-ref"});
  state.decrypt.mockReturnValue({uri,database:"fixture",sampleSize:10});
  state.audit.mockResolvedValue(undefined);
  state.detail.mockResolvedValue({version:{model:parseMongoJson(FIXTURE_COMMERCE_MONGO_JSON,"commerce_content").model}});
  vi.spyOn(MongoClient.prototype,"connect").mockRejectedValue(new Error(uri));
  vi.spyOn(MongoClient.prototype,"close").mockResolvedValue(undefined);
});
afterEach(()=>vi.restoreAllMocks());

describe("MongoDB API privacy boundaries (synthetic)",()=>{
  it("redacts legacy public metadata and arbitrary old test result fields without decrypting, writing or changing SQL metadata",async()=>{
    const sql={...rawRow(),id:"sql",engine:"postgres",host:"db.example.test",port:5432,username:"fixture",maskedConnection:"postgresql://fixture:***@db.example.test/fixture",lastTestResult:{ok:true,latencyMs:4}};
    state.rows.push(sql);
    const res=await getConnections(new Request(`http://127.0.0.1/api/v1/connections?projectId=${projectId}`));
    const out=await res.json();expect(res.status).toBe(200);noMarker(out);
    expect(out.connections[0]).toMatchObject({...mongoPublicMetadata(),database:"fixture",lastTestResult:{ok:false,latencyMs:3,error:expect.stringContaining("MongoDB operation failed")},hasCredentials:true});
    expect(out.connections[0]).not.toHaveProperty("secretCiphertext");expect(out.connections[0]).not.toHaveProperty("secretRef");
    expect(out.connections[1]).toMatchObject({host:sql.host,port:sql.port,username:sql.username,maskedConnection:sql.maskedConnection,lastTestResult:sql.lastTestResult});
    expect(state.decrypt).not.toHaveBeenCalled();expect(state.update).not.toHaveBeenCalled();
  });
  it("rejects malformed or non-string create/rotate URI before encryption/write, saves valid URI only in the encrypted envelope",async()=>{
    for(const bad of [malformed,[uri],`mongodb://user:${marker}%00@localhost?authMechanism=PLAIN`]){
      const invalid=await createConnection(req({projectId,engine:"mongodb",uri:bad,database:"fixture"}));
      expect(invalid.status).toBe(400);noMarker(await invalid.json());
    }
    const invalidRotate=await patchConnection(req({connectionId:id,uri:malformed},"PATCH"));
    expect(invalidRotate.status).toBe(400);noMarker(await invalidRotate.json());
    expect(state.encrypt).not.toHaveBeenCalled();expect(state.insert).not.toHaveBeenCalled();expect(state.update).not.toHaveBeenCalled();
    const created=await createConnection(req({projectId,name:"Fixture",engine:"mongodb",uri,database:"fixture"}));
    expect(created.status).toBe(201);noMarker(await created.json());noMarker(state.insert.mock.calls[0][0]);
    expect(state.insert.mock.calls[0][0]).toMatchObject({...mongoPublicMetadata(),secretCiphertext:"encrypted-new"});
    expect(state.encrypt).toHaveBeenCalledWith(expect.objectContaining({uri,database:"fixture"}));
    const rotated=await patchConnection(req({connectionId:id,uri},"PATCH"));
    expect(rotated.status).toBe(200);noMarker(await rotated.json());noMarker(state.update.mock.calls[0][0]);
    expect(state.update.mock.calls[0][0]).toMatchObject({...mongoPublicMetadata(),lastTestResult:null,lastTestedAt:null,secretCiphertext:"encrypted-new"});
    expect(MongoClient.prototype.connect).not.toHaveBeenCalled();
  });
  it("allowlists and sanitizes even unexpected adapter fields before saved status persistence and API response",async()=>{
    const adapter=getAdapter("mongodb");
    vi.spyOn(adapter,"test").mockResolvedValue({ok:false,latencyMs:12,error:uri,version:marker,extra:{cause:marker}} as never);
    const res=await testConnection(req({connectionId:id}));
    expect(res.status).toBe(200);noMarker(await res.json());
    const patch=state.update.mock.calls[0][0];noMarker(patch);
    expect(patch).toMatchObject({...mongoPublicMetadata(),status:"error",lastTestResult:{ok:false,latencyMs:12,error:expect.stringContaining("MongoDB operation failed")}});
    expect(patch.lastTestResult).not.toHaveProperty("version");
    noMarker(state.audit.mock.calls);
    vi.mocked(adapter.test).mockRejectedValueOnce(new Error(uri));
    const unexpected=await testConnection(req({connectionId:id}));
    expect(unexpected.status).toBe(200);noMarker(await unexpected.json());noMarker(state.update.mock.calls[1][0]);
    expect(state.apiError).not.toHaveBeenCalled();
  });
  it("testing revoked Mongo credentials remains refused without rewriting the revoked connection",async()=>{
    state.rows=[{...rawRow(),status:"revoked",secretCiphertext:null}];
    const response=await testConnection(req({connectionId:id}));
    expect(response.status).toBe(400);noMarker(await response.json());
    expect(state.update).not.toHaveBeenCalled();expect(state.decrypt).not.toHaveBeenCalled();
  });
  it("known Mongo adapter discovery/scan/transform failure branches never forward raw problem text",async()=>{
    const adapter=getAdapter("mongodb");
    vi.spyOn(adapter,"discover").mockRejectedValue(new Error(uri));
    vi.spyOn(adapter,"introspect").mockRejectedValue(new Error(uri));
    vi.spyOn(adapter,"sample").mockRejectedValue(new Error(uri));
    for(const response of [
      await discover(req({connectionId:id})),
      await scan(req({projectId,connectionId:id})),
      await discover(req({engine:"mongodb",uri,database:"fixture"})),
      await scan(req({projectId,engine:"mongodb",uri,database:"fixture"})),
      await transform(req({action:"preview",scanId:id,targetEngine:"postgres",source:"live",connectionId:id,consent:true})),
    ]) {
      expect(response.status).toBe(502);
      const result=await response.json();noMarker(result);expect(result.error).toContain("MongoDB operation failed");
    }
    expect(state.persist).not.toHaveBeenCalled();
    expect(adapter.sample).toHaveBeenCalled();
    expect(state.apiError.mock.calls.some(([e])=>String(e.message).includes("MongoDB operation failed")&&e.cause===undefined)).toBe(true);
    expect(state.apiError.mock.calls.every(([e])=>!String(e.message).includes(marker))).toBe(true);
    expect(MongoClient.prototype.connect).not.toHaveBeenCalled();
  });
  it("malformed encrypted legacy payload errors are fixed before logging/response; saved revocation replaces display fields",async()=>{
    state.decrypt.mockImplementation(()=>{throw new SyntaxError(uri);});
    const tested=await testConnection(req({connectionId:id}));
    expect(tested.status).toBe(200);noMarker(await tested.json());noMarker(state.update.mock.calls[0][0]);
    for(const response of [
      await discover(req({connectionId:id})),
      await scan(req({projectId,connectionId:id})),
      await patchConnection(req({connectionId:id,uri},"PATCH")),
      await transform(req({action:"preview",scanId:id,targetEngine:"postgres",source:"live",connectionId:id,consent:true})),
    ]) {expect(response.status).toBeGreaterThanOrEqual(400);noMarker(await response.json());}
    expect(state.apiError.mock.calls.length).toBeGreaterThan(0);
    expect(state.apiError.mock.calls.every(([e])=>!String(e.message).includes(marker)&&e.cause===undefined)).toBe(true);
    const revoked=await patchConnection(req({connectionId:id,action:"revoke"},"PATCH"));
    expect(revoked.status).toBe(200);noMarker(await revoked.json());
    expect(state.update.mock.calls.at(-1)![0]).toMatchObject({...mongoPublicMetadata(),status:"revoked",secretCiphertext:null});
    expect(MongoClient.prototype.connect).not.toHaveBeenCalled();
  });
});
