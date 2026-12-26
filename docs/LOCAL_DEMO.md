# Local-only Docker demo (experimental)

This is a reproducible **local synthetic demo candidate**, not a database
gateway, hosted application, production installer or security certification.
The public project website remains a separate static site. The demo seeds
fictional PostgreSQL, MongoDB and Redis **models**, not separate running source
databases. It needs only its own persistent PostgreSQL metadata database.

The existing application's open demo entry point uses a shared demo identity.
Never expose this stack publicly, forward its port, place real data/credentials
inside it, or attach the demo to a production network. Do not use it as a
multi-user or production deployment. See [known limitations](../SECURITY.md).

## Requirements

- Local Docker Engine 28+ or compatible Docker Desktop, with Compose v2
  supporting `up --wait --wait-timeout`. Use a local Unix socket/named pipe
  (Linux, macOS or WSL2 shell), not a remote SSH/TCP daemon.
- OpenSSL and standard POSIX shell tools. Allow Docker enough disk space and
  memory to install dependencies and build the Next.js application.
- Linux amd64/arm64 are the shared architectures in the pinned official
  Bun, Node and PostgreSQL image manifests. The initial smoke is on a GitHub
  Linux runner; other host platforms require independent verification.
- Internet access **during image/dependency installation**. Runtime is a
  separate internal network; do not add a second network to make an external
  source/provider work.

Docker's [port publishing guidance](https://docs.docker.com/engine/network/port-publishing)
notes a same-L2 network reachability issue in older engines even with a
localhost binding. The wrapper requires Engine 28+ and publishes only
`127.0.0.1`. This does not protect a deliberately reconfigured daemon or
privileged host users.

## Run from the checkout

```sh
./deploy/local-demo/demo.sh up
```

The wrapper builds the app from `package.json` and the frozen `bun.lock`,
starts a PostgreSQL 17 metadata service, and waits for authenticated database
readiness and the application's actual schema-ready health response.
Open **http://localhost:3000** and choose **Explore the demo workspace**.

If port 3000 is already in use, choose an unused port before the first run:

```sh
DB_ARCHITECT_DEMO_PORT=3001 ./deploy/local-demo/demo.sh up
```

The local settings file retains the port across restarts. The application
metadata service has no host-published port. The app explicitly disables the
live COUNT pilot and provider keys, and does not configure a separate source
connection. The internal bridge isolates ordinary external networking; it is
not a connector disable, host firewall or guarantee against all egress. The
application’s own metadata host remains a permitted destination under its
current connection logic. Do not enter real credentials/data or attach other
networks. Source adapters and separately deployed features are not claimed
to work in this isolated demo.

## Local state and lifecycle

```sh
./deploy/local-demo/demo.sh status
./deploy/local-demo/demo.sh logs
./deploy/local-demo/demo.sh down
./deploy/local-demo/demo.sh up
```

The first run creates an ignored, local settings directory
`.env.db-architect-demo.local/` with separate random database admin password,
application database password and encryption seal key, and a unique stable
project name derived from the checkout path. It never sources or overwrites
your normal `.env.local`. Existing state is reused only if owned by the
current user, directory mode 700 and settings mode 600; use a normal POSIX
filesystem (WSL native filesystem rather than a permissive mount). The wrapper
refuses broadly readable credentials instead of silently changing permissions.
Retain these settings together with the named
metadata volume; otherwise you may lose access to the stored local workspace.
Don't copy settings, logs, Docker inspection output or database contents into
Git or a support issue without reviewing them. Local Docker configuration is
accessible to privileged users of the host; it is not a production secret
manager.

The official PostgreSQL image initializes a dedicated non-superuser role owning
only this application database on first use of a fresh volume. Initialization
scripts do not rerun on existing data. **Do not delete settings and restart
against an existing volume to rotate credentials.** The wrapper refuses to
generate replacement passwords for an already existing demo volume. If an
initialization attempt fails, inspect the local state; it is not automatically
deleted or overwritten.

Normal `down` stops/removes the demo containers/network while retaining the named
metadata volume and local settings. Recreate them with `up`. To remove the
synthetic workspace permanently, first ensure you have no desired data in it,
then deliberately run:

```sh
project="$(./deploy/local-demo/demo.sh project)"
docker compose --project-name "$project" \
  --env-file "$PWD/.env.db-architect-demo.local/settings.env" \
  --file "$PWD/deploy/local-demo/compose.yaml" down --volumes
```

**This deletes the demo's metadata volume and its stored workspaces.**
Only after intentionally deleting that disposable volume may you remove its
local settings directory. There is no automated destructive reset command and
no system-wide prune operation. Moving the checkout changes the derived
project name; stop the original project first and keep its settings with its
original volume rather than silently importing it.

## Build & verification boundary

The Dockerfile pins official multi-architecture Bun, Node and PostgreSQL
release digests. The app's multi-stage Node build copies in the pinned Bun
binary, installs from the frozen lock, and builds Next.js with a syntactic
build-only URL and no network during compilation. Only explicit source/build
inputs are copied; local environment/configuration files and Git history are
excluded. Runtime uses a non-root Node user and generated local credentials.

The dedicated [local demo CI smoke](../.github/workflows/local-demo-smoke.yml)
uses a fresh isolated GitHub-hosted Docker project, checks the real application
health and synthetic demo API, verifies loopback-only port publication,
isolation from a separate internal-network sentinel (not all host/DNS paths),
no runtime-secret leakage in the built app image,
and container recreation with preserved metadata. Cleanup removes only that
generated CI project's disposable data. It performs no image/package
publication, provider requests, source queries, or hosted deployment.

Do not describe this candidate as a tested Docker quickstart until the actual
container smoke has passed. No registry image for DB Architect is promised by
these source files. Base image/dependency licensing and security updates are
separate from the application's MIT license; upgrade pinned versions/digests
through reviewed compatibility tests.

References: [Bun Docker guide](https://bun.sh/guides/ecosystem/docker),
[official Postgres initialization](https://hub.docker.com/_/postgres),
[Compose startup order](https://docs.docker.com/compose/how-tos/startup-order/).
