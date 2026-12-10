# DocVault — Project & Engineering Submission Doc

## 1. Repository & Commit History

- **GitHub Repository:** `https://github.com/rahuldevpradhan99/Ai-Agent-PDF-Buddy`
- **Branch:** `main`
- **Key Commits (oldest → newest prior to this doc):**
  - `2ed14a3` — `Initial commit`
  - `a00ef3c` — `Add files via upload` (initial Python CLI prototype `main.py`)
  - `30835b5` — `Change API key in GenAI configuration`
  - `76aafa9` — `Enhance README with project details and usage`
  - `01f4656` — `Build DocVault full-stack TypeScript RAG app with Next.js, Express, PDF table parsing, Puter.js, and Docker deployment`
  - `fba29a7` — `Fix Dockerfile NODE_ENV ordering so devDependencies install for build`
  - `690eb41` — `Include apps/api/src/storage/fileStore.ts by anchoring ignore rules`

*(Run `git log --oneline` in the repository to view the complete commit history including this documentation update.)*

---

## 2. How to Run It

### Option A: One Command Locally (Node.js `>= 22.13.0`)
```bash
git clone https://github.com/rahuldevpradhan99/Ai-Agent-PDF-Buddy.git && cd Ai-Agent-PDF-Buddy && npm install && npm run dev
```
- **Web App:** `http://localhost:3000`
- **Express API:** `http://127.0.0.1:4000`
- **No API key required:** Uses keyless browser **Puter.js** (`@heyputer/puter.js`) by default, local embeddings (`Xenova/all-MiniLM-L6-v2` with automatic offline deterministic fallback), and built-in `node:sqlite` + FTS5. Optional keys (`GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, or local Ollama) can be set in `.env` or per-account in **AI Settings**.

### Option B: One Command via Docker
```bash
docker build -t docvault . && docker run -p 3000:3000 -v docvault_data:/app/data docvault
```

### Option C: Live Cloud Deployment (Render / Railway / Fly.io)
- **Live URL:** *(Insert your deployed URL after deploying via `render.yaml` / `Dockerfile` from commit `690eb41` or later, or run locally with the single command above.)*
- **Why not GitHub Pages:** GitHub Pages only serves static files and cannot run the Express backend, `node:sqlite` + FTS5 database, or private per-user disk storage. `render.yaml` and `Dockerfile` are pre-configured in the root for container deployment.

### Automated Tests
```bash
npm test
```

---

## 3. Architecture, Decisions, Trade-offs, Non-Goals & Risks (README Summary)

For full details, see [README.md](./README.md). Summary:

- **How it works:**
  - **Next.js (App Router) + Tailwind CSS (`apps/web`)** proxies `/api/*` via a streaming route handler (`apps/web/src/app/api/[...path]/route.ts`) to **Express (`apps/api`)** on the same origin so `HttpOnly; SameSite=Lax` sessions work cleanly.
  - **Layout-aware PDF & Table Ingestion (`apps/api/src/ingestion/`):** `pdfjs-dist` extracts text coordinates and PDF vector borders (`OPS.constructPath` + CTM tracking) to detect columns via ruling lines and 1pt X-occupancy gutters (preserving empty cells), merges multi-page continuation tables, repeats column headers on split table chunks, separates two-column prose, strips repeating headers/footers, and detects image-only scanned pages. Also parses `.docx`, `.xlsx`, `.csv`/`.tsv`, `.md`, `.txt`, `.html`, and `.json`.
  - **Hybrid Retrieval + Grounding (`apps/api/src/rag/`):** Combines local ONNX embeddings (`Xenova/all-MiniLM-L6-v2`, with offline 384-d n-gram fallback) + SQLite FTS5 BM25 using Reciprocal Rank Fusion (RRF), strictly pre-filtered by `user_id = ? AND is_active = 1`. A pre-generation confidence gate abstains (`not_found`) when evidence is insufficient; post-generation verification strips out-of-range `[n]` markers and links each verified `[n]` badge to exact excerpts and surrounding chunks.
  - **Versioning & Hard Deletion (`apps/api/src/db/repositories.ts`):** Uploading a new version immediately supersedes prior version chunks and purges them from `chunks_fts` in one SQLite transaction. Deleting a document cancels active indexing jobs, deletes DB rows, rebuilds `chunks_fts`, scrubs cached citation excerpts from past chat messages, and deletes raw files from disk.

- **Key Decisions & Trade-offs:**
  - **Built-in `node:sqlite` + FTS5 + Float32 BLOBs vs. Postgres/pgvector or Pinecone:** Guarantees zero external services and true single-transaction ACID deletions/version switches, trading off horizontal multi-node vector scaling.
  - **Pure TypeScript `pdfjs-dist` parser vs. Python/Tesseract/Poppler:** Keeps deployment self-contained in Node without native OCR/Poppler dependencies, while limiting scanned PDFs to explicit warnings rather than OCR.
  - **Two-phase Puter.js (`/prepare` → browser `puter.ai.chat` → `/finalize`) + BYOK/Ollama:** Enables keyless out-of-the-box AI without exposing citation binding or tenant scoping to client tampering, while degrading to Extractive Grounded Mode when offline.

- **What V1 Deliberately Left Out:**
  - OCR for scanned image-only PDFs (detected & warned instead)
  - External vector database servers
  - Team sharing / RBAC / OAuth (prioritized rock-solid single-tenant isolation first)
  - Open-web search or external tool agents (to keep answers strictly grounded in user documents)

- **Biggest Product Risks:**
  1. **Irregular PDF table layouts / scanned archives:** Borderless tables with irregular spacing or merged multi-row headers can still misalign; scanned PDFs without embedded text require external OCR.
  2. **In-process vector scan scaling:** Works in milliseconds for thousands of chunks per user, but single users with tens of thousands of dense PDF pages will eventually require an ANN index (`sqlite-vec` or dedicated vector store).
  3. **Abstention threshold sensitivity:** Thresholds must balance preventing hallucinations against false "not found" refusals on heavily paraphrased questions (especially under the offline n-gram fallback).
  4. **Cloud LLM data boundary & browser dependency:** Excerpts sent to any cloud LLM (Puter.js, Gemini, OpenAI, Anthropic) leave the local host (users needing full air-gapping must select local Ollama). Puter.js also depends on browser auth/connectivity (mitigated by Extractive Mode fallback).
  5. **Ephemeral PaaS disks & single-instance prepare cache:** Deploying without a mounted persistent volume at `/app/data` resets data on redeploy, and in-memory `pendingContexts` assumes a single instance or sticky sessions.

---

## 4. AI Setup & Real Mistakes Caught

### AI Environment & Prompts Used
- **Tool & Model:** Built in **Antigravity IDE** using **Gemini 4 Hydrogen (XHigh)**.
- **Custom Rules (`CLAUDE.md` / `.cursorrules`):** None were used (no `CLAUDE.md`, `.claude/`, or `.cursorrules` files exist in the repository).
- **Main Prompts Used:**
  1. **Core Product & Architecture Prompt:** Build a full-stack TypeScript RAG app from scratch (Next.js + Tailwind CSS frontend, Express backend) addressing six early-user requirements: verifiable citations & abstention, strict privacy, version replacement without stale leaks, long table-heavy PDFs, discovery for unfamiliar third-party documents, and true hard deletion.
  2. **Keyless AI Integration Prompt:** Integrate `@heyputer/puter.js` (`puter.ai.chat`) so the app runs keyless and serverless out of the box without requiring users to configure third-party API keys.
  3. **Deployment & Docker Debugging Prompts:** Package and push to GitHub (`main`) and diagnose Docker build logs during cloud deployment.

### Places Where the AI Was Wrong & How They Were Caught

1. **Cross-Document Term Leakage Into Citation Metadata (`highlightTerms`)**
   - **What went wrong:** In `apps/api/src/rag/ragService.ts`, the initial multi-turn query expander (`buildSearchQueryFromHistory`) checked `question.split(/\s+/).length <= 10`, which mistakenly treated a standalone 9-word Turn 2 question (*"What is the Enterprise uptime SLA and monthly price?"*) as a follow-up to Turn 1 (*"What is the Project Falcon buyout price?"*). Worse, `buildCitationFromCandidate` copied all expanded query terms (`retrieval.queryTerms`)—including `"project_falcon.pdf"`—into the `highlightTerms` JSON of `SLA_Pricing.pdf`'s citation.
   - **How it was caught:** When writing and running the forensic hard-deletion check in `apps/api/tests/e2eSecurityAndRag.test.ts` (which deletes `Project_Falcon.pdf` and queries SQLite across `chunks`, `chunks_fts`, and `messages.citations_json` for any surviving trace of `"Project_Falcon"` or `"42,500,000"`), the assertion failed (`1 !== 0`) and printed the offending row—revealing `"project_falcon.pdf"` sitting inside `SLA_Pricing.pdf`'s `highlightTerms`.
   - **Fix:** Restricted history expansion to genuine pronouns/anaphora or ultra-short fragments (`<= 5` words), and filtered `highlightTerms` to only terms from the current question that actually occur inside that cited chunk.

2. **Unanchored `storage/` Ignore Rule Dropping Source Code in Git & Docker**
   - **What went wrong:** `.gitignore` and `.dockerignore` initially included an unanchored `storage/` entry to ignore uploaded runtime files. Because the Express backend also had a source directory at `apps/api/src/storage/fileStore.ts`, both Git and Docker silently skipped committing and copying `fileStore.ts`.
   - **How it was caught:** Local builds succeeded (because `fileStore.ts` existed on the local disk), but the cloud Docker build failed at `tsc -p tsconfig.json` with `error TS2307: Cannot find module './storage/fileStore.js'`. Checking `git ls-files apps/api/src/storage` confirmed the file had been ignored.
   - **Fix:** Anchored all runtime/build ignore patterns (`/storage/`, `/data/`, `/dist/`, `/apps/*/dist/`, `/packages/*/dist/`) in `.gitignore` and `.dockerignore` and committed `fileStore.ts` (`690eb41`).

3. **Setting `ENV NODE_ENV=production` Before `npm ci` in `Dockerfile`**
   - **What went wrong:** `Dockerfile` initially placed `ENV NODE_ENV=production` before `RUN npm ci`, causing npm to omit `devDependencies` (`typescript`, `tailwindcss`, `@types/*`) and failing the container build with `sh: 1: tsc: not found`.
   - **How it was caught:** Observed directly in the Docker build output (`added 305 packages` followed by `tsc: not found`).
   - **Fix:** Switched to `RUN npm ci --include=dev`, moved `ENV NODE_ENV=production` after `RUN npm run build`, moved `concurrently` into `dependencies`, and verified locally with `NODE_ENV=production npm ci --include=dev --dry-run`.
