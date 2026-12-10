# DocVault — Private, Grounded Document RAG Workspace

A full-stack TypeScript document intelligence application where users can sign up, upload private documents (contracts, policies, manuals, spreadsheets, and table-heavy PDFs), inspect what is inside unfamiliar files, and ask plain-language questions backed by verifiable citations.

Built from scratch with **Next.js + Tailwind CSS**, **Express**, **Node.js built-in SQLite (`node:sqlite` + FTS5)**, and **PDF.js**.

---

## Product Decisions & How Every User Requirement Is Solved

### 1. *"I make real decisions based on these answers. A wrong answer is worse than no answer, and I need to see where each answer came from."*
- **Pre-generation evidence gate**: Hybrid retrieval scores both semantic vector similarity and FTS5 BM25 keyword/phrase overlap. If no retrieved chunks pass the relevance threshold, the system abstains immediately (`groundingStatus: "not_found"`) without calling the LLM.
- **Strict grounded synthesis & citation verification**: Prompts enforce strict source-only answering with inline `[1]`, `[2]` citations and an explicit `NOT_FOUND:` abstention protocol. Out-of-range citation indices emitted by a model are stripped.
- **Interactive Source Evidence Inspector**: Clicking any inline `[1]` badge or source chip opens a side inspector displaying the exact verbatim excerpt (with query terms highlighted or tables rendered cleanly), document version, page range, section breadcrumb, and surrounding chunks before/after the quote.

### 2. *"My documents are private. Nobody else should ever see them, or anything taken from them."*
- **Auth & session isolation**: Visitors enter an isolated private guest workspace automatically with no login wall (`POST /api/auth/guest`), and can optionally save/upgrade to an email/password account (`POST /api/auth/signup`) or switch accounts anytime (`POST /api/auth/login`). Passwords use per-user salted `crypto.scrypt` with `crypto.timingSafeEqual`, and sessions use `HttpOnly`, `SameSite=Lax` cookies backed by HMAC-SHA256 hashed revocable tokens.
- **Defense-in-depth tenant isolation**: Every database table (`documents`, `document_versions`, `chunks`, `chunks_fts`, `conversations`, `messages`, `user_provider_settings`) is scoped by `user_id`. Both vector search and FTS5 lexical search filter `user_id = ? AND is_active = 1` *before* ranking.
- **Isolated disk storage**: Uploaded files are stored under `data/storage/<userId>/<documentId>/<versionId>/` with path-traversal guards and authenticated download checks. No static upload directory is exposed.
- **Per-user encrypted AI credentials**: Personal API keys saved in Settings are encrypted at rest with AES-256-GCM.

### 3. *"I often upload a newer version of a document. I can't have answers coming from the old one."*
- **First-class versioning**: Users can upload a new version explicitly on any document, or accept the smart filename-match prompt when dropping an updated file (e.g., `PTO_Policy_v2.pdf` matching `PTO_Policy.pdf`).
- **Atomic superseding**: Inside a single SQLite transaction, all prior versions are marked `superseded` (`is_active = 0`), their chunks are marked `is_active = 0`, and their FTS5 index entries are deleted immediately—so stale versions can never be retrieved during or after indexing.

### 4. *"My files are long PDFs full of tables, not neat text."*
- **Coordinate + vector-border PDF parser (`apps/api/src/ingestion/pdfParser.ts`)**: Uses `pdfjs-dist` to extract both text bounding coordinates and PDF vector drawing operations (`OPS.constructPath` lines/rectangles with CTM tracking).
- **Table preservation**: Reconstructs columns via vertical ruling borders and 1pt X-occupancy gutter projection (preserving empty cells without column shift), merges wrapped cell lines conservatively, merges multi-page continuation tables, converts tables to GitHub-Flavored Markdown, and repeats the table caption + header row at the top of every chunk when splitting large tables.
- **Multi-column prose & boilerplate suppression**: Detects two-column prose layouts and reads left-column-then-right-column; suppresses repetitive running headers/footers across long PDFs; tracks section heading hierarchy (`sectionPath`).
- **Additional formats**: Also parses `.docx` (preserving headings & `<w:tbl>` tables in order), `.xlsx` (multi-sheet cell grids), `.csv`/`.tsv`, `.md`, `.txt`, `.html`, and `.json`.

### 5. *"Half my documents were written by other people. I don't always know what's in them."*
- **Automatic Document Dossier**: Every indexed document automatically produces a Dossier containing document classification, page/table/word stats, executive summary, key extracted highlights (monetary amounts, dates, percentages), clickable document outline, extracted table inventory with instant preview, and 3–4 document-specific starter questions.

