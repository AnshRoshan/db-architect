#!/bin/sh
# Destructive cleanup is permitted ONLY for a new synthetic project on an
# ephemeral GitHub Actions runner. No real metadata/source connection.
set -eu
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "CI-only disposable smoke; use demo.sh for your local workspace." >&2; exit 1; }
here=$(CDPATH='' cd "$(dirname "$0")" && pwd -P)
repo=$(CDPATH='' cd "$here/../.." && pwd -P)
state_dir="$repo/.env.db-architect-demo.local"
state="$state_dir/settings.env"
project=$("$here/demo.sh" project)
sentinel="$project-sentinel"
snapshot="$state_dir/ci-workspace.json"
[ ! -e "$state_dir" ] || { echo "Refusing to reuse existing demo state." >&2; exit 1; }
docker version >/dev/null
containers=$(docker ps -aq --filter "label=com.docker.compose.project=$project")
volumes=$(docker volume ls --filter "label=com.docker.compose.project=$project" -q)
networks=$(docker network ls --filter "label=com.docker.compose.project=$project" -q)
[ -z "$containers$volumes$networks" ]
! docker container inspect "$sentinel" >/dev/null 2>&1
! docker network inspect "$sentinel" >/dev/null 2>&1
compose() { docker compose --project-name "$project" --env-file "$state" --file "$here/compose.yaml" "$@"; }
sentinel_container_created=false
sentinel_network_created=false
cleanup(){
  if "$sentinel_container_created"; then docker rm -f "$sentinel" >/dev/null 2>&1 || :; fi
  if "$sentinel_network_created"; then docker network rm "$sentinel" >/dev/null 2>&1 || :; fi
  [ ! -f "$state" ] || compose down --volumes --remove-orphans >/dev/null 2>&1 || :
}
trap cleanup EXIT
trap 'exit 130' HUP INT TERM
DB_ARCHITECT_DEMO_PORT=31472 "$here/demo.sh" up

