#!/bin/sh
#
# Applies the Prisma schema to the mounted SQLite file, then hands off to the
# Next server.
#
# `db push` rather than `migrate deploy`: this project has no migrations
# directory — the schema is applied directly, which is how it is developed
# (`npm run db:push`). It is idempotent, so a deploy with no schema change is a
# no-op, and a deploy that adds a column applies it before the server that needs
# it starts accepting traffic.
#
# It is deliberately NOT `--accept-data-loss`. If a schema change would drop a
# column, this exits non-zero, the container never reports healthy, and
# release.sh rolls back to the previous image with the database untouched.
# Destructive migrations are a decision for a human at a terminal.

set -eu

: "${DATABASE_URL:?DATABASE_URL is not set — refusing to start on Prisma's dev default}"

echo "[entrypoint] applying schema to ${DATABASE_URL}"
node ./prisma-cli/node_modules/prisma/build/index.js db push \
  --schema=./prisma/schema.prisma \
  --skip-generate

echo "[entrypoint] starting ${APP_COMMIT:-dev}"
exec "$@"