### 6. *"When I delete something, I expect it to be gone."*
- **True hard deletion**: Deleting a document cancels any active indexing job, deletes rows across `chunks_fts`, `chunks`, `document_versions`, and `documents`, rebuilds the FTS5 index (`INSERT INTO chunks_fts(chunks_fts) VALUES('rebuild')`) so inverted-index segments retain zero deleted tokens, scrubs cached quote excerpts/titles out of past conversation citations, and recursively deletes the document directory on disk. Deleting an account wipes everything for that user.

---

## What V1 Deliberately Leaves Out (and Why)

1. **OCR for scanned image-only PDFs**: Bundling native Tesseract/vision-OCR pipelines adds heavy binary/system dependencies and high latency. Instead, v1 detects pages with `<20` non-whitespace characters alongside image paint operators and surfaces an explicit warning (`"N of M pages appear to be scanned images..."`) so users are never misled by silent empty search results.
2. **External vector database services (Pinecone / Qdrant / pgvector)**: Using SQLite + FTS5 + `Float32Array` vector BLOBs keeps metadata, full-text tokens, and vectors inside one ACID database—making cross-tenant leakage and out-of-sync deletes/version updates structurally impossible and requiring zero external services to run.
3. **Team sharing / RBAC / OAuth**: V1 optimizes for rock-solid single-owner privacy guarantees before introducing multi-tenant ACL complexity.
4. **Open-web search or multi-step code agents**: Mixing external web knowledge with private document answers compromises provenance when making real decisions.

---

## Key Decisions & Trade-offs

| Decision | Alternative Considered | Trade-off Chosen |
| --- | --- | --- |
| **Built-in `node:sqlite` + FTS5 + Float32 BLOBs** | PostgreSQL + `pgvector` or Qdrant | Zero external DB setup and true single-transaction ACID deletes/version switches, at the cost of single-node scaling and in-process per-user vector scan. |
| **Hybrid RRF (Local ONNX `MiniLM` + FTS5 BM25)** | Vector-only retrieval or OpenAI embeddings | Captures exact codes, dollar values, and table SKUs via BM25 while working offline via deterministic 384-d n-gram fallback; requires `>= 22.13` Node. |
| **Coordinate + PDF vector-line table parser (`pdfjs-dist`)** | Simple `pdf-parse` text dump or Python `pypdf` | Reconstructs multi-column tables and empty cells in pure TypeScript without Python/Poppler binaries, though merged cells and rotated tables remain heuristic. |
| **Pre-generation abstention gate + `[n]` verification** | Passing all top-K chunks blindly to LLM | Prevents hallucination on out-of-scope questions, with a small risk of conservative abstention when queries use unfamiliar phrasing. |
| **Keyless Puter.js two-phase (`/prepare` → `/finalize`) + BYOK/Ollama** | Requiring user to supply API keys before trying the app | Zero-config out-of-the-box chat via browser Puter.js while keeping citation binding & tenant access strictly server-verified; falls back to Extractive Grounded Mode offline. |

---

## Biggest Risks in This Product

1. **Heuristic PDF table limits on irregular layouts**: PDFs with complex merged cells, nested sub-headers, rotated tables, or image-only scans can still misalign or skip text (scanned pages are flagged explicitly rather than silently guessed).
2. **In-memory vector scan scalability**: Per-query cosine similarity reads active user chunks from SQLite into `Float32Array`s. This stays fast for thousands of chunks per user, but single accounts with tens of thousands of dense pages will need an ANN index (e.g., `sqlite-vec` or Qdrant).
3. **Abstention threshold calibration**: Too strict a threshold risks false "not found" refusals on heavily paraphrased questions (especially under the offline n-gram fallback); too loose a threshold increases weak-evidence answers.
4. **External LLM privacy & browser dependency**: While storage and indexing are tenant-isolated, sending top-K excerpts to any cloud LLM (Puter.js, Gemini, OpenAI, Anthropic) leaves the server boundary—strictly air-gapped workloads should use local **Ollama**. Keyless Puter.js also depends on browser sessions/network availability (falling back to Extractive Mode if unavailable).
5. **Single-instance assumptions & ephemeral PaaS storage**: Deploying on a free PaaS tier without a persistent volume mounted at `/app/data` resets SQLite and uploaded files on redeploy. Two-phase `/prepare` → `/finalize` contexts live in server memory, assuming single-instance deployment or sticky sessions.
6. **Top-K cap on corpus-wide aggregation**: Selecting the top 8 chunks works well for targeted questions and single-table lookups, but exhaustive cross-document queries ("compare clauses across 40 contracts") can miss documents beyond the top-K window.

