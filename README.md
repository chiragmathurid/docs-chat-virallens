# Sourced: chat with your documents, with receipts

Sign up, upload contracts, policies, manuals or reports, and ask questions in plain language.
Every answer links each claim to the exact sentence or table row it came from, with the page.
When your documents don't contain the answer, Sourced says so instead of guessing.

**Live:** https://sourced-phi.vercel.app (free hosting: the first visit after a quiet spell takes up to a minute while the server wakes) · **Demo video:** [part 1, demo](https://www.loom.com/share/e60730bed2554ee5a4fe63172bf25b90) · [part 2, the decision I'd defend hardest](https://www.loom.com/share/f862071259ed4230949f967d0e7f2a03)

---

## Run it

**Deployed:** open the URL above, create an account, upload a PDF, ask.

**Locally** (Node 22+, Postgres 16+ with the [pgvector](https://github.com/pgvector/pgvector) extension available):

```bash
cp apps/api/.env.example apps/api/.env   # set DATABASE_URL, JWT_SECRET, ANTHROPIC_API_KEY
npm run setup                            # installs root, api and web
npm run dev                              # API on :4000, web on http://localhost:3000
```

The schema is created on startup. The first run downloads the 34 MB embedding model once.
On macOS: `brew install postgresql@18 pgvector && brew services start postgresql@18 && createdb virallens`.

**Tested on:** the assignment brief, generated fixtures with the hard table cases (wrapped cells,
page-spanning tables, vertically centred labels, bullet lists), a DOCX with a table, and a
150-page PDF with a near-identical table on every page. That one processed in about 16 s
including the briefing, and *"What was the on-time rate at Warehouse 137 in Q3?"* was answered
correctly with a citation to page 137.

**Tests:** `npm test`. These are extraction tests on generated PDFs, plus integration tests against Postgres for privacy, sessions, versions and deletion. They make no model calls.

Deployment: Neon (database), Render free plan (API, `render.yaml`) and Vercel (web app); see [docs/DEPLOY.md](docs/DEPLOY.md).

---

## What users asked for, and what that became

| What users said | What Sourced does |
|---|---|
| *"A wrong answer is worse than no answer, and I need to see where each answer came from."* | Answers use Claude's **Citations API**: each cited quote is returned by the API as the verbatim text of a passage we supplied, so it cannot be invented. **An answer with no citation is never shown as an answer.** It becomes "Not found in your documents". Click any citation to see the exact passage and open the original PDF at that page. |
| *"My documents are private."* | Every query is scoped to the signed-in user, including retrieval itself, not just the routes. Integration tests show that another account gets a 404 on every document, file, chat and version route, and that its searches never return your passages. Embeddings are computed **on our own server**, so document text isn't sent to an embedding vendor. The only external service that sees text is Claude, at question time and for the upload briefing. |
| *"I often upload a newer version. I can't have answers coming from the old one."* | Uploading a file with the same name asks *"Is this a new version?"* The new version becomes current **immediately**. While it's processing, the document is excluded from answers rather than served from the old version. If it fails, we don't silently fall back. Older answers are marked "source replaced", and their text is **kept out of the model's conversation history**, so old facts can't leak into new answers. |
| *"My files are long PDFs full of tables, not neat text."* | Tables are rebuilt from text positions: column edges are clustered, wrapped cells are merged into one row using line spacing, and tables that continue onto the next page keep their header. Every chunk stays on one page (so the page in each citation is exact), and a chunk that starts mid-table repeats the header row. The model sees each row with its column names and caption, and the user sees the cited row under its headers. |
| *"Half my documents were written by other people. I don't always know what's in them."* | Each upload gets a **briefing**: what it is, key points, *things worth checking* (obligations, deadlines, penalties) and suggested questions. Document text is treated as **untrusted data**: instructions inside documents are never followed, and the briefing **flags any text aimed at AI assistants** with a warning on the document. |
| *"When I delete something, I expect it to be gone."* | Deleting removes the file, every version, every passage and embedding, **and every chat answer that used it**, cited or not. Each answer records which document versions were in its context. Redacted answers show "removed because a document it used was deleted." |

---

## How it works

```
 Browser ──► Next.js (apps/web) ──/api/* rewrite──► Express API (apps/api) ──► Postgres + pgvector
                                                       │
                                                       ├─ in-process embeddings (bge-small, ONNX)
                                                       └─ Claude Sonnet 5.5 (answers), Haiku 5.5 (briefings)
```

The browser only talks to the Next.js origin, which forwards `/api/*` to Express. The session
cookies are first-party and httpOnly, and there's no CORS to get wrong.

**Ingestion** (background queue, `apps/api/src/ingest/`)
1. **Extract** (`extract.ts`): PDFs via pdf.js text items with positions. Lines are rebuilt, then tables are detected (column edges, row grouping by line spacing, page continuation), and prose is split into sentences. DOCX goes through HTML (to keep tables), and Markdown tables are parsed too. Pages without a text layer are reported as warnings (scanned pages; no OCR).
2. **Chunk** (`chunk.ts`): about 1,200 characters, never crossing a page, with header rows repeated when a chunk starts mid-table and one sentence of overlap between prose chunks.
3. **Embed** (`embeddings.ts`): `bge-small-en-v1.5` (384 dimensions) via transformers.js, inside the API process. The text embedded includes the title and nearest heading.
4. **Brief** (`llm.ts`): Claude writes a structured briefing using JSON-schema structured output.
5. Only then does the version become `ready`, and only the current, ready version is searchable.

**Answering** (`retrieval.ts`, `llm.ts`, `routes/chats.ts`)
1. **Hybrid retrieval**: vector similarity plus Postgres full-text search (ORed stemmed terms), fused with Reciprocal Rank Fusion, keeping the top 10 chunks. Keyword search catches what embeddings miss in contracts and reports: clause numbers, codes, names, exact figures.
2. If nothing is even close (low similarity *and* no keyword match), we answer "not found" without calling the model.
3. Each chunk goes to Claude as a **document block with citations enabled**. Each sentence or table row is a separate citable block, so a citation is always a whole sentence or row.
4. The answer streams over SSE, but **text is held back until the first citation arrives**. If the answer finishes with no citation, or the model says `NOT_FOUND`, the user sees "Not found in your documents" and never a flash of unsupported text.

**Sessions** (`sessions.ts`, `auth.ts`): a 15-minute JWT access token plus a refresh token that is replaced on every use and stored only as a SHA-256 hash. If a used refresh token comes back, the whole session ends, because someone else may have it. A 30-second grace period keeps two open tabs, or a lost response, from looking like theft. Sessions end after 7 days without a visit, or 30 days at most. The trade-off: access tokens aren't checked against the database, so a copied one works for up to 15 minutes after signing out.

**Data model:** `users`, `sessions`, `refresh_tokens`, `documents` (logical document plus `current_version_id`), `document_versions` (file bytes, status, briefing), `chunks` (text, embedding, `tsvector`), `chats`, `messages` (answer segments with citations, and `context_version_ids` for redaction).

---

## Decisions and trade-offs

- **Citations from the API, not from the prompt.** Asking a model to write "[source: p.4]" gives you references that *look* right. The Citations API returns the source text itself, so a quote can't be invented. The trade-off: the model must cite whole blocks, so we made blocks sentence- or row-sized to keep quotes precise.
- **Refuse rather than guess.** An answer is shown only if it carries at least one citation. That rejects some answers that were probably right, which is the right side to err on for people making decisions. The remaining gap: a citation proves the quote is real, not that the claim built on it is correct. That's why every citation is one click from the original.
- **Strict versioning.** A new version is current from the moment it's uploaded. That means a minute where the document answers nothing at all, instead of a minute of possibly stale answers. If processing fails, we don't fall back to the old version; the UI explains and asks for a re-upload.
- **Deletion includes derived answers.** We record every version shown to the model for each answer, not just the cited ones, because uncited context can still shape an answer.
- **Local embeddings.** One fewer vendor sees your documents and one fewer API key. The trade-off is a smaller embedding model (bge-small) than hosted ones, which hybrid keyword search compensates for. It also needs about 300 MB of RAM on the API server.
- **Exact vector search, no ANN index.** Each user's search scans only their own chunks, so results never depend on other tenants and filtering can't under-fill results, a known issue with approximate indexes plus `WHERE` filters. This is fine for thousands of documents per user. An HNSW index with iterative scans or per-tenant partitioning would come later.
- **Postgres for everything,** including original files (`bytea`). Deleting a document is one transaction, with no file store left behind to forget. The trade-off is a size ceiling (25 MB per file), which is acceptable for a first version.
- **Claude Sonnet 5.5 for answers, Haiku 5.5 for briefings.** Answers carry the product's promise (cite or refuse, ignore injected instructions), and Sonnet held up on every test question at half the price of Opus. Briefings are a one-off structured summary per upload, which Haiku does well at a fraction of the cost. Switching answers to Opus is a one-line change in `config.ts` if a harder document set needs it. Server-side refusal fallback is enabled for answers, so a false-positive safety decline doesn't leave the user with nothing.
- **No RAG framework.** The core of this product is control over chunk boundaries, block granularity and citation mapping. A framework would hide exactly the parts that needed custom work.

## What I chose not to build (and why)

- **OCR for scanned PDFs.** It's a different pipeline, with its own accuracy problems on exactly the tables users care about. Scanned pages are detected and reported per page instead of silently missing.
- **Multi-column layouts and charts.** Two-column academic layouts can interleave in reading order, and charts aren't read. These would come next for reports.
- **Sharing, teams and roles.** The privacy model is "only you". Sharing deserves its own design (who can see derived answers after a document is unshared?).
- **Email verification, password reset and SSO.** These are needed before a real launch, but they don't touch the product questions in this brief.
- **Answer-level evaluation suite.** There are tests for extraction, isolation, versioning and deletion. The next step would be a set of question/answer pairs with graded citations to tune retrieval and the not-found threshold.
- **Re-ranking and query rewriting.** These are useful but add latency and cost. Follow-up questions are handled by adding the previous question to the retrieval query.

## Biggest risks

1. **A cited answer can still be wrong or incomplete.** The quote is real, but the model's reading of it, or a summary across rows, may not be. Questions that need *all* of something ("total across every quarter") may see only the top 10 chunks and give a confident partial answer. This is the most important limitation. Today: sources are shown prominently and the model is told it sees only the top passages and to say so when a complete answer may need more. Next: aggregation-aware retrieval (e.g. pull every row of a table that matches).
2. **Extraction errors are invisible to the user.** If a table is misread, a correctly cited answer will faithfully quote the wrong cell. Layouts unlike anything tested (merged cells, rotated tables, multi-column pages) are the likely failure points. The "open original at page N" link is the safety net.
3. **Prompt injection is mitigated, not solved.** Documents are marked untrusted, instructions aimed at AI are flagged at upload, and the model has no tools that could take actions. A cleverly written document could still skew an answer's framing.
4. **"Deleted" has limits outside the app.** Rows are deleted immediately, but Postgres reclaims space at vacuum time, the database provider's point-in-time backups keep data for their retention window, and text sent to the Claude API is handled under Anthropic's API data retention policy. A production launch needs these windows documented and shortened where possible.
5. **Cost and abuse with open sign-up.** Every question is a Sonnet call, and any account can upload. There are per-user caps (100 documents, 25 MB per file, 60 questions an hour) and auth rate limits, but no email verification or billing.
6. **Single-process ingestion.** The queue lives in memory, with a resume on restart. A burst of large PDFs queues behind each other, and scaling to several API instances needs a real job queue.

---

## AI setup

I built this with Claude Code. The project instructions are in [CLAUDE.md](CLAUDE.md), and the main prompts, plus where the AI was wrong and how it was caught, are in [docs/AI_SETUP.md](docs/AI_SETUP.md).

## Repository layout

```
apps/api     Express API: auth, ingestion, retrieval, answering (TypeScript)
  src/ingest   extract.ts (PDF/DOCX/TXT/MD → sentences and table rows), chunk.ts, pipeline.ts
  src/llm.ts   answer streaming with citations, document briefings, prompts
  test/        extraction tests (fixture PDFs + generator) and API integration tests
apps/web     Next.js + Tailwind app: landing, auth, workspace
render.yaml  Render blueprint for the API
docs/        AI setup, deployment checklist, demo script
```
