# Deploy PrepForge Chess

[Documentation](README.md) · [Local setup](development.md#local-setup) · [Checks](development.md#validation)

FastAPI serves the built app and stores accounts, repertoires, analyses and
progress in PostgreSQL. The browser runs Stockfish and the prediction models.
Deploy the server and static assets together. GitHub Pages alone cannot serve the API.

## Render (current production setup)

The live deploy runs on Render's **free tier**.

### Free-tier caveats

- `render.yaml`'s `databases:` block is a blueprint *reference* — on free tier you may
  need to create the Postgres database separately in the dashboard and wire
  `DATABASE_URL` manually on the web service.
- `preDeployCommand` requires a paid plan. Migrations instead run inside the
  Dockerfile `CMD` (`migrations/upgrade.py` before uvicorn), so a failed migration
  aborts the deploy before traffic is served.

### Deploy steps

1. Push this repository to GitHub.
2. In Render, choose **New > Blueprint** and select the repository. Render reads
   `render.yaml` and builds `Dockerfile`.
3. Create a **free Postgres** database in the Render dashboard (if the blueprint does
   not provision one automatically).
4. Set these env vars on the **web service** (dashboard overrides blueprint placeholders):

   | Variable | Required | Notes |
   |----------|----------|-------|
   | `PREPFORGE_SECRET_KEY` | **Yes** | Strong random value (sessions, CSRF, OAuth state). App refuses the dev default in production. Generate: `python -c "import secrets; print(secrets.token_urlsafe(48))"` |
   | `PREPFORGE_TOKEN_KEY` | **Yes** | Strong random value used to encrypt linked-account OAuth tokens (Fernet). Also refuses the dev default in production — without it the app **fails to boot**. Generate the same way as `PREPFORGE_SECRET_KEY`. |
   | `DATABASE_URL` | **Yes** | Postgres **Internal Database URL**. `config.py` rewrites `postgres://` → `postgresql+psycopg://`. |
   | `PREPFORGE_ALLOWED_ORIGINS` | **Yes** | Service's own URL for CORS/CSRF, e.g. `https://prepforge-w0c5.onrender.com`. |
   | `PREPFORGE_MAIA3_ASSET_BASE` | Recommended | Base URL for ~45 MB Maia3 ONNX weights (Hugging Face). Without it, Brilliant detection and human-like Build branches are unavailable; Analyze/Train core still work. |
   | `GOOGLE_CLIENT_ID` | Optional | Google OAuth sign-in. |
   | `GOOGLE_CLIENT_SECRET` | Optional | Google OAuth sign-in. |
   | `PREPFORGE_REPERTOIRE_LIMIT` | Optional | Repertoires one account may own; 5 by default. |
   | `PREPFORGE_PUBLIC_BASE_URL` | For password recovery | Public HTTPS origin used in reset links. |
   | `PREPFORGE_SMTP_HOST` / `PREPFORGE_SMTP_PORT` | For password recovery | SMTP service with STARTTLS; port defaults to 587. |
   | `PREPFORGE_SMTP_FROM` | For password recovery | Verified sender address. |
   | `PREPFORGE_SMTP_USERNAME` / `PREPFORGE_SMTP_PASSWORD` | For password recovery | Credentials when required by the SMTP service. |

   Production password recovery returns 503 uniformly until its host, sender and
   public URL are configured. Reset links are never logged. Delivery failures
   emit a sanitized server error; the public reply stays identical for registered
   and unregistered addresses. Verify delivery through the configured service
   before enabling recovery in production.

5. Deploy. Confirm `/healthz` returns OK and the SPA loads with
   `crossOriginIsolated === true` (COOP/COEP headers for WASM engines).

### Reverse proxy / rate limiting

uvicorn runs with `--proxy-headers --forwarded-allow-ips "*"` (Dockerfile CMD), so
the request scheme and host follow Render's proxy. The rate limiter does not use
the address uvicorn derives from `X-Forwarded-For`: Render's edge is Cloudflare,
which appends to that header and keeps whatever the client wrote in front of it.
In production the limiter reads `CF-Connecting-IP`, which Cloudflare sets
itself (`api/ratelimit.py`), and counts an IPv6 visitor by its /64. Signed-in
accounts are counted by account, so a class behind one school address does not share
one allowance; guests, sign-in and sign-up are counted by address. Behind a different edge, change `client_ip` to the
header that edge guarantees.

Sign-in also caps failed attempts per account: 10 per 15 minutes from one
address, and 200 a day from all addresses together, so a single address cannot
lock the owner out. Guesses from many addresses can, so a browser that has signed in
to the account before skips the daily cap. A completed password reset clears the daily count.

### Schema upgrades

The container runs `migrations/upgrade.py` before starting the API: `alembic
upgrade head`, giving up when a table's lock is not free within 10 seconds, so a
migration never queues the live release's requests behind it. A failed start keeps
the previous release serving; deploy again.

The previous release serves while the new one migrates, and a rollback starts it on
the migrated database (`upgrade.py` leaves a database that is ahead alone). So a
migration only adds, and removing something takes two deploys: one that stops using
it, a later one that drops it. The rule is in [AGENTS.md](../AGENTS.md).

Before deploying a migration that removes or rewrites rows, run Actions → PostgreSQL
backup → Run workflow and wait for it to pass. Rolling back past such a migration
means restoring that backup.

A rollback can only go to a release that has `migrations/upgrade.py`; older images
stop at `Can't locate revision`.

### Post-deploy checklist

- [ ] `/healthz` ok; logs show uvicorn/FastAPI.
- [ ] Register → reload → still signed in; session cookie is `Secure`/`HttpOnly`.
- [ ] Unsafe POST without `X-CSRF-Token` → 403.
- [ ] Create repertoire, analyze a game, run a train session.
- [ ] Lichess OAuth redirect works (if enabled).
- [ ] **DB backups** — see [Database backups](#database-backups) below.
- [ ] **Uptime monitoring** — see [External uptime monitoring](#external-uptime-monitoring) below.
- [ ] **Engines** — `npm run smoke:prod-engine` passes (`crossOriginIsolated`; the engine runtimes are served from the image).
- [ ] **HF asset pin** — View Source shows `resolve/<sha>/`, not `resolve/main/` (see below).

See `src/prepforge_chess/api/config.py` for the full settings list and defaults.

### Hugging Face asset pin (required in production)

`PREPFORGE_MAIA3_ASSET_BASE` must use a **commit hash URL**, not `/resolve/main/`. Branch refs can drift silently when files are re-uploaded.

Use the pin in [render.yaml](../render.yaml) or [.env.example](../.env.example)
with its trailing slash. Restart the service after changing this setting.

Scout's opponent policy uses the `asset_base` in its own
[manifest](../web-src/public/maia3/opponent-model.manifest.json). Updating
that pin requires a rebuild. The Python wheel includes both `*.manifest.json`
files and their compressed copies. Keep `.onnx`, `.onnx.data` and `.bin`
weights out of the wheel. Verify model downloads from the deployed origin.

### Stockfish engine

Stockfish is [fast-web-stockfish](https://github.com/unloke/fast-web-stockfish)
(Stockfish 19, GPL-3.0), installed by `package.json` from a pinned git commit.
`npm run sync-engine` copies its worker, single-threaded builds and nets into
`web-src/public/engine/<hash>/` beside its `LICENSE` and a `SOURCE.txt` naming that
commit, and writes `stockfish.manifest.json` (the only engine file in git). The app
never imports the engine's code: it starts the engine's own worker by URL and
exchanges UCI text with it, so the engine stays a separate GPL program. Settings →
Engine links to the exact source.

To update, pin the new commit in `package.json` (`npm install --save-exact
github:unloke/fast-web-stockfish#<commit>`), run `npm run sync-engine`, and commit
`package.json`, the lockfile and the manifest. Docker fetches the nets from that
commit and verifies their sha256 against the manifest. The changed engine identity
invalidates device probes; saved analysis identities stay as recorded.

### Database timeouts

The server gives up on a database that does not accept a connection within 10
seconds. How long one statement may run or wait for a lock is set on the database
role, because a transaction pooler (Neon's `-pooler` host) refuses these as
connection options. Run once, as the role's owner, with the role from `DATABASE_URL`:

```sql
ALTER ROLE prepforge SET statement_timeout = '60s';
ALTER ROLE prepforge SET lock_timeout = '10s';
ALTER ROLE prepforge SET idle_in_transaction_session_timeout = '60s';
```

New connections use them; restart the service to renew its pool. A backup dump that
runs under the same role sets its own `statement_timeout = 0`.

### Database backups

Render **free-tier Postgres** does not include automatic point-in-time recovery. As of
2026-09, PrepForge uses `.github/workflows/postgres-backup.yml` instead: a daily GitHub
Actions job creates a compressed custom-format dump and stores it in a private Backblaze
B2 bucket. B2's first 10 GB is free; monitor usage so the account remains within that
allowance.

The job validates every archive with `pg_restore --list`, restores it into an isolated
PostgreSQL 18 service, checks the restored schema and Alembic revision, uploads the dated
object to `postgres/daily/`, verifies its size, and retains approximately 14 days. The first
backup of each month is also copied to `postgres/monthly/` and kept for a year. The private
bucket also contains `postgres/latest.json`, whose key and SHA-256 identify the latest
verified snapshot. Dumps are never uploaded as GitHub artifacts or committed to Git.

The job fails, without uploading or deleting anything, when the restored copy holds no
registered user, or when users, repertoires, games or training reviews dropped by more than
30% since the last backup. Look at the live database before anything else. If the drop was
intended, run the workflow by hand with **Accept fewer rows**.

GitHub switches scheduled workflows off after 60 days without repository activity and says
so by e-mail; re-enable the workflow under Actions.

#### One-time setup

1. Create a **private** B2 bucket. Keep object lock off unless you deliberately want
   immutable retention; the workflow must be able to delete expired objects.
2. Create a bucket-scoped B2 application key with list, read, write, and delete access.
   Do not use the account master key. Optionally add a bucket lifecycle rule as a second
   guardrail that deletes `postgres/daily/` objects after 14 days (never the whole bucket:
   `postgres/monthly/` stays a year).
3. Copy the production database's externally reachable connection URL. The live service
   currently uses a Neon PostgreSQL pooler URL; a Render Internal Database URL would be
   unreachable from GitHub-hosted runners.
4. Add these repository Actions secrets (Settings → Secrets and variables → Actions):

   | Secret | Value |
   |--------|-------|
   | `PROD_DATABASE_EXTERNAL_URL` | Externally reachable production PostgreSQL URL |
   | `B2_ENDPOINT` | Bucket S3 endpoint, e.g. `https://s3.us-west-004.backblazeb2.com` |
   | `B2_REGION` | Region from that endpoint, e.g. `us-west-004` |
   | `B2_BUCKET` | Private bucket name |
   | `B2_KEY_ID` | Bucket-scoped application key ID |
   | `B2_APPLICATION_KEY` | Application key shown once at creation |

5. Merge the workflow to the default branch, open Actions → PostgreSQL backup → Run
   workflow, and confirm the dump, restore smoke, upload, and retention steps succeed.
6. In B2, confirm the dated object and `postgres/latest.json` exist and the bucket is
   private. Download the dated object once and compare its SHA-256 to the pointer.

#### Recovery

Download the object named by `postgres/latest.json`, verify its SHA-256, and restore into
an empty database before redirecting production traffic:

```bash
aws --endpoint-url "$B2_ENDPOINT" --region "$B2_REGION" \
  s3 cp "s3://$B2_BUCKET/$BACKUP_KEY" prepforge.dump
echo "$BACKUP_SHA256  prepforge.dump" | sha256sum --check
pg_restore --list prepforge.dump >/dev/null
pg_restore --exit-on-error --no-owner --no-privileges \
  --dbname "$EMPTY_DATABASE_URL" prepforge.dump
psql "$EMPTY_DATABASE_URL" -c "SELECT version_num FROM alembic_version;"
```

The dump needs the same `PREPFORGE_TOKEN_KEY` and `PREPFORGE_SECRET_KEY` as before: linked
Lichess accounts and team invite links are encrypted with the first, and share links are
signed with the second. Without them those stop working; the rest is readable. Keep both
somewhere other than the hosting dashboard.

Never restore over the live database. Restore into a newly created empty database,
verify user/table counts and application startup, then update `DATABASE_URL`. Rotate a
key immediately if it is exposed; secret values must not appear in docs or logs.

### External uptime monitoring

Two endpoints answer different questions:

| Endpoint | Says | Use it for |
|----------|------|------------|
| `/healthz` | The process runs. It never touches the database, so a slow one cannot get the server restarted. | Render's health check, keep-warm |
| `/readyz` | The database answers too: 503 `database unavailable` within 5 seconds otherwise. | The monitor that alerts you |

Point a free external monitor at `https://prepforge-w0c5.onrender.com/readyz`
(replace with your service URL) and expect HTTP 200, body `{"status":"ok"}`. Each
check runs one `SELECT 1`. On a database that sleeps when idle and bills its waking
hours, such as Neon, a 5-minute interval keeps it awake around the clock: check every
30 minutes there, and leave the 5–10 minute pings to `/healthz`.

[UptimeRobot](https://uptimerobot.com/) free tier works well. Alternatively, the repo's
`.github/workflows/keep-warm.yml` pings `/healthz` on a schedule — keep one external
monitor for alerts even if keep-warm runs.

### Client error observability (`/api/clientlog`)

The SPA beacons uncaught errors to `POST /api/clientlog` (CSRF-exempt, `sendBeacon`), and
what it gives up on for good: `edit-refused` and `answer-refused` (the server would not take
a move or a training answer), `engine-failed`, `chunk-missing`. Each names the `build` the
page runs; the `prepforge.ops` line `release: commit … serves index-….js`, logged when a
release starts, says which commit that is. The same logger warns `slow request: …` for an
answer that took 3 seconds or more.
Logs appear in the Render log stream under the `prepforge.clientlog` logger at WARNING.

**Verify after deploy:**

1. Open prod → DevTools → Console → `throw new Error("clientlog smoke")`
2. Render dashboard → your web service → **Logs** → filter for `clientlog` or the message

Use clientlog volume to decide engine graceful-failure priority (stability plan D2).

## Local development

Follow [local setup](development.md#local-setup) and [validation](development.md#validation).
For a schema check, use a fresh local database and run `uv run alembic upgrade head`
followed by `uv run alembic check`.

## Data lifecycle operations

Run the lifecycle command with the same `DATABASE_URL` and environment as the
server, after applying Alembic migrations. It uses the production engine and
does not create or modify the schema.

```powershell
uv run python -m prepforge_chess.services.data_lifecycle
uv run python -m prepforge_chess.services.data_lifecycle --apply
# Explicitly opt in to keeping the newest 10 analysis snapshots per game:
uv run python -m prepforge_chess.services.data_lifecycle --apply --trim-analyses
```

The first command is a dry run. `--apply` removes unreferenced evaluation
snapshots and positions, and the receipts of training answers that can no longer
be sent twice: those older than 90 days (the server skips an answer given before
that) and those of deleted sessions. Analysis trimming runs before orphan
reclamation. Dry-run counts describe currently orphaned rows; deleting evaluations
can make additional positions reclaimable during the apply pass.

The daily backup workflow runs the same command after each verified backup once the
repository variable `DATA_LIFECYCLE` is set (Settings → Secrets and variables →
Actions → Variables): `report` prints the dry run, `apply` deletes. It never trims
analyses. Without the variable nothing runs. Set `report` first, read one run's
counts, then change it to `apply`. The counts appear in the Actions log, which is
public on a public repository.

## Local Docker check

```powershell
docker build -t prepforge-chess .
docker run --rm -p 8000:8000 prepforge-chess
```

The image builds the SPA in a Node stage, so no local `npm run build` is needed
before it. Then open http://127.0.0.1:8000 — with no `DATABASE_URL` set, the app
falls back to a local SQLite file under `data/`.
