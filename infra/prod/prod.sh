#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../.."

PROJECT="${PROD_PROJECT:-physalis-prod}"
ENV_FILE="${PROD_ENV_FILE:-.env.prod}"

fail() {
  printf '%s\n' "$1" >&2
  exit 1
}

warn() {
  printf 'Warning: %s\n' "$1" >&2
}

case "$PROJECT" in
  physalis-prod) [ "$ENV_FILE" = .env.prod ] || fail 'The physalis-prod project only runs with .env.prod.' ;;
  physalis-prod-verify-*) [ "$(basename "$ENV_FILE")" != .env.prod ] || fail 'The verification never reads .env.prod.' ;;
  *) fail "Project not allowed: $PROJECT (only physalis-prod or physalis-prod-verify-*)." ;;
esac

OVERRIDE="${PROD_COMPOSE_OVERRIDE:-}"
[ -z "$OVERRIDE" ] || case "$PROJECT" in
  physalis-prod-verify-*) [ -f "$OVERRIDE" ] || fail "PROD_COMPOSE_OVERRIDE does not exist: $OVERRIDE" ;;
  *) fail 'PROD_COMPOSE_OVERRIDE only applies to physalis-prod-verify-* projects.' ;;
esac

[ -f "$ENV_FILE" ] || fail "Missing $ENV_FILE: copy .env.prod.example to .env.prod and fill it in (docs/en/installation.md)."

compose() {
  local files=(-f infra/prod/compose.yml)
  [ -z "$OVERRIDE" ] || files+=(-f "$OVERRIDE")
  docker compose "${files[@]}" --env-file "$ENV_FILE" -p "$PROJECT" "$@"
}

require_builtin_cluster() {
  local provider
  compose up -d --wait --wait-timeout 300 postgres
  provider="$(compose exec -T postgres sh -c 'psql -X -At -U "$POSTGRES_USER" -d postgres' <<< "SELECT datlocprovider FROM pg_database WHERE datname = 'template1'" | tr -d '[:space:]')" || provider=''
  [ "$provider" = b ] && return 0
  compose stop postgres >/dev/null
  fail "Refused: the Postgres cluster of this environment does not use the builtin locale provider. Reusing the volume would leave the text indexes out of order. Nothing was recreated or deleted and only postgres was stopped. Replace the volume through backup and recovery: see 'Replacing the Postgres volume' in docs/en/installation.md (prod:backup, stop, delete the data_postgres volume, prod:recover and prod:up)."
}

read_var() {
  local value
  value="$(sed -n "s/^[[:space:]]*$1=//p" "$ENV_FILE" | tail -n 1)"
  value="${value%\"}"
  value="${value#\"}"
  value="${value%\'}"
  value="${value#\'}"
  printf '%s' "$value"
}

