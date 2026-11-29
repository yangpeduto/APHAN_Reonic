# APHAN Reonic — ein Container: Node-API + gebautes Frontend (dist/) in einem Prozess.
# Schlüssel kommen ausschließlich aus Host-Umgebungsvariablen (Render), nie aus .env-Dateien.

# ---------- Build: Typecheck + Vite-Build + Offline-Service-Worker ----------
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

# ---------- Produktions-Abhängigkeiten (Server selbst nutzt nur node:*-Module) ----------
FROM node:24-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

# ---------- Runtime ----------
FROM node:24-slim AS runtime
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
  API_PORT=8787 \
  PORT=8787 \
  NPM_CONFIG_UPDATE_NOTIFIER=false

WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json tsconfig.json ./
COPY server ./server
COPY src ./src
COPY data/test-cases ./data/test-cases
COPY --from=build /app/dist ./dist

# Einzig beschreibbarer Ort: Partner-/Launch-Cache (.cache/<name>, safe-cache.ts verlangt
# Besitz durch den laufenden User und Modus 0700). Restlicher Code bleibt root-owned/read-only.
RUN mkdir -p /app/.cache && chown node:node /app/.cache && chmod 700 /app/.cache

USER node
EXPOSE 8787
CMD ["node", "--experimental-strip-types", "server/index.ts"]
