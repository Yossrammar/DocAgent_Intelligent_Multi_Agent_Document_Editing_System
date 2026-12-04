# DocPulse AI

**Document intelligence, with a human in control.** Nuit de l’Info · Phase 4.

DocPulse AI lays the foundation for Document Digital Twins: living representations of a document’s claims, relationships, versions and supporting evidence. Phase 1 delivered the application shell and the free-only multi-provider AI infrastructure. **Phase 2 adds intelligent document import and extraction**: PDF (including scanned PDFs via local OCR), DOCX, TXT, Markdown, PNG/JPEG/WebP and direct text become structured, editable, source-traceable documents in a Document Library and a three-panel Document Studio. All extraction runs locally. **Phase 3 adds a multi-agent AI engine**: eight agents (Analysis, Writing, Devil's Advocate, Completion, Research, Verification, Consensus, Synthesis) on free-tier models produce source-linked findings — contradictions, deterministic numerical checks, writing suggestions, missing information, optional web fact-checking — shown in the Studio, AI Agents and Verification Center. Documents are sent to AI providers only after explicit confirmation, and are never modified automatically. **Phase 4 adds the Document Digital Twin**: validated analysis results become a versioned, source-linked graph of facts, entities, relationships and calculation dependencies (MongoDB, no graph database), built deterministically without additional AI requests; optional AI enrichment is one batched, consented request. The interactive graph view, Domino engine, approval workflows, assistant, exports, authentication and deployment remain outside this release ([ROADMAP](docs/ROADMAP.md)).

## Quick start — Windows PowerShell

Requirements: Node.js 22.12+ on the 22.x line (verified with 22.20.0), or Node 24; npm 11 recommended; a free MongoDB Atlas cluster and free provider accounts. Angular 21 and TypeScript 5.9 are compatible with this Node version.

```powershell
Set-Location 'C:\Users\Administrator\Desktop\nuit de linfo\DocPulse-AI'
npx --yes npm@11 ci
npm start
```

Open **http://127.0.0.1:4200**. The API listens on **http://127.0.0.1:3000**. Swagger: **http://127.0.0.1:3000/api/docs**. `npm start` launches both servers and watches source changes. Stop with Ctrl+C. `npm run dev` is equivalent. The shell-free Node launcher works with paths containing spaces.

The existing `backend/.env` has been preserved. Never replace it with the example. On a **new checkout only**, create it if absent:

```powershell
if (-not (Test-Path backend/.env)) { Copy-Item backend/.env.example backend/.env }
```

Add credentials directly to that backend file. Never use frontend environment files for API keys. `.env`, runtime state and diagnostic artifacts are ignored by Git. This workspace initially had no `.git` directory; no repository was initialized or pushed.

## Configuration

| Variable                        | Default / purpose                                                                                    |
| ------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `GEMINI_API_KEY`                | Server-only Gemini Developer API credential                                                          |
| `GROQ_API_KEY`                  | Server-only Groq credential                                                                          |
| `OPENROUTER_API_KEY`            | Server-only OpenRouter credential                                                                    |
| `TAVILY_API_KEY`                | Server-only Tavily credential                                                                        |
| `MONGODB_URI`                   | Atlas URI beginning `mongodb+srv://` (or `mongodb://`); URI database preserved, otherwise `docpulse` |
| `HOST`, `PORT`                  | `127.0.0.1`, `3000`; local-only binding because authentication is outside Phase 1                    |
| `CORS_ORIGIN`                   | `http://localhost:4200,http://127.0.0.1:4200`                                                        |
| `AI_FREE_ONLY`                  | `true`; setting `false` fails validation in this release                                             |
| `GEMINI_FREE_ACCOUNT_CONFIRMED` | `false`; set `true` only after confirming the project cannot incur charges                           |
| `GROQ_FREE_ACCOUNT_CONFIRMED`   | `false`; set `true` only for a restricted free account                                               |
| `TAVILY_FREE_ACCOUNT_CONFIRMED` | `false`; set `true` only with paid usage disabled                                                    |
| `GEMINI_MODEL`                  | `gemini-3.5-flash-lite`                                                                              |
| `GROQ_MODEL`                    | `openai/gpt-oss-120b`                                                                                |
| `OPENROUTER_MODEL`              | `openrouter/free`                                                                                    |
| `AI_DAILY_REQUEST_LIMIT`        | Legacy local research-service cap (`20`); AI providers now use separate limits below.                |
| `GEMINI_DAILY_REQUEST_LIMIT` / `GEMINI_DAILY_TOKEN_LIMIT` | `100` / `0` (no local token cap). Conservative local safety budget; actual free quota is project/model-specific in Google AI Studio. |
| `GROQ_DAILY_REQUEST_LIMIT` / `GROQ_DAILY_TOKEN_LIMIT` | `1000` / `200000` for the configured free `openai/gpt-oss-120b` model. |
| `OPENROUTER_DAILY_REQUEST_LIMIT` / `OPENROUTER_DAILY_TOKEN_LIMIT` | `50` / `0` (no published daily token cap) for the free account and `openrouter/free`. |
| `AI_TIMEOUT_MS`                 | `30000`; range 1000–60000                                                                            |
| `AI_MAX_RETRIES`                | `1`; range 0–2, transient upstream 5xx failures only                                                 |
| `AI_FALLBACK_ENABLED`           | `true`; internal manager callers must also explicitly request fallback                               |
| `AI_CACHE_TTL_MS`               | `900000` (15 minutes)                                                                                |
| `AI_CACHE_MAX_ENTRIES`          | `100` LLM responses; research has a separate 50-entry cache                                          |
| `TEST_COOLDOWN_MS`              | `60000`, persisted between restarts                                                                  |
| `TAVILY_MONTHLY_CREDIT_LIMIT`   | `1000`; configurable from 1–1000                                                                     |
| `AGENT_MAX_REQUESTS_QUICK` / `_DEEP` | `3` / `8` logical AI requests per analysis                                                     |
| `AGENT_MAX_TOKENS_PER_RUN`      | `60000`; later stages are skipped (and reported) once reached                                        |
| `AGENT_CHUNK_CHARS`, `AGENT_MAX_CHUNKS` | `12000`, `3`; block-aligned sections; uncovered blocks are reported as incomplete coverage |
| `AGENT_MAX_OUTPUT_TOKENS`, `AGENT_TIMEOUT_MS` | `3000`, `90000` per agent request                                                    |
| `AGENT_MAX_RESEARCH_QUERIES`    | `2` Tavily searches per analysis (opt-in)                                                            |

The three free-account flags were appended after account restrictions were confirmed by the project owner. Changing a flag does not change the provider’s billing settings. Other environment changes require a backend restart. MongoDB configuration is re-read on each disconnected retry (every 30 seconds).

## Commands

| Command                               | Purpose                                                                        |
| ------------------------------------- | ------------------------------------------------------------------------------ |
| `npm run setup`                       | Install workspace dependencies                                                 |
| `npm start` / `npm run dev`           | Start both development servers                                                 |
| `npm run build`                       | Compile backend and build optimized Angular application                        |
| `npm run typecheck`                   | Strict TypeScript and Angular template checks                                  |
| `npm test`                            | Offline unit/integration checks; no provider calls                             |
| `npm run lint`                        | ESLint over application source and scripts                                     |
| `npm run verify:live`                 | One minimal request per provider and basic Tavily search; consumes free quotas |
| `node scripts/verify-live.mjs gemini` | Retest only Gemini; `groq`, `openrouter`, `tavily` also supported              |
| `node scripts/check-ui.mjs`           | Browser QA using locally installed Google Chrome; servers must be running      |
| `node scripts/verify-fallback.mjs`    | Live fallback check (backend stopped, after build): primary fails, free fallback answers |
| `node scripts/check-persistence.mjs`  | Confirms MongoDB Atlas connection and audit records (after build)              |
| `npm run verify:documents`            | Live Phase 2 pipeline checks (all formats, OCR, duplicates, edits, security) against the running server + Atlas; cleans up after itself (`-- --keep` keeps the last document) |
| `npm run samples`                     | Writes synthetic demo documents (no personal data) to `.\samples`             |
| `npm run verify:twin`                 | Live Phase 4 check: facts-only analysis of a budget fixture per version (2 free AI requests), deterministic twin generation (0 requests), stale detection, versions, comparison, optional enrichment (1 request; `-- --no-enrich` skips it) |
| `npm run verify:analysis`             | Live Phase 3 check: one Quick + one Deep genuine analysis of a FR/EN test document (≈8 free AI requests, 2 Tavily searches; `-- --no-research` skips Tavily) |
| `npm run check:analysis-ui`           | Chrome QA of the Studio AI tab, Verification Center and AI Agents, desktop + mobile (one real Quick analysis, ≈2 requests; cached within 15 min) |
| `npm run check:documents-ui`          | Chrome QA of Documents, Import and Studio, desktop + mobile (needs `npm start` and `npm run samples`) |

Individual processes:

```powershell
# Terminal 1
npm run build --workspace backend
npm start --workspace backend

# Terminal 2
npm start --workspace frontend
```

## Architecture

```text
frontend/
  src/app/             Standalone shell, routed dashboard, API service, future-module page
  src/app/documents/   Document Library, Import (upload + text), documents API/socket service
  src/app/studio/      Document Studio (structure · original/extracted/edit/AI analysis · extraction overview)
  src/app/analysis/    Analysis panel, finding cards, AI Agents page, Verification Center
  src/analysis.scss    Phase 3 styles
  src/app/twin/        Digital Twin dashboard, Studio overview card, API client
  src/twin.scss        Phase 4 styles
  src/documents.scss   Phase 2 styles (library, import, studio, responsive)
  src/styles.scss      Responsive navy/violet visual system and reduced-motion support
  public/logo.svg      Original document + neural-network identity
  proxy.conf.json      /api and Socket.IO → localhost:3000
backend/
  src/config/          Validated environment, MongoDB, OpenAPI
  src/controllers/     Connection-test HTTP handlers
  src/routes/          Health, AI and research endpoints
  src/middleware/      Safe centralized errors
  src/services/ai/
    providers/         Google GenAI SDK, Groq SDK, OpenRouter adapter
    provider-manager/  Allowlist, billing gate, retries, fallback, circuit breakers
    cache/             Bounded expiring LRU response cache
    usage/             Durable local counters and cooldowns
  src/services/research/ Independent basic-only Tavily service
  src/services/documents/ Phase 2 pipeline: validation, storage abstraction, extractors (PDF, scanned PDF,
                       DOCX, text, Markdown, image), local OCR, structuring, queue, quality report
  src/models/          ProviderUsage, ServiceHealthHistory, Document and DocumentContent models
  src/schemas/         Zod request schemas
  src/types/           Common provider contract
  src/utils/           Structured logger, redaction, normalized errors
  src/agents/          BaseAgent, eight agents, Zod output schemas, deterministic validator, context/safety helpers
  src/orchestrator/    AgentOrchestrator: modes, budgets, chunking, stages, cache, persistence, cancel/retry
  src/digital-twin/     Reserved for later phases
  .env                 Existing secrets; ignored, never bundled
  .data/               Local document storage and OCR language data (ignored by Git)
  test/                Document fixtures (generated, synthetic), extraction/validation/API tests, live e2e
docs/                  Architecture, policy sources, roadmap, verification report
scripts/               Development launcher and verification tools
```

Detailed diagrams and extension points: [ARCHITECTURE.md](docs/ARCHITECTURE.md).

## API

| Method | Endpoint               | Behavior                                                                       |
| ------ | ---------------------- | ------------------------------------------------------------------------------ |
| GET    | `/api/health`          | Backend liveness, phase, free-only flag, uptime                                |
| GET    | `/api/health/database` | Actual database ping; HTTP 503 when unavailable                                |
| GET    | `/api/ai/providers`    | Configuration, capability, model, health and test timestamp                    |
| GET    | `/api/ai/usage`        | UTC daily counters, token totals, retained total AI attempts, research credits |
| POST   | `/api/ai/test`         | Explicit provider; no fallback, so failures remain attributable                |
| POST   | `/api/research/test`   | Basic Tavily search; up to three extracted sources                             |
| GET    | `/api/research/status` | Tavily health, last test, local credit usage                                   |
| POST   | `/api/documents/upload` | Multipart `file` (+ `title`, `allowDuplicate`); 202, processed asynchronously |
| POST   | `/api/documents/text`  | `{ title, content, allowDuplicate? }`; 202                                     |
| GET    | `/api/documents`       | Search `q`, `kind`, `status`, `sort`, `order`, `page`, `limit`; includes status counts |
| GET    | `/api/documents/:id`   | Metadata + original/current text + sanitized DOCX preview                      |
| GET    | `/api/documents/:id/status` | Current stage, progress, error                                            |
| GET    | `/api/documents/:id/blocks` | `?version=current\|original` structured blocks with source references    |
| GET    | `/api/documents/:id/original` | Original bytes, sandboxed; `?download=1` for attachment                 |
| GET    | `/api/documents/:id/pages/:n/image` | PDF page rendered to PNG on the server (preview)                  |
| PATCH  | `/api/documents/:id`   | Rename `{ title }`                                                             |
| PUT    | `/api/documents/:id/content` | `{ baseVersion, content }` or `{ baseVersion, restoreOriginal: true }`   |
| POST   | `/api/documents/:id/retry` · `/cancel` | Retry a failed/cancelled extraction · cancel an active one     |
| DELETE | `/api/documents/:id`   | Deletes metadata, content, stored file and its analyses                        |
| POST   | `/api/analyses`        | `{ documentId, mode: quick\|deep\|targeted, tasks?, research?, consent: true }`; 202, or 200 when an identical analysis of the same version is reused |
| GET    | `/api/analyses`        | Runs (`?documentId`, `limit`) with version, outdated flag, coverage, budget, quality |
| GET    | `/api/analyses/agents` | Eight agents with real execution statistics                                    |
| GET    | `/api/analyses/:runId` | Run, per-agent executions (provider, model, duration, tokens, shared request), summary |
| GET    | `/api/analyses/:runId/findings` · `/facts` | Source-linked findings (`?category,severity,status`) · extracted facts |
| POST   | `/api/analyses/:runId/cancel` · `/retry` | Cancel (partial results kept) · retry a failed/partial/cancelled run |
| POST   | `/api/documents/:id/twin` | Generate a Digital Twin from the latest analysis of the current version (`{ analysisId?, enrich?, consent? }`); 201, or 200 when identical |
| GET    | `/api/documents/:id/twin` · `/twins` | Current twin with freshness (stale reasons; `{ twin: null }` before the first generation) · version history |
| GET    | `/api/twins` · `/api/twins/:id` | Latest twin per document · one twin |
| GET    | `/api/twins/:id/nodes` · `/edges` | Paginated nodes (`?type,verification,origin,q,page,limit`) · relationships (`?type,origin,derivation,node`) |
| GET    | `/api/twins/:id/nodes/:nodeId` | Node with sources (and their current state), relationships, findings, upstream/downstream dependencies |
| GET    | `/api/twins/:id/statistics` · `/validate` · `/compare/:versionId` | Graph statistics · integrity re-validation · added/removed/modified facts (twin id or version number) |
| GET    | `/api/openapi.json`    | OpenAPI 3.0.3 specification                                                    |
| GET    | `/api/docs`            | Interactive Swagger UI                                                         |

```powershell
Invoke-RestMethod http://127.0.0.1:3000/api/health
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:3000/api/ai/test `
  -ContentType 'application/json' -Body '{"provider":"groq"}'
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:3000/api/research/test `
  -ContentType 'application/json' -Body '{}'
```

AI tests accept `provider` (required), an allowlisted `model`, `prompt` (1–500 characters), and `json` (boolean). The default prompt only requests a connection acknowledgment. JSON mode asks for a JSON object and parses the returned text. This is JSON output validation, not an arbitrary JSON Schema guarantee. Search accepts only `query` (2–200 characters); advanced depth is rejected.

Errors have `{ "error": { "code", "message", "state"?, "details"? } }`; `state` is present for service and provider failures, `details` for duplicates (`details.duplicate`). Health states distinguish not configured, configured but untested, online, rate limited, quota exhausted, authentication failure, and unavailable. Local policy errors use distinct codes. On restart, providers return to untested; historical test timestamps are retained. Online means a genuine response was observed in this process, not a continuous external uptime guarantee. Dashboard polling does not call providers. Socket.IO publishes status snapshots every 15 seconds.

## Free-only restrictions

- Only exact, source-reviewed model identifiers in `policy.ts` are accepted. Arbitrary `:free` suffixes are **not** automatically trusted. OpenRouter only permits `openrouter/free` and adds zero-price provider constraints. Paid routes and built-in paid tools are not enabled.
- Gemini and Groq models also have paid pricing. Free eligibility depends on account/project billing configuration. **Local controls cannot guarantee zero billing charges.** Keep provider-side billing disabled or restricted to free usage. Tavily pay-as-you-go must remain off. No code purchases credits or changes billing.
- Every outbound attempt reserves a daily request before network I/O. Retries count too. Tavily conservatively reserves one monthly credit even when a request fails or times out, because upstream execution may be ambiguous.
- Limits, cooldowns and totals survive restarts in `backend/.data/usage.json`. Do not delete this ledger to bypass limits. A corrupt ledger fails closed. Use one backend process; this ledger is intentionally not a distributed quota system. Account usage from other applications is not visible here.
- Cache keys hash provider, model, messages and output settings; entries are memory-only, capped and expiring. Cache hits consume no request budget. One upstream request per provider may run at a time. Changed prompts remain subject to cooldown.
- Rate/quota/auth failures are not retried automatically. Transient 5xx failures get bounded exponential backoff. Three failures open a circuit for 60 seconds. Internal future agents can explicitly request fallback across approved free providers; public connection tests never fall back.
- Mongoose stores audit records while connected. The local ledger remains authoritative when Atlas is unavailable; missing MongoDB audit records are not silently claimed to have been persisted or backfilled.
- Free-provider inputs may be used by providers to improve products. Phase 1 connection tests use non-sensitive text only.
- Phase 3 sends document text to free providers only after the user ticks the consent box (the API rejects requests without `consent: true`). Free tiers may use inputs to improve their products: do not analyse confidential documents with them.

Official pricing/model references and review date: [FREE_TIER_POLICY.md](docs/FREE_TIER_POLICY.md).

## Troubleshooting

- **Atlas code 8000 / `<placeholder> angle brackets` message:** Atlas copies the string as `<db_username>:<db_password>`. Replace the whole placeholder including the `<` and `>` characters. This was the cause of the Phase 1 authentication failure.
- **TLS handshake failed (alert 80):** the current public IP is not in Atlas Network Access. Add it in Atlas; never disable TLS verification.
- **Database unavailable / invalid URI:** replace only `MONGODB_URI` directly in `backend/.env` with Atlas’s connection string. Keep credentials out of chat and source control. Percent-encode special password characters, confirm database-user permissions and Atlas IP access. The server stays online and retries. No paid cluster is needed.
- **Authentication failed:** correct the affected backend credential and restart. Raw upstream errors are deliberately omitted from logs and API responses.
- **Model unavailable:** consult current official model/pricing documentation; add an exact free model to the reviewed allowlist before selecting it. Never substitute a paid model. The initial Gemini preview model was unavailable and was replaced after model discovery.
- **Rate/quota limit:** wait for the provider reset or use another explicitly approved free provider. Do not enable billing. Local daily windows use UTC; Tavily monthly windows use UTC calendar months.
- **Confirmation required:** verify the account’s free-only billing state before setting the corresponding confirmation variable to `true`.
- **No statistics / backend offline:** start both processes, verify ports 3000/4200, and inspect `/api/health`. The dashboard uses real data; it does not synthesize successful states.
- **npm 10 `edgesOut` error:** use `npx --yes npm@11 ci`. The lockfile records the installed dependency graph.
- **Restricted runner `spawn EPERM`:** run `npm start` from a regular PowerShell terminal, or use the individual-process commands above. This execution environment required an install with scripts skipped; the installed native packages were subsequently verified by successful builds and tests.
- **npm offline/proxy errors:** inspect your local npm offline and corporate proxy settings. Do not copy credentials into `.npmrc`. No environment-specific proxy workaround is committed to this project.

## Verification and next steps

See [VERIFICATION.md](docs/VERIFICATION.md) for actual build, test, browser and live-service outcomes. Screenshot artifacts and safe live response reports are stored locally in `.cache/` and excluded from Git.

Document pipeline details (stages, formats, OCR, schemas, traceability, security, configuration): [DOCUMENT-PIPELINE.md](docs/DOCUMENT-PIPELINE.md).

The [nine-phase roadmap](docs/ROADMAP.md) describes future work. Phase 5 requires explicit approval.
