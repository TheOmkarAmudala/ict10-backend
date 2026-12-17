# Production image for the ICL T10 API.
# Build:  docker build -t ict10-backend .
# Run:    docker run -p 4000:4000 --env-file .env ict10-backend
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

FROM node:22-alpine
ENV NODE_ENV=production PORT=4000
WORKDIR /app
RUN apk add --no-cache tini
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY scripts ./scripts
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${PORT}/api/v1/health >/dev/null || exit 1
# tini forwards SIGTERM so the server can finish requests in flight before it stops.
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "src/server.js"]
