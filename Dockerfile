# Gym Automation System — self-hosting image (Bun + SQLite)
# Build:  docker build -t gym-automation-system .
# Run:    docker compose up -d   (see docker-compose.yml)
#
# The build context is the unzipped deployment package: package.json +
# bun.lock at the root, React source in client/, server actions in
# server/src/, the standalone entrypoint in standalone/, and Drizzle
# migrations in drizzle/. `bun run build` produces
# server/dist/standalone.js + client/dist/, which the runtime stage serves.

FROM oven/bun:1.4.4-alpine AS deps
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

FROM oven/bun:1.4.4-alpine AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN bun run build \
 && test -f server/dist/standalone.js \
 && test -f client/dist/index.html

FROM oven/bun:1.4.4-alpine AS runtime
WORKDIR /app
ENV APP_ENV=production \
    APP_HOST=0.0.0.0 \
    DATABASE_URL=file:/data/gym.db \
    CLIENT_DIST=/app/client/dist \
    MIGRATIONS_DIR=/app/drizzle \
    BACKUP_DIR=/data/backups
# Run as a non-root user; /data holds the SQLite DB + backups (a volume).
RUN addgroup -S app && adduser -S app -G app \
 && mkdir -p /data/backups && chown -R app:app /data /app
COPY --from=build --chown=app:app /app/client/dist ./client/dist
COPY --from=build --chown=app:app /app/server/dist ./server/dist
COPY --from=build --chown=app:app /app/drizzle ./drizzle
COPY --from=build --chown=app:app /app/package.json ./package.json
USER app
EXPOSE 3000
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/health || exit 1
# Render/hosts inject PORT; the server reads APP_PORT ?? PORT ?? 3000,
# so APP_PORT is intentionally not set here.
# standalone.js serves the built client, applies drizzle/ migrations on
# boot, and exposes the same action handlers over POST /actions.
CMD ["bun", "run", "server/dist/standalone.js"]
