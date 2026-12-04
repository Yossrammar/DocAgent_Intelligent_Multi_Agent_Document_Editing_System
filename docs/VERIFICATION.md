# Phase 1 verification

Verified locally on Windows PowerShell with Node 22.20.0 on 2026-12-04. No deployment or Phase 2 work was performed.

## Build and automated checks

| Check | Outcome |
| --- | --- |
| Dependency installation | Installed with npm 11; lockfile saved in the workspace. Runner required `--ignore-scripts`; native build tools subsequently executed successfully |
| Backend production build | Passed, strict TypeScript |
| Angular production build | Passed; 431.72 kB initial raw bundle, estimated 98.02 kB transfer |
| Type checks | Passed for backend and Angular templates |
| ESLint | Passed with zero warnings |
| Automated tests | 32 passed: 31 backend, 1 frontend status-label test (re-run 2026-12-04 after takeover) |
| Combined startup | `npm start` successfully launched backend 3000 and Angular 4200 |
| Browser checks | Desktop 1512px, short laptop 1366×700 (sidebar scrolls instead of clipping) and mobile 390px; real API proxy, status matching, sidebar, upcoming routes, reduced-motion mode, no horizontal overflow |
| Credential scan | Frontend source, public assets, production bundle and documentation contain none of the configured secret values |
| Ignore rules | `.env`, `.env.local` and runtime ledger ignored; `.env.example` remains trackable |

Unit/integration coverage includes paid and unapproved model rejection, validation, durable daily and monthly limits, persistent cooldowns, duplicate caching, cache eviction/expiry, concurrency rejection, explicit-provider attribution, opt-in fallback, counted retry attempts, no rate-limit retries, cancellation, circuit breaking, timeout enforcement, safe HTTP errors, CORS origin rejection, security headers and API secret-leak checks. Tests do not make external provider calls.

## Actual external-service results

| Service | Verified result | Selection |
| --- | --- | --- |
| Gemini | Genuine text returned | `gemini-3.5-flash-lite` |
| Groq | Genuine text returned | `openai/gpt-oss-120b` |
| OpenRouter | Genuine free-model text returned | `openrouter/free`, resolved during testing to `liquid/lfm-3-1.7b:free` and `nvidia/nemotron-3.5-super-vl:free` |
| Tavily | Genuine source URLs, titles and snippets returned | Basic search, three results |
| MongoDB Atlas | **Connected**, ping OK, TLS verified | Database `docpulse`; 4 `ProviderUsage` + 4 `ServiceHealthHistory` audit records written and read back (`scripts/check-persistence.mjs`) |
| Provider fallback | Genuine fallback response | `scripts/verify-fallback.mjs`: Gemini forced to fail with a simulated upstream 503 → served by Groq `openai/gpt-oss-120b` with real text. Only the primary failure is simulated |

Gemini diagnostic progression: the initial `gemini-3-flash-preview` was unavailable; read-only model discovery verified alternatives. `gemini-3.6-flash` repeatedly returned upstream `504 DEADLINE_EXCEEDED`. The documented free `gemini-3.5-flash-lite` succeeded and became the default. The application now enforces its own cancellation deadline and classifies upstream 504 as a timeout without automatically retrying it.

Atlas diagnostic progression: the original URI had no MongoDB scheme. After the owner corrected it, a TLS alert 80 occurred (Atlas Network Access). After the network fix, Atlas answered code 8000 (authentication failed). Root cause, found on takeover: the username and password were still wrapped in the `<…>` angle brackets of Atlas’s `<db_username>:<db_password>` template. A structural check (no secret printed) confirmed SRV/TXT DNS resolution and no encoding problem; an in-memory test proved the bracket-free credentials authenticate. Only those four characters were removed from the `MONGODB_URI` line; every other `.env` line was verified byte-identical. TLS verification stays enabled. The backend now detects leftover placeholder brackets and reports them explicitly, and classifies TLS and DNS failures separately.

Gemini: `gemini-3.6-flash` was retried once on takeover and still timed out upstream; `gemini-3.5-flash-lite` remains the default.

The original `.env` bytes were verified as an unchanged prefix after appending the three owner-authorized non-secret billing-confirmation flags. The owner subsequently edited MongoDB credentials; the initial whole-file snapshot therefore intentionally no longer matches. No API key was printed, replaced, regenerated or copied into client code.

## Artifacts and repeatability

- `.cache/live-verification.json`: safe live endpoint responses, timestamps and actual resolved models.
- `.cache/live-verification-gemini.json`: Gemini-specific verification.
- `.cache/ui/dashboard-desktop.png` and `dashboard-mobile.png`: local screenshots.
- `.cache/ui/results.json`: browser assertions.
- `scripts/check-secrets.mjs`: checks configured secret values against build artifacts and validates ignore rules.

Run `npm test`, `npm run lint`, `npm run typecheck` and `npm run build` without consuming provider quota. With servers running, `node scripts/check-ui.mjs` validates the browser. `npm run verify:live` spends a small number of free requests; cache hits do not spend additional quota. After a server restart the UI deliberately shows providers as untested until a new genuine request succeeds.

## Phase 1 checklist

- [x] Modular Angular/Express TypeScript monorepo
- [x] Responsive branded shell and honest live dashboard
- [x] Three interchangeable LLM provider adapters
- [x] Free-model policy, billing gates, limits, retries, fallback and circuit breakers
- [x] Bounded caching and persistent usage accounting
- [x] Independent basic-only Tavily research service
- [x] Security middleware, logging/redaction, validation, Swagger and Socket.IO
- [x] Mongoose usage/health models and graceful database failure handling
- [x] Genuine Gemini, Groq, OpenRouter and Tavily responses
- [x] Builds, type checks, lint, automated tests and browser verification
- [x] README, architecture diagrams, policy sources and nine-phase roadmap
- [x] Successful MongoDB Atlas connection and audit persistence
- [x] Live provider fallback and all-providers-down `NO_FREE_PROVIDER` error
- [x] Scope held to Phase 1; no deployment, authentication or document processing
