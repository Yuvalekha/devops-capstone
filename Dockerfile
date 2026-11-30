# ---- TaskFlow container image ----
FROM node:20-alpine

WORKDIR /app

# Install dependencies first (better layer caching)
COPY package.json ./
RUN npm install --omit=dev && npm cache clean --force

# Copy application source
COPY app.js server.js ./
COPY public ./public

# Log directory owned by the non-root "node" user (uid 1000)
RUN mkdir -p /app/logs && chown -R node:node /app
USER node

# Build metadata baked in by Jenkins (shown on the DevOps dashboard and in /metrics)
ARG BUILD_NUMBER=local
ARG GIT_COMMIT=unknown
ARG BUILD_TIME=unknown
ENV PORT=3000 LOG_DIR=/app/logs \
    BUILD_NUMBER=$BUILD_NUMBER GIT_COMMIT=$GIT_COMMIT BUILD_TIME=$BUILD_TIME
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=3s --retries=3 \
  CMD wget -qO- http://localhost:3000/health || exit 1

CMD ["node", "server.js"]
