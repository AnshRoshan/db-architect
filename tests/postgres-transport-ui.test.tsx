import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import ConnectPanel from "../src/components/connect-panel";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const props = { projectId: "fixture", stores: [], onImported: vi.fn(), setMsg: vi.fn() };
const response = (data: unknown) => new Response(JSON.stringify(data), { headers: { "content-type": "application/json" } });
const saved = {
  id: "legacy-fixture", name: "Legacy PG", engine: "postgres", status: "healthy", purpose: "architecture",
  hasCredentials: true, sslMode: "prefer", lastTestedAt: "2026-01-01T00:00:00.000Z",
  lastTestResult: { ok: true, latencyMs: 4 },
};
const count = { ...saved, id: "count-fixture", name: "COUNT PG", purpose: "ask_data_count", sslMode: "require" };

describe("PostgreSQL architecture transport UI", () => {
  it("defaults to verified TLS, preserves separate COUNT selection, and keeps other engine choices", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => response({ connections: [] })));
    render(<ConnectPanel {...props} canProvisionLive/>);
    fireEvent.click(screen.getByRole("tab", { name: /PostgreSQL/ }));
    const tls = () => screen.getByRole("combobox", { name: "TLS" }) as HTMLSelectElement;
    expect(tls().value).toBe("verify-full");
    expect(Array.from(tls().options, o => o.value)).toEqual(["verify-full", "disable"]);
    fireEvent.change(tls(), { target: { value: "disable" } });
    expect(tls().value).toBe("disable");
    const box = screen.getByRole("checkbox", { name: /Dedicated Ask Data live-count connection/ });
    fireEvent.click(box);
    expect(tls().value).toBe("require");
    expect(tls().disabled).toBe(true);
    fireEvent.click(box);
    expect(tls().value).toBe("verify-full");
    expect(tls().disabled).toBe(false);
    fireEvent.click(screen.getByRole("tab", { name: /MySQL/ }));
    expect(tls().value).toBe("prefer");
    expect(Array.from(tls().options, o => o.value)).toEqual(["prefer", "require", "disable"]);
    fireEvent.click(screen.getByRole("tab", { name: /Redis/ }));
    expect(tls().value).toBe("disable");
    expect(Array.from(tls().options, o => o.value)).toEqual(["require", "disable"]);
  });
  it("never presents old healthy state as verified evidence and sends only an explicit admin profile update", async () => {
    const updated = { ...saved, status: "created", sslMode: "verify-full", lastTestedAt: null, lastTestResult: null };
    const confirmed = { ...updated, status: "healthy", lastTestedAt: "2026-01-02T00:00:00Z", lastTestResult: { ok: true, transportProfile: "verified_tls" } };
    let rows: Record<string, unknown>[] = [saved, count];
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/v1/connections?projectId=fixture" && !init?.method) return response({ connections: rows });
      if (url === "/api/v1/connections" && init?.method === "PATCH") {
        expect(JSON.parse(String(init.body))).toEqual({ connectionId: saved.id, sslMode: "verify-full" });
        rows = [updated, count]; return response({ connection: updated });
      }
      if (url === "/api/v1/connections/test" && init?.method === "POST") {
        rows = [confirmed, count]; return response({ ok: true, latencyMs: 1, transportProfile: "verified_tls" });
      }
      throw Error("Unexpected fixture request");
    });
    vi.stubGlobal("fetch", fetch);
    render(<ConnectPanel {...props} canProvisionLive/>);
    await screen.findByText(/Legacy TLS profile.*No current transport test/);
    expect(screen.getByTitle("Retest transport")).toBeTruthy();
    expect(screen.queryByText(/Last test: verified TLS/)).toBeNull();
    expect(screen.getAllByRole("button", { name: "Use verified TLS" })).toHaveLength(1);
    expect(screen.getByText(/Live count only/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Use verified TLS" }));
    await screen.findByText(/Verified TLS required.*No current transport test/);
    expect(screen.queryByRole("button", { name: "Use verified TLS" })).toBeNull();
    expect(screen.queryByText(/Last test: verified TLS/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Test" }));
    await screen.findByText(/Last test: verified TLS/);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(5));
    expect(props.setMsg).toHaveBeenCalledWith("✓ Healthy (1ms) · verified TLS");
  });
  it("labels actual ad-hoc test evidence without implying TLS on a failure", async () => {
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/v1/connections?projectId=fixture") return response({ connections: [] });
      if (url === "/api/v1/connections/test" && JSON.parse(String(init?.body)).sslMode === "disable") {
        return response({ ok: true, latencyMs: 2, transportProfile: "local_plaintext" });
      }
      return response({ ok: false, latencyMs: 2, error: "Fixture certificate failed" });
    });
    vi.stubGlobal("fetch", fetch);
    render(<ConnectPanel {...props} canProvisionLive/>);
    fireEvent.click(screen.getByRole("tab", { name: /PostgreSQL/ }));
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    await waitFor(() => expect(props.setMsg).toHaveBeenCalledWith("Connection failed: Fixture certificate failed"));
    fireEvent.change(screen.getByRole("combobox", { name: "TLS" }), { target: { value: "disable" } });
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    await waitFor(() => expect(props.setMsg).toHaveBeenCalledWith("✓ Connected in 2ms · approved local plaintext"));
  });
  it("does not expose the profile update action to a non-admin", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => response({ connections: [saved, count] })));
    render(<ConnectPanel {...props}/>);
    await screen.findByText(/Legacy TLS profile/);
    expect(screen.queryByRole("button", { name: "Use verified TLS" })).toBeNull();
  });
});
