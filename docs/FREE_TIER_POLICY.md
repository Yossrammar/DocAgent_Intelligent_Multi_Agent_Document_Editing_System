# Free-tier policy review

Reviewed 2026-12-04 using official documentation and live model discovery. Eligibility can change; inspect current account limits before future demonstrations. This file contains no credentials.

| Service    | Default selection       | Eligibility evidence                                                                               |
| ---------- | ----------------------- | -------------------------------------------------------------------------------------------------- |
| Gemini     | `gemini-3.5-flash-lite` | Official standard API pricing lists free input/output; live model listing includes this identifier |
| Groq       | `openai/gpt-oss-120b`   | Official free-plan rate-limit table lists this model                                               |
| OpenRouter | `openrouter/free`       | Official router selects free models; actual resolved model is returned in test output              |
| Tavily     | Basic search only       | Free plan provides 1,000 monthly credits; basic search costs one credit                            |

Gemini’s explicit allowlist also includes `gemini-3.6-flash` and `gemini-2.5-flash-lite`, whose free-tier prices are documented. They are permitted alternatives, not automatic undocumented model substitutions. The initial `gemini-3-flash-preview` request returned unavailable for this account and was removed from the allowlist/defaults after read-only model discovery. The stronger `gemini-3.6-flash` returned upstream HTTP 504 deadline errors. `gemini-3.5-flash-lite` returned genuine text and is the reliable default selected for this demonstration.

Sources:

- [Gemini Developer API pricing](https://ai.google.dev/gemini-api/docs/pricing)
- [Gemini model listing API](https://ai.google.dev/api/models)
- [Groq free-plan rate limits](https://console.groq.com/docs/rate-limits)
- [Groq supported models](https://console.groq.com/docs/models)
- [OpenRouter free router](https://openrouter.ai/openrouter/free)
- [OpenRouter API limits](https://openrouter.ai/docs/api/reference/limits)
- [Tavily credits](https://docs.tavily.com/documentation/api-credits)
- [Tavily billing and free-plan restrictions](https://help.tavily.com/articles/8298987937-billing-credits-usage-limits)
- [Angular compatibility](https://angular.dev/reference/versions)

The local default of 20 attempts per provider per day is intentionally conservative and is not advertised as the provider’s quota. Model-specific tokens-per-minute and account-level restrictions can still produce rate limits. OpenRouter free availability is variable; no credits are purchased to increase its limits. No grounding, browser, code execution or other paid add-ons are requested.

Provider-side billing restrictions were confirmed by the project owner. API keys do not independently prove that billing is disabled. The application’s confirmation gates, budgets and allowlists reduce accidental usage but cannot guarantee absence of provider-side charges or account changes. Leave Gemini/Groq on free restrictions and Tavily pay-as-you-go disabled.
