import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MongoClient } from "mongodb";
import { getAdapter } from "../src/lib/connectors";
import { introspectMongo, maskConnection, sampleMongo, testMongoConnection, validateMongoUri } from "../src/lib/introspection";
import { mongoPublicError, mongoPublicMetadata, mongoPublicTestResult, withMongoClient } from "../src/lib/mongo-privacy";

const credential = "SYNTHETIC_SECRET_DO_NOT_ECHO";
const uri = `mongodb://fixture_user:${credential}@127.0.0.1:27017/fixture?authSource=admin`;
const cfg = { uri, database: "fixture" };
const failure = () => new Error(`Mongo failure: ${uri} malformed fixture_user:${credential}`, { cause: new Error(credential) });
const entity = { name: "main.items", namespace: "main", shortName: "items" };
beforeEach(() => {
  // No unit test can open a source socket: all actual connect calls are mocked.
  vi.spyOn(MongoClient.prototype, "connect").mockRejectedValue(failure());
  vi.spyOn(MongoClient.prototype, "close").mockResolvedValue(undefined);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe("MongoDB driver 7.9.1 privacy boundary", () => {
  it("validates supported Mongo URI syntax offline; rejects malformed and NUL-bearing input without echo", () => {
    for (const good of [
      uri,
      "mongodb://localhost:27017/fixture",
      "mongodb://fixture:c%40t@[::1]:27017/fixture",
      "mongodb://fixture:c%2F%40t@mongo1.example.test:27017,mongo2.example.test:27017/fixture?replicaSet=rs0",
      "mongodb+srv://fixture:c%40t@cluster.example.test/fixture",
    ]) expect(validateMongoUri(good)).toEqual({ ok: true });
    for (const bad of [
      `mongodb://fixture_user:${credential}`, "mongodb://", `postgres://${credential}`,
      `mongodb://fixture_user:${credential}%00@localhost/fixture?authMechanism=PLAIN`,
      "mongodb://fixture_user:a\u0000b@localhost", "mongodb://localhost/fixture\n",
      `mongodb://localhost/?appName=${"x".repeat(2001)}`,
    ]) {
      const result = validateMongoUri(bad);
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain(credential);
      expect(JSON.stringify(result)).not.toContain(bad);
    }
    expect(getAdapter("mongodb").validate({uri:[uri]}).ok).toBe(false);
    expect(MongoClient.prototype.connect).not.toHaveBeenCalled();
  });
  it("constructor parse errors from every operation are safe and never reach connect", async () => {
    const malformed = { uri: `mongodb://fixture_user:${credential}`, database: "fixture" };
    const tested = await testMongoConnection(malformed);
    expect(tested.ok).toBe(false); expect(tested.error).toMatch(/Invalid MongoDB connection URI/);
    expect(JSON.stringify(tested)).not.toContain(credential);
    await expect(introspectMongo(malformed)).rejects.toThrow("Invalid MongoDB connection URI");
    await expect(sampleMongo(malformed, entity, 1)).rejects.toThrow("Invalid MongoDB connection URI");
    expect(MongoClient.prototype.connect).not.toHaveBeenCalled();
  });
  it("all connect failures use a fresh fixed error with no driver cause or credential and close the client", async () => {
    const test = await testMongoConnection(cfg);
    expect(test.ok).toBe(false); expect(test.error).toContain("MongoDB operation failed"); expect(JSON.stringify(test)).not.toContain(credential);
    for (const fn of [() => introspectMongo(cfg), () => sampleMongo(cfg, entity, 3), () => getAdapter("mongodb").discover(cfg)]) {
      try { await fn(); throw new Error("Unexpected success"); }
      catch (e) {
        expect((e as Error).message).toMatch(/MongoDB operation failed/);
        expect((e as Error).message).not.toContain(credential);
        expect((e as Error).cause).toBeUndefined();
        expect((e as Error).stack).not.toContain(credential);
      }
    }
    expect(MongoClient.prototype.connect).toHaveBeenCalledTimes(4);
    expect(MongoClient.prototype.close).toHaveBeenCalledTimes(4);
  });
  it("operation and cleanup failures remain fixed safe messages even after a successful synthetic connection", async () => {
    vi.mocked(MongoClient.prototype.connect).mockImplementation(async function(this: MongoClient) { return this; });
    vi.mocked(MongoClient.prototype.close).mockRejectedValue(failure());
    const action = vi.fn(async () => { throw failure(); });
    await expect(withMongoClient(uri, {}, action)).rejects.toThrow("MongoDB operation failed");
    expect(action).toHaveBeenCalledOnce();
    expect(MongoClient.prototype.close).toHaveBeenCalledOnce();
    const value = await withMongoClient(uri, {}, async () => 5);
    expect(value).toBe(5); expect(MongoClient.prototype.close).toHaveBeenCalledTimes(2);
  });
  it("preserves successful test result counts using only a synthetic operation and closes the client", async () => {
    vi.mocked(MongoClient.prototype.connect).mockImplementation(async function(this: MongoClient) { return this; });
    vi.spyOn(MongoClient.prototype, "db").mockReturnValue({
      listCollections: () => ({ toArray: async () => [{ name: "alpha" }, { name: "beta" }] }),
    } as unknown as ReturnType<MongoClient["db"]>);
    const r = await testMongoConnection(cfg);
    expect(r.ok).toBe(true); expect(r.collections).toBe(2); expect(r.error).toBeUndefined();
    expect(MongoClient.prototype.close).toHaveBeenCalledOnce();
  });
  it("keeps driver logging and command monitoring off even if log environment or supplied options enable them", async () => {
    vi.stubEnv("MONGODB_LOG_ALL", "debug");
    vi.stubEnv("MONGODB_LOG_COMMAND", "debug");
    vi.mocked(MongoClient.prototype.connect).mockImplementation(async function(this: MongoClient) { return this; });
    await withMongoClient(uri, { monitorCommands: true, mongodbLogComponentSeverities: { default: "debug", command: "debug" } }, async client => {
      expect(client.options.monitorCommands).toBe(false);
      const resolved = (client.options as unknown as {mongoLoggerOptions: {componentSeverities: Record<string,string>}}).mongoLoggerOptions.componentSeverities;
      expect(Object.values(resolved).every(x => x === "off")).toBe(true);
      return true;
    });
  });
  it("never emits raw URI-derived display, previous test fields or unexpected driver errors", () => {
    const legacyUri = `mongodb://fixture_user:${credential}@host.example.test/fixture?proxyPassword=${credential}`;
    const d = getAdapter("mongodb").display({ uri: legacyUri, database: "fixture" });
    expect(d.database).toBe("fixture");
    expect(d.host).toBe(mongoPublicMetadata().host); expect(d.masked).toBe(mongoPublicMetadata().maskedConnection);
    expect(JSON.stringify(d)).not.toContain(credential); expect(JSON.stringify(d)).not.toContain("host.example.test");
    expect(d.username).toBeNull(); expect(d.port).toBeNull();
    expect(maskConnection("mongodb", legacyUri, credential, credential)).toBe(mongoPublicMetadata().maskedConnection);
    const legacy = { ok: false, latencyMs: 44, collections: 2, error: legacyUri, version: credential, detail: { uri: legacyUri }, note: credential, cause: failure() };
    expect(mongoPublicTestResult(legacy)).toEqual({ ok: false, latencyMs: 44, collections: 2, error: expect.stringContaining("MongoDB operation failed") });
    expect(JSON.stringify(mongoPublicTestResult(legacy))).not.toContain(credential);
    expect(mongoPublicTestResult({ok:true,latencyMs:1,collections:2,error:credential,unknown:credential})).toEqual({ok:true,latencyMs:1,collections:2});
    expect(mongoPublicTestResult({ok:false,note:"Credentials revoked",error:credential})).toEqual({ok:false,note:"Credentials revoked"});
    expect(mongoPublicTestResult({ok:true,latencyMs:Infinity,collections:-1})).toEqual({ok:true});
    expect(mongoPublicError(failure())).not.toContain(credential);
  });
});