---

## Architecture

```
apps/web (Next.js App Router + Tailwind CSS, :3000)
  └── /api/[...path] streaming proxy route -> Express API
apps/api (Express + TypeScript, :4000)
  ├── auth/       scrypt password hashing, HttpOnly revocable sessions, AES-256-GCM secrets
  ├── ingestion/  PDF.js layout+table parser, DOCX/XLSX/CSV/MD parsers, structure chunker, dossier
  ├── rag/        Local ONNX (Xenova/all-MiniLM-L6-v2) + n-gram fallback + FTS5 BM25 + RRF + LLM / Extractive mode
  ├── db/         node:sqlite WAL + FTS5 + strictly user_id-scoped repository
  └── storage/    per-user/doc/version isolated disk storage
packages/shared (Shared TypeScript API & domain contracts)
```

---

## Setup & Running Locally

### Prerequisites
- **Node.js `>= 22.13.0`** (uses built-in `node:sqlite` with FTS5; tested on Node `v24.3.0`)
- **npm `>= 10`**

### One Command to Start Everything
From the repository root (requires **Node.js `>= 22.13.0`** and **npm `>= 10`**):
```bash
npm install && npm run dev
```
Or with Docker:
```bash
docker build -t docvault . && docker run -p 3000:3000 -v docvault_data:/app/data docvault
```

- Web UI: [http://localhost:3000](http://localhost:3000)
- Express API: [http://127.0.0.1:4000](http://127.0.0.1:4000)

### 1. Install Dependencies
```bash
npm install
```

### 2. Configure Environment (Optional — Works Keyless Out of the Box!)
By default, DocVault uses **Puter.js (`@heyputer/puter.js`)** so anyone can sign up, upload documents, and chat using OpenAI / Claude / Gemini models **without setting any developer API key**.

Optionally copy `.env.example` to `.env` if you prefer a server-side provider (`PUTER_AUTH_TOKEN`, `GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, or local **Ollama** `http://127.0.0.1:11434`):
```bash
cp .env.example .env
```
Users can also switch providers or models (`gpt-4o-mini`, `gpt-5.4-nano`, `claude-sonnet-4`, `gemini-2.5-flash`, etc.) directly inside **AI Settings** in the app. If Puter.js or an external LLM is unavailable/offline, answers automatically fall back to **Extractive Grounded Mode** (verified matching passages & tables with citations).
- **Local embeddings**: Uses `@huggingface/transformers` (`Xenova/all-MiniLM-L6-v2`, cached under `data/models`) with an automatic offline deterministic 384-d n-gram fallback if running offline.

### 3. Run in Development
```bash
npm run dev
```
- Web UI: [http://localhost:3000](http://localhost:3000)
- Express API: [http://127.0.0.1:4000](http://127.0.0.1:4000)

### 4. Production Build & Start
```bash
npm run build
npm run start
```

### 5. Deploying Online (Docker / Render / Railway / Fly.io)
> **Note on GitHub Pages / Vercel Serverless:** Because DocVault runs a real Express backend with `node:sqlite` + FTS5 and isolated per-user file storage (`data/`), it requires a Node/Docker container rather than static hosting like GitHub Pages.

- **Render** (Blueprint included via [render.yaml](render.yaml)): Connect this GitHub repository on [render.com](https://render.com) → **New + → Blueprint** (`plan: free` works for demos; attach a persistent disk at `/app/data` on a paid plan for durable storage across deploys).
- **Railway / Fly.io / Hugging Face Spaces (Docker)** (via [Dockerfile](Dockerfile)): Deploy directly from this repository and mount a persistent volume at `/app/data` (`DATA_DIR=/app/data`). Because Puter.js is keyless by default, no API key environment variables are required to get started.

### 6. Run Typechecks & Automated Tests
```bash
npm run typecheck
npm test
```
The automated test suite (`apps/api/tests/`) generates real multi-page table-heavy PDFs, DOCX, XLSX, and CSV files and verifies:
- Bordered & borderless PDF table extraction, empty-cell column stability, multi-page header carryover, two-column prose reading order, running header/footer suppression, and scanned-page detection.
- Cross-tenant isolation (search, chunk inspection, document fetch, file download).
- Atomic document versioning (`v1` immediately superseded by `v2`).
- Confidence-gated abstention on out-of-scope questions and grounded inline citations.
- Forensic hard deletion (zero traces in `chunks`, `chunks_fts`, `messages`, or disk storage).
