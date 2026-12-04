# DocPulse AI — Roadmap

A phase is ticked only when every acceptance criterion has been verified (see [VERIFICATION.md](VERIFICATION.md)). Each later phase requires explicit approval before work starts.

## Phase 1 — Project infrastructure and multi-provider AI integration ✅ Completed (2026-12-04)

- [x] Angular 21 standalone frontend + Express 5 / TypeScript backend in one npm-workspaces monorepo
- [x] Environment validation (Zod), Helmet, CORS allowlist, rate limiting, secure redacted logging, centralized errors
- [x] MongoDB Atlas connection service with truthful readiness, retry loop and audit models — **live connection and persistence verified**
- [x] AIProviderManager: Gemini, Groq, OpenRouter adapters behind one contract
- [x] Zero-cost policy: exact free-model allowlists, billing confirmation gates, daily/monthly budgets, cooldowns, timeouts, bounded retries, circuit breakers, response cache, JSON output validation, opt-in fallback, clear `NO_FREE_PROVIDER` error
- [x] Tavily research service (basic depth only)
- [x] Health/provider/usage/research endpoints, Swagger/OpenAPI, Socket.IO status push, graceful shutdown
- [x] Premium dashboard with real backend data, connection tests, usage, timestamps; future modules labelled upcoming
- [x] Root commands (setup, dev, build, typecheck, test, lint, live verification), Windows PowerShell support, Angular dev proxy
- [x] Genuine live responses from Gemini, Groq, OpenRouter (free router), Tavily and MongoDB Atlas; live fallback verified

## Phase 2 — Intelligent document import and extraction ✅ Completed (2026-12-04)

- [x] Upload of PDF, scanned PDF, DOCX, TXT, Markdown, PNG, JPEG, WebP and direct text input, with size, type, signature and archive validation
- [x] Modular `DocumentExtractionService` (one extractor per format) with normalized pages, blocks (headings, paragraphs, lists, tables, captions), metadata, warnings and method (native / OCR / hybrid / direct input)
- [x] Local OCR (Tesseract, English + French) with per-page fallback for PDF pages without text and engine-reported confidence only
- [x] Real pipeline stages over Socket.IO (validating → queued → extracting → OCR → structuring → saving → completed / failed / cancelled), bounded concurrency, timeouts, cancel and retry
- [x] MongoDB `documents` + `documentcontents` with immutable original extraction and editable current version; files in local storage behind a storage abstraction
- [x] SHA-256 duplicate detection with "open existing" / "import a copy"
- [x] Source traceability on every block (page/paragraph, section/block, OCR page/region, line, direct input), preserved across edits
- [x] Deterministic extraction quality report, clearly separate from factual accuracy
- [x] Document Library (search, filters, sort, grid/list, rename, download, delete, retry), Import page and three-panel Document Studio (desktop + mobile)
- [x] REST endpoints with Zod validation and Swagger; unit, live end-to-end and browser verification

## Phase 3 — Multi-agent AI engine ✅ Completed (2026-12-04)

- [x] BaseAgent, Zod output schemas and AgentOrchestrator; eight agents (Analysis · Gemini, Writing / Devil's Advocate / Completion · Groq, Research · Tavily + Gemini, Verification · OpenRouter, Consensus, Synthesis · Gemini) with free-only fallback
- [x] Quick, Deep and Targeted modes; bounded execution, cancellation, retry, partial results, Socket.IO progress
- [x] Token optimisation: short block refs, one batched review request, fact reuse, relevant-block excerpts, deterministic checks and summaries, AI consensus only for disputes, version-level reuse, request/token budgets, block-aligned chunking with coverage reporting
- [x] Deterministic validation of totals, percentages, units and dates (operands, expected, declared, difference, sources)
- [x] AnalysisRun, AgentExecution, DocumentFinding, ExtractedFact, AnalysisSummary; exact version tracking and outdated marking
- [x] Studio AI analysis tab, AI Agents page and Verification Center on real data
- [x] Consent before sending documents, prompt-injection screening, output validation, source verification, opt-in research with scrubbed queries
- [x] Unit tests and a live end-to-end analysis of a FR/EN test document

## Phase 4 — Document Digital Twin ✅ Completed (2026-12-04)

- [x] DigitalTwinService with modular normalization, entity resolution, relationship extraction, traceability, graph construction/validation and versioning
- [x] DigitalTwin, TwinNode, TwinEdge (MongoDB; 11 node types, 10 relationship types, explicit vs inferred, verification status)
- [x] Calculation dependencies (+ − × ÷ %, operand references) validated by the Phase 3 deterministic engine; cycle, dangling-reference and operand checks; ready for Phase 6 propagation
- [x] Source traceability per node (block, page, passage snapshot, findings); conflicting values kept as separate nodes linked by `contradicts`
- [x] Immutable versions, stale detection (version + content hash), duplicate prevention, version comparison, statistics
- [x] Deterministic generation (no AI request); optional, consented, cached one-request enrichment
- [x] REST API, Socket.IO progress, Digital Twin dashboard and Studio overview
- [x] Unit tests and a live end-to-end check

## Phase 5 — Interactive knowledge graph

- [ ] Typed relationship extraction (depends-on, contradicts, supports …)
- [ ] Interactive graph exploration linked to source spans

## Phase 6 — Domino Effect Engine

- [ ] Propagate a proposed change through dependent facts
- [ ] Explainable impact chains and severity scoring

## Phase 7 — Modification preview and human validation

- [ ] Side-by-side diff preview of AI-proposed modifications
- [ ] Accept / reject with justification, full version history

## Phase 8 — Natural language assistant, structured synthesis and exports

- [ ] Conversational assistant grounded in the Digital Twin
- [ ] Structured summaries; PDF / DOCX / JSON exports
- [ ] Independent REST API for third-party integration

## Phase 9 — Integration, testing and jury presentation

- [ ] End-to-end scenario tests and accessibility review
- [ ] Authentication and deployment (only with explicit approval, free tiers only)
- [ ] Demo script, slides and jury presentation

## MVP handoff (2026-12-04)

- [x] Provider quota correction: the former 20/day was a local application cap. Separate provider request/token budgets are now shown on the dashboard; existing ledger counts remain intact. HTTP 429 cooldowns use provider retry timing and persist across restarts. All three approved free providers passed one minimal live connection check after the change.

- [x] Existing import/OCR, multi-provider analysis, structured findings and source-linked Digital Twin retained; offline suites pass (103 backend, 4 frontend).
- [x] Review proposals, before/after preview, accept/reject, missing-information answers, revision history, assistant modes, structured summary, passport and PDF/JSON export implemented in the existing workflow modules.
- [x] Knowledge Graph route connected to the graph API with node selection, source passages, search, numerical simulation and review proposal creation.
- [x] Backend and frontend typecheck/build/lint pass. Live API smoke checks: graph 14 nodes/13 edges; simulation 100→130 participants propagated through five values with zero issues; review/passport and JSON/PDF exports responded (exports HTTP 200). Live Groq assistant returned an answer with one citation. A disposable text document was imported, a review proposal was approved into version 2, and the document was removed after verification.
- [ ] Full fresh-document browser journey including a new analysis remains to verify; live provider quotas and external availability may constrain this. No external deployment performed.
- [ ] Authentication, deployment, slides and DOCX export remain optional/out of MVP scope.
