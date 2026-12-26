import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";
const mock=vi.hoisted(()=>({readConfig:vi.fn(),requireUser:vi.fn(),review:vi.fn(),run:vi.fn()}));
vi.mock("@/lib/auth",()=>({HttpError:class extends Error{},requireUser:mock.requireUser}));
vi.mock("@/lib/ask-data-live-service",()=>({reviewLiveCount:mock.review,runLiveCount:mock.run}));
vi.mock("@/lib/ask-data-live-policy",async importOriginal=>{
  const actual=await importOriginal<typeof import("../src/lib/ask-data-live-policy")>();
  return {...actual,readLiveConfig:mock.readConfig};
});
import { POST } from "../src/app/api/v1/ask-data/live-count/route";
const scope={projectId:"00000000-0000-4000-a000-000000000001",scanId:"00000000-0000-4000-a000-000000000002",versionId:"00000000-0000-4000-a000-000000000003",entityId:"a".repeat(16)};
const req=(body:unknown,headers:Record<string,string>={authorization:`Bearer ${"a".repeat(43)}`})=>new Request("http://127.0.0.1/api/v1/ask-data/live-count",{method:"POST",headers:{"content-type":"application/json",...headers},body:JSON.stringify(body)});
beforeEach(()=>{vi.resetAllMocks();mock.readConfig.mockReturnValue({target:{},reviewSecret:"fixture"});mock.requireUser.mockResolvedValue({id:"actor",email:"owner@fixture.test"});mock.review.mockResolvedValue({kind:"review"});mock.run.mockResolvedValue({kind:"result",count:"5"});});
afterEach(()=>vi.restoreAllMocks());
describe("live count route admission",()=>{
  it("disabled config and cookie-only requests never call auth/dispatch",async()=>{
    mock.readConfig.mockReturnValueOnce(null);
    expect((await POST(req({action:"review",scope}))).status).toBe(403);
    expect((await POST(req({action:"review",scope},{cookie:"dba_session=only"}))).status).toBe(403);
    expect(mock.requireUser).not.toHaveBeenCalled();expect(mock.review).not.toHaveBeenCalled();expect(mock.run).not.toHaveBeenCalled();
  });
  it("rejects raw SQL, missing consent, unknown fields, oversize input",async()=>{
    for(const b of [{action:"review",scope,sql:"SELECT * FROM users"},{action:"run",token:"x",consent:false},{action:"review",scope:{...scope,field:"password"}},{action:"run",token:"a".repeat(5000),consent:true}]){
      expect((await POST(req(b))).status).toBe(400);
    }
    expect(mock.review).not.toHaveBeenCalled();expect(mock.run).not.toHaveBeenCalled();
  });
  it("blocks demo and only dispatches a structured review / approved consent run",async()=>{
    mock.requireUser.mockResolvedValueOnce({id:"demo",email:"demo@dbarchitect.local"});
    expect((await POST(req({action:"review",scope}))).status).toBe(403);
    expect(mock.review).not.toHaveBeenCalled();
    const r=await POST(req({action:"review",scope}));expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store, private");
    expect(mock.review).toHaveBeenCalledWith(expect.anything(),scope,{id:"actor",email:"owner@fixture.test"});
    expect(mock.run).not.toHaveBeenCalled();
    expect((await POST(req({action:"run",token:"review-token",consent:true}))).status).toBe(200);
    expect(mock.run).toHaveBeenCalledOnce();
  });
});
