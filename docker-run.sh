#!/usr/bin/env bash
# Versi docker biasa (tanpa compose). Pakai: ./docker-run.sh up|down|init
set -euo pipefail
NET=sita-net

if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env
  set +a
fi

case "${1:-up}" in
  up)
    : "${POSTGRES_PASSWORD:?POSTGRES_PASSWORD wajib diisi di .env atau environment}"
    : "${JWT_SECRET:?JWT_SECRET minimal 32 karakter wajib diisi di .env atau environment}"
    if [ "${#JWT_SECRET}" -lt 32 ]; then
      echo "Error: JWT_SECRET wajib minimal 32 karakter." >&2
      exit 1
    fi

    PG_DB="${POSTGRES_DB:-sita_msf}"
    PG_USER="${POSTGRES_USER:-sita}"

    docker network inspect $NET >/dev/null 2>&1 || docker network create $NET
    docker build -f apps/api/Dockerfile -t sita-api .
    docker build -f apps/web/Dockerfile -t sita-web .

    docker run -d --name sita-db --network $NET \
      -e POSTGRES_DB="$PG_DB" -e POSTGRES_USER="$PG_USER" -e POSTGRES_PASSWORD="$POSTGRES_PASSWORD" \
      -v sita-pgdata:/var/lib/postgresql/data \
      postgres:16-alpine
    until docker exec sita-db pg_isready -U "$PG_USER" -d "$PG_DB" >/dev/null 2>&1; do sleep 1; done

    # nama container "sita-api" harus tetap, karena dipakai nginx (proxy_pass http://sita-api:3000)
    docker run -d --name sita-api --network $NET \
      -e NODE_ENV="${NODE_ENV:-production}" \
      -e DATABASE_URL="postgres://${PG_USER}:${POSTGRES_PASSWORD}@sita-db:5432/${PG_DB}" \
      -e JWT_SECRET="$JWT_SECRET" \
      -e TOTP_ENCRYPTION_KEY="${TOTP_ENCRYPTION_KEY:-}" \
      -e CORS_ORIGINS="${CORS_ORIGINS:-http://localhost:3000}" \
      -e ENABLE_DEV_AUTH="${ENABLE_DEV_AUTH:-false}" \
      -e AUTO_SEED="${AUTO_SEED:-false}" \
      -e PORT=3000 \
      -v sita-uploads:/app/apps/api/uploads \
      sita-api

    docker run -d --name web --network $NET -p 3000:80 sita-web
    echo "Selesai. Jalankan './docker-run.sh init' sekali untuk membuat skema + seed, lalu buka http://localhost:3000"
    ;;
  init)
    docker exec api bunx drizzle-kit push --force
    docker exec api bun src/db/seed.ts
    ;;
  down)
    docker rm -f web api db 2>/dev/null || true
    docker network rm $NET 2>/dev/null || true
    echo "Container dihapus (volume data tetap ada; hapus dengan: docker volume rm sita-pgdata sita-uploads)"
    ;;
  *) echo "Usage: $0 up|init|down"; exit 1 ;;
esac
