# Architecture — Phases 1 to 4

## System boundaries

```mermaid
flowchart LR
    User[Hackathon user] --> Angular[Angular 21 standalone shell]
    Angular -->|HTTP through dev proxy| API[Express 5 API]
    API -->|Status snapshots| Socket[Socket.IO]
    Socket --> Angular
    API --> Zod[Zod validation]
    Zod --> Manager[AIProviderManager]
    Zod --> Research[TavilySearchService]
    Manager --> Policy[Free-only policy and billing gate]
    Policy --> Cache[Bounded response cache]
    Cache --> Ledger[Durable usage ledger]
    Ledger --> Adapters[Common provider adapters]
    Adapters --> Gemini[Google Gemini SDK]
    Adapters --> Groq[Groq SDK]
    Adapters --> Router[OpenRouter free router]
    Research --> Ledger
    Research --> Tavily[Tavily basic search]
    API --> Mongo[(MongoDB Atlas)]
    Manager --> Mongo
    Research --> Mongo
```

The browser never receives credentials or direct provider access. Backend configuration loads only from `backend/.env` and server environment variables. HTTP responses and structured logs are redacted. Logs contain request method/path, duration, status and stable error codes, never request bodies, authorization headers, raw provider errors or connection strings.

## Frontend

Standalone routed components separate the shell from the dashboard and upcoming modules. An injectable API service holds Angular signals for measured service state and refreshes read-only endpoints every 30 seconds. Socket.IO adds low-cost status snapshots. Connection tests are user-triggered and show loading, returned text/source links, errors and cache provenance. Dashboard indicators are derived from backend responses. A network failure marks previously displayed operational states unavailable while preserving historical timestamps.

The original SVG identity combines a folded document with a connected pulse path. The visual system uses navy/charcoal surfaces, violet accents, independent provider identities, responsive cards, keyboard focus, semantic controls and reduced-motion support. No authentication, upload or document workflow is simulated.

## Backend layers

- Routes define transport, rate limits and endpoint mapping.
- Controllers parse Zod inputs and propagate client disconnect cancellation.
- AI and research services own execution policy and external requests.
- Providers translate common messages/output options into vendor SDK/API requests.
- Models describe provider usage and service health history; health history expires after 30 days.
- A local atomic-replacement JSON ledger preserves request reservations, token totals, cooldowns and last health observations when MongoDB is disconnected.
- MongoDB failures are classified without exposing the URI: leftover `<placeholder>` credentials and authentication errors → `authentication_failed`; TLS handshake, DNS and parse errors → `service_unavailable` with a specific remediation message. TLS certificate verification is always on.
- MongoDB connection failures do not stop the HTTP server. Readiness is distinct from liveness. The URI’s database is preserved; otherwise `docpulse` is selected.

One local backend process is supported. Counters are not safe for multiple concurrent replicas; a future deployment must use transactional distributed reservations. Successful MongoDB writes are best effort and are not falsely treated as successful during outages.

## Document pipeline (Phase 2)

```mermaid
flowchart LR
    UI[Library / Import / Studio] -->|multipart or JSON| Routes[documents router<br/>Zod · multer · rate limits]
    Routes --> Validate[file-validation<br/>size · signature · zip inspection · decoding]
    Validate --> Dup{SHA-256<br/>duplicate?}
    Dup -->|yes| Conflict[409 + existing document]
    Dup -->|no| Storage[(StorageProvider<br/>LocalFileStorage)]
    Storage --> Queue[DocumentService queue<br/>bounded concurrency · AbortController · timeout]
    Queue --> Extraction[DocumentExtractionService]
    Extraction --> PDF[PdfExtractor] & Scan[ScannedPdfExtractor] & DOCX[DocxExtractor] & Text[Text / Markdown / Direct] & Image[ImageExtractor]
    PDF -->|pages without text| Scan
    Scan & Image --> OCR[Local Tesseract worker<br/>eng + fra]
    Extraction --> Structure[structure.ts<br/>block IDs · sources · stats · language · quality]
    Structure --> Mongo[(documents + documentcontents)]
    Queue -->|document:status| Socket[Socket.IO] --> UI
```

- **Layers.** Routes (transport, limits) → `DocumentService` (lifecycle, queue, persistence, duplicates, edits) → `DocumentExtractionService` (registry of `Extractor`s, one per format) → structure helpers (pure functions, unit-tested). Storage sits behind a `StorageProvider` interface so a cloud object store can replace the local disk later.
- **Honest structure.** Extractors only report structure the format actually provides (Word styles, Markdown syntax, PDF font sizes). DOCX sources never claim page numbers; TXT never guesses headings; OCR text is never promoted to headings or tables.
- **Immutability.** The original extraction (`originalText`, `originalBlocks`, sanitized preview) is written once; edits go to `currentText`/`currentBlocks` with optimistic versioning and ID-preserving reconciliation.
- **Isolation from AI.** The document pipeline has no dependency on `AIProviderManager`; Phase 3 agents will read `currentBlocks` and cite block `source` references.
- **Previews.** DOCX previews are sanitized HTML; PDF previews are PNG pages rendered by the server (`/pages/:n/image`), so the browser never parses untrusted PDFs and browser download managers cannot intercept them; images are shown from a blob with OCR regions overlaid.
- **Limits.** One process, in-memory queue (interrupted jobs are marked failed on restart), local disk storage. A multi-instance deployment would need a shared job queue and object storage.

