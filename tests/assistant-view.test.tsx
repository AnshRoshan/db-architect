// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AssistantView from "../src/components/views/assistant-view";
import { parseSqlDdl } from "../src/lib/dsl";
import type { ModelT } from "../src/components/views/types";

const scope = { projectId: "capture-project", scanId: "capture-scan", versionId: "capture-version" };
const model: ModelT = parseSqlDdl("CREATE TABLE captured_orders (id integer PRIMARY KEY);", "capture_db").model;
const fetchMock = vi.fn();
const clipboard = vi.fn().mockResolvedValue(undefined);
const providerAnswer = {
  scope, answer: "An unverified explanation.", citations: ["FABRICATED_CITATION"],
  model: { engine: "fixture-provider", name: "Architecture review" },
  grounded: false, evidenceStatus: "provider-unverified", providerFallback: false,
};
function submit(question = "Review the schema") {
  fireEvent.change(screen.getByRole("textbox", { name: "Question" }), { target: { value: question } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
}
function reply(response: unknown) {
  fetchMock.mockImplementation((_url, init) => Promise.resolve(Response.json(init?.method === "POST" ? response : { provider: "fixture-provider" })));
}
beforeEach(() => {
  fetchMock.mockReset().mockRejectedValue(new Error("Unexpected network request"));
  clipboard.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  Object.defineProperty(window, "matchMedia", { configurable: true, value: vi.fn().mockImplementation((q: string) => ({ matches: false, media: q, onchange: null, addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn() })) });
  Object.defineProperty(Element.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: clipboard } });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("Assistant evidence presentation and capture isolation", () => {
  it("visibly warns about provider output, suppresses fake citations, and copies the warning", async () => {
    reply(providerAnswer);
    render(<AssistantView scope={scope} model={model} />);
    submit();
    expect(await screen.findByText(/Provider explanation — unverified/)).toBeTruthy();
    expect(screen.getByText("An unverified explanation.")).toBeTruthy();
    expect(screen.getByText("· fixture-provider")).toBeTruthy();
    expect(screen.queryByText("FABRICATED_CITATION")).toBeNull();
    expect(screen.queryByText("Captured / rule references")).toBeNull();
    const call = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(JSON.parse(call?.[1].body)).toMatchObject({ ...scope, question: "Review the schema" });
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(clipboard).toHaveBeenCalledWith(expect.stringMatching(/^Provider explanation — unverified[\s\S]*An unverified explanation\.$/));
  });

  it("shows actual rule evidence and engine on provider fallback", async () => {
    reply({ ...providerAnswer, answer: "Built-in assessment.", citations: ["captured_orders"], model: { engine: "built-in", name: "Architecture review" }, grounded: true, evidenceStatus: "rule-grounded", providerFallback: true });
    render(<AssistantView scope={scope} model={model} />);
    submit();
    expect(await screen.findByText(/Configured provider unavailable; using built-in rules/)).toBeTruthy();
    expect(screen.getByText("Captured / rule references")).toBeTruthy();
    expect(screen.getByText("captured_orders")).toBeTruthy();
    expect(screen.getByText("· built-in")).toBeTruthy();
    expect(screen.queryByText(/Provider explanation — unverified/)).toBeNull();
  });

  it("does not promote older or contradictory evidence labels", async () => {
    reply({ ...providerAnswer, grounded: true, evidenceStatus: undefined });
    render(<AssistantView scope={scope} model={model} />);
    submit();
    expect(await screen.findByText(/Unverified response — no trustworthy evidence label/)).toBeTruthy();
    expect(screen.queryByText("FABRICATED_CITATION")).toBeNull();
    expect(screen.queryByText("Captured / rule references")).toBeNull();
  });

  it("rejects a response from a different capture", async () => {
    reply({ ...providerAnswer, scope: { ...scope, versionId: "wrong" } });
    render(<AssistantView scope={scope} model={model} />);
    submit();
    expect(await screen.findByText(/response did not match the selected capture/)).toBeTruthy();
    expect(screen.queryByText("An unverified explanation.")).toBeNull();
    expect(screen.queryByText("FABRICATED_CITATION")).toBeNull();
  });

  it("aborts in-flight requests and clears answers when the capture changes", async () => {
    let finishOld!: (r: Response) => void;
    let oldSignal: AbortSignal | undefined;
    const nextScope = { ...scope, scanId: "new-scan", versionId: "new-version" };
    fetchMock.mockImplementation((_url, init) => {
      if (init?.method !== "POST") return Promise.resolve(Response.json({ provider: "fixture-provider" }));
      if (JSON.parse(init.body).scanId === scope.scanId) {
        oldSignal = init.signal;
        return new Promise<Response>(resolve => { finishOld = resolve; });
      }
      return Promise.resolve(Response.json({ ...providerAnswer, scope: nextScope, answer: "New capture explanation." }));
    });
    const view = render(<AssistantView scope={scope} model={model} />);
    submit("Old question");
    await waitFor(() => expect(oldSignal).toBeDefined());
    view.rerender(<AssistantView scope={nextScope} model={model} />);
    expect(oldSignal?.aborted).toBe(true);
    await act(async () => { finishOld(Response.json(providerAnswer)); });
    expect(screen.queryByText("Old question")).toBeNull();
    expect(screen.queryByText("An unverified explanation.")).toBeNull();
    submit("New question");
    expect(await screen.findByText("New capture explanation.")).toBeTruthy();
    view.rerender(<AssistantView scope={null} model={model} />);
    expect(screen.getByText("The assistant needs a schema")).toBeTruthy();
    expect(screen.queryByText("New capture explanation.")).toBeNull();
  });
});
