# BOE DCF — Next.js 16 standalone server on 3000, SQLite on a mounted volume.
#
# Mirrors the BOE Analytics web image, with one addition: this app owns its
# database, so the runtime stage carries a Prisma CLI to apply the schema to the
# mounted SQLite file before the server starts.

# ── deps ─────────────────────────────────────────────────────────────────────
FROM node:22-alpine AS deps
WORKDIR /app
# Prisma's postinstall picks an engine by sniffing the OpenSSL version. On a bare
# Alpine image that sniff fails, it warns, defaults to openssl-1.1.x, and the
# engine it fetches cannot load. Needed in every stage that installs, generates,
# or runs an engine.
RUN apk add --no-cache openssl
COPY package.json package-lock.json ./
RUN npm ci

# ── build ────────────────────────────────────────────────────────────────────
FROM node:22-alpine AS build
WORKDIR /app
RUN apk add --no-cache openssl
COPY --from=deps /app/node_modules ./node_modules
COPY . .

# Generate against a throwaway URL. The client is compiled into the bundle; the
# real DATABASE_URL is read at runtime, not baked in.
ENV DATABASE_URL="file:./build.db"
RUN npx prisma generate

# next.config.ts sets output:"standalone", which traces the server's actual
# imports — the runtime stage carries those instead of all of node_modules.
ARG APP_COMMIT=dev
ENV APP_COMMIT=$APP_COMMIT
RUN npm run build

# ── prisma CLI ───────────────────────────────────────────────────────────────
# Isolated on purpose. Installing it into /app would merge with the standalone
# bundle's own node_modules, which already carries @prisma/client and the
# generated client — and a merge that clobbers .prisma/client produces an image
# that builds fine and then fails every query at runtime.
#
# Pinned to the same version as @prisma/client in package.json: a CLI newer than
# the client can write a schema the client cannot read.
FROM node:22-alpine AS prisma-cli
WORKDIR /cli
RUN apk add --no-cache openssl
RUN npm init -y >/dev/null 2>&1 \
 && npm install --no-audit --no-fund prisma@5.22.0

# ── runtime ──────────────────────────────────────────────────────────────────
FROM node:22-alpine AS runtime
WORKDIR /app
RUN apk add --no-cache openssl

ENV NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0

COPY --from=build /app/.next/standalone ./
# Static assets are deliberately outside the standalone trace; without this the
# app serves 404s for its own CSS and JS chunks.
COPY --from=build /app/.next/static ./.next/static
COPY --from=build /app/public ./public

# Schema and CLI, for the db push in the entrypoint.
COPY --from=build /app/prisma ./prisma
COPY --from=prisma-cli /cli/node_modules ./prisma-cli/node_modules

COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

# Next touches .next/cache at runtime even without ISR, and the copied tree is
# root-owned. The Prisma CLI writes into its own engines directory on first run,
# and /data is the SQLite mount point. All three must belong to the user we drop
# to, or the container starts and then dies on its first write.
RUN mkdir -p .next/cache /data \
 && chown -R node:node .next /data ./prisma-cli

ARG APP_COMMIT=dev
ENV APP_COMMIT=$APP_COMMIT

USER node
EXPOSE 3000

# Node 22 has global fetch, so no curl in the image. /api/health is excluded from
# the auth proxy — anything else would answer 307 to /login and read as healthy
# or unhealthy depending on the checker, which is worse than either.
HEALTHCHECK --interval=15s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "server.js"]
