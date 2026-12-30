import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  clients: [] as { connect: ReturnType<typeof vi.fn>; query: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn> }[],
  connect: vi.fn(),
  query: vi.fn(),
  end: vi.fn(),
  errorListeners: [] as ((error: Error) => void)[],
}));

vi.mock("pg", () => ({
  Client: class {
    connect = mock.connect;
    query = mock.query;
    end = mock.end;
    on = vi.fn((event: string, listener: (error: Error) => void) => {
      if (event === "error") mock.errorListeners.push(listener);
    });
    constructor() { mock.clients.push(this); }
  },
}));

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubEnv("DATABASE_URL", "postgres://synthetic.invalid/demo");
  mock.clients.length = 0;
  mock.errorListeners.length = 0;
  mock.connect.mockReset().mockResolvedValue(undefined);
  mock.query.mockReset().mockResolvedValue({ rows: [{ n: 5 }] });
  mock.end.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("bounded metadata readiness", () => {
  it("coalesces bootstrap and concurrent probes, preserves response shape", async () => {
    const { GET } = await import("../src/app/api/health/route");
    const [a, b] = await Promise.all([GET(), GET()]);
    expect(await a.json()).toEqual({ ok: true, schemaReady: true, tables: 5 });
    expect(await b.json()).toEqual({ ok: true, schemaReady: true, tables: 5 });
    expect(mock.clients).toHaveLength(2);
    expect(mock.end).toHaveBeenCalledTimes(2);
    mock.query.mockResolvedValue({ rows: [{ n: 3 }] });
    expect(await (await GET()).json()).toEqual({ ok: true, schemaReady: false, tables: 3 });
    expect(mock.clients).toHaveLength(3);
  });

  it("bounds stalled bootstrap, redacts errors, and retries without later DDL", async () => {
    let finish!: () => void;
    mock.connect.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    const { GET } = await import("../src/app/api/health/route");
    const pending = GET();
    await vi.advanceTimersByTimeAsync(4_000);
    const response = await pending;
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ ok: false, error: "Metadata unavailable" });
    expect(mock.query).not.toHaveBeenCalled();
    expect(mock.end).toHaveBeenCalledTimes(1);
    finish();
    await Promise.resolve();
    expect(mock.query).not.toHaveBeenCalled();
    expect((await GET()).status).toBe(200);
    expect(mock.query).toHaveBeenCalledTimes(3);
  });

  it("bounds stalled readiness query and permits a new probe", async () => {
    const { GET } = await import("../src/app/api/health/route");
    expect((await GET()).status).toBe(200);
    mock.query.mockImplementationOnce(() => new Promise(() => undefined));
    const pending = GET();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await (await pending).json()).toEqual({ ok: false, error: "Metadata unavailable" });
    expect((await GET()).status).toBe(200);
    expect(mock.end).toHaveBeenCalledTimes(4);
  });

  it("sanitizes direct bootstrap errors for other callers and retries", async () => {
    const cause = new Error("synthetic private metadata details");
    mock.query.mockResolvedValueOnce({ rows: [] }).mockRejectedValueOnce(cause);
    const { ensureSchema } = await import("../src/lib/bootstrap");
    const failure = await ensureSchema().catch((error: Error) => error);
    expect(failure).toBeInstanceOf(Error);
    expect(failure).toMatchObject({
      message: "The application schema is still initializing. Retry in a moment.",
      cause,
    });
    await expect(ensureSchema()).resolves.toBeUndefined();
    expect(mock.end).toHaveBeenCalledTimes(2);
  });

  it("handles asynchronous client errors without waiting for the deadline", async () => {
    mock.connect.mockImplementationOnce(() => new Promise(() => undefined));
    const { GET } = await import("../src/app/api/health/route");
    const pending = GET();
    await vi.advanceTimersByTimeAsync(0);
    expect(mock.errorListeners).toHaveLength(1);
    mock.errorListeners[0](new Error("synthetic asynchronous socket detail"));
    expect(await (await pending).json()).toEqual({ ok: false, error: "Metadata unavailable" });
    expect(mock.query).not.toHaveBeenCalled();
    expect(mock.end).toHaveBeenCalledTimes(1);
    expect((await GET()).status).toBe(200);
  });

  it("suppresses internal connection errors and cleanup failures", async () => {
    mock.connect.mockRejectedValueOnce(new Error("internal synthetic detail"));
    mock.end.mockRejectedValueOnce(new Error("cleanup synthetic detail"));
    const { GET } = await import("../src/app/api/health/route");
    const result = await GET();
    expect(result.status).toBe(500);
    expect(await result.json()).toEqual({ ok: false, error: "Metadata unavailable" });
    expect((await GET()).status).toBe(200);
  });
});
