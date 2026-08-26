#!/usr/bin/env bash
#
# Runs ON THE VPS, piped in over SSH by .github/workflows/deploy.yml.
# Expects DEPLOY_DIR, APP_IMAGE, REGISTRY_USER, REGISTRY_TOKEN.
#
# Swaps the running container to the new image and verifies it actually came up.
# If it did not, the previous image is restored before this exits non-zero: a
# deploy that fails and leaves the site down is a worse outcome than one that
# fails and leaves the old version serving.

set -euo pipefail

: "${DEPLOY_DIR:?}" "${APP_IMAGE:?}"
: "${REGISTRY_USER:?}" "${REGISTRY_TOKEN:?}"

# The port the dcf.boegroup.com vhost (and the bare IP) already proxies to.
APP_PORT=3000

cd "$DEPLOY_DIR"

# The secrets file is the VPS's own and is never written by CI. Starting without
# it would boot the app with no FMP key and no auth secret — a site that loads,
# refuses every login, and fails every model build.
if [ ! -f app.env ]; then
  echo "FATAL: $DEPLOY_DIR/app.env is missing." >&2
  echo "Create it from deploy/app.env.example before the first deploy." >&2
  exit 1
fi

# The SQLite database lives here across deploys. The container runs as uid 1000
# (node), so the directory has to be writable by it before the first boot.
mkdir -p data
if [ ! -w data ]; then
  echo "FATAL: $DEPLOY_DIR/data is not writable." >&2
  echo "Run: sudo chown -R 1000:1000 $DEPLOY_DIR/data" >&2
  exit 1
fi

# ── port ownership ───────────────────────────────────────────────────────────
# This app currently runs under pm2 on this port. The cutover from pm2 to Docker
# is a one-time manual step, deliberately not automated: CI stopping a process
# it does not manage is how an unrelated site goes down at 2am. Once the
# container owns the port, every subsequent deploy is a straight in-place swap.
#
# 8100/3200 belong to BOE Analytics and 8020 to canalyst-clone.service. Nothing
# here should ever touch those.
check_port_free() {
  local port="$1" pids pid cgroup cmdline
  # The `|| true` is load-bearing. grep exits 1 when it matches nothing, which
  # under `set -o pipefail` fails the pipeline and, under `set -e`, kills the
  # script at this assignment — silently, before it prints anything. A free port
  # is the normal case, so without this the guard would let the deploy through
  # only when the port was already taken: exactly backwards.
  pids="$(ss -tlnp "sport = :$port" 2>/dev/null | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u || true)"
  [ -z "$pids" ] && return 0

  for pid in $pids; do
    cgroup="$(cat "/proc/$pid/cgroup" 2>/dev/null || true)"
    # Our own container holding the port is the normal steady state after the
    # first deploy: compose replaces it in place.
    case "$cgroup" in
      *docker*|*containerd*) continue ;;
    esac

    cmdline="$(tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null || true)"
    echo "FATAL: port $port is held by a non-container process (pid $pid):" >&2
    echo "  $cmdline" >&2
    echo >&2
    echo "If this is the pm2-managed DCF app, retire it once and re-run this deploy:" >&2
    echo "  pm2 list                 # find the app name" >&2
    echo "  pm2 stop <name> && pm2 delete <name> && pm2 save" >&2
    echo >&2
    echo "Move its database across first, or the container starts on an empty one:" >&2
    echo "  cp /path/to/old/prisma/dev.db $DEPLOY_DIR/data/app.db" >&2
    echo "  sudo chown 1000:1000 $DEPLOY_DIR/data/app.db" >&2
    exit 1
  done
}

check_port_free "$APP_PORT"

previous_image=""
if [ -f .env ]; then
  previous_image="$(sed -n 's/^APP_IMAGE=//p' .env)"
fi

write_env() {
  # Only the image pin lives here. app.env holds the secrets and is never
  # touched — losing it to a deploy would be unrecoverable from CI.
  cat > .env <<ENV
APP_IMAGE=$1
ENV
}

echo "$REGISTRY_TOKEN" | docker login ghcr.io -u "$REGISTRY_USER" --password-stdin

# ── database backup ──────────────────────────────────────────────────────────
# Taken before the swap, because the container applies the Prisma schema on
# boot. A schema change that goes wrong is the one failure the image rollback
# below cannot undo on its own.
if [ -f data/app.db ]; then
  backup="data/app.db.pre-deploy"
  cp -f data/app.db "$backup"
  echo "database backed up to $DEPLOY_DIR/$backup"
fi

write_env "$APP_IMAGE"
docker compose pull --quiet
docker compose up -d --remove-orphans

# Compose returns as soon as the container is started, which says nothing about
# whether the app inside it works. The image declares a HEALTHCHECK against
# /api/health; this waits on that verdict.
wait_healthy() {
  local deadline=$((SECONDS + 180)) status
  while [ "$SECONDS" -lt "$deadline" ]; do
    status="$(docker inspect --format '{{.State.Health.Status}}' boe-dcf 2>/dev/null || echo missing)"
    case "$status" in
      healthy)   return 0 ;;
      unhealthy) echo "container reported unhealthy" >&2; return 1 ;;
    esac
    sleep 5
  done
  echo "timed out waiting for the container to report healthy" >&2
  return 1
}

if wait_healthy; then
  echo "deployed: $APP_IMAGE"
  # The healthcheck proves the app answers inside the container. This proves it
  # answers on the interface nginx actually proxies to, which is a different
  # claim and the one that decides whether the site is up.
  if curl -fsS --max-time 10 "http://127.0.0.1:${APP_PORT}/api/health"; then
    echo
    echo "  app  127.0.0.1:${APP_PORT} ok"
  else
    echo "  WARNING: nothing answering on 127.0.0.1:${APP_PORT} (nginx will 502)" >&2
  fi
  docker image prune --force --filter "until=24h" >/dev/null || true
  docker logout ghcr.io >/dev/null 2>&1 || true
  exit 0
fi

echo "--- app log tail ---" >&2
docker compose logs --tail 80 app >&2 || true

if [ -n "$previous_image" ]; then
  echo "rolling back to $previous_image" >&2
  write_env "$previous_image"
  docker compose up -d --remove-orphans
  if wait_healthy; then
    echo "rolled back; the previous release is serving" >&2
    echo "NOTE: the database was NOT restored. If this deploy carried a schema" >&2
    echo "change, the pre-deploy copy is at $DEPLOY_DIR/data/app.db.pre-deploy" >&2
  else
    echo "ROLLBACK ALSO UNHEALTHY -- the site is down, needs a human" >&2
  fi
else
  # First deploy: there is no previous release to fall back to.
  echo "no previous release recorded, leaving the failed stack up for diagnosis" >&2
fi

docker logout ghcr.io >/dev/null 2>&1 || true
exit 1
