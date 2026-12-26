import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";

const state = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[], insert: vi.fn(), update: vi.fn(), where: vi.fn(),
  encrypt: vi.fn(), decrypt: vi.fn(), audit: vi.fn(), project: vi.fn(), conflict: false,
}));
vi.mock("@/db", () => ({ db: {
  select: () => ({ from: () => ({ where: () => ({ limit: async () => state.rows }) }) }),
  insert: () => ({ values: (v: Record<string, unknown>) => {
    state.insert(v); return { returning: async () => [{ id: "created", lastTestedAt: null, lastTestResult: null, ...v }] };
  } }),
  update: () => ({ set: (v: Record<string, unknown>) => {
    state.update(v); return { where: (where: SQL) => {
      state.where(where); return { returning: async () => state.conflict ? [] : [{ ...state.rows[0], ...v }] };
    } };
  } }),
} }));
vi.mock("@/lib/auth", () => ({
  requireUser: async () => ({ id: "user", email: "owner@fixture.test" }),
  requireProject: state.project,
  apiError: (e: Error & { status?: number }) => NextResponse.json({ error: e.message }, { status: e.status ?? 500 }),
}));
vi.mock("@/lib/secrets", () => ({ encryptCredentials: state.encrypt, decryptCredentials: state.decrypt }));
vi.mock("@/lib/server", () => ({ audit: state.audit }));

import { POST as create, PATCH as patch } from "../src/app/api/v1/connections/route";
import { POST as testSaved } from "../src/app/api/v1/connections/test/route";
import { getAdapter } from "../src/lib/connectors";

