# PrepForge Chess — SaaS production image (FastAPI + uvicorn).
#
# The server stores data, enforces ownership, parses PGN and classifies moves from
# the evaluations the browser sends; it runs no engine. Stockfish and Maia run in
# the browser (WASM), so the image installs only the ".[server]" extra (FastAPI,
# SQLAlchemy, Alembic, psycopg) and ships the engine files as static assets.
#
# The SPA is build output, not source: the `spa` stage below runs the same
# `npm run build` a developer runs, and the Python image copies its static/ tree.
# The Stockfish nets are not copied from there: they are fetched below, from the
# commit the committed manifest names, because only the manifest is in git.

# --- SPA build (keyed on the frontend sources and lockfile) --------------------
FROM node:22-slim AS spa

WORKDIR /app
# Only what `npm run build` reads: the lockfile installs the pinned Vite/ONNX packages
# and fast-web-stockfish (a git commit), and the sync scripts vendor the engine files
# Vite's publicDir copies.
COPY package.json package-lock.json ./
RUN npm ci
COPY vite.config.js THIRD_PARTY_NOTICES.md ./
COPY scripts/sync-stockfish.mjs scripts/sync-ort.mjs scripts/precompress.mjs scripts/hover-css.mjs ./scripts/
COPY web-src ./web-src
# sync-engine copies the Stockfish nets from node_modules; stripping them here keeps
# the 94 MB full net out of the copy — the image gets them from the verified fetch
# below instead, so they never travel twice. The fetched nets are sha256-pinned to
# the same bytes.
RUN npm run build \
    && rm -f src/prepforge_chess/web/static/engine/*/*.nnue

# --- Stockfish nets (keyed on the engine manifest, so deploys reuse this layer) ---
# The manifest is the committed record: it names the engine's commit and the sha256
# of each net, so an engine bump refetches here and an app change does not.
FROM python:3.11-slim AS nets
COPY scripts/fetch_stockfish_net.py web-src/public/engine/stockfish.manifest.json /tmp/engine/
RUN python /tmp/engine/fetch_stockfish_net.py /tmp/engine/stockfish.manifest.json /out

# --- The installed package, built apart from the runtime image ---------------
# The package (code + built SPA + nets) is installed into /pkg here and only that
# tree is copied into the runtime image. Installing it in the runtime image itself
# left three extra copies behind in its layers: the source tree under /app/src,
# setuptools' /app/build, and the fetched nets in /tmp, about 370 MB that nothing
# served (the app serves the static tree from site-packages).
FROM python:3.11-slim AS pkg
WORKDIR /build
COPY pyproject.toml README.md ./
COPY src ./src
# The built SPA and the fetched nets complete the static tree the package ships.
COPY --from=spa /app/src/prepforge_chess/web/static ./src/prepforge_chess/web/static
COPY --from=nets /out/ ./src/prepforge_chess/web/static/engine/
RUN python -m pip install --no-cache-dir --no-deps --target /pkg .

# --- Third-party packages, exactly as uv.lock pins them -----------------------
# The versions the tests ran on, checked by hash. Resolving pyproject.toml's ranges
# here instead put combinations in production that nothing had run.
FROM python:3.11-slim AS lock
WORKDIR /lock
RUN python -m pip install --no-cache-dir uv==0.11.32
COPY pyproject.toml uv.lock ./
RUN uv export --frozen --no-dev --extra server --no-emit-project --output-file requirements.txt

FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1
ENV PYTHONUNBUFFERED=1

WORKDIR /app

# --- Dependency layer (rebuilt only when uv.lock's server packages change) -----
COPY --from=lock /lock/requirements.txt /tmp/requirements.txt
RUN python -m pip install --no-cache-dir --no-deps --require-hashes -r /tmp/requirements.txt \
    && rm /tmp/requirements.txt

# --- Application layer (rebuilt only when src/ or migrations change) -----------
COPY alembic.ini ./
COPY migrations ./migrations
COPY --from=pkg /pkg/ /usr/local/lib/python3.11/site-packages/

EXPOSE 8000

# Run migrations then start the server. Baked into CMD because Render's
# preDeployCommand is a paid feature; this gives the same fail-fast behaviour
# (migration error aborts startup before serving traffic). A database ahead of this
# image (a rollback) is left alone. `exec` makes uvicorn the container's process, so
# Render's SIGTERM reaches it and running requests finish.
# --proxy-headers --forwarded-allow-ips "*": scheme and host follow Render's proxy,
# its only ingress. The client address derived from X-Forwarded-For is client-
# controlled, so the rate limiter keys on Cloudflare's CF-Connecting-IP instead
# (api/ratelimit.py, docs/DEPLOYMENT.md).
CMD ["sh", "-c", "python migrations/upgrade.py && exec uvicorn prepforge_chess.api.main:app --host 0.0.0.0 --port ${PORT:-8000} --proxy-headers --forwarded-allow-ips '*'"]
