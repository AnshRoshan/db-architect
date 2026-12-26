#!/bin/sh
# Local synthetic demo only. Never point this wrapper at a remote Docker host.
set -eu

fail() { printf '%s\n' "$*" >&2; exit 1; }
here=$(CDPATH='' cd "$(dirname "$0")" && pwd -P)
repo=$(CDPATH='' cd "$here/../.." && pwd -P)
state_dir="$repo/.env.db-architect-demo.local"
state="$state_dir/settings.env"
command -v openssl >/dev/null 2>&1 || fail "OpenSSL is needed to generate local demo secrets."
project_hash=$(printf '%s' "$repo" | openssl dgst -sha256 | awk '{print substr($NF,1,12)}')
case "$project_hash" in *[!0-9a-f]*|'') fail "Could not derive a stable demo project name.";; esac
[ "${#project_hash}" -eq 12 ] || fail "Could not derive a stable demo project name."
project="db-architect-demo-$project_hash"

action=${1:-up}
[ "$#" -le 1 ] || fail "Usage: $0 [up|status|logs|down|project]"
case "$action" in
  project) printf '%s\n' "$project"; exit 0 ;;
  up|status|logs|down) ;;
  *) fail "Usage: $0 [up|status|logs|down|project]" ;;
esac

command -v docker >/dev/null 2>&1 || fail "Install and start a local Docker Engine/Desktop (Engine 28+ and Compose v2)."
docker compose version >/dev/null 2>&1 || fail "Docker Compose v2 is required."
# Treat TCP/SSH or unknown daemon contexts as remote. Never deploy this demo
# onto a remote engine or make its shared demo identity reachable by strangers.
context=$(docker context show 2>/dev/null) || fail "Could not identify the local Docker context."
endpoint=$(docker context inspect "$context" --format '{{.Endpoints.docker.Host}}' 2>/dev/null) || fail "Could not inspect the Docker context."
case "$endpoint" in unix://*|npipe://*) ;; *) fail "Use a local Unix-socket or named-pipe Docker context.";; esac
case "${DOCKER_HOST:-}" in ''|unix://*|npipe://*) ;; *) fail "The demo does not support remote DOCKER_HOST.";; esac
version=$(docker version --format '{{.Server.Version}}' 2>/dev/null) || fail "Start the local Docker daemon first."
major=${version%%.*}
case "$major" in ''|*[!0-9]*) fail "Could not verify Docker Engine 28+.";; esac
[ "$major" -ge 28 ] || fail "Docker Engine 28+ is required for localhost port publication isolation."
docker compose up --help | grep -q -- '--wait-timeout' || fail "Update Docker Compose to a version supporting --wait-timeout."

# Only our ignored, generated state supplies these four variables. Host app
# environment or another .env.local never enters the container configuration.
unset DEMO_DB_ADMIN_PASSWORD DEMO_DB_APP_PASSWORD DEMO_SEAL_KEY DEMO_PORT COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_PROFILES COMPOSE_ENV_FILES
[ ! -L "$state_dir" ] && [ ! -L "$state" ] || fail "Refusing to use symlinked demo state."

# Check existing state too, rather than silently using broadly readable
# credentials. GNU and BSD stat differ; local WSL must use a filesystem with
# normal Unix owner/mode semantics.
private_state_path() {
  owner=$(stat -c '%u' "$1" 2>/dev/null) || owner=$(stat -f '%u' "$1" 2>/dev/null) || fail "Cannot verify local demo state ownership."
  mode=$(stat -c '%a' "$1" 2>/dev/null) || mode=$(stat -f '%Lp' "$1" 2>/dev/null) || fail "Cannot verify local demo state permissions."
  [ "$owner" = "$(id -u)" ] && [ "$mode" = "$2" ] || fail "Demo state must be owned by you with directory mode 700 and settings mode 600; inspect permissions manually."
}
if [ -e "$state_dir" ]; then
  [ -d "$state_dir" ] || fail "Invalid demo state directory."
  private_state_path "$state_dir" 700
fi

if [ -e "$state" ] && [ ! -f "$state" ]; then
  fail "Invalid demo settings path."
