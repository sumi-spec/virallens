.PHONY: db install setup api web

db:
	docker compose up -d db
install:
	npm install --prefix backend
	npm install --prefix frontend
setup: install db
	cd backend && npx prisma generate && npx prisma db push
api:
	cd backend && npm run dev
web:
	cd frontend && npm run dev