const id = "00000000-0000-4000-a000-000000000001", projectId = "00000000-0000-4000-a000-000000000002";
const oldCipher = "synthetic-encrypted-generation-one";
const creds = { host: "db.fixture.test", port: 5433, database: "fixture", username: "fixture", password: "synthetic-fixture-password", sslMode: "prefer", schemaSelection: "*" };
const rawRow = () => ({
  id, projectId, name: "Fixture PG", engine: "postgres", host: creds.host, port: creds.port, database: creds.database,
  username: creds.username, maskedConnection: "postgresql://fixture:***@db.fixture.test/fixture", status: "healthy", purpose: "architecture",
  readOnly: true, schemaSelection: "*", sslMode: "prefer", secretCiphertext: oldCipher, secretRef: "fixture-ref",
  lastTestedAt: "2026-01-01T00:00:00.000Z", lastTestResult: { ok: true, latencyMs: 3 }, createdAt: null,
});
const req = (body: unknown, method = "POST", explicit = false) => new Request("http://127.0.0.1/api/v1/connections", {
  method, headers: { "content-type": "application/json", ...(explicit ? { authorization: "Bearer " + "x".repeat(43) } : {}) }, body: JSON.stringify(body),
});
const generationParams = () => new PgDialect().sqlToQuery(state.where.mock.calls.at(-1)![0]).params;
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("DB_ARCHITECT_HOST_ALLOWLIST", "");
  vi.stubEnv("DB_ARCHITECT_PG_LOCAL_PLAINTEXT_PORTS", "");
  state.conflict = false;
  state.rows = [rawRow()];
  state.encrypt.mockReturnValue({ secretCiphertext: "synthetic-encrypted-generation-two", secretRef: "new-ref" });
  state.decrypt.mockReturnValue({ ...creds });
  state.audit.mockResolvedValue(undefined);
  state.project.mockResolvedValue({ project: { id: projectId }, role: "owner", organization: { slug: "fixture" } });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe("PG architecture saved transport lifecycle (synthetic, no sockets)", () => {
  it.each([undefined, "verify-full", "require", "prefer"])("persists the actual encrypted and displayed TLS selection for %s", async (sslMode) => {
    const res = await create(req({ projectId, engine: "postgres", ...creds, sslMode }));
    expect(res.status).toBe(201);
    const encryptedMode = sslMode ?? "verify-full";
    expect(state.encrypt).toHaveBeenCalledWith(expect.objectContaining({ sslMode: encryptedMode }));
    expect(state.insert).toHaveBeenCalledWith(expect.objectContaining({ sslMode: encryptedMode, purpose: "architecture" }));
    const out = await res.json();
    expect(out.connection).toMatchObject({ sslMode: encryptedMode, hasCredentials: true });
    expect(JSON.stringify(out)).not.toContain(creds.password);
    expect(JSON.stringify(out)).not.toContain("synthetic-encrypted");
  });
  it("rejects unapproved disable and malformed modes before encryption or storage", async () => {
    for (const sslMode of ["disable", ["require"], "unknown"]) {
      const res = await create(req({ projectId, engine: "postgres", ...creds, sslMode }));
      expect(res.status).toBe(400);
    }
    expect(state.encrypt).not.toHaveBeenCalled();
    expect(state.insert).not.toHaveBeenCalled();
  });
  it("upgrades profile only with admin authority and invalidates prior test state atomically for that generation", async () => {
    const res = await patch(req({ connectionId: id, host: "new.fixture.test", sslMode: "verify-full" }, "PATCH"));
    expect(res.status).toBe(200);
    expect(state.project).toHaveBeenCalledWith(projectId, "admin");
    expect(state.encrypt).toHaveBeenCalledWith(expect.objectContaining({ sslMode: "verify-full", host: "new.fixture.test", password: creds.password, port: creds.port }));
    expect(state.update).toHaveBeenCalledWith(expect.objectContaining({ sslMode: "verify-full", host: "new.fixture.test", port: creds.port, status: "created", lastTestedAt: null, lastTestResult: null }));
    expect(generationParams()).toEqual([id, projectId, oldCipher]);
    expect((await res.json()).connection).toMatchObject({ sslMode: "verify-full", lastTestResult: null });

    state.project.mockRejectedValueOnce(Object.assign(new Error("Admin role required"), { status: 403 }));
    state.update.mockClear(); state.encrypt.mockClear();
    expect((await patch(req({ connectionId: id, sslMode: "disable" }, "PATCH"))).status).toBe(403);
    expect(state.update).not.toHaveBeenCalled();
    expect(state.encrypt).not.toHaveBeenCalled();
  });
  it("retains legacy aliases on ordinary rotation, but rejects new weak or unapproved profile selections", async () => {
    const res = await patch(req({ connectionId: id, username: "rotated" }, "PATCH"));
    expect(res.status).toBe(200);
    expect(state.encrypt).toHaveBeenCalledWith(expect.objectContaining({ sslMode: "prefer", username: "rotated" }));
    state.update.mockClear(); state.encrypt.mockClear();
    for (const sslMode of ["prefer", "require", "disable", ["verify-full"]]) {
      expect((await patch(req({ connectionId: id, sslMode }, "PATCH"))).status).toBe(400);
    }
    expect(state.update).not.toHaveBeenCalled();
    expect(state.encrypt).not.toHaveBeenCalled();
    vi.stubEnv("DB_ARCHITECT_HOST_ALLOWLIST", "db.fixture.test, 127.0.0.1");
    vi.stubEnv("DB_ARCHITECT_PG_LOCAL_PLAINTEXT_PORTS", "5433");
    expect((await patch(req({ connectionId: id, host: "127.0.0.1", sslMode: "disable" }, "PATCH"))).status).toBe(200);
    expect(state.encrypt).toHaveBeenCalledWith(expect.objectContaining({ sslMode: "disable", host: "127.0.0.1", port: 5433 }));
  });
  it("refuses stale profile updates and stale test successes without relabeling a newer generation", async () => {
    state.conflict = true;
    expect((await patch(req({ connectionId: id, sslMode: "verify-full" }, "PATCH"))).status).toBe(409);
    expect(generationParams()).toEqual([id, projectId, oldCipher]);
    const tested = vi.spyOn(getAdapter("postgres"), "test").mockResolvedValue({ ok: true, latencyMs: 1, transportProfile: "verified_tls" });
    const response = await testSaved(req({ connectionId: id }));
    expect(response.status).toBe(409);
    const result = await response.json();
    expect(result.ok).toBe(false);
    expect(result).not.toHaveProperty("transportProfile");
    expect(tested).toHaveBeenCalledOnce();
    expect(generationParams()).toEqual([id, projectId, oldCipher]);
    expect(state.audit).not.toHaveBeenCalled();
  });
  it("persists a current successful test's actual profile and refuses revoked credentials", async () => {
    vi.spyOn(getAdapter("postgres"), "test").mockResolvedValue({ ok: true, latencyMs: 1, transportProfile: "verified_tls" });
    expect((await testSaved(req({ connectionId: id }))).status).toBe(200);
    expect(state.update).toHaveBeenCalledWith(expect.objectContaining({ status: "healthy", lastTestResult: { ok: true, latencyMs: 1, transportProfile: "verified_tls" } }));
    expect(generationParams()).toEqual([id, projectId, oldCipher]);
    state.rows = [{ ...rawRow(), status: "revoked", secretCiphertext: null }];
    state.update.mockClear(); state.decrypt.mockClear();
    expect((await testSaved(req({ connectionId: id }))).status).toBe(400);
    expect((await patch(req({ connectionId: id, sslMode: "verify-full" }, "PATCH"))).status).toBe(400);
    expect(state.update).not.toHaveBeenCalled();
    expect(state.decrypt).not.toHaveBeenCalled();
  });
  it("uses MySQL verified defaults and never stamps a previous credential generation healthy", async () => {
    expect((await create(req({ ...creds, projectId, engine: "mysql", sslMode: undefined }))).status).toBe(201);
    expect(state.insert).toHaveBeenCalledWith(expect.objectContaining({ engine: "mysql", sslMode: "verify-full" }));
    state.rows = [{ ...rawRow(), engine: "mysql" }];
    expect((await patch(req({ connectionId: id, sslMode: "verify-full" }, "PATCH"))).status).toBe(200);
    expect(state.update).toHaveBeenCalledWith(expect.objectContaining({ status: "created", lastTestedAt: null, lastTestResult: null }));
    vi.spyOn(getAdapter("mysql"), "test").mockResolvedValue({ ok: true, latencyMs: 0, transportProfile: "verified_tls" });
    state.conflict = true;
    expect((await testSaved(req({ connectionId: id }))).status).toBe(409);
    expect(generationParams()).toEqual([id, projectId, oldCipher]);
    state.rows = [{ ...rawRow(), engine: "mysql", status: "revoked", secretCiphertext: null }];
    expect((await testSaved(req({ connectionId: id }))).status).toBe(400);
  });
  it("preserves the dedicated COUNT require-TLS contract and rejects legacy tests", async () => {
    const res = await create(req({ projectId, engine: "postgres", ...creds, sslMode: "require", purpose: "ask_data_count" }, "POST", true));
    expect(res.status).toBe(201);
    expect(state.insert).toHaveBeenCalledWith(expect.objectContaining({ sslMode: "require", purpose: "ask_data_count" }));
    expect(state.encrypt).toHaveBeenCalledWith(expect.objectContaining({ sslMode: "require" }));
    expect((await create(req({ projectId, engine: "postgres", ...creds, sslMode: "verify-full", purpose: "ask_data_count" }, "POST", true))).status).toBe(400);
    state.rows = [{ ...rawRow(), purpose: "ask_data_count", sslMode: "require" }];
    state.decrypt.mockClear();
    expect((await testSaved(req({ connectionId: id }))).status).toBe(403);
    expect(state.decrypt).not.toHaveBeenCalled();
  });
});
