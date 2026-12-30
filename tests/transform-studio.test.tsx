// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import TransformStudio from "../src/components/transform-studio";

const fetchMock = vi.fn();
const model = { engine: "postgres", database: "fixture", entities: [{ name: "app.orders", shortName: "orders" }] };
const props = { scanId: "scan", projectId: "project", canWrite: true, model, onOpenScan: vi.fn(), onReviewSavedVersions: vi.fn(), notify: vi.fn() };
const plan = (label: string, targetEngine: string) => ({ plan: { targetEngine, sourceEngine: "postgres", ddl: label, stats: { sourceEntities: 1, targetEntities: 1, fieldsMapped: 1, lossy: 0, embedded: 0, risks: 0, warnings: 0 }, decisions: [{ kind: "info", title: label, detail: "fixture" }], mappings: [], warnings: [], risks: [], runbook: [], validationQueries: [], etlScript: "" } });
let pending: Array<{ body: Record<string, unknown>; signal?: AbortSignal; resolve: (r: Response) => void; reject: (e: Error) => void }>;
beforeEach(() => {
  pending = [];
  fetchMock.mockReset().mockImplementation((_url, init) => {
    if (init?.method !== "POST") return Promise.resolve(Response.json({ connections: [{ id: "conn", name: "Fixture", engine: "postgres", status: "ready", hasCredentials: true }] }));
    return new Promise<Response>((resolve, reject) => pending.push({ body: JSON.parse(init.body), signal: init.signal, resolve, reject }));
  });
  vi.stubGlobal("fetch", fetchMock);
  props.notify.mockClear();
  props.onReviewSavedVersions.mockClear();
  props.onOpenScan.mockClear();
  Object.defineProperty(window, "matchMedia", { configurable: true, value: vi.fn().mockImplementation((q: string) => ({ matches: true, media: q, onchange: null, addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn() })) });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const count = (n: number) => waitFor(() => expect(pending.length).toBe(n));
const resolve = (i: number, response: unknown) => act(async () => { pending[i].resolve(Response.json(response)); });

it("discards a late A plan even after switching A → B → A, and hides obsolete actions", async () => {
  render(<TransformStudio {...props} />);
  await count(1);
  fireEvent.click(screen.getByRole("button", { name: /MySQL/ }));
  expect(pending[0].signal?.aborted).toBe(true);
  await count(2);
  await resolve(1, plan("current MySQL", "mysql"));
  expect(await screen.findByText("current MySQL")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /MongoDB/ }));
  expect(screen.queryByText("current MySQL")).toBeNull();
  expect(screen.queryByRole("button", { name: "Target schema" })).toBeNull();
  await count(3);
  await resolve(2, plan("new MongoDB", "mongodb"));
  await resolve(0, plan("stale MongoDB", "mongodb"));
  expect(await screen.findByText("new MongoDB")).toBeTruthy();
  expect(screen.queryByText("stale MongoDB")).toBeNull();
});

it("ignores stale preview on a permission change and disables selected live mode", async () => {
  const view = render(<TransformStudio {...props} />);
  await count(1);
  await resolve(0, plan("initial", "mongodb"));
  fireEvent.click(screen.getByRole("button", { name: "Live data" }));
  fireEvent.click(await screen.findByRole("button", { name: "Live connection" }));
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "conn" } });
  fireEvent.click(screen.getByRole("checkbox", { name: /I am authorized/ }));
  fireEvent.click(screen.getByRole("button", { name: "Run transformation" }));
  await count(2);
  view.rerender(<TransformStudio {...props} canWrite={false} />);
  await count(3);
  await resolve(2, plan("readonly", "mongodb"));
  await resolve(1, { mode: "live", masked: false, input: {}, output: {}, notes: "stale preview" });
  const run = await screen.findByRole("button", { name: "Run transformation" });
  expect((run as HTMLButtonElement).disabled).toBe(true);
  expect(screen.queryByText("stale preview")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Synthetic sample" }));
  expect((screen.getByRole("button", { name: "Run transformation" }) as HTMLButtonElement).disabled).toBe(false);
});

