import { beforeEach,describe,expect,it,vi } from "vitest";

const mock=vi.hoisted(()=>({query:vi.fn(),connect:vi.fn(),end:vi.fn(),on:vi.fn(),config:vi.fn()}));
vi.mock("pg",()=>({Client:class{constructor(config:unknown){mock.config(config);}query=mock.query;connect=mock.connect;end=mock.end;on=mock.on;},Pool:class{}}));
import { executeApprovedCount,pinnedPgConfig,validateCount,HARD_MS } from "../src/lib/ask-data-live-postgres";
import type { ApprovedTarget,CountPlan } from "../src/lib/ask-data-live-policy";
const target:ApprovedTarget={projectId:"p",storeId:"s",connectionId:"c",credentialRef:"r",host:"db.fixture.test",address:"127.0.0.1",port:5432,database:"ask_fixture",username:"ask_reader",tables:["sales.orders"]};
const creds={host:target.host,port:target.port,database:target.database,username:target.username,password:"fixture-password",sslMode:"require"};
const plan:CountPlan={namespace:"sales",table:"orders",relation:'"sales"."orders"',oid:"18430",fingerprint:"hash",sql:'SELECT pg_catalog.count(*)::pg_catalog.text AS row_count\nFROM ONLY "sales"."orders";'};
const row=(rows:unknown[])=>({rows,fields:[{name:"row_count"}]});
const role={safe:true,username:target.username,database:target.database};
const relation={safe:true,oid:plan.oid};
function results(...values:unknown[]){for(const v of values)mock.query.mockResolvedValueOnce(v);}
beforeEach(()=>{vi.resetAllMocks();mock.connect.mockResolvedValue(undefined);mock.end.mockResolvedValue(undefined);mock.query.mockResolvedValue(row([]));});
describe("strict pinned count transport",()=>{
  it("pins literal IP and verifies DNS identity; no plaintext retry; bounds resource time",()=>{
    const c=pinnedPgConfig(target,creds);
    expect(c.host).toBe(target.address);
    expect(c.ssl).toMatchObject({rejectUnauthorized:true,servername:target.host});
    expect(c.connectionTimeoutMillis).toBe(3500);
    expect(c.statement_timeout).toBe(3000);
    expect(c.lock_timeout).toBe(500);
  });
  it("checks read-only role and relation twice under read-committed lock; one constant SQL and rollback",async()=>{
    results(row([]),row([role]),row([relation]),row([]),row([relation]),row([["5"]]),row([]));
    await expect(executeApprovedCount(target,creds,plan)).resolves.toBe("5");
    const calls=mock.query.mock.calls;
    expect(calls[0][0]).toBe("BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY");
    expect(calls[1][0]).toContain("default_transaction_read_only");
    expect(calls[2][1]).toEqual(["sales","orders"]);
    expect(calls[3][0]).toBe('LOCK TABLE ONLY "sales"."orders" IN ACCESS SHARE MODE');
    expect(calls[4][1]).toEqual(["sales","orders"]);
    expect(calls[5][0]).toEqual({text:plan.sql,rowMode:"array"});
    expect(calls[6][0]).toBe("ROLLBACK");expect(mock.end).toHaveBeenCalledOnce();
  });
  it("refuses privileged role and post-lock OID drift without issuing count",async()=>{
    results(row([]),row([{...role,safe:false}]));
    await expect(executeApprovedCount(target,creds,plan)).rejects.toThrow(/read-only table/);
    expect(mock.query.mock.calls.some(c=>c[0]?.text===plan.sql)).toBe(false);
    mock.query.mockReset();mock.query.mockResolvedValue(row([]));
    results(row([]),row([role]),row([relation]),row([]),row([{...relation,oid:"18431"}]));
    await expect(executeApprovedCount(target,creds,plan)).rejects.toThrow(/read-only table/);
    expect(mock.query.mock.calls.some(c=>c[0]?.text===plan.sql)).toBe(false);
  });
  it("bounds count to a nonnegative int64 string and never exposes raw driver error",async()=>{
    for(const v of ["-1","1e9","9".repeat(64),"9223372036854775808",1,null])expect(()=>validateCount(v)).toThrow();
    expect(validateCount("9223372036854775807")).toBe("9223372036854775807");
    mock.connect.mockRejectedValueOnce(new Error("sensitive host/password"));
    await expect(executeApprovedCount(target,creds,plan)).rejects.toThrow(/approved source could not complete/);
    expect(mock.end).toHaveBeenCalledOnce();
  });
  it("aborting an in-progress query closes the source connection and suppresses results",async()=>{
    const abort=new AbortController();
    results(row([]),row([role]),row([relation]),row([]),row([relation]));
    mock.query.mockImplementationOnce(()=>new Promise(()=>{}));
    const p=executeApprovedCount(target,creds,plan,abort.signal);
    const assertion=expect(p).rejects.toThrow(/cancelled/);
    await vi.waitFor(()=>expect(mock.query.mock.calls.some(c=>c[0]?.text===plan.sql)).toBe(true));
    abort.abort();
    await assertion;
    expect(mock.end).toHaveBeenCalledOnce();
  });
  it("a nonresponsive connection is closed by the hard source deadline",async()=>{
    vi.useFakeTimers();
    try {
      mock.connect.mockImplementationOnce(()=>new Promise(()=>{}));
      const p=executeApprovedCount(target,creds,plan);
      const assertion=expect(p).rejects.toThrow(/could not complete/);
      await vi.advanceTimersByTimeAsync(HARD_MS);
      await assertion;expect(mock.end).toHaveBeenCalledOnce();
      expect(mock.query).not.toHaveBeenCalled();
    } finally{vi.useRealTimers();}
  });
  it("already-aborted requests never open a client",async()=>{
    const abort=new AbortController();abort.abort();
    await expect(executeApprovedCount(target,creds,plan,abort.signal)).rejects.toThrow(/cancelled/);
    expect(mock.config).not.toHaveBeenCalled();
  });
});
