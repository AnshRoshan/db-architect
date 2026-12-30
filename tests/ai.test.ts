import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { parseSqlDdl } from "../src/lib/dsl";
import { analyzeModel } from "../src/lib/analysis";
import { askFrontierArchitect, AI_MODELS } from "../src/lib/ai";
import { FIXTURE_ECOMMERCE_SQL } from "../src/lib/fixtures";

const fetchMock = vi.fn();
beforeEach(() => {
  for (const name of ["ANTHROPIC_API_KEY", "ANTHROPIC_MODEL", "OPENAI_API_KEY", "OPENAI_MODEL"]) vi.stubEnv(name, "");
  fetchMock.mockReset().mockRejectedValue(new Error("Unexpected provider request"));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("Architecture assistant (built-in, rule-grounded)", () => {
  const parsed = parseSqlDdl(FIXTURE_ECOMMERCE_SQL, "shop_e2e");
  const model = parsed.model;
  const analysis = analyzeModel(model);

  it("exposes three honestly named analysis modes", () => {
    expect(Object.keys(AI_MODELS)).toEqual(["architect", "optimizer", "operations"]);
    for (const m of Object.values(AI_MODELS)) expect(m.name).not.toMatch(/opus|fable|gpt|claude/i);
  });

  it("Built-in architecture mode generates architectural and bottleneck critique", async () => {
    const res = await askFrontierArchitect(
      "Perform an exhaustive architectural & bottleneck audit",
      model,
      analysis.findings,
      "architect"
    );
    expect(res.model.id).toBe("architect");
    expect(res.model.engine).toBe("built-in");
    expect(res).toMatchObject({ grounded: true, evidenceStatus: "rule-grounded", providerFallback: false });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(res.answer).toContain("Executive Architecture Audit");
    expect(res.answer).toContain("System Topology");
    expect(res.answer).toContain("Primary Hub Entities");
    expect(res.citations.length).toBeGreaterThan(0);
  });

  it("Built-in optimizer generates compound index and ESR query plan analysis", async () => {
    const res = await askFrontierArchitect(
      "Analyze index selectivity, redundancy & missing covering indexes",
      model,
      analysis.findings,
      "optimizer"
    );
    expect(res.model.id).toBe("optimizer");
    expect(res.answer).toContain("Compound Index Ordering");
    expect(res.answer).toContain("CREATE INDEX CONCURRENTLY");
  });

  it("Built-in operations mode generates zero-downtime online migration strategies", async () => {
    const res = await askFrontierArchitect(
      "Generate a zero-downtime online migration strategy",
      model,
      analysis.findings,
      "operations"
    );
    expect(res.model.id).toBe("operations");
    expect(res.answer).toContain("Zero-Downtime Online Migration");
    expect(res.answer).toContain("Expand-Contract");
    expect(res.answer).toContain("NOT VALID");
  });

  it("handles partitioning and sharding roadmap queries for 100M+ rows", async () => {
    const res = await askFrontierArchitect(
      "Design a table partitioning and sharding roadmap for 100M+ rows",
      model,
      analysis.findings,
      "architect"
    );
    expect(res.answer).toContain("PARTITION BY RANGE");
    expect(res.answer).toContain("Shard Key Selection");
  });
});


describe("External architecture explanations are contextual, not verified evidence", () => {
  const model = parseSqlDdl("CREATE TABLE scoped_orders (id integer PRIMARY KEY);", "scoped_capture").model;
  const findings = analyzeModel(model).findings;
  const question = "Review the scoped capture";
  const answer = "Speculative recommendation mentions an imaginary schema.";
  function configure(provider: "ANTHROPIC" | "OPENAI", id = "fixture-model") {
    vi.stubEnv(provider + "_API_KEY", "fixture-not-a-real-key");
    vi.stubEnv(provider + "_MODEL", id);
  }

  it.each(["ANTHROPIC", "OPENAI"] as const)("%s returns no fabricated application citations", async (provider) => {
    configure(provider);
    fetchMock.mockResolvedValueOnce(Response.json(provider === "ANTHROPIC" ? { content: [{ text: answer }] } : { choices: [{ message: { content: answer } }] }));
    const res = await askFrontierArchitect(question, model, findings);
    expect(res).toMatchObject({ answer, citations: [], grounded: false, evidenceStatus: "provider-unverified", providerFallback: false, model: { engine: "fixture-model" } });
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(provider === "ANTHROPIC" ? "https://api.anthropic.com/v1/messages" : "https://api.openai.com/v1/chat/completions");
    const body = JSON.parse(init.body);
    expect(body.model).toBe("fixture-model");
    expect(body.messages[0].content).toContain(question);
    expect(body.messages[0].content).toContain("scoped_orders");
    expect(body.messages[0].content).not.toContain(answer);
  });

  it.each([
    ["ANTHROPIC", "headers"],
    ["ANTHROPIC", "body"],
    ["OPENAI", "headers"],
    ["OPENAI", "body"],
  ] as const)("%s falls back at the deadline for stalled %s", async (provider, stage) => {
    vi.useFakeTimers();
    try {
      const builtIn = await askFrontierArchitect(question, model, findings);
      configure(provider);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      fetchMock.mockImplementationOnce(async () => stage === "headers"
        ? new Promise<never>(() => undefined)
        : { ok: true, json: () => new Promise<never>(() => undefined) });
      const pending = askFrontierArchitect(question, model, findings);
      const signal = fetchMock.mock.calls[0][1].signal as AbortSignal;
      let settled = false;
      void pending.then(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(14_999);
      expect(settled).toBe(false);
      expect(signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await pending).toEqual({ ...builtIn, providerFallback: true });
      expect(signal.aborted).toBe(true);
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledWith("[ai] provider answer unavailable; using built-in generator");
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the deadline after a timely provider response", async () => {
    vi.useFakeTimers();
    try {
      configure("OPENAI");
      fetchMock.mockResolvedValueOnce(Response.json({ choices: [{ message: { content: answer } }] }));
      const result = await askFrontierArchitect(question, model, findings);
      const signal = fetchMock.mock.calls[0][1].signal as AbortSignal;
      expect(result).toMatchObject({ answer, providerFallback: false, evidenceStatus: "provider-unverified" });
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(signal.aborted).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a configured ID that looks like built-in does not promote provider output", async () => {
    configure("OPENAI", "built-in");
    fetchMock.mockResolvedValueOnce(Response.json({ choices: [{ message: { content: answer } }] }));
    expect(await askFrontierArchitect(question, model, findings)).toMatchObject({ evidenceStatus: "provider-unverified", grounded: false, citations: [] });
  });

  it("a key without model stays keyless", async () => {
    vi.stubEnv("OPENAI_API_KEY", "fixture-not-a-real-key");
    const res = await askFrontierArchitect(question, model, findings);
    expect(res).toMatchObject({ model: { engine: "built-in" }, evidenceStatus: "rule-grounded", grounded: true, providerFallback: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["http error", () => new Response("PRIVATE_PROVIDER_ERROR_FIXTURE", { status: 503 })],
    ["blank answer", () => Response.json({ choices: [{ message: { content: "  " } }] })],
    ["malformed answer", () => Response.json({ choices: [{ message: { content: { bogus: true } } }] })],
    ["invalid JSON", () => new Response("not JSON")],
    ["network error", () => { throw new Error("PRIVATE_PROVIDER_ERROR_FIXTURE"); }],
  ] as const)("falls back accurately on %s", async (_case, resolve) => {
    configure("OPENAI");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    fetchMock.mockImplementationOnce(async () => resolve());
    const result = await askFrontierArchitect(question, model, findings);
    vi.stubEnv("OPENAI_MODEL", "");
    const builtin = await askFrontierArchitect(question, model, findings);
    expect(result).toEqual({ ...builtin, providerFallback: true });
    expect(result).toMatchObject({ model: { engine: "built-in" }, evidenceStatus: "rule-grounded", grounded: true });
    expect(result.citations.length).toBeGreaterThan(0);
    expect(warn).toHaveBeenCalledWith("[ai] provider answer unavailable; using built-in generator");
    expect(warn).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
