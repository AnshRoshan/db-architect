#!/bin/sh
# Hosted-only disposable fixture; no external Redis/daemon or real data.
set -eu
fail(){ printf '%s\n' "$*" >&2; exit 1; }
[ "${GITHUB_ACTIONS:-}" = true ] && [ "${RUNNER_ENVIRONMENT:-}" = github-hosted ] && [ "${RUNNER_OS:-}" = Linux ] ||
  fail "Only run this fixture on a disposable GitHub-hosted Linux runner."
case "${DOCKER_HOST:-}" in ''|unix://*) ;; *) fail "Refusing a remote Docker daemon.";; esac
ctx=$(docker context show)
case "$(docker context inspect "$ctx" --format '{{.Endpoints.docker.Host}}')" in unix://*) ;; *) fail "Refusing remote Docker context.";; esac
major=$(docker version --format '{{.Server.Version}}'); major=${major%%.*}
case "$major" in ''|*[!0-9]*) fail "Cannot verify local Docker Engine.";; esac
[ "$major" -ge 28 ] || fail "Docker Engine 28+ required for localhost publication isolation."
here=$(CDPATH='' cd "$(dirname "$0")" && pwd -P)
name="dba-redis-conformance-$(openssl rand -hex 8)"
admin_pw=$(openssl rand -hex 32)
reader_pw=$(openssl rand -hex 32)
[ "${#admin_pw}" -eq 64 ] && [ "${#reader_pw}" -eq 64 ] && [ "$admin_pw" != "$reader_pw" ] || fail "Generate distinct fixture-only credentials."
printf '::add-mask::%s\n::add-mask::%s\n' "$admin_pw" "$reader_pw"
network= container=
cleanup(){
  [ -z "$container" ] || docker rm -fv "$container" >/dev/null 2>&1 || :
  [ -z "$network" ] || docker network rm "$network" >/dev/null 2>&1 || :
}
trap cleanup EXIT
trap 'exit 130' HUP INT TERM
image=redis:8.12.2@sha256:1a83f8503a70bf0197c8a1dbf96a12ade5954714e9170955cc6e9159431b7a71
docker pull "$image"
network=$(docker network create --driver bridge "$name")
container=$(docker create --name "$name" --user redis --network "$network" --publish 127.0.0.1::6379 \
  --env "FIXTURE_ADMIN_PASSWORD=$admin_pw" "$image" sh -c 'exec redis-server --save "" --appendonly no --protected-mode yes --requirepass "$FIXTURE_ADMIN_PASSWORD"')
docker start "$container" >/dev/null
port=$(python3 - "$container" "$network" <<'PYFIXTURE'
import json,subprocess,sys
c=json.loads(subprocess.check_output(["docker","inspect",sys.argv[1]],text=True))[0]
n=json.loads(subprocess.check_output(["docker","network","inspect",sys.argv[2]],text=True))[0]
assert c["HostConfig"]["Privileged"] is False and c["Config"]["User"]=="redis"
assert len(c["NetworkSettings"]["Networks"])==1 and set(n["Containers"])=={c["Id"]}
ports={name:bindings for name,bindings in c["NetworkSettings"]["Ports"].items() if bindings}
assert list(ports)==["6379/tcp"] and len(ports["6379/tcp"])==1
binding=ports["6379/tcp"][0]
assert binding["HostIp"]=="127.0.0.1" and 1024<=int(binding["HostPort"])<=65535
assert all(m["Type"]=="volume" for m in c["Mounts"]), "no bind mounts"
print(binding["HostPort"])
PYFIXTURE
)
admin(){
  docker exec --env "REDISCLI_AUTH=$admin_pw" "$container" redis-cli --raw "$@"
}
ready=false
for i in $(seq 1 30); do
  if [ "$(admin PING 2>/dev/null)" = PONG ]; then ready=true; break; fi
  sleep 1
