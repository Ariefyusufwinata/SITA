#!/usr/bin/env bash
set -e

echo "=== SITA API: Menunggu & Pre-Migrasi Skema Basis Data ==="
for i in 1 2 3 4 5; do
  if bun src/db/init.ts --pre; then
    break
  fi
  echo "Menunggu PostgreSQL siap... (percobaan $i/5)"
  sleep 2
done

echo "=== SITA API: Sinkronisasi Skema Basis Data ==="
bunx --bun drizzle-kit push --force || true

echo "=== SITA API: Pemeriksaan & Inisialisasi Data Awal ==="
bun src/db/init.ts

echo "=== SITA API: Menjalankan Server ==="
exec bun src/index.ts
