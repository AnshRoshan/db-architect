import { beforeEach,describe,expect,it,vi } from "vitest";
import { NextResponse } from "next/server";
const mocks=vi.hoisted(()=>({user:vi.fn(),auth:vi.fn(),detail:vi.fn(),apiError:vi.fn()}));
vi.mock("@/lib/auth",()=>({requireUser:mocks.user,requireScan:mocks.auth,apiError:mocks.apiError}));
vi.mock("@/lib/scan",()=>({getScanDetail:mocks.detail}));
import { parseSqlDdl } from "../src/lib/dsl";
import { POST } from "../src/app/api/v1/diffs/route";
const source="source",target="target",project="project";
const before=parseSqlDdl("CREATE TABLE public.users(id integer PRIMARY KEY, name text);\nCREATE TABLE public.orders(id integer PRIMARY KEY, user_id integer REFERENCES public.users(id));","fixture","postgres").model;
const after=parseSqlDdl("CREATE TABLE public.users(id integer PRIMARY KEY, name varchar(30));\nCREATE TABLE public.orders(id integer PRIMARY KEY, user_id integer REFERENCES public.users(id));","fixture","postgres").model;
const detail=(id:string)=>{
  const model=structuredClone(id===source?before:after);
  model.entities[0].metadata={secret:"PRIVATE_MODEL_MARKER"};
  model.entities[0].fields[0].sampleValues=["PRIVATE_SAMPLE_MARKER"];
  return {scan:{id,projectId:project,dataStoreId:"store",engine:"postgres",status:"completed"},version:{id:`v-${id}`,scanId:id,projectId:project,engine:"postgres",model,label:`Fixture ${id}`,version:id===source?1:2},store:{id:"store",engine:"postgres",name:"Fixture store"}};
};
const req=(body:unknown={projectId:project,sourceScanId:source,targetScanId:target})=>new Request("http://127.0.0.1/api/v1/diffs",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
beforeEach(()=>{
  vi.resetAllMocks();
  mocks.user.mockResolvedValue({id:"user"});
  mocks.auth.mockResolvedValue({project:{id:project},role:"viewer"});
  mocks.detail.mockImplementation(async(id:string)=>detail(id));
  mocks.apiError.mockImplementation((e:Error&{status?:number})=>NextResponse.json({error:e.message},{status:e.status??500}));
});
describe("existing Compare route impact scope",()=>{
  it("authorizes both reads before loading existing details and returns only additional minimized review",async()=>{
    const r=await POST(req());expect(r.status).toBe(200);expect(r.headers.get("cache-control")).toBe("no-store, private");
    expect(mocks.auth.mock.calls).toEqual([[source,"read"],[target,"read"]]);
    expect(mocks.detail.mock.calls).toEqual([[source],[target]]);
    const body=await r.json();
    expect(body.diff.changes).toEqual(expect.arrayContaining([expect.objectContaining({entity:"public.users",kind:"alter_field"})]));
    expect(body.impactReview).toMatchObject({status:"ready",scope:{projectId:project,source:{scanId:source},target:{scanId:target}},groups:[{name:"public.users",before:{status:"ready",directCount:1},after:{status:"ready",directCount:1}}]});
    expect(JSON.stringify(body.impactReview)).not.toMatch(/PRIVATE_|sampleValues|metadata|defaultValue|riskReason/);
    expect(body).not.toHaveProperty("sourceModel");expect(body).not.toHaveProperty("targetModel");
    // Older callers that omit projectId still get the same existing diff.
    expect((await POST(req({sourceScanId:source,targetScanId:target}))).status).toBe(200);
  });
  it("canonicalizes uppercase UUID spellings before exact persisted-ID checks",async()=>{
    const project="aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",source="bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb",target="cccccccc-cccc-4ccc-cccc-cccccccccccc";
    mocks.auth.mockResolvedValue({project:{id:project},role:"viewer"});
    mocks.detail.mockImplementation(async(id:string)=>{
      const d=detail(id===source?"source":"target");
      return {...d,scan:{...d.scan,id,projectId:project},version:{...d.version,scanId:id,projectId:project}};
    });
    const response=await POST(req({projectId:project.toUpperCase(),sourceScanId:source.toUpperCase(),targetScanId:target.toUpperCase()}));
    expect(response.status).toBe(200);
    expect(mocks.auth.mock.calls).toEqual([[source,"read"],[target,"read"]]);
    expect((await response.json()).impactReview).toMatchObject({status:"ready",selection:{projectId:project,sourceScanId:source,targetScanId:target}});
  });
  it("refuses unauthorized, crossed or mismatched selected projects before reading any capture data",async()=>{
    mocks.auth.mockResolvedValueOnce({project:{id:"other"}});
    expect((await POST(req())).status).toBe(400);expect(mocks.detail).not.toHaveBeenCalled();
    expect((await POST(req({projectId:"other",sourceScanId:source,targetScanId:target}))).status).toBe(400);expect(mocks.detail).not.toHaveBeenCalled();
    mocks.auth.mockRejectedValueOnce(Object.assign(new Error("Forbidden"),{status:403}));
    expect((await POST(req())).status).toBe(403);expect(mocks.detail).not.toHaveBeenCalled();
    mocks.user.mockRejectedValueOnce(Object.assign(new Error("Unauthorized"),{status:401}));
    expect((await POST(req())).status).toBe(401);expect(mocks.detail).not.toHaveBeenCalled();
  });
  it("checks loaded scan/version linkage before returning diff or review",async()=>{
    for(const altered of [
      {...detail(source),scan:{...detail(source).scan,projectId:"different"}},
      {...detail(source),scan:{...detail(source).scan,id:"different"}},
      {...detail(source),version:{...detail(source).version,projectId:"different"}},
      {...detail(source),version:{...detail(source).version,scanId:"different"}},
    ]){
      mocks.detail.mockResolvedValueOnce(altered);
      const r=await POST(req());expect(r.status).toBe(409);const data=await r.json();expect(data).not.toHaveProperty("diff");expect(data).not.toHaveProperty("impactReview");
    }
  });
  it("leaves the existing diff available when cross-store or non-terminal capture impact is unavailable",async()=>{
    const d=detail(source);
    mocks.detail.mockResolvedValueOnce({...d,scan:{...d.scan,dataStoreId:"other"},store:{...d.store,id:"other"}});
    const cross=await POST(req());expect(cross.status).toBe(200);const c=await cross.json();expect(c.diff.changes.length).toBeGreaterThan(0);expect(c.impactReview).toMatchObject({status:"unavailable",reason:"different_store"});
    mocks.detail.mockResolvedValueOnce({...d,store:null});
    const missing=await POST(req());expect(missing.status).toBe(200);expect((await missing.json()).impactReview).toMatchObject({status:"unavailable",reason:"capture_scope"});
    mocks.detail.mockResolvedValueOnce({...d,scan:{...d.scan,status:"analyzing"}});
    const pending=await POST(req());expect(pending.status).toBe(200);expect((await pending.json()).impactReview).toMatchObject({status:"unavailable",reason:"capture_scope"});
  });
});
