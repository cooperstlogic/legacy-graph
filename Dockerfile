# LegacyGraph: one container serving the API and the built client.
# Build:  docker compose build    (see compose.yaml and README "Self-hosting with Docker")

ARG NODE_IMAGE=node:26-bookworm-slim

# ---- Client: production build (client/dist) ----
FROM ${NODE_IMAGE} AS client
WORKDIR /app/client
COPY client/package.json client/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY client/ ./
RUN npm run build

# ---- Server dependencies (runtime only; tsx runs the TypeScript sources) ----
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

# ---- Runtime ----
FROM ${NODE_IMAGE}
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DATA_DIR=/data \
    CLIENT_DIST=/app/client/dist \
    GEONAMES_DB=/geonames/geonames.db
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json package-lock.json tsconfig.json ./
COPY src ./src
COPY scripts/authAddUser.ts ./scripts/
COPY --from=client /app/client/dist ./client/dist

# The data directory is a bind mount; compose.yaml sets the user to the folder's owner.
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/system/status').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
# In-process tsx (not the tsx CLI, which runs a child process) so SIGTERM reaches the
# graceful shutdown that flushes pending git commits.
CMD ["node", "--import", "tsx", "src/index.ts"]
