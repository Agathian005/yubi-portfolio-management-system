# syntax=docker/dockerfile:1.7
# ─────────────────────────────────────────────────────────────────────────────
# Autopilot — multi-agent portfolio management.
#   target `api`  (default): Elysia API; runs the full 2-year sim at boot, serves on :3001
#   target `web`           : Next.js dashboard (standalone server on Bun), serves on :3000
#   target `test`          : full invariant / property / adversarial test suite
# Base image is pinned by digest; every install is `--frozen-lockfile` against a committed bun.lock.
# ─────────────────────────────────────────────────────────────────────────────
ARG BUN_IMAGE=oven/bun:1.3.14@sha256:e10577f0db68676a7024391c6e5cb4b879ebd17188ab750cf10024a6d700e5c4

FROM ${BUN_IMAGE} AS base
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1

# ── engine/api dependencies ──────────────────────────────────────────────────
FROM base AS deps
COPY package.json bun.lock bunfig.toml ./
RUN --mount=type=cache,target=/root/.bun/install/cache bun install --frozen-lockfile --production

FROM base AS deps-dev
COPY package.json bun.lock bunfig.toml ./
RUN --mount=type=cache,target=/root/.bun/install/cache NODE_ENV=development bun install --frozen-lockfile

# ── test: `docker build --target test .` fails the build if any invariant breaks
FROM deps-dev AS test
COPY tsconfig.json ./
COPY src/engine src/engine
COPY src/server src/server
COPY src/cli src/cli
COPY src/contracts src/contracts
COPY data data
COPY tests tests
RUN bun run typecheck && bun test

# ── web: install, build, then ship only the standalone output ────────────────
FROM base AS web-deps
WORKDIR /app/web
COPY src/web/package.json src/web/bun.lock ./
RUN --mount=type=cache,target=/root/.bun/install/cache NODE_ENV=development bun install --frozen-lockfile

FROM web-deps AS web-build
# Tags web-vitals beacons, so field data can be compared release by release.
ARG RELEASE=dev
ENV NEXT_PUBLIC_RELEASE=$RELEASE
COPY src/contracts /app/contracts
COPY src/web ./
# The build fails if any route's first view goes over its Brotli size budget.
RUN bun --bun next build && bun scripts/check-size.ts

FROM base AS web
COPY --from=web-build --chown=bun:bun /app/web/.next/standalone ./
COPY --from=web-build --chown=bun:bun /app/web/.next/static ./web/.next/static
ENV PORT=3000 HOSTNAME=0.0.0.0 API_URL=http://api:3001
USER bun
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=6 \
  CMD bun -e "fetch('http://127.0.0.1:3000/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["bun", "web/server.js"]

# ── api (default, last) ──────────────────────────────────────────────────────
FROM base AS api
COPY --from=deps /app/node_modules ./node_modules
COPY package.json bunfig.toml tsconfig.json ./
COPY src/engine src/engine
COPY src/server src/server
COPY src/cli src/cli
COPY src/contracts src/contracts
COPY data data
RUN mkdir -p out && chown bun:bun out
ENV PORT=3001 HOST=0.0.0.0
USER bun
EXPOSE 3001
HEALTHCHECK --interval=5s --timeout=3s --start-period=30s --retries=12 \
  CMD bun -e "fetch('http://127.0.0.1:3001/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["bun", "run", "src/server/index.ts"]
