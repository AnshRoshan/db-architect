import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import WorkloadView from "../src/components/views/workload-view";
import { parseSqlDdl } from "../src/lib/dsl";
import { MAX_WINDOW_BYTES } from "../src/lib/workload-aggregate";
import a from "../examples/workload-windows/window-a.json";
import b from "../examples/workload-windows/window-b.json";

const model = parseSqlDdl("CREATE TABLE test.orders(id integer PRIMARY KEY);","example","postgres").model;
const scope = { projectId:"p1",storeId:"s1",scanId:"scan1",versionId:"v1",project:"Example",store:"Core",status:"completed" };
function view(s = scope) { return <WorkloadView model={model} scope={s} onConnect={() => {}}/>; }
const fixture = (content: object | string) => {
  const text = typeof content === "string" ? content : JSON.stringify(content);
  return { name: "PRIVATE_FILENAME.json", size: text.length, text: vi.fn(async () => text) };
};
function upload(side: "A" | "B", file: ReturnType<typeof fixture>) {
  fireEvent.change(screen.getByLabelText("Import aggregate window " + side), { target: { files:[file] } });
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
it("imports both windows through actual Workload Plans, renders zero and signed delta; bad replacement removes comparison", async () => {
  const fetch = vi.fn(), persist = vi.spyOn(Storage.prototype,"setItem"); vi.stubGlobal("fetch",fetch);
  render(view()); upload("A", fixture(a)); upload("B",fixture(b));
  expect((await screen.findByRole("status")).textContent).toContain("3 of 9 counters comparable");
  expect(within(screen.getByRole("row",{name:/^xact_commit/})).getAllByRole("cell").map(x => x.textContent)).toEqual(["5","3","-2"]);
  expect(within(screen.getByRole("row",{name:/^deadlocks/})).getAllByRole("cell").map(x => x.textContent)).toEqual(["0","1","1"]);
  upload("B",fixture({...b,start:{...b.start,counters:{...b.start.counters,xact_commit:"9007199254740996"}},end:{...b.end,counters:{...b.end.counters,xact_commit:"9007199254740999"}}}));
  expect((await screen.findByRole("status",{name:""})).textContent).toContain("2 of 9 counters comparable");
  expect(within(screen.getByRole("row",{name:/^xact_commit/})).getAllByRole("cell").map(x=>x.textContent)).toEqual(["5","3","Reported cumulative window boundaries conflict"]);
  const big = { ...fixture("PRIVATE_INPUT"), size:MAX_WINDOW_BYTES+1 }; upload("B",big);
  expect(big.text).not.toHaveBeenCalled(); expect(screen.queryByRole("status")).toBeNull();
  expect(screen.getByRole("alert").textContent).toContain("16 KiB"); expect(screen.getByRole("table")).toBeTruthy();
  upload("B",fixture({ ...b, database_oid:7 }));
  expect((await screen.findByRole("status")).textContent).toContain("Not comparable: Different declared database OID");
  upload("A",fixture("PRIVATE_INPUT")); expect((await screen.findByRole("alert")).textContent).toContain("Invalid JSON");
  expect(screen.queryByRole("status")).toBeNull(); expect(screen.queryByRole("button",{name:"Download window summary"})).toBeNull();
  expect(document.body.textContent).not.toMatch(/PRIVATE_/); expect(fetch).not.toHaveBeenCalled(); expect(persist).not.toHaveBeenCalled();
});
it("invalidates late reads on clear, replacement, selected capture change and unmount", async () => {
  const {rerender,unmount} = render(view());
  function delayed() {
    let resolve!: (text: string) => void;
    upload("A",{ ...fixture(""), text:vi.fn(() => new Promise<string>(r => { resolve=r; })) });
    return () => act(async () => resolve(JSON.stringify(a)));
  }
  const finishClear = delayed(); fireEvent.click(screen.getByRole("button",{name:"Clear window A"})); await finishClear();
  expect(screen.queryByRole("table")).toBeNull();
  const finishReplace = delayed(); upload("A",fixture(b)); await screen.findByRole("table"); await finishReplace();
  expect(within(screen.getByRole("row",{name:/^xact_commit/})).getAllByRole("cell")[0].textContent).toBe("3");
  const finishScope = delayed(); rerender(view({ ...scope, versionId:"different" })); await finishScope();
  expect(screen.queryByRole("table")).toBeNull();
  const finishUnmount = delayed(); unmount(); await finishUnmount();
  render(<WorkloadView model={null} scope={null} onConnect={() => {}}/>);
  expect(screen.queryByLabelText("Database activity windows")).toBeNull();
});
