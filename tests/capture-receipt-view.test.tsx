import React from "react";
import {afterEach,describe,expect,it,vi} from "vitest";
import {render,screen,fireEvent,cleanup} from "@testing-library/react";
import {deriveCaptureManifest} from "@/lib/capture-manifest";
import {parseSqlDdl} from "@/lib/dsl";
import type {CaptureReceipt,CaptureSelection} from "@/lib/capture-manifest-contract";
import CaptureReceiptView from "@/components/views/capture-receipt-view";

const selection:CaptureSelection={
  projectId:"10000000-0000-4000-8000-000000000001",storeId:"20000000-0000-4000-8000-000000000002",
  scanId:"30000000-0000-4000-8000-000000000003",versionId:"40000000-0000-4000-8000-000000000004",
  engine:"postgres",terminalStatus:"completed",
};
function fixture(){
  const detail={scan:{id:selection.scanId,projectId:selection.projectId,dataStoreId:selection.storeId,engine:"postgres",status:"completed",source:"upload"},
    version:{id:selection.versionId,projectId:selection.projectId,scanId:selection.scanId,engine:"postgres",version:1,
      model:parseSqlDdl("CREATE TABLE public.receipt_fixture (id integer PRIMARY KEY);","fixture","postgres").model},
    versionCount:1,project:{id:selection.projectId},store:{id:selection.storeId,projectId:selection.projectId,engine:"postgres"}};
  const manifest=deriveCaptureManifest(detail,selection.projectId,selection.scanId);
  expect(manifest.status).toBe("ready");if(manifest.status!=="ready")throw new Error("Expected receipt");
  return manifest;
}
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
describe("scope-bound Explorer capture receipt",()=>{
  it("renders unknown coverage and limitation labels, allows a local explicit JSON download",()=>{
    const manifest=fixture();
    const createObjectURL=vi.fn(()=> "blob:fixture"),revokeObjectURL=vi.fn(),click=vi.spyOn(HTMLAnchorElement.prototype,"click").mockImplementation(()=>{});
    vi.stubGlobal("URL",Object.assign(class extends URL{}, {createObjectURL,revokeObjectURL}));
    render(<CaptureReceiptView manifest={manifest} selection={selection}/>);
    expect(screen.getByRole("region",{name:"Capture receipt"})).toBeTruthy();
    expect(screen.getByText("Coverage unknown")).toBeTruthy();
    expect(screen.getByText("App-reported · unverified")).toBeTruthy();
    expect(screen.getByText(/Producer contract v1/)).toBeTruthy();
    expect(createObjectURL).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button",{name:"Download receipt"}));
    expect(createObjectURL).toHaveBeenCalledOnce();
    expect((createObjectURL.mock.calls as unknown[][])[0][0]).toBeInstanceOf(Blob);
    expect(click).toHaveBeenCalledOnce();
  });
  it("never renders or downloads a ready receipt for a stale selection or malformed extra-field response",()=>{
    const manifest=fixture();
    const {rerender}=render(<CaptureReceiptView manifest={manifest} selection={{...selection,versionId:"50000000-0000-4000-8000-000000000005"}}/>);
    expect(screen.queryByRole("button",{name:"Download receipt"})).toBeNull();
    expect(screen.queryByText(manifest.sha256)).toBeNull();
    const malformed={...manifest,secret:"SECRET_UNKNOWN_RESPONSE"} as unknown as CaptureReceipt;
    rerender(<CaptureReceiptView manifest={malformed} selection={selection}/>);
    expect(screen.queryByRole("button",{name:"Download receipt"})).toBeNull();
    expect(screen.queryByText("SECRET_UNKNOWN_RESPONSE")).toBeNull();
    rerender(<CaptureReceiptView manifest={{status:"unavailable",reason:"unsupported_engine"}} selection={null}/>);
    expect(screen.getByText(/currently supports PostgreSQL/)).toBeTruthy();
    expect(screen.queryByRole("button",{name:"Download receipt"})).toBeNull();
    for(const reason of ["__proto__","constructor","unknown_raw_marker"]){
      rerender(<CaptureReceiptView manifest={{status:"unavailable",reason} as unknown as Parameters<typeof CaptureReceiptView>[0]["manifest"]} selection={null}/>);
      expect(screen.getByText("The receipt is unavailable.")).toBeTruthy();
      expect(screen.queryByText(reason)).toBeNull();
      expect(screen.queryByRole("button",{name:"Download receipt"})).toBeNull();
    }
  });
});