done
"$ready" || fail "Disposable Redis did not become ready."
python3 - "$port" <<'PYFIXTURE'
import json,socket,subprocess,sys
entries=json.loads(subprocess.check_output(["ip","-j","-4","addr","show","up","scope","global"],text=True))
addresses={row["local"] for entry in entries for row in entry.get("addr_info",[]) if row.get("family")=="inet"}
assert addresses, "No non-loopback runner address to verify"
for address in addresses:
    try:
        conn=socket.create_connection((address,int(sys.argv[1])),timeout=2)
    except OSError:
        continue
    conn.close()
    raise AssertionError("Redis fixture accepted non-loopback traffic")
print("Disposable Redis fixture published only on loopback.")
PYFIXTURE
# Only the disposable scanner can read these fixture key patterns; no general
# command category grants, writes, full-value GET, CONFIG or ACL changes.
[ "$(admin ACL SETUSER dba_conformance reset on ">$reader_pw" '~fixture:*' '~cap:*' '-@all' \
  +ping +hello +info +dbsize +select +scan +type +ttl '+memory|usage' \
  +strlen +hlen +llen +scard +zcard +xlen +exists +hscan +getrange +xrevrange '+client|setinfo' '+client|setname')" = OK ] ||
  fail "Create restricted fixture scanner."
seed(){
  admin "$@" >/dev/null
}
seed -n 0 HSET fixture:session:710001 status REDIS_PRIVATE_HASH_ALPHA visits 7
seed -n 0 EXPIRE fixture:session:710001 3600
seed -n 0 HSET fixture:session:710002 status REDIS_PRIVATE_HASH_BETA visits 8
seed -n 0 SET fixture:profile:720001 '{"display":"REDIS_PRIVATE_JSON_ALPHA","enabled":true,"score":7}'
seed -n 0 RPUSH fixture:queue:730001 REDIS_PRIVATE_LIST_ALPHA REDIS_PRIVATE_LIST_BETA
seed -n 0 SADD fixture:set:740001 REDIS_PRIVATE_SET_ALPHA REDIS_PRIVATE_SET_BETA
seed -n 0 SET outside:guard:780001 REDIS_PRIVATE_EXCLUDED_MATCH
seed -n 1 SET fixture:private:770001 REDIS_PRIVATE_EXCLUDED_DB
seed -n 2 ZADD fixture:ranking:750001 4 REDIS_PRIVATE_ZSET_ALPHA 8 REDIS_PRIVATE_ZSET_BETA
seed -n 2 XADD fixture:events:760001 '*' event_type REDIS_PRIVATE_STREAM_ALPHA duration 11
seed -n 2 SET fixture:profile:720002 '{"display":"REDIS_PRIVATE_JSON_BETA","enabled":false,"score":9}'
probe(){
  env -i PATH="$PATH" HOME="$HOME" GITHUB_ACTIONS=true REDIS_CONFORMANCE=disposable-hosted \
    REDIS_CONFORMANCE_CASE="$1" REDIS_CONFORMANCE_PORT="$port" REDIS_CONFORMANCE_PASSWORD="$reader_pw" \
    timeout 90s bun --no-install --no-env-file "$here/redis.ts"
}
probe metadata
# Snapshot one representative key in each selected DB; root remains internal
# to the fixture. No values or grants emitted. The scanner must not mutate data.
[ "$(admin -n 0 HGET fixture:session:710001 status)" = REDIS_PRIVATE_HASH_ALPHA ] || fail "Fixture hash changed"
[ "$(admin -n 2 ZCARD fixture:ranking:750001)" = 2 ] || fail "Fixture ranking changed"
[ "$(admin -n 0 EXISTS fixture:write-denied:990001)" = 0 ] || fail "Fixture write was unexpectedly accepted"
# Dense independent fixture in three DBs proves the *one total* sampling cap.
for db in 0 1 2; do
  for n in $(seq 1 60); do
    printf 'SET cap:item:%s REDIS_PRIVATE_CAP\n' "$((810000 + db * 1000 + n))"
  done | docker exec -i --env "REDISCLI_AUTH=$admin_pw" "$container" redis-cli -n "$db" --raw >/dev/null
done
probe cap
unset admin_pw reader_pw
