# ==============================================================================
# DAILY LOVE FOR JESUS - FULL-STACK PRODUCTION MULTI-STAGE DOCKERFILE
# Node.js v24 Alpine Base
# ==============================================================================

# ── Stage 1: Build Frontend React SPA ─────────────────────────────────────────
FROM node:24-alpine AS frontend-builder
WORKDIR /workspace

# Copy dependencies definitions
COPY package.json ./
COPY app/package.json ./app/
COPY app/package-lock.json ./app/

# Install frontend dependencies
RUN npm --prefix app ci --legacy-peer-deps

# Copy app source code and build Vite SPA
COPY app/ ./app/
COPY backend/src/modules/trpc/trpc.router.ts ./backend/src/modules/trpc/trpc.router.ts
RUN npm --prefix app run build

# ── Stage 2: Build Backend NestJS Application ─────────────────────────────────
FROM node:24-alpine AS backend-builder
WORKDIR /workspace

COPY package.json ./
COPY backend/package.json ./backend/
COPY backend/package-lock.json ./backend/

# Install backend dependencies
RUN npm --prefix backend ci --legacy-peer-deps

# Copy backend source
COPY backend/ ./backend/
COPY --from=frontend-builder /workspace/app/dist/public ./app/dist/public

# Build TypeScript to backend/dist
RUN npx --prefix backend tsc --project backend/tsconfig.json

# ── Stage 3: Production Minimal Runtime ───────────────────────────────────────
FROM node:24-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=80

# Install production dependencies only
COPY package.json ./
COPY backend/package.json ./backend/
COPY backend/package-lock.json ./backend/
RUN npm --prefix backend ci --omit=dev --legacy-peer-deps

# Copy built backend files
COPY --from=backend-builder /workspace/backend/dist ./backend/dist
# Copy built SPA static files (served by NestJS Express static middleware in production)
COPY --from=frontend-builder /workspace/app/dist/public ./app/dist/public

# Health check endpoint; respect the port selected by Vercel.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider "http://localhost:${PORT:-80}/api/sync/health" || exit 1

EXPOSE 80

WORKDIR /app/backend
# Vercel may provide an empty PORT/NODE_ENV variable. Set safe container defaults
# before importing Nest so the HTTP listener and environment configuration agree.
CMD ["node", "-e", "process.env.PORT = process.env.PORT || '80'; process.env.NODE_ENV = process.env.NODE_ENV || 'production'; process.env.VERCEL = ''; require('./dist/main.js')"]
