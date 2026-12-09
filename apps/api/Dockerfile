# Build context: root monorepo  (docker build -f apps/api/Dockerfile .)
FROM oven/bun:1 AS base
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/shared/package.json apps/shared/
RUN bun install --frozen-lockfile
COPY apps/shared apps/shared
COPY apps/api apps/api

WORKDIR /app/apps/api
ENV PORT=3000
EXPOSE 3000
RUN mkdir -p uploads && sed -i 's/\r$//' start.sh && chmod +x start.sh && chown -R bun:bun /app
USER bun
CMD ["./start.sh"]
