# Build context: root monorepo  (docker build -f apps/web/Dockerfile .)
FROM oven/bun:1 AS build
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/shared/package.json apps/shared/
RUN bun install --frozen-lockfile
COPY apps/shared apps/shared
COPY apps/api apps/api
COPY apps/web apps/web
RUN cd apps/web && bunx vite build

FROM nginx:alpine
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 80 3000
