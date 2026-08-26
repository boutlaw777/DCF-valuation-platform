# Deployment

Push to `main` → tests run → an image builds → the VPS swaps to it. Nothing else
is manual after the one-time setup below.

```
push to main
  └─ ci.yml          lint, tsc, 113 tests, next build, Dockerfile
     └─ build        push ghcr.io/<owner>/boe-dcf:<sha>
        └─ deploy    scp compose → release.sh → health check → rollback on failure
```

Failing tests stop the deploy. A release that starts but never reports healthy is
rolled back to the previous image automatically.

This mirrors the BOE Analytics pipeline on the same VPS, with the differences
noted under [Things worth knowing](#things-worth-knowing).

---

## One-time setup

### 1. Retire the pm2 process — the cutover

**This app is already running on the VPS under pm2, on port 3000.** The container
binds the same port, so pm2 has to let go of it once. `release.sh` refuses to
deploy while a non-container process holds 3000 rather than fighting for it: a
deploy that wins a port race takes a working site off the air, and the rollback
would not put it back.

Move the database across **first** — the container starts on an empty one
otherwise, and an empty SQLite file looks exactly like a working install with no
coverage in it:

```bash
sudo mkdir -p /opt/boe-dcf/data
# wherever the pm2 app's checkout lives:
sudo cp /path/to/dcf-app/prisma/dev.db /opt/boe-dcf/data/app.db
sudo chown -R 1000:1000 /opt/boe-dcf/data   # uid 1000 = `node` inside the image
```

Then stop pm2:

```bash
pm2 list                                     # find the app's name
pm2 stop <name> && pm2 delete <name> && pm2 save
```

`pm2 save` matters — without it the process comes back on the next reboot and
takes the port from the container.

The site is down between this step and the first successful deploy. Re-run the
workflow from **Actions → Deploy → Run workflow** as soon as pm2 is stopped.

### 2. Secrets on the VPS

The pipeline never handles application secrets. They live in one file in the
deploy directory (`/opt/boe-dcf` by default) and CI does not read, write or
overwrite it:

```bash
cd /opt/boe-dcf
# fill in from deploy/app.env.example in this repo
sudo nano app.env
sudo chmod 600 app.env
```

`release.sh` refuses to start the stack if it is missing, rather than booting an
app with no FMP key and no auth secret — a site that loads, refuses every login,
and fails every model build.

`DATABASE_URL` is deliberately **not** in that file; `docker-compose.yml` pins it
to the mounted volume so it cannot be pointed somewhere disposable by accident.

### 3. A deploy key

On the VPS, for the user the pipeline will connect as:

```bash
ssh-keygen -t ed25519 -f ~/.ssh/gh_deploy -N "" -C "github-actions-dcf"
cat ~/.ssh/gh_deploy.pub >> ~/.ssh/authorized_keys
cat ~/.ssh/gh_deploy          # the private key → VPS_SSH_KEY secret
```

That user needs to run `docker` without a password prompt
(`sudo usermod -aG docker $USER`).

If BOE Analytics already deploys from this repo owner's Actions, you can reuse
the same key and the same `VPS_*` secret values — they are per-repository, so
they still have to be added to this repository.

### 4. Repository secrets and variables

**Settings → Secrets and variables → Actions.**

| Secret | What it is |
|---|---|
| `VPS_HOST` | Hostname or IP |
| `VPS_USER` | SSH user from step 3 |
| `VPS_SSH_KEY` | Private key from step 3, whole file including header/footer |
| `VPS_KNOWN_HOSTS` | Output of `ssh-keyscan -H <host>`, run somewhere you trust |

`VPS_KNOWN_HOSTS` is required, not optional. The alternative — disabling host key
checking — hands the deploy, the registry token and a shell to anything that can
answer on that address.

| Variable | Default | What it is |
|---|---|---|
| `DEPLOY_DIR` | `/opt/boe-dcf` | Where the compose file, `app.env` and `data/` live |

No registry credentials are needed. The workflow's own scoped token is passed
through the SSH session and logged out at the end, so nothing long-lived is left
on the VPS to pull images with.

The `deploy` job targets a `production` environment. Creating it under
**Settings → Environments** and adding a required reviewer turns every push to
`main` into a deploy that waits for a click — worth doing if you would rather
approve releases than have them go out automatically.

### 5. nginx — already configured, do not change it

The `dcf.boegroup.com` vhost (and the bare IP) already proxies to the port this
container binds, so nothing needs editing:

```
location /  ->  127.0.0.1:3000
```

It binds loopback only, so nginx stays the sole route in and keeps terminating
TLS.

**Three apps share this VPS and one nginx.** The port numbers are not
interchangeable:

| Port | Owner | Serves |
|---|---|---|
| 3000 | this stack | `dcf.boegroup.com`, and the bare IP |
| 8100 / 3200 | BOE Analytics | `analytics.boegroup.com` |
| 8020 | `canalyst-clone.service` | `canalyst.boegroup.com` |

---

## Rolling back

Automatic on a failed health check. To go back manually, on the VPS:

```bash
cd /opt/boe-dcf
sed -i 's/:[0-9a-f]\{40\}$/:<older-sha>/' .env
docker compose up -d
```

Any commit SHA that reached `main` has an image in GHCR, so rollback targets are
whatever is still in the registry.

**An image rollback does not roll back the database.** The container applies the
Prisma schema on boot, so a deploy carrying a schema change has already touched
it by the time a health check fails. `release.sh` copies the database to
`data/app.db.pre-deploy` immediately before every swap for exactly this case:

```bash
docker compose down
cp /opt/boe-dcf/data/app.db.pre-deploy /opt/boe-dcf/data/app.db
docker compose up -d
```

---

## Things worth knowing

**The database is a file, and it is the only thing here that matters.**
`/opt/boe-dcf/data/app.db`, bind-mounted into the container. Everything else is
disposable and rebuilt from the image. Nothing in this pipeline backs it up
beyond the single pre-deploy copy — a real backup schedule is still the VPS's
job.

**Bridge networking, unlike BOE Analytics.** That stack uses host networking
because its Postgres binds `127.0.0.1:5432` and a bridged container cannot reach
it. This app's database is a file on a bind mount, so the constraint does not
apply, and bridge networking is the safer default: `ports:` works, and the
explicit `127.0.0.1:3000:3000` means the container cannot publish itself on the
public interface even by accident.

**The schema applies itself on boot, and only additively.** The entrypoint runs
`prisma db push` before starting the server. It is deliberately *not*
`--accept-data-loss`: if a schema change would drop a column, the entrypoint
exits non-zero, the container never reports healthy, and the deploy rolls back
with the database untouched. Destructive migrations are a decision for a human
at a terminal.

There is no `prisma/migrations` directory — this project applies the schema
directly, which is how it is developed (`npm run db:push`). `db push` is
idempotent, so a deploy with no schema change is a no-op.

**The Prisma CLI is isolated inside the image** at `/app/prisma-cli`, not merged
into the standalone bundle's `node_modules`. A merge that clobbers
`.prisma/client` produces an image that builds cleanly and then fails every query
at runtime. It is pinned to the same version as `@prisma/client`.

**`/api/health` is unauthenticated on purpose.** It is excluded from the auth
proxy in `src/proxy.ts`; a probe that receives a 307 to `/login` reads as healthy
or unhealthy depending on the checker, which is worse than either. It returns a
status string, the deployed commit, and whether the database answered — nothing
else. The deployed commit is also how you confirm what is actually running:

```bash
curl -s https://dcf.boegroup.com/api/health
```

**CI build-tests the Dockerfile on every branch and PR**, so a broken image is
caught at review time rather than halfway through a production deploy.