Full details: [DOCUMENT-PIPELINE.md](DOCUMENT-PIPELINE.md).

## Multi-agent engine (Phase 3)

```mermaid
flowchart LR
    Studio[Studio · AI analysis] -->|consent: true| API[/api/analyses/]
    API --> Orch[AgentOrchestrator<br/>queue · budget · chunks · cancel]
    Orch --> A[Analysis · Gemini]
    A --> R[Writing + Devil's Advocate + Completion<br/>one shared Groq request]
    A --> D[Deterministic validator<br/>totals · % · units · dates]
    R & D --> Dedup[Consensus: dedupe]
    Dedup --> Res[Research · Tavily + Gemini<br/>opt-in] & Ver[Verification · OpenRouter]
    Res & Ver --> Cons[Consensus: AI only for disputes]
    Cons --> Syn[Synthesis · Gemini<br/>or deterministic]
    Syn --> DB[(AnalysisRun · AgentExecution ·<br/>DocumentFinding · ExtractedFact · AnalysisSummary)]
    Orch -->|analysis:progress| Socket[Socket.IO]
```

- **Reuse.** Every LLM call goes through `AIProviderManager.generate(preferred, …, { fallback: true })`: free-model allowlists, billing gates, daily limits, circuit breakers, response cache and free-only fallback apply unchanged. Agents read Phase 2 `currentBlocks`; nothing writes to the document.
- **Token economy.** Blocks are sent as short refs (`[B12] text`) once per necessary stage: Analysis, then one batched review request for three agents. Later stages receive only extracted facts, findings and the few relevant blocks. Arithmetic, date order, unit checks, deduplication and Quick-mode summaries are deterministic. AI consensus runs only for disputed high-severity findings. Identical analyses of the same version are reused; concurrent duplicates join the running analysis. Per-run request/token budgets cap cost; when sections exceed the budget, coverage is reported as incomplete.
- **Trust boundary.** Document text and search results are wrapped as untrusted data; every model output is Zod-validated; refs must exist and quotes must occur in the cited block, otherwise the item is rejected and counted; numbers and dates used in calculations must appear in their quotes; citations must be URLs returned by Tavily; output is cleaned of control characters and configured secrets. Instruction-like text is reported as a security finding. Search queries contain only claims the Analysis agent marked public, scrubbed of e-mails, phone numbers and URLs.
- **Versions.** Each run stores the exact document version and content hash; saving or restoring content marks earlier runs `outdated`; deleting a document deletes its analyses.

## Provider manager

```mermaid
classDiagram
    class AIProvider {
      +id
      +model
      +configured
      +capabilities
      +generate(request) GenerationResult
      +healthCheck(signal) GenerationResult
    }
    class AIProviderManager {
      +generate(preferred, request, options)
      +status()
      +recordHealth(service, value)
      -execute(provider, request, test)
    }
    class Provider {
      +generate(request)
      +healthCheck(signal)
    }
    AIProvider <|.. Provider
    AIProviderManager --> AIProvider
    AIProviderManager --> UsageLedger
    AIProviderManager --> ResponseCache
```

The common request supports system/user messages, model selection, JSON output, bounded output tokens and AbortSignal. Results normalize provider/model, text, parsed JSON and optional token counts. SDK automatic retries are disabled so the manager accounts for every attempt. Adapters have no document-agent logic. Future business logic should always call the manager, not adapters directly, to preserve quota/accounting safeguards.

Every connection test uses an explicitly selected provider; it cannot report another provider’s successful fallback as its own health. A successful non-empty response is required for online. Model discovery alone does not prove generation works. Historical status does not mark a newly started process online.

## Free-provider fallback workflow

