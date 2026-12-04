import { Component, inject } from "@angular/core";
import { ActivatedRoute, RouterLink } from "@angular/router";
@Component({
  standalone: true,
  imports: [RouterLink],
  template: `<section class="upcoming-page">
    <span class="eyebrow">THE NEXT CHAPTER</span
    ><img src="logo.svg" alt="DocPulse AI" width="72" height="72" />
    <h1>{{ title }}</h1>
    <span class="badge neutral">Upcoming module</span>
    <p>
      This part of the document intelligence platform is planned for a future
      phase. Today, explore the live AI infrastructure in your dashboard.
    </p>
    <a class="primary-button" routerLink="/dashboard">Back to dashboard</a>
  </section>`,
})
export class UpcomingComponent {
  private route = inject(ActivatedRoute);
  get title() {
    return (
      (
        {
          documents: "Documents",
          studio: "Document Studio",
          "digital-twin": "Document Digital Twin",
          "knowledge-graph": "Knowledge Graph",
          agents: "AI Agents",
          verification: "Verification Center",
          history: "History",
          settings: "Settings",
        } as Record<string, string>
      )[this.route.snapshot.url[0]?.path] ?? "Upcoming"
    );
  }
}
