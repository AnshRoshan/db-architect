// @vitest-environment node
import {beforeEach,describe,expect,it,vi} from "vitest";
const mocks=vi.hoisted(()=>({requireScan:vi.fn(),detail:vi.fn(),dbSelect:vi.fn(),config:vi.fn()}));
vi.mock("@/lib/auth",()=>({requireScan:mocks.requireScan,apiError:(e:{status?:number})=>Response.json({error:"Request rejected"},{status:e.status??403})}));
vi.mock("@/lib/scan",()=>({getScanDetail:mocks.detail}));
vi.mock("@/db",()=>({db:{select:mocks.dbSelect}}));
vi.mock("@/lib/ask-data-live-policy",()=>({readLiveConfig:mocks.config,scanBinding:vi.fn(),MAX_SCAN_AGE_MS:60_000}));
vi.mock("@/lib/diagram",()=>({safeRenderedDiagram:vi.fn()}));
import {GET} from "../src/app/api/v1/scans/[id]/route";
import {parseSqlDdl} from "@/lib/dsl";

const projectId="10000000-0000-4000-8000-000000000001",scanId="30000000-0000-4000-8000-000000000003",
  versionId="40000000-0000-4000-8000-000000000004",storeId="20000000-0000-4000-8000-000000000002",otherId="50000000-0000-4000-8000-000000000005";
const fixture=()=>{
  const model=parseSqlDdl("CREATE TABLE public.receipt_fixture (id integer PRIMARY KEY);","fixture","postgres").model;
  model.entities[0].comment="SECRET_RAW_NOTE";
  model.entities[0].fields[0].defaultValue="SECRET_RAW_DEFAULT";
  return {scan:{id:scanId,projectId,dataStoreId:storeId,source:"upload",engine:"postgres",status:"completed",liveAnalysisBinding:"SECRET_INTERNAL_BINDING"},
    version:{model,id:versionId,scanId,projectId,engine:"postgres",version:1},versionCount:1,
    store:{id:storeId,projectId,engine:"postgres",name:"Fixture"},project:{id:projectId},findings:[],layout:null,run:null};
};
const request=(id=scanId)=>GET(new Request(`http://localhost/api/v1/scans/${id}`),{params:Promise.resolve({id})});
beforeEach(()=>{
  vi.resetAllMocks();
  mocks.requireScan.mockResolvedValue({project:{id:projectId},role:"viewer",organization:{slug:"fixture"}});
  mocks.detail.mockResolvedValue(fixture());
  mocks.config.mockReturnValue(null);
  mocks.dbSelect.mockImplementation(()=>{throw new Error("unexpected metadata query");});
});

describe("authorized scan detail capture manifest",()=>{
  it("returns only bounded receipt projection as additive response after authorization, without another DB call",async()=>{
    const r=await request(scanId.toUpperCase());
    expect(r.status).toBe(200);expect(r.headers.get("cache-control")).toContain("no-store");
    const body=await r.json();
    expect(body.captureManifest).toMatchObject({status:"ready",scope:{projectId,scanId,versionId,storeId},fingerprint:{status:"available"},source:{method:"postgres_ddl_subset",producer:{source:"app_reported",contractVersion:1}}});
    expect(body.version.model.entities[0].comment).toBe("SECRET_RAW_NOTE"); // old authorized detail contract unchanged
    expect(JSON.stringify(body.captureManifest)).not.toMatch(/SECRET_|rawModel|credential|connectionId/);
    expect(JSON.stringify(body)).not.toContain("SECRET_INTERNAL_BINDING");expect(body).not.toHaveProperty("versionCount");
    expect(mocks.requireScan).toHaveBeenCalledBefore(mocks.detail);
    expect(mocks.detail).toHaveBeenCalledTimes(1);
    expect(mocks.dbSelect).not.toHaveBeenCalled();
  });
  it("does not load or derive receipt before authorized access",async()=>{
    mocks.requireScan.mockRejectedValue({status:403});
    const r=await request();expect(r.status).toBe(403);
    expect(mocks.detail).not.toHaveBeenCalled();expect(mocks.dbSelect).not.toHaveBeenCalled();
  });
  it("fails closed before returning ambiguous or cross-project version contents",async()=>{
    for(const d of [
      {...fixture(),versionCount:2},
      {...fixture(),scan:{...fixture().scan,projectId:otherId}},
      {...fixture(),version:{...fixture().version,projectId:otherId}},
      {...fixture(),version:{...fixture().version,scanId:otherId}},
    ]){
      mocks.detail.mockResolvedValueOnce(d);
      const r=await request();expect(r.status).toBe(409);
      expect(await r.json()).toEqual({error:"Capture linkage is inconsistent or ambiguous."});
    }
    expect(mocks.dbSelect).not.toHaveBeenCalled();
  });
  it("returns ordinary authorized historical detail with fixed refusal when current store linkage or engine differs",async()=>{
    const d=fixture();d.store.engine="mysql";
    mocks.detail.mockResolvedValueOnce(d);
    const r=await request();expect(r.status).toBe(200);
    expect((await r.json()).captureManifest).toEqual({status:"unavailable",reason:"capture_scope"});
  });
});
