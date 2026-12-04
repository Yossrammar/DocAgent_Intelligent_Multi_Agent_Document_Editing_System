import { Component, inject, signal, computed } from "@angular/core";
import { DatePipe } from "@angular/common";
import {
  LucideDynamicIcon as LucideAngularModule,
  LucideRefreshCw as RefreshCw,
  LucideActivity as Activity,
  LucideDatabase as Database,
  LucideShieldCheck as ShieldCheck,
  LucideArrowUpRight as ArrowUpRight,
  LucideZap as Zap,
  LucideSparkles as Sparkles,
  LucideNetwork as Network,
  LucideSearch as Search,
  LucideCheck as Check,
  LucideFlaskConical as FlaskConical,
  LucideClock as Clock,
  LucideLayers as Layers,
  LucideExternalLink as ExternalLink,
} from "@lucide/angular";
import { ApiService, Service } from "./api.service";
import { statusLabel } from "./status";
@Component({
  standalone: true,
  imports: [DatePipe, LucideAngularModule],
  template: `
    <section class="page-heading">
      <div>
        <div class="eyebrow">YOUR INTELLIGENCE CONTROL ROOM</div>
        <h1>Platform overview<span class="title-dot">.</span></h1>
        <p>A connected foundation. A new perspective on your documents.</p>
      </div>
      <button
        class="secondary-button"
        (click)="api.refresh()"
        [disabled]="api.loading()"
      >
        <svg
          [lucideIcon]="icons.RefreshCw"
          [size]="16"
          [class.spinning]="api.loading()"
        />{{ api.loading() ? "Refreshing…" : "Refresh status" }}
      </button>
    </section>
    @if (api.error()) {
      <div class="error-banner" role="alert">{{ api.error() }}</div>
    }
    <section class="hero-card">
      <div class="hero-copy">
        <span class="hero-tag"
          ><svg [lucideIcon]="icons.Sparkles" [size]="14" /> THE FOUNDATION IS
          TAKING SHAPE</span
        >
        <h2>Documents, with a<br /><span>life of their own.</span></h2>
        <p>
          Meet the infrastructure behind your future Document Digital Twins.
          Connected intelligence. Multiple perspectives. Human control.
        </p>
        <div class="hero-bottom">
          <span
            ><svg [lucideIcon]="icons.Layers" [size]="15" /> Multi-provider
            architecture</span
          ><span
            ><svg [lucideIcon]="icons.ShieldCheck" [size]="15" /> Free-only
            policy</span
          >
        </div>
      </div>
      <div class="intelligence-art" aria-hidden="true">
        <div class="orbit orbit-one"></div>
        <div class="orbit orbit-two"></div>
        <div class="art-grid"></div>
        <svg class="connections" viewBox="0 0 400 280">
          <path
            d="M200 140L80 62M200 140L324 76M200 140L325 218M200 140L72 211"
          />
          <circle cx="80" cy="62" r="4" />
          <circle cx="324" cy="76" r="4" />
          <circle cx="325" cy="218" r="4" />
          <circle cx="72" cy="211" r="4" />
        </svg>
        <div class="art-core">
          <img src="logo.svg" alt="" width="70" height="70" /><span
            >DOCUMENT DNA</span
          >
        </div>
        <div class="art-node node-one">
          <svg [lucideIcon]="icons.Sparkles" [size]="20" />
        </div>
        <div class="art-node node-two">
          <svg [lucideIcon]="icons.Network" [size]="20" />
        </div>
        <div class="art-node node-three">
          <svg [lucideIcon]="icons.ShieldCheck" [size]="20" />
        </div>
        <div class="art-node node-four">
          <svg [lucideIcon]="icons.Zap" [size]="20" />
        </div>
        <span class="art-caption">A VISION FOR CONNECTED INTELLIGENCE</span>
      </div>
    </section>
    <section class="metrics" aria-label="Platform metrics">
      <article class="metric">
        <div>
          <span>Backend API</span
          ><svg [lucideIcon]="icons.Activity" [size]="18" />
        </div>
        <strong [class.good]="api.backend() === 'online'">{{
          label(api.backend())
        }}</strong
        ><small>Express · port 3000</small>
      </article>
      <article class="metric">
        <div>
          <span>Database</span><svg [lucideIcon]="icons.Database" [size]="18" />
        </div>
        <strong [class.good]="api.database() === 'online'">{{
          label(api.database())
        }}</strong
        ><small [title]="api.databaseMessage()"
          >MongoDB Atlas · live connection</small
        >
      </article>
      <article class="metric">
        <div>
          <span>Verified AI providers</span
          ><svg [lucideIcon]="icons.Network" [size]="18" />
        </div>
        <strong>{{ online() }} <em>/ 3</em></strong
        ><small>Based on actual connection tests</small>
      </article>
      <article class="metric">
        <div>
          <span>Tracked AI requests</span
          ><svg [lucideIcon]="icons.Zap" [size]="18" />
        </div>
        <strong>{{ api.usage()?.totalRequests ?? "—" }}</strong
        ><small>Including failed attempts · retained history</small>
      </article>
    </section>
    <section class="providers-section">
      <div class="section-heading">
        <div>
          <h2>Intelligence providers <span class="count-pill">3</span></h2>
          <p>Independent engines. One unified intelligence layer.</p>
        </div>
        <span class="section-meta"
          ><span class="tiny-orb"></span> Live backend data</span
        >
      </div>
      <div class="provider-grid">
        @for (provider of api.providers(); track provider.id) {
          <article
            class="provider-card"
            [class]="'provider-card ' + provider.id"
          >
            <div class="provider-top">
              <div class="provider-logo">
                <svg
                  [lucideIcon]="
                    provider.id === 'gemini'
                      ? icons.Sparkles
                      : provider.id === 'groq'
                        ? icons.Zap
                        : icons.Network
                  "
                  [size]="25"
                />
              </div>
              <span
                class="badge"
                [class.online]="provider.state === 'online'"
                [class.warning]="isError(provider.state)"
                ><span></span>{{ label(provider.state) }}</span
              >
            </div>
            <h3>
              {{
                provider.id === "gemini"
                  ? "Google Gemini"
                  : provider.id === "groq"
                    ? "Groq"
                    : "OpenRouter"
              }}
            </h3>
            <p class="provider-role">
              {{
                provider.id === "gemini"
                  ? "Understanding & structured analysis"
                  : provider.id === "groq"
                    ? "Fast reasoning & natural language"
                    : "Independent verification & consensus"
              }}
            </p>
            <code>{{ provider.model }}</code>
            <div class="provider-details">
              <span
                ><svg [lucideIcon]="icons.ShieldCheck" [size]="14" /> Approved
                free model</span
              ><span
                >{{ api.usage()?.services?.[provider.id]?.requests ?? 0 }} /
                {{ api.usage()?.limits?.[provider.id]?.requests ?? "—" }} today (local budget)</span
              >
            </div>
            <div class="usage-track">
              <i [style.width.%]="percent(provider.id)"></i>
            </div>
            <div class="token-usage">
              {{ api.usage()?.services?.[provider.id]?.tokens ?? 0 }} tokens
              reported today
              @if (api.usage()?.limits?.[provider.id]?.tokens) { / {{ api.usage()?.limits?.[provider.id]?.tokens }} local token budget }
              @if (api.usage()?.limits?.[provider.id]?.cooldownUntil; as until) { · Provider cooldown until {{ until | date: "HH:mm:ss" }} }
              @if (api.usage()?.limits?.[provider.id]?.source; as source) { · {{ source }} }
            </div>
            <div class="provider-time">
              <svg [lucideIcon]="icons.Clock" [size]="13" />{{
                provider.lastTestAt
                  ? (provider.lastTestAt | date: "MMM d, HH:mm:ss")
                  : "No connection test yet"
              }}
              @if (provider.latencyMs) {
                <span>{{ provider.latencyMs }} ms</span>
              }
            </div>
            <button
              class="test-button"
              (click)="test(provider)"
              [disabled]="busy().includes(provider.id) || !provider.configured"
            >
              <svg
                [lucideIcon]="
                  busy().includes(provider.id)
                    ? icons.RefreshCw
                    : icons.FlaskConical
                "
                [size]="16"
                [class.spinning]="busy().includes(provider.id)"
              />{{
                busy().includes(provider.id)
                  ? "Verifying connection…"
                  : "Test connection"
              }}
            </button>
            @if (messages()[provider.id]) {
              <div class="test-feedback" role="status">
                {{ messages()[provider.id] }}
              </div>
            } @else if (isError(provider.state)) {
              <div class="test-feedback" role="status">
                {{ provider.message }}
              </div>
            }
          </article>
        }
        @if (!api.providers().length) {
          <div class="empty-providers">
            {{
              api.loading()
                ? "Loading provider configuration…"
                : "Connect the backend to view your configured AI providers."
            }}
          </div>
        }
      </div>
    </section>
    <section class="lower-grid">
      <article class="research-card">
        <div class="section-heading">
          <div class="research-title">
            <div class="research-icon">
              <svg [lucideIcon]="icons.Search" [size]="22" />
            </div>
            <div>
              <h2>Grounded in the real world</h2>
              <p>Tavily research infrastructure</p>
            </div>
          </div>
          <span
            class="badge"
            [class.online]="api.research()?.state === 'online'"
            >{{ label(api.research()?.state ?? "loading") }}</span
          >
        </div>
        <p class="research-description">
          Reliable sources for tomorrow’s fact-checking agents. Test a basic web
          search and inspect the evidence.
        </p>
        <div class="research-bottom">
          <div>
            <strong
              >{{ api.usage()?.research?.credits ?? "—" }}
              <em
                >/ {{ api.usage()?.research?.monthlyLimit ?? "—" }}</em
              ></strong
            ><span>Monthly credits reserved locally</span>
          </div>
          <button
            class="secondary-button"
            (click)="testResearch()"
            [disabled]="
              busy().includes('tavily') || !api.research()?.configured
            "
          >
            <svg [lucideIcon]="icons.Search" [size]="16" />{{
              busy().includes("tavily") ? "Searching…" : "Test research"
            }}
          </button>
        </div>
        <div class="provider-time">
          Last test:
          {{
            api.research()?.lastTestAt
              ? (api.research()?.lastTestAt | date: "MMM d, HH:mm:ss")
              : "Not tested"
          }}
        </div>
        @if (messages()["tavily"]) {
          <div class="test-feedback" role="status">
            {{ messages()["tavily"] }}
          </div>
        }
        @if (sources().length) {
          <div class="sources">
            @for (source of sources(); track source.url) {
              <a [href]="source.url" target="_blank" rel="noopener noreferrer"
                >{{ source.title
                }}<svg [lucideIcon]="icons.ExternalLink" [size]="13"
              /></a>
            }
          </div>
        }
      </article>
      <article class="policy-card">
        <span class="policy-symbol"
          ><svg [lucideIcon]="icons.ShieldCheck" [size]="22"
        /></span>
        <h2>Intelligence with boundaries.</h2>
        <p>
          Free-only models, bounded requests and a human in control. Built into
          the foundation.
        </p>
        <div class="policy-check">
          <svg [lucideIcon]="icons.Check" [size]="15" /> Paid model routing
          blocked
        </div>
        <div class="policy-check">
          <svg [lucideIcon]="icons.Check" [size]="15" /> Cached responses
          preserve quotas
        </div>
        <small
          >Provider billing settings must also remain restricted to free
          usage.</small
        >
      </article>
    </section>
    <div class="dashboard-foot">
      <span
        ><span class="tiny-orb"></span> Status refreshes every 30 seconds. Tests
        run only on request.</span
      ><span>Last sync {{ api.updatedAt() | date: "HH:mm:ss" }}</span>
    </div>
  `,
})
export class DashboardComponent {
  api = inject(ApiService);
  label = statusLabel;
  icons = {
    RefreshCw,
    Activity,
    Database,
    ShieldCheck,
    ArrowUpRight,
    Zap,
    Sparkles,
    Network,
    Search,
    Check,
    FlaskConical,
    Clock,
    Layers,
    ExternalLink,
  };
  busy = signal<string[]>([]);
  messages = signal<Record<string, string>>({});
  sources = signal<{ title: string; url: string; content: string }[]>([]);
  online = computed(
    () => this.api.providers().filter((p) => p.state === "online").length,
  );
  percent(id: string) {
    const usage = this.api.usage();
    return usage
      ? Math.min(
          100,
          ((usage.services[id]?.requests ?? 0) / (usage.limits?.[id]?.requests || usage.dailyLimit)) * 100,
        )
      : 0;
  }
  isError(state: string) {
    return ![
      "online",
      "configured_not_tested",
      "not_configured",
      "loading",
    ].includes(state);
  }
  async test(service: Service) {
    if (this.busy().includes(service.id)) return;
    this.busy.update((v) => [...v, service.id]);
    this.messages.update((v) => ({ ...v, [service.id]: "" }));
    try {
      const result = await this.api.test(service.id);
      this.messages.update((v) => ({
        ...v,
        [service.id]: result.sources
          ? `${result.sources.length} sources verified${result.cached ? " · cached response" : ""}.`
          : `${result.cached ? "Cached verification" : "Verified response"}: ${result.text}`,
      }));
      if (result.sources) this.sources.set(result.sources);
    } catch (e) {
      this.messages.update((v) => ({
        ...v,
        [service.id]: (e as Error).message,
      }));
    } finally {
      this.busy.update((v) => v.filter((id) => id !== service.id));
    }
  }
  testResearch() {
    const service = this.api.research();
    if (service) void this.test(service);
  }
}
