import { providers } from "./ai/providers/providers.js";
import { AIProviderManager } from "./ai/provider-manager/manager.js";
import { UsageLedger } from "./ai/usage/ledger.js";
import { TavilySearchService } from "./research/tavily.js";
export const ledger = new UsageLedger();
export const manager = new AIProviderManager(providers, ledger);
export const research = new TavilySearchService(manager);