app=$(compose ps -q app)
metadata=$(compose ps -q metadata)
[ -n "$app" ] && [ -n "$metadata" ]
# Never print docker inspect: local runtime secrets can legitimately be present
# in the container environment. Verify only the assertions in Python.
network=$(python3 - "$app" "$metadata" "$state" <<'PY'
import json,subprocess,sys,pathlib
app,db=json.loads(subprocess.check_output(["docker","inspect",sys.argv[1],sys.argv[2]],text=True))
generated=dict(line.split("=",1) for line in pathlib.Path(sys.argv[3]).read_text().splitlines())
assert app["State"]["Health"]["Status"]==db["State"]["Health"]["Status"]=="healthy"
assert app["Config"]["User"]=="node" and not app["HostConfig"]["Privileged"]
assert app["NetworkSettings"]["Ports"]=={"3000/tcp":[{"HostIp":"127.0.0.1","HostPort":generated["DEMO_PORT"]}]}
assert not any(db["NetworkSettings"]["Ports"].values())
assert not app["Mounts"]
an=app["NetworkSettings"]["Networks"]; dn=db["NetworkSettings"]["Networks"]
assert len(an)==1 and set(an)==set(dn)
env=dict(value.split("=",1) for value in app["Config"]["Env"])
assert env["DB_ARCHITECT_ASK_DATA_LIVE"]=="false" and not env["DB_ARCHITECT_ASK_DATA_TARGET"]
assert not env["ANTHROPIC_API_KEY"] and not env["OPENAI_API_KEY"] and not env["DB_ARCHITECT_HOST_ALLOWLIST"]
assert env["NEXT_TELEMETRY_DISABLED"]=="1" and env["DB_ARCHITECT_SECRET"]==generated["DEMO_SEAL_KEY"]
assert env["DATABASE_URL"]=="postgresql://dbarchitect:"+generated["DEMO_DB_APP_PASSWORD"]+"@metadata:5432/db_architect"
assert not db["HostConfig"]["Privileged"]
name=next(iter(an))
info=json.loads(subprocess.check_output(["docker","network","inspect",name],text=True))[0]
assert info["Internal"] is True
# The image config/history must not contain any generated runtime secret.
image=app["Image"]
metadata=subprocess.check_output(["docker","image","inspect",image])
history=subprocess.check_output(["docker","history","--no-trunc",image])
for key in ("DEMO_DB_ADMIN_PASSWORD","DEMO_DB_APP_PASSWORD","DEMO_SEAL_KEY"):
    secret=generated[key].encode()
    assert secret not in metadata and secret not in history
print(name)
PY
)
printf 'Only a localhost app port on the shared internal metadata network: %s\n' "$network"
image=$(docker inspect --format '{{.Image}}' "$app")
# Verify the actual image filesystem, independently of Dockerfile source. The
# ephemeral scan container is disconnected and receives only fixture secrets
# in its runtime environment, never build arguments. Do not print matches.
docker run --rm --network none --env-file "$state" --entrypoint node "$image" -e '
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const app="/app",keys=["DEMO_DB_ADMIN_PASSWORD","DEMO_DB_APP_PASSWORD","DEMO_SEAL_KEY"];
const secrets=keys.map(k=>Buffer.from(process.env[k]||""));
assert.ok(secrets.every(v=>v.length===64));
for(const p of [".env",".env.local",".env.db-architect-demo.local",".git","website","deploy"])assert.ok(!fs.existsSync(path.join(app,p)));
const buf=Buffer.alloc(1024*1024),overlap=63;
function check(file){
 const fd=fs.openSync(file,"r");try{
 let tail=Buffer.alloc(0),read;
 while((read=fs.readSync(fd,buf,0,buf.length,null))>0){
  const bytes=Buffer.concat([tail,buf.subarray(0,read)]);
  assert.ok(!secrets.some(v=>bytes.includes(v)),"Generated runtime secret was found in the image filesystem");
  tail=Buffer.from(bytes.subarray(Math.max(0,bytes.length-overlap)));
 }
 }finally{fs.closeSync(fd);}
}
function walk(dir){for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
 const p=path.join(dir,entry.name);
 if(entry.isDirectory())walk(p);else if(entry.isFile())check(p);
}}
walk(app);console.log("No generated demo secrets or local configuration in the app image filesystem.");
'
# Create a completely synthetic HTTP sentinel on a different isolated bridge.
# Prove it's functioning locally, then require the demo app cannot reach it.
docker network create --internal "$sentinel" >/dev/null
sentinel_network_created=true
docker run -d --name "$sentinel" --network "$sentinel" --entrypoint node \
  node:24.24.0-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 \
  -e 'require("node:http").createServer((q,r)=>r.end("fixture")).listen(8999,"0.0.0.0")' >/dev/null
sentinel_container_created=true
docker exec "$sentinel" node -e '
(async()=>{for(let i=0;i<20;i++){try{const r=await fetch("http://127.0.0.1:8999",{signal:AbortSignal.timeout(1000)});if(await r.text()==="fixture")return;}catch{}await new Promise(r=>setTimeout(r,250));}process.exit(1);})()
'
ip=$(docker inspect --format "{{(index .NetworkSettings.Networks \"$sentinel\").IPAddress}}" "$sentinel")
docker exec "$app" node -e '
const assert=require("node:assert/strict");assert.match(process.argv[1],/^\d+\.\d+\.\d+\.\d+$/);
fetch("http://"+process.argv[1]+":8999",{signal:AbortSignal.timeout(2500)}).then(()=>process.exit(1),()=>process.exit(0))
' "$ip"
echo "Separate synthetic service unreachable from the isolated demo network."
python3 "$here/check-demo.py" --port 31472 --snapshot "$snapshot"
"$here/demo.sh" down
# Recreate the containers using the same locally generated credentials and
# retained named metadata volume. The user's normal up/down lifecycle.
"$here/demo.sh" up
python3 "$here/check-demo.py" --port 31472 --snapshot "$snapshot" --restart
echo "Disposable Docker local demo smoke passed."
