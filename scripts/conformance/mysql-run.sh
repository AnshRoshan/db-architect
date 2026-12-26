#!/bin/sh
# Hosted-only disposable fixture. Never connect to a real database or daemon.
set -eu
fail(){ printf '%s\n' "$*" >&2; exit 1; }
[ "${GITHUB_ACTIONS:-}" = true ] && [ "${RUNNER_ENVIRONMENT:-}" = github-hosted ] && [ "${RUNNER_OS:-}" = Linux ] ||
  fail "This conformance smoke only runs on a disposable GitHub-hosted Linux runner."
case "${DOCKER_HOST:-}" in ''|unix://*) ;; *) fail "Refusing a remote Docker daemon.";; esac
context=$(docker context show)
endpoint=$(docker context inspect "$context" --format '{{.Endpoints.docker.Host}}')
case "$endpoint" in unix://*) ;; *) fail "Refusing a remote Docker context.";; esac
major=$(docker version --format '{{.Server.Version}}')
major=${major%%.*}
case "$major" in ''|*[!0-9]*) fail "Could not verify local Docker Engine.";; esac
[ "$major" -ge 28 ] || fail "Docker Engine 28+ is required for localhost port publication isolation."
here=$(CDPATH='' cd "$(dirname "$0")" && pwd -P)
name="dba-mysql-conformance-$(openssl rand -hex 8)"
root_pw=$(openssl rand -hex 32)
reader_pw=$(openssl rand -hex 32)
[ "${#root_pw}" -eq 64 ] && [ "${#reader_pw}" -eq 64 ] && [ "$root_pw" != "$reader_pw" ] || fail "Generate distinct fixture-only credentials."
# Mask disposable fixture credentials before doing any Docker operations.
printf '::add-mask::%s\n::add-mask::%s\n' "$root_pw" "$reader_pw"
network=
container=
tlsdir=
cleanup(){
  [ -z "$tlsdir" ] || { rm -f -- "$tlsdir"/*.pem "$tlsdir"/*.csr "$tlsdir"/*.ext; rmdir -- "$tlsdir"; }
  [ -z "$container" ] || docker rm -fv "$container" >/dev/null 2>&1 || :
  [ -z "$network" ] || docker network rm "$network" >/dev/null 2>&1 || :
}
trap cleanup EXIT
trap 'exit 130' HUP INT TERM
image=mysql:8.4.13@sha256:40cbe63f35f4ebcf8261d4bf3eceabce8a7d0043fef38b36315206a0c91a60ea
docker pull "$image"
# A dedicated ordinary bridge is needed for Docker's localhost publication.
# No published access on external interfaces, no source DB connection.
network=$(docker network create --driver bridge "$name")
container=$(docker create --name "$name" --network "$network" \
  --publish 127.0.0.1::3306 --env "MYSQL_ROOT_PASSWORD=$root_pw" --env MYSQL_ROOT_HOST=localhost "$image")
docker start "$container" >/dev/null

port=$(python3 - "$container" "$network" <<'PY'
import json,subprocess,sys
c=json.loads(subprocess.check_output(["docker","inspect",sys.argv[1]],text=True))[0]
n=json.loads(subprocess.check_output(["docker","network","inspect",sys.argv[2]],text=True))[0]
assert c["HostConfig"]["Privileged"] is False
assert len(c["NetworkSettings"]["Networks"])==1 and set(n["Containers"])=={c["Id"]}
ports={name:bindings for name,bindings in c["NetworkSettings"]["Ports"].items() if bindings}
assert list(ports)==["3306/tcp"] and len(ports["3306/tcp"])==1
binding=ports["3306/tcp"][0]
assert binding["HostIp"]=="127.0.0.1" and 1024<=int(binding["HostPort"])<=65535
assert all(m["Type"]=="volume" for m in c["Mounts"]), "no bind mounts or persistent host files"
print(binding["HostPort"])
PY
)
# TCP, not the temporary initialization socket, proves the final server is up.
ready=false
for i in $(seq 1 60); do
  if docker exec --env "MYSQL_PWD=$root_pw" "$container" mysqladmin --protocol=TCP -h127.0.0.1 -uroot --connect-timeout=2 ping >/dev/null 2>&1 &&
    docker exec --env "MYSQL_PWD=$root_pw" "$container" mysql --protocol=socket -uroot -Nse 'SELECT 1' >/dev/null 2>&1; then
    ready=true
    break
  fi
  sleep 2
done
"$ready" || fail "Disposable MySQL server did not become ready."

# Now that the service listens, verify the published listener is not reachable
# on any non-loopback IPv4 address of this standard Linux runner.
python3 - "$port" <<'PYTHON'
import json,socket,subprocess,sys
entries=json.loads(subprocess.check_output(["ip","-j","-4","addr","show","up","scope","global"],text=True))
addresses={row["local"] for entry in entries for row in entry.get("addr_info",[]) if row.get("family")=="inet"}
assert addresses, "no non-loopback runner addresses to verify"
for address in addresses:
    try:
        connection=socket.create_connection((address,int(sys.argv[1])),timeout=2)
    except OSError:
        continue
    connection.close()
    raise AssertionError("fixture MySQL accepted a non-loopback connection")
print("Disposable MySQL fixture published on loopback only.")
PYTHON

# Initialization is root inside only this just-created container. The actual
# adapter gets a distinct REFERENCES-only account plus SHOW VIEW for one view.
docker exec -i --env "MYSQL_PWD=$root_pw" "$container" mysql --protocol=socket -uroot < "$here/mysql-fixture.sql"
{
  printf "CREATE USER 'dba_conformance'@'%%' IDENTIFIED BY '%s';\n" "$reader_pw"
  printf "%s\n" \
    "GRANT REFERENCES ON fixturecore.* TO 'dba_conformance'@'%';" \
    "GRANT REFERENCES ON fixturesales.* TO 'dba_conformance'@'%';" \
    "GRANT REFERENCES ON fixtureexcluded.* TO 'dba_conformance'@'%';" \
    "GRANT SHOW VIEW ON fixturesales.order_summary TO 'dba_conformance'@'%';"
} | docker exec -i --env "MYSQL_PWD=$root_pw" "$container" mysql --protocol=socket -uroot
# No inherited application config, token, database URL or provider key.
env -i PATH="$PATH" HOME="$HOME" GITHUB_ACTIONS=true MYSQL_CONFORMANCE=disposable-hosted \
  MYSQL_CONFORMANCE_PORT="$port" MYSQL_CONFORMANCE_PASSWORD="$reader_pw" \
  timeout 120s bun --no-install --no-env-file "$here/mysql.ts"

# Separate fresh Node processes: NODE_EXTRA_CA_CERTS is read at startup.
# Never add fixture roots to the OS trust store or change external DNS.
tlsdir=$(mktemp -d)
umask 077
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj '/CN=DB Architect fixture root' \
  -addext 'basicConstraints=critical,CA:TRUE' -addext 'keyUsage=critical,keyCertSign,cRLSign' \
  -keyout "$tlsdir/root-key.pem" -out "$tlsdir/root.pem" >/dev/null 2>&1
install_fixture_leaf(){
  dns=$1
  serial=$2
  days=$3
  openssl req -newkey rsa:2048 -nodes -subj "/CN=$dns" -keyout "$tlsdir/server-key.pem" -out "$tlsdir/server.csr" >/dev/null 2>&1
  printf '%s\n' "subjectAltName=DNS:$dns" 'basicConstraints=critical,CA:FALSE' 'extendedKeyUsage=serverAuth' 'keyUsage=digitalSignature,keyEncipherment' > "$tlsdir/server.ext"
  openssl x509 -req -in "$tlsdir/server.csr" -days "$days" -CA "$tlsdir/root.pem" -CAkey "$tlsdir/root-key.pem" \
    -set_serial "$serial" -extfile "$tlsdir/server.ext" -out "$tlsdir/server-cert.pem" >/dev/null 2>&1
  # Only the public CA and disposable server pair enter the disposable volume.
  for file in ca.pem server-cert.pem server-key.pem; do
    origin=$file
    if [ "$file" = ca.pem ]; then origin=root.pem; fi
    docker exec -i --user mysql "$container" sh -c 'umask 077; cat > "/var/lib/mysql/$1"' sh "$file" < "$tlsdir/$origin"
  done
  docker exec --env "MYSQL_PWD=$root_pw" "$container" mysql --protocol=socket -uroot -e 'ALTER INSTANCE RELOAD TLS'
}
probe(){
  mode=$1
  shift
  env -i PATH="$PATH" HOME="$HOME" GITHUB_ACTIONS=true MYSQL_CONFORMANCE=disposable-hosted \
    MYSQL_CONFORMANCE_PORT="$port" MYSQL_CONFORMANCE_PASSWORD="$reader_pw" DB_ARCHITECT_HOST_ALLOWLIST=localhost \
    MYSQL_TLS_CASE="$mode" "$@" timeout 90s node --dns-result-order=ipv4first node_modules/vitest/vitest.mjs run --config scripts/conformance/mysql-tls.vitest.config.mts
}
# The adapter's positive check cannot pass through a plaintext fallback.
docker exec --env "MYSQL_PWD=$root_pw" "$container" mysql --protocol=socket -uroot \
  -e "ALTER USER 'dba_conformance'@'%' REQUIRE SSL"
install_fixture_leaf localhost 101 2
probe trusted "NODE_EXTRA_CA_CERTS=$tlsdir/root.pem"
probe untrusted
install_fixture_leaf wrong.fixture.invalid 102 2
probe wrong-name "NODE_EXTRA_CA_CERTS=$tlsdir/root.pem"
unset root_pw reader_pw
