import { Component, input, output } from "@angular/core";
import { DecimalPipe } from "@angular/common";
import { RouterLink } from "@angular/router";
import { LucideDynamicIcon, LucideArrowRight, LucideCheck, LucideCircleHelp, LucideExternalLink, LucideScale, LucideShieldCheck, LucideTriangleAlert, LucideX } from "@lucide/angular";
import { AGENT_NAMES, CATEGORY_NAMES, type Evidence, type Finding } from "./analysis.service";

/** One source-linked finding. All text is rendered by interpolation (escaped); links are https only. */
@Component({
  selector: "app-finding-card",
  imports: [LucideDynamicIcon, RouterLink, DecimalPipe],
  template: `
    @let f = finding();
    <article class="finding" [attr.data-severity]="f.severity" [class.dismissed]="f.status === 'dismissed'">
      <header>
        <span class="sev" [attr.data-severity]="f.severity">{{ f.severity }}</span>
        <span class="cat">{{ categoryName(f.category) }}</span>
        @switch (f.status) {
          @case ("confirmed") { <span class="state ok"><svg [lucideIcon]="i.Check" [size]="12" /> Confirmed</span> }
          @case ("disputed") { <span class="state warn"><svg [lucideIcon]="i.Scale" [size]="12" /> Disputed</span> }
          @case ("dismissed") { <span class="state muted"><svg [lucideIcon]="i.X" [size]="12" /> Dismissed</span> }
        }
      </header>
      <h4>{{ f.title }}</h4>
      @if (f.explanation) { <p class="why">{{ f.explanation }}</p> }

      @if (f.original && f.proposed) {
        <div class="diff">
          <div><small>Original</small><del>{{ f.original }}</del></div>
          <svg [lucideIcon]="i.Arrow" [size]="14" />
          <div><small>Proposed</small><ins>{{ f.proposed }}</ins></div>
        </div>
      }
      @if (f.calculation; as c) {
        <table class="calc">
          <tr><th>Operation</th><td>{{ c.operation }}</td></tr>
          <tr><th>Operands</th><td>{{ operands(c) }}</td></tr>
          <tr><th>Expected</th><td>{{ c.expected | number: "1.0-4" }} {{ c.unit }}</td></tr>
          <tr><th>Declared</th><td>{{ c.declared | number: "1.0-4" }} {{ c.unit }}</td></tr>
          <tr><th>Difference</th><td class="bad">{{ c.difference > 0 ? "+" : "" }}{{ c.difference | number: "1.0-4" }}</td></tr>
        </table>
      }
      @if (f.question) { <p class="question"><svg [lucideIcon]="i.Help" [size]="14" /> {{ f.question }}</p> }
      @if (f.resolution) { <p class="resolution"><b>Proposed resolution:</b> {{ f.resolution }}</p> }

      @if (f.evidence.length) {
        <ul class="evidence">
          @for (e of f.evidence; track $index) {
            <li>
              @if (studioLink()) {
                <a [routerLink]="['/studio', f.documentId]" [queryParams]="{ block: e.blockId }">{{ e.label }}</a>
              } @else {
                <button type="button" (click)="jump.emit(e)">{{ e.label }}</button>
              }
              <q>{{ e.quote }}</q>
            </li>
          }
        </ul>
      } @else if (f.category === "missing_information") {
        <p class="doc-level">Document-level: concerns information that is absent.</p>
      }

      @if (f.verification; as v) {
        <p class="verify" [attr.data-status]="v.status">
          <svg [lucideIcon]="i.Shield" [size]="13" /> Independent verification ({{ v.model || v.provider }}): <b>{{ v.status }}</b>{{ v.note ? " — " + v.note : "" }}
        </p>
      }
      @if (f.research; as r) {
        <div class="research">
          <b>Web check: {{ r.verdict }}</b> <span class="muted">{{ r.note }}</span>
          @for (c of r.citations; track c.url) {
            @if (safeUrl(c.url)) { <a [href]="c.url" target="_blank" rel="noopener noreferrer nofollow"><svg [lucideIcon]="i.External" [size]="12" /> {{ c.title || c.url }}</a> }
          }
        </div>
      }
      @if (f.disagreement; as d) {
        <div class="disagree">
          <b><svg [lucideIcon]="i.Scale" [size]="13" /> Agent disagreement{{ d.decision ? " · decision: " + d.decision : " · unresolved" }}</b>
          @for (p of d.positions; track $index) { <p><span>{{ agentName(p.agent) }}</span> {{ p.view }}</p> }
        </div>
      }
      <footer>Reported by {{ agentNames(f.agents) }}</footer>
    </article>
  `,
})
export class FindingCardComponent {
  finding = input.required<Finding>();
  /** When true, evidence links open the Studio instead of emitting. */
  studioLink = input(false);
  jump = output<Evidence>();
  i = { Arrow: LucideArrowRight, Check: LucideCheck, Help: LucideCircleHelp, External: LucideExternalLink, Scale: LucideScale, Shield: LucideShieldCheck, Alert: LucideTriangleAlert, X: LucideX };
  categoryName = (c: string) => CATEGORY_NAMES[c] ?? c;
  agentName = (a: string) => AGENT_NAMES[a] ?? a;
  agentNames = (a: string[]) => a.map((x) => AGENT_NAMES[x] ?? x).join(", ");
  operands = (c: NonNullable<Finding["calculation"]>) => c.operands.map((o) => `${o.value}${o.unit ? " " + o.unit : ""}`).join(" · ");
  safeUrl = (u: string) => /^https:\/\//i.test(u);
}
