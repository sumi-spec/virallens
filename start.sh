#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

if [ ! -f backend/.env ]; then cp backend/.env.example backend/.env; echo "Created backend/.env. Add your OPENAI_API_KEY and a strong JWT_SECRET, then run ./start.sh again."; exit 1; fi
if [ ! -f frontend/.env.local ]; then cp frontend/.env.local.example frontend/.env.local; fi
if ! grep -q '^OPENAI_API_KEY="[^" ]' backend/.env; then echo "Please set OPENAI_API_KEY in backend/.env before starting."; exit 1; fi

npm install --no-audit --no-fund
npm install --prefix backend --no-audit --no-fund
npm install --prefix frontend --no-audit --no-fund
docker compose up -d db
for i in $(seq 1 30); do
  if docker compose exec -T db pg_isready -U virallens -d virallens >/dev/null 2>&1; then break; fi
  sleep 2
done
(cd backend && npx prisma generate && npx prisma db push)
npm run dev:all
