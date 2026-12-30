// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import TransformStudio from "../src/components/transform-studio";

const fetchMock = vi.fn();
const model = { engine: "postgres", database: "fixture", entities: [{ name: "app.orders", shortName: "orders" }] };
const props = { scanId: "scan", projectId: "project", canWrite: true, model, onOpenScan: vi.fn(), notify: vi.fn() };
const plan = (label: string, targetEngine: string) => ({ plan: { targetEngine, sourceEngine: "postgres", ddl: label, stats: { sourceEntities: 1, targetEntities: 1, fieldsMapped: 1, lossy: 0, embedded: 0, risks: 0, warnings: 0 }, decisions: [{ kind: "info", title: label, detail: "fixture" }], mappings: [], warnings: [], risks: [], runbook: [], validationQueries: [], etlScript: "" } });
let pending: Array<{ body: Record<string, unknown>; signal?: AbortSignal; resolve: (r: Response) => void }>;
beforeEach(() => {
  pending = [];
  fetchMock.mockReset().mockImplementation((_url, init) => {
    if (init?.method !== "POST") return Promise.resolve(Response.json({ connections: [{ id: "conn", name: "Fixture", engine: "postgres", status: "ready", hasCredentials: true }] }));
    return new Promise<Response>(resolve => pending.push({ body: JSON.parse(init.body), signal: init.signal, resolve }));
  });
  vi.stubGlobal("fetch", fetchMock);
  props.notify.mockClear();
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
  fireEvent.click(screen.getByRole("button", { name: "Target schema", exact: true }));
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
