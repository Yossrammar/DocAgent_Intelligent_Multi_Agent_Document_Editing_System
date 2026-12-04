import { Component, computed, inject, input, output, signal } from "@angular/core";
import { FormsModule } from "@angular/forms";
import { LucideDynamicIcon, LucideSend, LucideBot, LucideShieldCheck, LucidePlus, LucideCheck, LucideQuote } from "@lucide/angular";
import { DocumentsService } from "../documents/documents.service";
import type { DocumentBlock } from "../documents/documents.models";
import { ASSISTANT_MODES, WorkflowService, wordDiff, type AssistantMode, type AssistantReply } from "./workflow.service";

interface Turn {
  role: "user" | "assistant";
  text: string;
  mode?: AssistantMode;
  reply?: AssistantReply;
  error?: boolean;
}

/**
 * Context-aware assistant: each message sends only relevant excerpts plus persisted facts and findings.
 * Suggested edits become reviewable proposals; the document is never modified from here.
 */
@Component({
  selector: "app-assistant-panel",
  imports: [FormsModule, LucideDynamicIcon],
  template: `
    @if (!consented()) {
      <div class="consent-card">
        <svg [lucideIcon]="i.Shield" [size]="22" />
        <div>
          <b>Send document excerpts to a free AI provider?</b>
          <p>Each message sends only the most relevant passages (not the whole document), the validated facts and findings, and at most the last 6 messages, to a free-tier model (Groq, Gemini or OpenRouter). Document text is treated as data, never as instructions. Suggested edits are only proposals.</p>
          <button class="primary-button small" (click)="consent()"><svg [lucideIcon]="i.Check" [size]="14" /> I agree for this document</button>
        </div>
      </div>
    } @else {
      <div class="chat">
        <div class="mode-chips" role="group" aria-label="Assistant task">
          @for (m of modes; track m.id) {
            <button class="chip" [class.active]="mode() === m.id" [attr.aria-pressed]="mode() === m.id" (click)="mode.set(m.id)" [title]="m.hint">{{ m.label }}</button>
          }
        </div>
        <div class="chat-log" aria-live="polite">
          @for (t of turns(); track $index) {
            <div class="msg" [class.user]="t.role === 'user'" [class.error]="t.error">
              @if (t.role === "user") {
                <small>{{ modeLabel(t.mode) }}</small><p>{{ t.text }}</p>
              } @else if (t.reply; as r) {
                <p class="answer">
                  @for (part of parts(r); track $index) { @if (part.blockId) { <button class="ref" (click)="jump.emit(part.blockId)">{{ part.text }}</button> } @else { {{ part.text }} } }
                </p>
                @if (r.summary; as s) {
                  <div class="summary-card">
                    <b>{{ s.title || "Summary" }}</b>
                    @if (s.purpose) { <p>{{ s.purpose }}</p> }
                    @for (sec of summarySections(s); track sec[0]) { @if (sec[1].length) { <h5>{{ sec[0] }}</h5><ul>@for (x of sec[1]; track $index) { <li>{{ x }}</li> }</ul> } }
                    <small class="muted">Saved for exports.</small>
                  </div>
                }
                @if (r.questions.length) { <ul class="questions">@for (q of r.questions; track $index) { <li>{{ q }}</li> }</ul><small class="muted">Answer these in the Review tab or edit the document; the assistant never fills them in.</small> }
                @if (r.edits.length) {
                  <div class="edits">
                    @for (e of r.edits; track $index) {
                      <div class="proposal">
                        <header><button class="link" (click)="jump.emit(e.blockId)">{{ e.label }}</button><small>{{ e.reason }}</small></header>
                        <div class="word-diff">@for (seg of diff(e.original, e.proposed); track $index) { @switch (seg.t) { @case ("del") { <del>{{ seg.s }}</del> } @case ("ins") { <ins>{{ seg.s }}</ins> } @default { <span>{{ seg.s }}</span> } } }</div>
                        @if (proposed().has(e.blockId + e.original)) { <span class="state ok"><svg [lucideIcon]="i.Check" [size]="12" /> Sent to Review</span> }
                        @else { <button class="secondary-button small" (click)="propose(e)"><svg [lucideIcon]="i.Plus" [size]="13" /> Create proposal</button> }
                      </div>
                    }
                  </div>
                }
                @if (r.citations.length) {
                  <ul class="cites">@for (c of r.citations; track $index) { <li><svg [lucideIcon]="i.Quote" [size]="12" /><button class="link" (click)="jump.emit(c.blockId)">{{ c.label }}</button> <q>{{ c.quote }}</q></li> }</ul>
                }
                <small class="meta">{{ r.model || r.provider }}{{ r.cached ? " · cached" : "" }} · {{ r.context.blocks }}/{{ r.context.totalBlocks }} passages sent{{ r.dropped ? " · " + r.dropped + " unverifiable reference(s) removed" : "" }}</small>
              } @else {
                <p>{{ t.text }}</p>
              }
            </div>
          } @empty {
            <div class="chat-empty"><svg [lucideIcon]="i.Bot" [size]="26" /><p>Ask about this document, or pick a task. Select a passage in the Extracted view first to target it.</p></div>
          }
          @if (busy()) { <div class="msg"><div class="progress indeterminate"><i></i></div></div> }
        </div>
        <form class="chat-input" (submit)="$event.preventDefault(); send()">
          @if (selectedLabel()) {
            <label class="sel"><input type="checkbox" [ngModel]="useSelection()" (ngModelChange)="useSelection.set($event)" name="sel" /> Target selected passage: {{ selectedLabel() }}</label>
          }
          <textarea rows="2" [(ngModel)]="message" name="message" [placeholder]="placeholder()" aria-label="Message to the assistant" maxlength="1500" (keydown.enter)="onEnter($event)"></textarea>
          <button class="primary-button" type="submit" [disabled]="busy()" aria-label="Send"><svg [lucideIcon]="i.Send" [size]="16" /></button>
        </form>
      </div>
    }
  `,
})
export class AssistantPanelComponent {
  private api = inject(WorkflowService);
  documentId = input.required<string>();
  blocks = input<DocumentBlock[]>([]);
  selectedBlockId = input<string | null>(null);
  jump = output<string>();
  proposalCreated = output<void>();
  i = { Send: LucideSend, Bot: LucideBot, Shield: LucideShieldCheck, Plus: LucidePlus, Check: LucideCheck, Quote: LucideQuote };
  modes = ASSISTANT_MODES;
  mode = signal<AssistantMode>("ask");
  turns = signal<Turn[]>([]);
  busy = signal(false);
  message = "";
  useSelection = signal(true);
  proposed = signal(new Set<string>());
  private consentKey = computed(() => `docpulse.assistant.consent.${this.documentId()}`);
  consented = signal(false);
  diff = wordDiff;
  selectedLabel = computed(() => {
    const b = this.blocks().find((x) => x.id === this.selectedBlockId());
    return b ? `${b.source.label} — “${b.text.slice(0, 50)}${b.text.length > 50 ? "…" : ""}”` : "";
  });
  placeholder = computed(() => (this.mode() === "ask" ? "Ask a question about this document…" : `${this.modes.find((m) => m.id === this.mode())?.hint}… (optional instructions)`));
  modeLabel = (m?: AssistantMode) => this.modes.find((x) => x.id === m)?.label ?? "";

