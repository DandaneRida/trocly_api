# Stage 1: Build NestJS application
FROM node:22-slim AS builder

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci --include=dev || npm install --include=dev

COPY . .
RUN npx nest build

# Stage 2: Production runtime (Hugging Face Spaces compatible: non-root UID 1000, port 7860)
FROM node:22-slim AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000

# Create non-root user 1000 (required by Hugging Face Spaces)
RUN id -u 1000 >/dev/null 2>&1 || useradd -m -u 1000 user

COPY --from=builder /app/package.json /app/package-lock.json* ./
RUN npm ci --omit=dev || npm install --omit=dev

COPY --from=builder /app/dist ./dist

RUN mkdir -p /app/uploads && chown -R 1000:1000 /app

USER 1000

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["sh", "-c", "if [ \"$RUN_MIGRATIONS\" = \"true\" ]; then node dist/database/run-migrations; fi && exec node dist/main"]
