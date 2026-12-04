import { inject, Injectable, signal, OnDestroy } from "@angular/core";
import { HttpClient, HttpErrorResponse } from "@angular/common/http";
import { firstValueFrom } from "rxjs";
import { io } from "socket.io-client";
import { apiUrl, socketOrigin } from "./api-origin";
export interface Service {
  id: string;
  model?: string;
  state: string;
  configured: boolean;
  billingConfirmed: boolean;
  lastTestAt?: string;
  latencyMs?: number;
  message?: string;
  credits?: number;
  monthlyLimit?: number;
}
export interface Usage {
  date: string;
  dailyLimit: number;
  limits: Record<string, { requests: number; tokens: number; source: string; cooldownUntil: number | null }>;
  totalRequests: number;
  services: Record<
    string,
    { requests: number; tokens: number; successes: number; failures: number }
  >;
  research: { credits: number; monthlyLimit: number; month: string };
}
@Injectable({ providedIn: "root" })
export class ApiService implements OnDestroy {
  private http = inject(HttpClient);
  providers = signal<Service[]>([]);
  research = signal<Service | null>(null);
  usage = signal<Usage | null>(null);
  backend = signal("loading");
  database = signal("loading");
  databaseMessage = signal("");
  loading = signal(false);
  error = signal("");
  updatedAt = signal<Date | null>(null);
  /** Shared Socket.IO connection (also used by the documents module). */
  readonly socket = io(socketOrigin() || undefined, {
    autoConnect: true,
    auth: async (done) => {
      let token = sessionStorage.getItem("docpulse_session");
      if (!token) {
        try {
          const response = await fetch(apiUrl("/api/session"), { credentials: "include" });
          token = (await response.json()).token;
          if (token) sessionStorage.setItem("docpulse_session", token);
        } catch { /* Socket.IO retries when the backend becomes available. */ }
      }
      done({ token });
    },
  });
  private timer = setInterval(() => void this.refresh(), 30000);
  constructor() {
    this.socket.on(
      "services:update",
      (data: { providers: Service[]; research: Service }) => {
        this.providers.set(data.providers);
        this.research.set(data.research);
      },
    );
    void this.refresh();
  }
  ngOnDestroy() {
    clearInterval(this.timer);
    this.socket.disconnect();
  }
  async refresh() {
    if (this.loading()) return;
    this.loading.set(true);
    const result = await Promise.allSettled([
      firstValueFrom(this.http.get<{ state: string }>("/api/health")),
      firstValueFrom(
        this.http.get<{ state: string; message: string }>(
          "/api/health/database",
        ),
      ),
      firstValueFrom(
        this.http.get<{ providers: Service[] }>("/api/ai/providers"),
      ),
      firstValueFrom(this.http.get<Usage>("/api/ai/usage")),
      firstValueFrom(this.http.get<Service>("/api/research/status")),
    ]);
    const [health, db, providers, usage, research] = result;
    this.backend.set(
      health.status === "fulfilled"
        ? health.value.state
        : "service_unavailable",
    );
    this.database.set(
      db.status === "fulfilled" ? db.value.state : "service_unavailable",
    );
    this.databaseMessage.set(
      db.status === "fulfilled"
        ? db.value.message
        : (db.reason?.error?.message ?? "Database could not be reached."),
    );
    if (providers.status === "fulfilled")
      this.providers.set(providers.value.providers);
    else
      this.providers.update((items) =>
        items.map((s) => ({
          ...s,
          state: "service_unavailable",
          message: "Backend unreachable; displayed test time is historical.",
        })),
      );
    if (usage.status === "fulfilled") this.usage.set(usage.value);
    if (research.status === "fulfilled") this.research.set(research.value);
    else
      this.research.update((s) =>
        s ? { ...s, state: "service_unavailable" } : null,
      );
    this.error.set(
      health.status === "rejected"
        ? "Backend unavailable. Start the API on port 3000."
        : "",
    );
    this.updatedAt.set(new Date());
    this.loading.set(false);
  }
  async test(id: string) {
    try {
      return await firstValueFrom(
        this.http.post<{
          text?: string;
          cached?: boolean;
          sources?: { title: string; url: string; content: string }[];
        }>(
          id === "tavily" ? "/api/research/test" : "/api/ai/test",
          id === "tavily" ? {} : { provider: id },
        ),
      );
    } catch (e) {
      const error = e as HttpErrorResponse;
      throw new Error(
        error.error?.error?.message ??
          "Connection failed. Check that the backend is running.",
      );
    } finally {
      await this.refresh();
    }
  }
}