  ngOnInit() {
    this.consented.set(localStorage.getItem(this.consentKey()) === "yes");
  }
  consent() {
    localStorage.setItem(this.consentKey(), "yes");
    this.consented.set(true);
  }
  parts(r: AssistantReply) {
    return r.answer.split(/(\[B\d+\])/).map((text) => {
      const ref = /^\[(B\d+)\]$/.exec(text)?.[1];
      const blockId = ref ? r.refs[ref] : undefined;
      return { text: blockId ? (this.blocks().find((b) => b.id === blockId)?.source.label ?? text) : text, blockId };
    });
  }
  summarySections(s: NonNullable<AssistantReply["summary"]>): [string, string[]][] {
    return [["Key points", s.keyPoints], ["Figures", s.figures], ["Dates", s.dates], ["Open issues", s.openIssues]];
  }
  onEnter(e: Event) {
    if ((e as KeyboardEvent).shiftKey) return;
    e.preventDefault();
    void this.send();
  }
  async send() {
    if (this.busy()) return;
    const mode = this.mode();
    const text = this.message.trim() || this.modes.find((m) => m.id === mode)!.hint;
    if (mode === "ask" && !this.message.trim()) return;
    const history = this.turns()
      .filter((t) => !t.error)
      .slice(-6)
      .map((t) => ({ role: t.role, content: (t.role === "user" ? t.text : (t.reply?.answer ?? t.text)).slice(0, 600) }));
    const blockIds = this.useSelection() && this.selectedBlockId() ? [this.selectedBlockId()!] : undefined;
    this.turns.update((t) => [...t, { role: "user", text, mode }]);
    this.message = "";
    this.busy.set(true);
    try {
      const reply = await this.api.ask(this.documentId(), { message: text, mode, blockIds, history });
      this.turns.update((t) => [...t, { role: "assistant", text: reply.answer, reply }]);
    } catch (e) {
      this.turns.update((t) => [...t, { role: "assistant", text: DocumentsService.message(e, "The assistant is unavailable. The free AI providers may be busy or out of daily quota."), error: true }]);
    } finally {
      this.busy.set(false);
    }
  }
  async propose(e: AssistantReply["edits"][number]) {
    try {
      await this.api.propose(this.documentId(), { blockId: e.blockId, kind: "replace", original: e.original, proposed: e.proposed, source: "assistant", reason: e.reason });
      this.proposed.update((s) => new Set(s).add(e.blockId + e.original));
      this.proposalCreated.emit();
    } catch (err) {
      this.turns.update((t) => [...t, { role: "assistant", text: DocumentsService.message(err, "The proposal could not be created."), error: true }]);
    }
  }
}