it("does not attach a completed save to a newer displayed plan", async () => {
  render(<TransformStudio {...props} />);
  await count(1);
  await resolve(0, plan("first plan", "mongodb"));
  fireEvent.click(screen.getByRole("button", { name: "Target schema" }));
  fireEvent.click(await screen.findByRole("button", { name: "Save as version" }));
  await count(2);
  expect(pending[1].body.save).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: /MySQL/ }));
  expect(screen.queryByRole("button", { name: "Save as version" })).toBeNull();
  await count(3);
  await resolve(2, plan("second plan", "mysql"));
  await resolve(1, { saved: { scanId: "stale-save" } });
  expect(screen.queryByRole("button", { name: "Open target diagram" })).toBeNull();
  expect(await screen.findByRole("button", { name: "Save as version" })).toBeTruthy();
  expect(props.notify).not.toHaveBeenCalled();
});


it.each([
  ["transport rejection", () => pending[1].reject(new TypeError("network failed"))],
  ["server failure", () => pending[1].resolve(Response.json({ error: "server error" }, { status: 500 }))],
  ["malformed acknowledgement", () => pending[1].resolve(new Response("not JSON"))],
  ["missing saved ID", () => pending[1].resolve(Response.json({ saved: {} }))],
  ["contradictory HTTP result", () => pending[1].resolve(Response.json({ saved: { scanId: "unexpected" } }, { status: 503 }))],
] as const)("guides to existing versions with no repeat save after %s", async (_label, fail) => {
  render(<TransformStudio {...props} />);
  await count(1);
  await resolve(0, plan("current plan", "mongodb"));
  fireEvent.click(screen.getByRole("button", { name: "Target schema" }));
  fireEvent.click(await screen.findByRole("button", { name: "Save as version" }));
  await count(2);
  await act(async () => fail());
  expect(screen.getByRole("alert").textContent).toContain("Save could not be confirmed");
  expect(screen.getByRole("alert").textContent).toContain("may create a duplicate");
  const save = screen.getByRole("button", { name: "Save as version" });
  expect((save as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(save);
  fireEvent.click(screen.getByRole("button", { name: "Review saved versions" }));
  expect(pending.filter(r => r.body.save === true)).toHaveLength(1);
  expect(props.onReviewSavedVersions).toHaveBeenCalledOnce();
  expect(props.notify).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Open target diagram" })).toBeNull();
});

it("shows a pre-persistence rejection separately and permits a deliberate corrected repeat", async () => {
  render(<TransformStudio {...props} />);
  await count(1);
  await resolve(0, plan("current plan", "mongodb"));
  fireEvent.click(screen.getByRole("button", { name: "Target schema" }));
  fireEvent.click(await screen.findByRole("button", { name: "Save as version" }));
  await count(2);
  await act(async () => pending[1].resolve(Response.json({ error: "Invalid target" }, { status: 400 })));
  expect(screen.getByRole("alert").textContent).toContain("Save rejected: Invalid target");
  expect(screen.queryByRole("button", { name: "Review saved versions" })).toBeNull();
  expect((screen.getByRole("button", { name: "Save as version" }) as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Save as version" }));
  await count(3);
  await resolve(2, { saved: { scanId: "confirmed-id" } });
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Open target diagram" }));
  expect(props.onOpenScan).toHaveBeenCalledWith("confirmed-id");
});

it("does not expose stale save guidance on a replacement plan", async () => {
  render(<TransformStudio {...props} />);
  await count(1);
  await resolve(0, plan("initial", "mongodb"));
  fireEvent.click(screen.getByRole("button", { name: "Target schema" }));
  fireEvent.click(await screen.findByRole("button", { name: "Save as version" }));
  await count(2);
  fireEvent.click(screen.getByRole("button", { name: /MySQL/ }));
  await count(3);
  await resolve(2, plan("replacement", "mysql"));
  await act(async () => pending[1].reject(new Error("offline")));
  expect(screen.queryByRole("alert")).toBeNull();
  expect((await screen.findByRole("button", { name: "Save as version" }) as HTMLButtonElement).disabled).toBe(false);
});
