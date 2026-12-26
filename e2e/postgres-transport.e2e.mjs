// Local synthetic PostgreSQL transport integration. Never uses DATABASE_URL or
// any existing connection. Requires local PostgreSQL tools, Node, openssl and
// the repository's installed dependencies; no network/download required.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { once } from "node:events";
import { Client } from "pg";

const value = process.env.PG_TRANSPORT_TEST_PG_ROOT;
const root = value ? path.resolve(value) : "";
assert.ok(root && ["initdb", "pg_ctl", "postgres"].every(bin => existsSync(path.join(root, "bin", bin))),
  "Provide PG_TRANSPORT_TEST_PG_ROOT (installation prefix of disposable local PostgreSQL tools)");
const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pg-transport-fixture-"));
await fs.chmod(dir, 0o700);
const password = () => randomBytes(24).toString("base64url");
const adminPassword = password(), readerPassword = password();
const data = path.join(dir, "data"), log = path.join(dir, "postgres.log");
const ca = path.join(dir, "ca.pem"), caKey = path.join(dir, "ca.key");
const key = path.join(dir, "server.key"), csr = path.join(dir, "server.csr");
const good = path.join(dir, "verified.pem"), wrong = path.join(dir, "wrong.pem");
const childEnv = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: dir, LANG: "C.UTF-8", LD_LIBRARY_PATH: path.join(root, "lib") };
const pg = (bin, args) => execFileSync(path.join(root, "bin", bin), args, { env: childEnv, stdio: "ignore", timeout: 30000 });
const openssl = args => execFileSync("openssl", args, { env: childEnv, stdio: "ignore", timeout: 30000 });
let started = false;
async function freePort() {
  const listener = net.createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  return port;
}
const port = await freePort();
function start(cert) {
  const tls = cert ? `-c ssl=on -c ssl_cert_file=${cert} -c ssl_key_file=${key}` : "-c ssl=off";
  // pg_ctl -o is parsed by a shell; this harness owns both paths (mkdtemp)
  // and does not interpolate an externally supplied source address.
  assert.ok(/^[a-zA-Z0-9_\/.-]+$/.test(dir), "Use a simple temporary directory path");
  try {
    pg("pg_ctl", ["-D", data, "-l", log, "-o", `-h 127.0.0.1 -p ${port} -c unix_socket_directories='' ${tls}`, "-w", "start"]);
    started = true;
  } catch (error) {
    // If startup timed out after spawning postgres, stop only this fixture's
    // process rather than deleting its still-live data directory.
    try { pg("pg_ctl", ["-D", data, "status"]); started = true; } catch { /* not running */ }
    throw error;
  }
}
function stop() {
  if (!started) return;
  pg("pg_ctl", ["-D", data, "-m", "fast", "-w", "stop"]);
  started = false;
}
function run(mode, trusted) {
  // Set trusted roots at process launch, never in a request/driver option.
  // Use only fixture-owned values and the repository's pinned Vitest runtime.
  const env = {
    PATH: childEnv.PATH, HOME: dir, LANG: "C.UTF-8", NODE_ENV: "test",
    NODE_OPTIONS: "--max-old-space-size=512 --dns-result-order=ipv4first",
    DB_ARCHITECT_HOST_ALLOWLIST: "localhost, 127.0.0.1",
    DB_ARCHITECT_PG_LOCAL_PLAINTEXT_PORTS: String(port),
    PG_TRANSPORT_FIXTURE_PORT: String(port), PG_TRANSPORT_FIXTURE_PASSWORD: readerPassword,
    PG_TRANSPORT_FIXTURE_MODE: mode, ...(trusted ? { NODE_EXTRA_CA_CERTS: ca } : {}),
  };
  execFileSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run", "--config", "e2e/postgres-transport.vitest.config.mts"], {
    env, stdio: "inherit", timeout: 120000,
  });
  console.log(`PASS synthetic PostgreSQL transport: ${mode}`);
}
try {
  const pw = path.join(dir, "password");
  await fs.writeFile(pw, adminPassword, { mode: 0o600 });
  openssl(["req", "-x509", "-nodes", "-newkey", "rsa:2048", "-days", "1", "-keyout", caKey, "-out", ca, "-subj", "/CN=Disposable PG transport CA", "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign"]);
  openssl(["req", "-nodes", "-newkey", "rsa:2048", "-keyout", key, "-out", csr, "-subj", "/CN=localhost"]);
  await fs.chmod(key, 0o600);
  for (const [cert, san, serial] of [[good, "DNS:localhost,IP:127.0.0.1", "1"], [wrong, "DNS:wrong.fixture.test", "2"]]) {
    const ext = path.join(dir, "extensions");
    await fs.writeFile(ext, `subjectAltName=${san}\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n`);
    openssl(["x509", "-req", "-in", csr, "-CA", ca, "-CAkey", caKey, "-set_serial", serial, "-days", "1", "-out", cert, "-extfile", ext]);
  }
  const share = path.join(root, "share", "postgresql");
  pg("initdb", ["-D", data, ...(existsSync(share) ? ["-L", share] : []), "-U", "fixture_admin", "--auth-local=trust", "--auth-host=scram-sha-256", `--pwfile=${pw}`, "--no-locale", "--encoding=UTF8"]);
  start(good);
  const seedConnection = database => new Client({ host: "127.0.0.1", port, database, user: "fixture_admin", password: adminPassword, ssl: false, connectionTimeoutMillis: 3000 });
  const admin = seedConnection("postgres");
  try {
    await admin.connect();
    await admin.query("CREATE DATABASE fixture_transport");
    await admin.query(`CREATE ROLE fixture_reader LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${readerPassword}'`);
  } finally { await admin.end(); }
  const seed = seedConnection("fixture_transport");
  try {
    await seed.connect();
    await seed.query("CREATE TABLE public.items (id integer PRIMARY KEY, label text NOT NULL)");
    await seed.query("INSERT INTO public.items VALUES (1, 'synthetic'), (2, 'synthetic')");
    await seed.query("GRANT CONNECT ON DATABASE fixture_transport TO fixture_reader");
    await seed.query("GRANT USAGE ON SCHEMA public TO fixture_reader");
    await seed.query("GRANT SELECT ON public.items TO fixture_reader");
    await seed.query("ALTER ROLE fixture_reader SET default_transaction_read_only = on");
  } finally { await seed.end(); }
  run("trusted", true);
  run("untrusted", false);
  stop();
  start(wrong);
  run("wrong-identity", true);
  stop();
  start(null);
  run("no-tls", true);
  console.log("PASS actual disposable PG test, discovery, scan and sample: certificate chain, identity, legacy aliases, no downgrade, explicit plaintext");
} finally {
  try { stop(); } finally { if (!started) await fs.rm(dir, { recursive: true, force: true }); }
}
