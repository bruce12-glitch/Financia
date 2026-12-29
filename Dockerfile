# Multi-arch (linux/amd64 + linux/arm64) production container for Oracle Free A1 or VPS
FROM node:24-slim AS builder

WORKDIR /app

# Build toolchain for native better-sqlite3 compilation
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY . .
RUN npm run build
RUN npm prune --omit=dev

FROM node:24-slim AS runtime

WORKDIR /app

ENV NODE_ENV=production \
    DEFAULT_APP_PORT=3000 \
    FINANCIA_WORKSPACE_DB_PATH=/data/user_workspace.db \
    DATABASE_PATH=/data/amfi_nav_master_v2.db

COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server.ts ./server.ts
COPY --from=builder /app/backend ./backend
COPY --from=builder /app/frontend/utils ./frontend/utils
COPY --from=builder /app/frontend/types ./frontend/types
COPY --from=builder /app/frontend/data ./frontend/data
COPY --from=builder /app/firebase-applet-config.json ./firebase-applet-config.json

RUN mkdir -p /data && chown -R node:node /data /app

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.DEFAULT_APP_PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.ts"]
