# ViralLens — Chat with your documents

A TypeScript full-stack RAG MVP. Users can create an account, upload PDFs, import GitHub repositories or files, ask questions grounded in their own files, inspect page/file source references, replace a document with a new version, and delete it.

> This is a take-home MVP, not a security-audited production service. Review the risks below before handling sensitive real-world documents.

## Requirements

- Node.js 20+
- npm
- Docker Desktop / Docker Engine with Compose
- An OpenAI API key with access to the selected chat and embedding models

## Run locally

**Quick start:**

1. Run `./start.sh` once. It creates the local environment files and tells you where to add your API key.
2. Add `OPENAI_API_KEY` and a strong unique `JWT_SECRET` to `backend/.env`.
3. Run `./start.sh` again. It installs dependencies, starts PostgreSQL + pgvector, prepares the Prisma schema, and starts both apps.
4. Open http://localhost:3000. Sign up, upload a text-based PDF, and ask a question.

You can also follow the manual setup: copy `backend/.env.example` to `backend/.env` and `frontend/.env.local.example` to `frontend/.env.local`, configure secrets, start the database with `docker compose up -d db`, run `npm install` in `backend` and `frontend`, run `npx prisma generate && npx prisma db push` from `backend`, and start each app with `npm run dev` in its folder.

Never commit the environment files. The quick-start script intentionally does not create or guess an API key.

The database image runs `CREATE EXTENSION vector` on first initialization through `db/init/01-vector.sql`. If you already had a database volume before adding that file, run `docker compose exec db psql -U virallens -d virallens -c 'CREATE EXTENSION IF NOT EXISTS vector;'` once.

## How it works

1. **Authentication:** email/password signup and login. Passwords are hashed with bcrypt. A signed JWT identifies the user on API requests.
2. **Upload & GitHub import:** Express accepts PDF files (`POST /api/documents`) with a configurable size limit, and GitHub repositories, folders, or individual files (`POST /api/documents/github`, with optional branch, subpath, and personal access token for private repos). Files/snapshots are stored under the backend upload directory.
3. **Extraction:** `pdf-parse` extracts each page's text while preserving page numbers; GitHub imports fetch eligible UTF-8 text/code files (up to 25 files / 600 KB by default) and label chunks with `[File: path]`. Both paths split text into overlapping character chunks.
4. **Embeddings:** each chunk is embedded with `text-embedding-3-small` and stored as a 1536-dimensional pgvector vector.
5. **Retrieval:** the question is embedded and compared against chunks from the signed-in user's active document versions. Top matches are passed to the model.
6. **Answer:** the model is instructed to use only supplied excerpts, treat document contents as untrusted, cite excerpt numbers, and admit when evidence is insufficient.
7. **Versions:** replacement creates a new immutable version and moves the active-version pointer. Retrieval filters to that version, so old chunks are not used for new answers.
8. **Deletion:** deleting a document cascades through its versions and chunks, then removes stored files.

## Product and engineering decisions

- **Evidence over confident guessing:** low-relevance results are filtered, and the model is instructed to abstain when evidence is missing. A similarity threshold is a heuristic and must be tuned on a representative evaluation set.
- **Visible citations:** answers return document name, page number, and excerpt. This MVP does not yet open a PDF viewer at the cited page.
- **Tenant isolation:** every document listing, mutation, and retrieval query is scoped to the authenticated user on the server. The frontend does not decide ownership.
- **Version isolation:** retrieval joins through the active version only. A failed replacement leaves the new version active but marks the document failed (fail-closed); a later successful replacement can restore service.
- **Simple synchronous ingestion:** processing is synchronous to keep the first version understandable. Production should move parsing/embedding into a durable queue with idempotency and retry handling.
- **Tables and scanned PDFs:** text-based PDFs are supported. PDF text extraction can lose table structure; scanned PDFs require OCR. Those are known gaps rather than silently claimed capabilities.

## What is intentionally not built

- OCR for scanned/image-only PDFs
- DOCX, XLSX, PPTX, image, or web-page ingestion
- Streaming answers, chat history UI, document collections, team sharing
- Hybrid keyword/vector retrieval, reranking, contextual compression
- PDF preview/highlighting and clickable citation navigation
- Background queue, malware scanning, billing, admin console

These are deferred to protect the 48-hour scope. OCR, robust table extraction, evaluation, and asynchronous ingestion are the highest-value next steps.

## AI setup

See `CLAUDE.md` for project-specific AI coding instructions. The AI integration is isolated in `backend/src/services/ai.ts`. Embeddings and chat completion are separate calls; model names are configurable through environment variables.

### Example AI mistake caught during development

A common first-pass PDF parsing mistake is treating the extracted PDF as one text string and assigning every chunk to page 1. That would make citations misleading. This project uses the parser's per-page rendering callback and stores the page number alongside each chunk. This still needs regression tests against multi-page, scanned, and table-heavy PDFs; do not treat it as perfect layout reconstruction.

## Security and privacy notes

- Use HTTPS in deployment, a strong unique JWT secret, managed secrets, private object storage, database encryption at rest, and restrictive network rules.
- Add malware scanning, file signature validation (not MIME type alone), per-user quotas, upload rate limits, and durable audit logs.
- Use short-lived sessions/refresh-token rotation and consider secure HttpOnly cookies instead of localStorage JWTs before production.
- Add row-level security or rigorously test every tenant-scoped query. Keep retrieval filters server-side.
- Define backup retention and deletion semantics. Database/file deletion does not immediately erase backups or provider-side logs.
- Review OpenAI data handling and contractual terms for the intended document sensitivity. Do not upload regulated or highly sensitive data until the deployment is reviewed.
- The current app does not guarantee zero retention across infrastructure backups or third-party model processing.

## Biggest risks

1. **Extraction fidelity:** PDF text extraction can scramble columns, tables, headers, and footnotes. OCR/layout-aware parsing and table-specific tests are needed.
2. **Retrieval misses:** semantic similarity can miss exact clauses, numbers, negations, or rare terms. Add hybrid retrieval, reranking, and a golden question set.
3. **Citation correctness:** page references point to extracted page text, but citations are not yet verified against visual page coordinates.
4. **Prompt injection:** retrieved documents are untrusted. Prompt instructions reduce risk but are not a complete security boundary; the model has no tools in this MVP.
5. **Deletion and backups:** cascade deletion removes live rows and files but cannot purge backups or external provider logs automatically.
6. **Operational limits:** synchronous ingestion can time out on large PDFs; use a queue and object storage in production.

## Suggested evaluation before submission

- Upload two unrelated PDFs under two separate accounts and verify cross-account retrieval is impossible.
- Ask a question with a clear answer and verify the cited page.
- Ask a question not covered by any document and verify abstention.
- Replace a document with a version containing a changed answer and verify the old answer is no longer retrieved.
- Delete a document and verify its chunks disappear from retrieval.
- Test multi-page PDFs, scanned PDFs, tables, malformed PDFs, large files, and prompt-injection text.

## Git history and submission

Initialize and commit the project in logical increments (scaffold, auth, ingestion, retrieval, UI, security/tests, docs). Do not manufacture or backdate commit history. Include the actual repository URL, deployed URL if available, and a short screen recording in your final submission.
