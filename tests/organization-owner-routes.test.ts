// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";

const state = vi.hoisted(() => ({
  requireUser: vi.fn(), requireProject: vi.fn(), query: vi.fn(),
  update: vi.fn(), updateWhere: vi.fn(), deleteWhere: vi.fn(),
  insert: vi.fn(), audit: vi.fn(), conflict: false,
}));
vi.mock("@/db", () => ({ db: {
  select: () => ({ from: (table: unknown) => ({ where: () => ({ limit: () => state.query(table) }) }) }),
  update: () => ({ set: (patch: unknown) => {
    state.update(patch);
    return { where: (where: SQL) => {
      state.updateWhere(where);
      return { returning: async () => state.conflict ? [] : [{ id: "member" }] };
    } };
  } }),
  delete: () => ({ where: (where: SQL) => {
    state.deleteWhere(where);
    return { returning: async () => state.conflict ? [] : [{ id: "member" }] };
  } }),
  insert: (table: unknown) => ({ values: (value: unknown) => state.insert(table, value) }),
} }));
vi.mock("@/lib/auth", () => ({
  requireUser: state.requireUser, requireProject: state.requireProject,
  hashPassword: () => "unused", userOrganizations: async () => [],
  apiError: (error: { status?: number; message?: string }) =>
    Response.json({ error: error.message }, { status: error.status ?? 500 }),
}));
vi.mock("@/lib/server", () => ({ audit: state.audit }));

import { organizationMembers, users } from "@/db/schema";
import { POST, DELETE } from "../src/app/api/v1/organizations/route";

const projectId = "00000000-0000-4000-a000-000000000001";
const orgId = "00000000-0000-4000-a000-000000000002";
const memberId = "00000000-0000-4000-a000-000000000003";
const ownerId = "00000000-0000-4000-a000-000000000004";
const actorId = "00000000-0000-4000-a000-000000000005";
const account = { id: ownerId, email: "owner@fixture.invalid" };

function access(role = "admin") {
  return { role, project: { id: projectId, orgId } };
}
function selectedMember(role: string | null) {
  state.query.mockImplementation(async (table) => {
    if (table === users) return [account];
    if (table === organizationMembers) return role ? [{ id: memberId, orgId, userId: ownerId, role }] : [];
    throw new Error("Unexpected table query");
  });
}
function post(role: string) {
  return POST(new Request("http://127.0.0.1/api/v1/organizations", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ projectId, email: account.email, role }),
  }));
}
function remove() {
  return DELETE(new Request(`http://127.0.0.1/api/v1/organizations?projectId=${projectId}&memberId=${memberId}`, { method: "DELETE" }));
}
function expectProtectedPredicate(where: SQL) {
  const query = new PgDialect().sqlToQuery(where);
  expect(query.params).toEqual([memberId, orgId, "owner"]);
  expect(query.sql).toMatch(/"organization_members"\."role"\s*<>\s*\$3/);
}
function expectNoMutation() {
  expect(state.update).not.toHaveBeenCalled();
  expect(state.deleteWhere).not.toHaveBeenCalled();
  expect(state.insert).not.toHaveBeenCalled();
  expect(state.audit).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.resetAllMocks();
  state.conflict = false;
  state.requireUser.mockResolvedValue({ id: actorId, email: "actor@fixture.invalid" });
  state.requireProject.mockResolvedValue(access());
  selectedMember("owner");
});

describe("organization membership owner invariant", () => {
  it.each(["viewer", "developer", "architect", "admin"])("refuses admin demotion of an existing owner to %s", async (role) => {
    expect((await post(role)).status).toBe(400);
    expect(state.requireProject).toHaveBeenCalledWith(projectId, "admin");
    expectNoMutation();
  });
  it("refuses owner self-demotion and ordinary owner deletion", async () => {
    state.requireUser.mockResolvedValue({ id: ownerId, email: account.email });
    state.requireProject.mockResolvedValue(access("owner"));
    expect((await post("admin")).status).toBe(400);
    expect((await remove()).status).toBe(400);
    expectNoMutation();
  });
  it("keeps owner reassignment an authorized idempotent no-op", async () => {
    state.requireProject.mockResolvedValue(access("owner"));
    const result = await post("owner");
    expect(result.status).toBe(201);
    expect(await result.json()).toMatchObject({ ok: true, member: { role: "owner" } });
    expectNoMutation();
  });
  it("retains the existing restriction on admin assignment of owner", async () => {
    selectedMember("viewer");
    expect((await post("owner")).status).toBe(403);
    expect(state.query).not.toHaveBeenCalled();
    expectNoMutation();
  });
  it("preserves ordinary non-owner update and owner promotion, using a protected write", async () => {
    selectedMember("viewer");
    expect((await post("developer")).status).toBe(201);
    expect(state.update).toHaveBeenCalledWith({ role: "developer" });
    expectProtectedPredicate(state.updateWhere.mock.calls[0][0]);
    expect(state.audit).toHaveBeenCalledWith(projectId, "actor@fixture.invalid", "member.role_change", "user", ownerId, expect.objectContaining({ role: "developer" }));
    state.requireProject.mockResolvedValue(access("owner"));
    expect((await post("owner")).status).toBe(201);
    expectProtectedPredicate(state.updateWhere.mock.calls[1][0]);
  });
  it("preserves new membership for an existing non-member account", async () => {
    selectedMember(null);
    expect((await post("viewer")).status).toBe(201);
    expect(state.insert).toHaveBeenCalledWith(organizationMembers, { orgId, userId: ownerId, role: "viewer" });
    expect(state.update).not.toHaveBeenCalled();
  });
  it("preserves ordinary non-owner deletion, using a protected write", async () => {
    selectedMember("viewer");
    expect((await remove()).status).toBe(200);
    expectProtectedPredicate(state.deleteWhere.mock.calls[0][0]);
    expect(state.audit).toHaveBeenCalledWith(projectId, "actor@fixture.invalid", "member.remove", "member", memberId, {});
  });
  it("rejects stale mutation after concurrent promotion without success audit", async () => {
    selectedMember("viewer");
    state.conflict = true;
    expect((await post("admin")).status).toBe(409);
    expect((await remove()).status).toBe(409);
    expectProtectedPredicate(state.updateWhere.mock.calls[0][0]);
    expectProtectedPredicate(state.deleteWhere.mock.calls[0][0]);
    expect(state.audit).not.toHaveBeenCalled();
  });
  it("does not run membership reads or mutations without admin access", async () => {
    state.requireProject.mockRejectedValue(Object.assign(new Error("Admin role required"), { status: 403 }));
    expect((await post("viewer")).status).toBe(403);
    expect((await remove()).status).toBe(403);
    expect(state.query).not.toHaveBeenCalled();
    expectNoMutation();
  });
});