expand_tilde() {
  case "$1" in
    \~) printf '%s' "$HOME" ;;
    \~/*) printf '%s' "$HOME/${1#\~/}" ;;
    *) printf '%s' "$1" ;;
  esac
}

real_path() {
  local current="$1" rest='' base resolved target name hops=0
  while [ ! -d "$current" ]; do
    if [ -L "$current" ]; then
      hops=$((hops + 1))
      [ "$hops" -le 40 ] || fail "Too many links (or a cycle) in the path $1."
      target="$(readlink "$current")"
      case "$target" in
        /*) current="$target" ;;
        *) current="$(dirname "$current")/$target" ;;
      esac
      continue
    fi
    name="$(basename "$current")"
    case "$name" in
      . | ..) fail "The path $1 goes through . or .. after a folder that does not exist." ;;
    esac
    rest="/$name$rest"
    current="$(dirname "$current")"
  done
  base="$(cd "$current" && pwd -P)"
  [ "$base" != / ] || base=''
  resolved="$base$rest"
  printf '%s' "${resolved:-/}"
}

reject_dot_segments() {
  case "/$2/" in
    */./* | */../*) fail "$1 cannot have . or .. segments (use the direct path)." ;;
  esac
}

host_system() {
  local version=/proc/version
  case "$PROJECT" in
    physalis-prod-verify-*) version="${PROD_PROC_VERSION:-/proc/version}" ;;
  esac
  case "$(uname -s)" in
    Darwin) echo mac ;;
    MINGW* | MSYS* | CYGWIN*) fail 'The production environment does not run on Git Bash, MSYS or Cygwin on Windows: use WSL (docs/en/installation.md).' ;;
    *)
      if [ -n "${WSL_DISTRO_NAME:-}" ] || grep -qi microsoft "$version" 2>/dev/null; then echo wsl; else echo linux; fi
      ;;
  esac
}

windows_profile() {
  local profile
  profile="$(cmd.exe /c 'echo %USERPROFILE%' 2>/dev/null | tr -d '\r')" || return 1
  case "$profile" in
    '' | *%USERPROFILE%*) return 1 ;;
  esac
  wslpath -u "$profile" 2>/dev/null
}

resolve_paths() {
  local system root key profile root_real key_real key_dir_real home_real
  system="$(host_system)"
  root="$(expand_tilde "$(read_var BACKUP_HOST_DIR)")"
  key="$(expand_tilde "$(read_var BACKUP_KEY_FILE)")"
  if [ -z "$root" ]; then
    root="$HOME/Physalis/backups"
    if [ "$system" = wsl ]; then
      if profile="$(windows_profile)" && [ -n "$profile" ]; then
        root="$profile/Physalis/backups"
      else
        warn "could not find the Windows profile (cmd.exe and wslpath): the backups root is $root, on Linux, and does not show up in Windows. For another folder, set BACKUP_HOST_DIR in $ENV_FILE."
      fi
    fi
  fi
  if [ -z "$key" ]; then
    if [ "$system" = mac ]; then
      key="$HOME/.config/physalis/prod/master-key"
    else
      key="${XDG_CONFIG_HOME:-$HOME/.config}/physalis/prod/master-key"
    fi
  fi
  case "$root" in
    /*) ;;
    *) fail 'BACKUP_HOST_DIR must be an absolute path.' ;;
  esac
  reject_dot_segments BACKUP_HOST_DIR "$root"
  case "$key" in
    /mnt/*) fail 'The master key lives on the Linux file system, never in /mnt (Windows does not keep the 0600 mode).' ;;
    /*) ;;
    *) fail 'BACKUP_KEY_FILE must be an absolute path.' ;;
  esac
  reject_dot_segments BACKUP_KEY_FILE "$key"
  root_real="$(real_path "$root")"
  key_real="$(real_path "$key")"
  case "$key_real" in
    /mnt/*) fail 'The master key lives on the Linux file system, never in /mnt (Windows does not keep the 0600 mode), not even through a link.' ;;
  esac
  key_dir_real="$(real_path "$(dirname "$key")")"
  home_real="$(real_path "$HOME")"
  [ "$root_real" != / ] || fail 'The backups root cannot be the system root (/).'
  [ "$root_real" != "$home_real" ] || fail 'The backups root cannot be the whole home: the master key, ~/.ssh and .env.prod would be within reach of the containers. Use a subfolder, such as ~/Physalis/backups.'
  case "$key_real/" in
    "$root_real"/*) fail 'The master key cannot be inside the backups root: the backup and API containers see the root.' ;;
  esac
  case "$root_real/" in
    "$key_dir_real"/*) fail 'The backups root cannot be inside the master key folder.' ;;
  esac
  mkdir -p "$root"
  export BACKUP_HOST_DIR="$root" BACKUP_KEY_FILE="$key"
  printf 'Backups root: %s\nMaster key: %s\n' "$root" "$key" >&2
}

observability_on() {
  [ "$(read_var OBSERVABILITY_ENABLED)" != false ]
}

generate_secrets() {
  node apps/ops/src/generate-postgres-password/main.ts "$ENV_FILE"
  node apps/ops/src/generate-s3-credentials/main.ts "$ENV_FILE"
  node apps/ops/src/generate-secrets-key/main.ts "$ENV_FILE"
  node apps/ops/src/generate-grafana-password/main.ts "$ENV_FILE"
}

require_master_key() {
  [ -f "$(master_key_path)" ] || fail "The master key does not exist at $(master_key_path): create it with pnpm run prod:keys and keep a copy in the password manager (on a recovery, write the password manager's key to it)."
}

require_grafana_password() {
  [ -n "$(read_var GRAFANA_ADMIN_PASSWORD)" ] || fail "Set GRAFANA_ADMIN_PASSWORD in $ENV_FILE for the diagnostic profile."
}

grafana_address() {
  local port
  port="$(read_var PROD_GRAFANA_PORT)"
  echo "Grafana at http://127.0.0.1:${port:-3300} (user admin)."
}

app_address() {
  local port
  port="$(read_var APP_PORT)"
  echo "App at http://127.0.0.1:${port:-8080}."
}

start_services() {
  if observability_on; then
    PROD_TELEMETRY=true compose --profile diagnostic up -d --build --wait --wait-timeout 300
    app_address
    grafana_address
    echo "The Grafana password is in GRAFANA_ADMIN_PASSWORD in $ENV_FILE."
  else
    compose up -d --build --wait --wait-timeout 300
    app_address
  fi
}

master_key_path() {
  printf '%s' "$BACKUP_KEY_FILE"
}

tty_flags=()
[ -t 0 ] || tty_flags=(-T)

command="${1:-}"
[ $# -eq 0 ] || shift
if [ "${1:-}" = "--" ]; then shift; fi

resolve_paths

case "$command" in
  paths)
    printf 'BACKUP_HOST_DIR=%s\nBACKUP_KEY_FILE=%s\n' "$BACKUP_HOST_DIR" "$BACKUP_KEY_FILE"
    if observability_on; then echo 'OBSERVABILITY_ENABLED=true'; else echo 'OBSERVABILITY_ENABLED=false'; fi
    ;;
  keys)
    key_path="$(master_key_path)"
    mkdir -p "$(dirname "$key_path")"
    chmod 700 "$(dirname "$key_path")"
    if [ -e "$key_path" ]; then
      echo "The master key already exists at $key_path: kept (it is never overwritten)."
    else
      node apps/ops/src/generate-key/main.ts "$key_path"
    fi
    generate_secrets
    ;;
  up)
    generate_secrets
    require_master_key
    ! observability_on || require_grafana_password
    require_builtin_cluster
    start_services
    ;;
  stop)
    compose --profile diagnostic down
    ;;
  logs)
    compose logs -f --tail=200 "$@"
    ;;
  status)
    compose ps
    compose exec -T backup node src/status/main.ts
    ;;
  account)
    compose exec ${tty_flags[@]+"${tty_flags[@]}"} api node src/create-account/main.ts "$@"
    ;;
  password)
    compose exec ${tty_flags[@]+"${tty_flags[@]}"} api node scripts/set-password.ts "$@"
    ;;
  backup)
    compose exec -T backup node src/backup-now/main.ts
    ;;
  restore-drill)
    compose exec -T backup node src/restore-drill/main.ts
    ;;
  recover)
    running="$(compose ps --status running --services | grep -vxE 'postgres|seaweedfs' || true)"
    [ -z "$running" ] || fail "Stop the environment before recovering (pnpm run prod:stop). Running: $(echo "$running" | tr '\n' ' ')"
    compose up -d --wait postgres seaweedfs
    compose run --rm --no-deps -T seaweedfs-init
    extras=()
    for name in RECOVER_S3_ENDPOINT RECOVER_S3_REGION RECOVER_S3_BUCKET RECOVER_S3_PREFIX RECOVER_S3_FORCE_PATH_STYLE RECOVER_S3_ACCESS_KEY_ID RECOVER_S3_SECRET_ACCESS_KEY; do
      if grep -q "^[[:space:]]*$name=" "$ENV_FILE"; then
        export "$name=$(read_var "$name")"
        extras+=(-e "$name")
      fi
    done
    compose run --rm --no-deps -T ${extras[@]+"${extras[@]}"} backup node src/recover/main.ts "$@"
    echo 'Recovered. Start the rest with pnpm run prod:up and check the backup with pnpm run prod:status.'
    ;;
  diagnostics)
    node apps/ops/src/generate-grafana-password/main.ts "$ENV_FILE"
    require_grafana_password
    PROD_TELEMETRY=true compose --profile diagnostic up -d --build --wait --wait-timeout 300
    grafana_address
    ;;
  update)
    generate_secrets
    require_master_key
    ! observability_on || require_grafana_password
    require_builtin_cluster
    start_services
    compose exec -T backup pg_dump --version
    ;;
  rotate-key)
    key_path="$(master_key_path)"
    [ -f "$key_path" ] || fail "The master key does not exist at $key_path: nothing to rotate (create it with pnpm run prod:keys)."
    new_key="$key_path.new"
    if [ -e "$new_key" ]; then
      echo "New key already generated at $new_key (rotation interrupted before): reused."
    else
      node apps/ops/src/generate-key/main.ts "$new_key"
    fi
    exit_code=0
    compose run --rm=true --no-deps -T -v "$new_key:/run/physalis/new-master-key:ro" -e BACKUP_NEW_MASTER_KEY_FILE=/run/physalis/new-master-key backup node src/rotate-key/main.ts || exit_code=$?
    if [ "$exit_code" -ne 0 ]; then
      echo "The key at $key_path is still the old one and the backup service was not touched. Repeat pnpm run prod:rotate-key: the new key at $new_key is reused and the pass finds what is already done (also when only the restore drill at the end failed; do not use prod:restore-drill in that state)." >&2
      exit "$exit_code"
    fi
    old_key="$key_path.old-$(date +%Y%m%dT%H%M%S)"
    cp -p "$key_path" "$old_key"
    mv "$new_key" "$key_path"
    compose up -d --force-recreate --no-deps --wait --wait-timeout 300 backup
    echo "New key at $key_path (the backup service already uses it). The old one stayed at $old_key."
    echo 'Now keep the new key in the password manager. Only discard the old one after a restore drill with the new one (the one in the rotation already passed) and after checking pnpm run prod:status.'
    echo 'If the scheduler tried a backup while the rotation was finishing, the refusal shows up in the warning until the next backup: run pnpm run prod:backup.'
    ;;
  *)
    fail 'Usage: bash infra/prod/prod.sh <keys|up|stop|logs|status|account|password|backup|restore-drill|recover|diagnostics|update|rotate-key|paths>'
    ;;
esac