```mermaid
flowchart TD
    Request[Future caller selects provider and model] --> Validate{Exact model allowlisted?}
    Validate -->|No| Reject[Reject without network request]
    Validate -->|Yes| Billing{Free account confirmed?}
    Billing -->|No| Reject
    Billing -->|Yes| Cache{Valid cache hit?}
    Cache -->|Yes| Cached[Return cached result with provenance]
    Cache -->|No| Guard{Cooldown, concurrency, circuit permit?}
    Guard -->|No| Failure[Normalized failure]
    Guard -->|Yes| Budget{Durable quota reservation succeeds?}
    Budget -->|No| Failure
    Budget -->|Yes| Call[Call approved model with timeout]
    Call -->|Usable output| Success[Count tokens, record health, cache]
    Call -->|Transient 5xx| Retry{Retry budget remains?}
    Retry -->|Yes| Backoff[Exponential backoff with jitter]
    Backoff --> Budget
    Retry -->|No| Failure
    Call -->|Auth, rate limit, quota, timeout| Failure
    Failure --> Opt{Caller explicitly permits fallback?}
    Opt -->|Yes| Next[Try next approved free provider]
    Next --> Validate
    Opt -->|No or exhausted| Error[Clear error: no free provider available]
```

Public tests set fallback to false. No automatic route activates billing, credits, paid tools or advanced search. Local budgets cannot establish the provider account’s billing state; account-side restrictions are mandatory.

## Future multi-agent architecture — design only

```mermaid
flowchart TD
    Input[Future document ingestion] --> Orchestrator[Future task orchestrator]
    Orchestrator --> Extract[Extraction agent]
    Orchestrator --> Language[Grammar and reformulation agent]
    Orchestrator --> Critic[Contradiction and missing-information agent]
    Orchestrator --> Advocate[Devil's Advocate agent]
    Orchestrator --> Research[Research and external verification agent]
    Extract & Language & Critic & Advocate --> Manager[Existing AIProviderManager]
    Research --> Tavily[Existing TavilySearchService]
    Research --> Manager
    Manager --> Results[Future structured agent results]
    Results --> Consensus[Future multi-model consensus]
    Consensus --> Human[Human review and approval]
```

Each future agent can prefer its own provider/model through the manager, with explicit fallback. Orchestrator jobs will need durable cancellation, provenance, evidence links and validated structured output schemas. These directories are reserved only; no agent processing is implemented.

## Future Document Digital Twin — design only

```mermaid
flowchart LR
    Document[Source document] --> Version[Immutable document version]
    Version --> Facts[Extracted facts and claims]
    Facts --> Relations[Typed relationships]
    Facts --> Evidence[Evidence and confidence]
    Relations --> Twin[Document Digital Twin]
    Evidence --> Twin
    Change[Proposed fact change] --> Domino[Domino Effect Engine]
    Twin --> Domino
    Domino --> Impacts[Dependent claims and affected sections]
    Impacts --> Human[Human validation]
    Human --> Version
    Twin --> Passport[Document Health Passport]
    Version --> History[Version and decision history]
```

Future facts require source spans, typed values, confidence and provenance. Relationship edges should record dependency semantics. Approved changes create versions, never overwrite source evidence. Domino impacts and health scores must be explainable and traceable. None of these entities is generated in Phase 1.

## Digital Twin (Phase 4)

`twin/` turns one completed analysis of one document version into an immutable graph snapshot (`DigitalTwin`, `TwinNode`, `TwinEdge` collections; no graph database).

| Module | Role |
| --- | --- |
| `normalize.ts` | Node typing (11 types), values, units and currencies (k€ → EUR, DT → TND), ISO dates; value identity from the label the document itself writes next to the value |
| `build.ts` | Entity resolution (deterministic keys; acronyms linked, not merged), relationships, events, date order, calculations, contradictions, mentions, verification status |
| `integrity.ts` | Unique IDs, endpoints, types, sources, duplicates, unlinked conflicts, cycles, operand recomputation, version consistency; statistics; version comparison |
| `enrich.ts` | Optional single batched AI request (entity kinds, relationships between existing nodes); every proposal validated against source quotes |
| `twin-service.ts` | Lifecycle: analysis selection, cache key (rules + content hash + analysis hash + enrichment), versions, staleness, traceability queries |

- **Inputs reused.** Phase 3 also persists every validated calculation and date-order structure (`AnalysisRun.structures`), entity kinds and relationship endpoints. The twin never re-reads the document with AI.
- **Never invented.** Every node needs a source whose quote occurs in its block. Equal identity and value merge (all sources kept); different values become separate nodes linked by `contradicts`. Event and entity names must appear verbatim in the source. Calculated values are `inferred` / `deterministic`; enrichment edges are `inferred` / `enrichment` / `unverified`.
- **Stable identity.** Value nodes are keyed by the document's own label ("Participants : 100", "120 participants"), not by model wording, so IDs survive re-analysis and edits elsewhere in the document.
- **Calculations.** `calculated_value` —`calculated_from`→ ordered operands; it is `equivalent_to` or `contradicts` the stated value, which `depends_on` it. Node detail walks upstream/downstream chains: the input for Phase 6 propagation.
- **Versions.** A twin stores document version, content hash and analysis hash; it is stale when the document changes; comparisons report added, removed and modified facts.