fi

if [ ! -f "$state" ]; then
  [ "$action" = up ] || fail "No demo state exists. Run $0 up first."
  # Do not create new passwords against an existing metadata volume. Losing
  # the state file requires deliberate recovery or an explicitly chosen reset.
  existing=$(docker volume ls --filter "label=com.docker.compose.project=$project" --format '{{.Name}}') || fail "Could not check for existing demo volumes."
  [ -z "$existing" ] || fail "An existing demo volume lacks its settings file. Recover the settings or explicitly reset the disposable volume first."
  port=${DB_ARCHITECT_DEMO_PORT:-3000}
  case "$port" in ''|0*|*[!0-9]*) fail "Choose an unused local port between 1024 and 65535.";; esac
  [ "${#port}" -le 5 ] && [ "$port" -ge 1024 ] && [ "$port" -le 65535 ] || fail "Choose an unused local port between 1024 and 65535."
  umask 077
  mkdir -p "$state_dir"
  private_state_path "$state_dir" 700
  pending=$(mktemp "$state_dir/settings.XXXXXX")
  trap 'rm -f "$pending"' EXIT
  trap 'exit 130' HUP INT TERM
  admin_password=$(openssl rand -hex 32)
  app_password=$(openssl rand -hex 32)
  seal_key=$(openssl rand -hex 32)
  {
    printf 'DEMO_DB_ADMIN_PASSWORD=%s\n' "$admin_password"
    printf 'DEMO_DB_APP_PASSWORD=%s\n' "$app_password"
    printf 'DEMO_SEAL_KEY=%s\n' "$seal_key"
    printf 'DEMO_PORT=%s\n' "$port"
  } > "$pending"
  unset admin_password app_password seal_key
  # Atomic create without overwriting any intervening first-run settings.
  ln "$pending" "$state" || fail "Could not create settings safely; inspect the local state directory."
  rm -f "$pending"
  trap - EXIT HUP INT TERM
fi

private_state_path "$state" 600

# Reject broken or unexpected state rather than sourcing it or accepting a
# public bind, alternate project, arbitrary Compose override, or bad password.
LC_ALL=C awk -F= '
  NF != 2 { bad=1; next }
  $1=="DEMO_DB_ADMIN_PASSWORD" || $1=="DEMO_DB_APP_PASSWORD" || $1=="DEMO_SEAL_KEY" {
    if(length($2)!=64 || $2 ~ /[^0-9a-f]/ || seen[$1]++) bad=1
    next
  }
  $1=="DEMO_PORT" {
    if($2 !~ /^[1-9][0-9]*$/ || length($2)>5 || $2+0<1024 || $2+0>65535 || seen[$1]++) bad=1
    next
  }
  { bad=1 }
  END { if(bad || seen["DEMO_DB_ADMIN_PASSWORD"]!=1 || seen["DEMO_DB_APP_PASSWORD"]!=1 || seen["DEMO_SEAL_KEY"]!=1 || seen["DEMO_PORT"]!=1) exit 1 }
' "$state" || fail "Invalid local demo settings; restore the original settings rather than regenerating credentials against the volume."

compose() { docker compose --project-name "$project" --env-file "$state" --file "$here/compose.yaml" "$@"; }
compose config --quiet || fail "The local demo Compose configuration is invalid."
case "$action" in
  up)
    compose up --build --wait --wait-timeout 200
    port=$(awk -F= '$1=="DEMO_PORT"{print $2}' "$state")
    # Some daemons accept a publication request without wiring it. Do not
    # advertise an unverified or unexpectedly public binding.
    if ! mapping=$(compose port ingress 3000) || [ "$mapping" != "127.0.0.1:$port" ]; then
      compose stop ingress >/dev/null 2>&1 || :
      fail "Could not verify the expected localhost ingress; the metadata state has been retained."
    fi
    printf '\nLocal demo: http://localhost:%s (synthetic workspace; do not expose it).\n' "$port"
    ;;
  status) compose ps ;;
  logs) compose logs --tail 80 ;;
  down) compose down ;; # deliberately keep the metadata volume and settings
esac
