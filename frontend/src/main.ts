import { bootstrapApplication } from "@angular/platform-browser";
import { provideHttpClient, withInterceptors } from "@angular/common/http";
import { apiUrl } from "./app/api-origin";
import { provideRouter, withComponentInputBinding, type CanDeactivateFn } from "@angular/router";
import { AppComponent } from "./app/app.component";
import { DashboardComponent } from "./app/dashboard.component";
import { UpcomingComponent } from "./app/upcoming.component";
import { LibraryComponent } from "./app/documents/library.component";
import { ImportComponent } from "./app/documents/import.component";
import { StudioComponent } from "./app/studio/studio.component";
import { AgentsComponent } from "./app/analysis/agents.component";
import { VerificationComponent } from "./app/analysis/verification.component";
import { TwinComponent } from "./app/twin/twin.component";
import { GraphComponent } from "./app/twin/graph.component";

const leaveStudio: CanDeactivateFn<StudioComponent> = (studio) => studio.canLeave();
async function start() {
  try {
    const response = await fetch(apiUrl("/api/session"), { credentials: "include" });
    if (response.ok) {
      const data = await response.json();
      if (data.token) sessionStorage.setItem("docpulse_session", data.token);
    }
  } catch { /* The dashboard still renders while the backend is unavailable. */ }
  await bootstrapApplication(AppComponent, {
  providers: [
    provideHttpClient(withInterceptors([(req, next) => next(req.url.startsWith("/api/") ? req.clone({ url: apiUrl(req.url), withCredentials: true }) : req)])),
    provideRouter([
      { path: "", pathMatch: "full", redirectTo: "dashboard" },
      { path: "dashboard", component: DashboardComponent },
      { path: "documents", component: LibraryComponent, title: "Documents · DocPulse AI" },
      { path: "documents/import", component: ImportComponent, title: "Import · DocPulse AI" },
      { path: "studio", component: StudioComponent, title: "Document Studio · DocPulse AI" },
      { path: "studio/:id", component: StudioComponent, canDeactivate: [leaveStudio], title: "Document Studio · DocPulse AI" },
      { path: "agents", component: AgentsComponent, title: "AI Agents · DocPulse AI" },
      { path: "verification", component: VerificationComponent, title: "Verification Center · DocPulse AI" },
      { path: "digital-twin", component: TwinComponent, title: "Digital Twin · DocPulse AI" },
      { path: "knowledge-graph", component: GraphComponent, title: "Knowledge Graph · DocPulse AI" },
      ...[
        "history",
        "settings",
      ].map((path) => ({ path, component: UpcomingComponent })),
      { path: "**", redirectTo: "dashboard" },
    ], withComponentInputBinding()),
  ],
  });
}
void start().catch(() => {
  document.body.textContent = "Unable to start DocPulse AI. Please reload.";
});
