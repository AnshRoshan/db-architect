# PostgreSQL architecture connection transport

The PostgreSQL architecture connector (connection test, schema discovery, catalog
introspection and consented row preview) uses one transport policy. It does not
probe the server, accept an untrusted certificate, or retry in plaintext after
a TLS error. A successful connection test reports the transport actually used;
a saved connection that has not been tested under this policy is not proof of
verified transport.

## Profiles

| API `sslMode` | Effective behavior |
|---|---|
| Omitted or `verify-full` | Verify the trusted certificate chain and the exact configured DNS hostname or IP SAN. DNS uses SNI; literal IPs do not. |
| Legacy `prefer`, `require` | Same verified TLS behavior; no fallback. Encrypted stored values are retained until an administrator explicitly updates them. |
| `disable` | Plaintext only for exact literal `127.0.0.1`, with both explicit host allowlist membership and an operator-approved exact port. |
| Any other value | Rejected before connecting. |

This is separate from the dedicated Ask Data live COUNT pilot, which still
requires its own operator approval, pinned address and `sslMode: "require"`.
It does not change the application's metadata database connection or MySQL,
MongoDB and Redis transports.

## Upgrade existing deployments

1. Inventory your PostgreSQL architecture sources. They may previously have
   accepted unverified or unsupported TLS. This upgrade intentionally refuses
   those connections rather than rewriting old stored settings or weakening
   their transport.
2. Configure PostgreSQL with a certificate trusted by the Node process. The
   configured DNS hostname must pass Node's standard certificate identity
   verification (use a matching DNS SAN; Node may accept a legacy matching CN
   when there is no DNS SAN). A literal IP requires the matching IP SAN. For
   a private CA, configure the process with
   `NODE_EXTRA_CA_CERTS=/trusted/operator/ca.pem` before starting Node. The
   trust roots are controlled by the deployment, not by a request or stored
   source credential. Restart the service after changing trust configuration.
3. In Connect, administrators can opt into the explicit **Use verified TLS**
   profile for a saved architecture connection. An authenticated project
   administrator can also PATCH `/api/v1/connections` with
   `{"connectionId":"<saved-id>","sslMode":"verify-full"}`. This validates the
   saved connection, encrypts its profile, resets the old test state and
   requires a fresh test. Existing `prefer` and `require` connections already
   use verified TLS even before the update. Never use the old status as
   evidence of certificate verification.
4. Retest every relevant source; if its certificate or hostname fails, correct
   that source's trust chain, identity or connection configuration. Do not
   disable certificate verification or use a request-provided CA. A successful
   test under the new policy shows `transportProfile: "verified_tls"`.
5. For a disposable local-only PostgreSQL fixture without TLS, an operator can
   explicitly configure both `DB_ARCHITECT_HOST_ALLOWLIST=127.0.0.1` (alongside
   any other previously approved hosts) and
   `DB_ARCHITECT_PG_LOCAL_PLAINTEXT_PORTS=5433` (comma-separated exact decimal
   ports; no ranges or wildcards). Use literal host `127.0.0.1`, the approved
   port and `sslMode: "disable"`. A successful test reports
   `transportProfile: "local_plaintext"`. DNS aliases (including localhost),
   other loopback addresses and all private/remote endpoints remain
   ineligible. The metadata database's implicit host permission is not a
   plaintext exception. This is not a production certificate workaround.
   For the existing local architecture E2E harness, set `PG_SSL_MODE=disable`
   and start the fixture app with the same explicit host and port approvals;
   by default the harness now requests verified TLS.

A test is a record of the transport at the time it ran, not continuous
verification of the endpoint or its current trust store. Keep source grants
read-only and use infrastructure network/egress controls. The preexisting
architecture host guard is textual; this profile does not pin DNS or prove a
complete SSRF boundary.

Driver references: [node-postgres SSL](https://node-postgres.com/features/ssl),
[Node TLS identity verification](https://nodejs.org/api/tls.html#tlscheckserveridentityhostname-cert),
[Node extra CA certificates](https://nodejs.org/api/cli.html#node_extra_ca_certsfile).

## Reproducible transport regression

Run the focused unit/route tests with the normal test command. The independent
synthetic integration harness described below creates its own temporary
loopback PostgreSQL source, test CA, certificates and credentials; never
point it at a deployed source.

With a local PostgreSQL installation containing `bin/initdb`, `bin/pg_ctl`,
`bin/postgres` and its runtime libraries, OpenSSL and installed repository
dependencies:

```sh
PG_TRANSPORT_TEST_PG_ROOT=/path/to/local/postgresql node e2e/postgres-transport.e2e.mjs
```

This runner uses the real PostgreSQL driver and all four architecture adapter
paths, testing both DNS and IP certificate identity, untrusted chains, a
trusted wrong-identity certificate, a server without TLS and the explicitly
approved plaintext-only fixture. It is not production source testing.
