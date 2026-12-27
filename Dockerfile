ARG BUN_IMAGE=oven/bun:1.4.5-alpine@sha256:da816670775f4c2b4e990b6b1847cf5540dcdc721a42033dd331ce7a88ba6a3b

# ── Stage 1: Build frontend ────────────────────────────────────────────
FROM ${BUN_IMAGE} AS frontend-build
WORKDIR /app
COPY frontend/package.json frontend/bun.lock* ./
RUN bun install --frozen-lockfile
COPY frontend/ ./
RUN bun run build

# ── Stage 2: Build backend ─────────────────────────────────────────────
FROM ${BUN_IMAGE} AS backend-build
WORKDIR /app
COPY package.json bun.lock* ./
# Workspace manifests are needed so bun can resolve the workspace graph
COPY packages/ ./packages/
RUN HUSKY=0 bun install --frozen-lockfile
COPY src/ src/
COPY scripts/generate-api-key.ts scripts/demo.ts scripts/
COPY tsconfig.json ./
RUN bun build src/index.ts --outdir dist --target bun \
  && bun build scripts/generate-api-key.ts --outfile dist/gen-key.js --target bun \
  && bun build scripts/demo.ts --outfile dist/demo.js --target bun

# ── Stage 3: Production deps only ─────────────────────────────────────
FROM ${BUN_IMAGE} AS deps-production
WORKDIR /app
COPY package.json bun.lock* ./
# Workspace manifests are needed so bun can resolve the workspace graph
COPY packages/ ./packages/
RUN HUSKY=0 bun install --production --frozen-lockfile

# ── Stage 4: Runtime ──────────────────────────────────────────────────
FROM ${BUN_IMAGE} AS runtime
WORKDIR /app
RUN apk add --no-cache curl

# Copy production dependencies only (no devDependencies)
COPY --from=deps-production /app/node_modules ./node_modules

# Copy built backend
COPY --from=backend-build /app/dist ./dist
COPY --from=backend-build /app/package.json ./

# Copy built frontend (served by the app itself)
COPY --from=frontend-build /app/build ./frontend/build

# Copy migrations
COPY drizzle/ ./drizzle/

# Migrations run on start; docker-reader is the optional restricted log reader.
COPY scripts/migrate.ts scripts/docker-reader.ts ./scripts/

COPY docker/entrypoint.sh /entrypoint.sh
RUN chmod 755 /entrypoint.sh && chmod -R a+rX /app/drizzle /app/scripts
RUN mkdir sourcemaps && chown bun:bun sourcemaps

ENV NODE_ENV=production
ENV PORT=8001
EXPOSE 8001

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS http://localhost:8001/api/health || exit 1

USER bun

ENTRYPOINT ["/entrypoint.sh"]
CMD ["bun", "dist/index.js"]
