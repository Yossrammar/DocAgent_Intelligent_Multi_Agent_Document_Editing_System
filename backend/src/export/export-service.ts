// Final document, Document Health Passport and local exports (JSON, PDF with pdfkit). No AI.
import PDFDocument from "pdfkit";
import { mongoose } from "../config/database.js";
import { AnalysisRunModel, AnalysisSummaryModel, DocumentFindingModel, ExtractedFactModel } from "../models/analysis/analysis.js";
import { DocumentContentModel, DocumentModel } from "../models/documents/document.js";
import { SummaryNoteModel } from "../models/review/review.js";
import { DigitalTwinModel } from "../models/twin/twin.js";
import { review } from "../review/review-service.js";
import type { DocumentBlock } from "../types/documents.js";
import { AppError } from "../utils/errors.js";
import { workspaceId } from "../middleware/anonymous-session.js";

type Lean = Record<string, any>;
const isId = (id: string) => mongoose.isValidObjectId(id) && /^[a-f\d]{24}$/i.test(id);
const CONFLICTS = ["contradiction", "date", "numerical", "unit", "logic"];
export const PASSPORT_DISCLAIMER =
  "This passport records what DocPulse AI checked automatically and what reviewers decided. It does not certify or guarantee that the document is factually correct or complete.";

export class ExportService {
  private async load(documentId: string) {
    if (!isId(documentId)) throw new AppError("NOT_FOUND", "Document not found.", 404);
    const [doc, content] = await Promise.all([DocumentModel.findOne({ _id: documentId, workspaceId: workspaceId() }).lean() as Promise<Lean | null>, DocumentContentModel.findOne({ documentId }).select("currentText currentBlocks").lean() as Promise<Lean | null>]);
    if (!doc) throw new AppError("NOT_FOUND", "Document not found.", 404);
    if (!content || doc.status !== "completed") throw new AppError("NOT_READY", "The document has not been extracted yet.", 409);
    return { doc, blocks: content.currentBlocks as DocumentBlock[], text: content.currentText as string };
  }

  /** Simplified Document Health Passport: what was checked, decided and what remains open. */
  async passport(documentId: string) {
    const { doc } = await this.load(documentId);
    const run = (await AnalysisRunModel.findOne({ documentId, status: { $in: ["completed", "partial"] } }).sort({ createdAt: -1 }).lean()) as Lean | null;
    const findings = run ? ((await DocumentFindingModel.find({ runId: run._id }).lean()) as Lean[]) : [];
    const [twin, decisions, revisions] = await Promise.all([
      DigitalTwinModel.findOne({ documentId, status: "completed" }).sort({ version: -1 }).lean() as Promise<Lean | null>,
      review.decisions(documentId),
      review.revisions(documentId),
    ]);
    const decided = (f: Lean) => ["accepted", "answered", "resolved"].includes(f.review?.decision);
    const open = findings.filter((f) => !f.review?.decision && f.status !== "dismissed");
    const outdated = !!run && (run.outdated || run.documentVersion !== doc.version);
    const status = !run
      ? "not_analyzed"
      : outdated
        ? "analysis_outdated"
        : open.some((f) => ["high", "critical"].includes(f.severity))
          ? "open_critical_issues"
          : open.length
            ? "open_issues"
            : findings.length
              ? "all_findings_reviewed"
              : "no_findings";
    const verification = { confirmed: 0, rejected: 0, uncertain: 0, unverified: 0 };
    for (const f of findings) verification[(f.verification?.status as keyof typeof verification) ?? "unverified"] = (verification[(f.verification?.status as keyof typeof verification) ?? "unverified"] ?? 0) + 1;
    const limitations = [
      ...(run?.coverage?.note ? [run.coverage.note] : []),
      ...(run && run.mode !== "deep" ? [`Analysis mode: ${run.mode}${run.mode === "targeted" ? ` (${(run.tasks ?? []).join(", ")})` : ""}; not every agent ran.`] : []),
      ...(run && !run.research ? ["No external research was performed; claims were checked against the document only."] : []),
      ...(outdated ? [`The latest analysis covers version ${run!.documentVersion}; the document is now version ${doc.version}. Re-analyze to refresh these results.`] : []),
      ...(twin && twin.documentVersion !== doc.version ? ["The Digital Twin was built from an older version."] : []),
      "AI agents can miss issues or raise false positives; model agreement is not proof.",
    ];
    return {
      generatedAt: new Date().toISOString(),
      disclaimer: PASSPORT_DISCLAIMER,
      document: { id: documentId, title: doc.title, version: doc.version, kind: doc.kind, language: doc.language?.code ?? null, checksum: doc.checksum, importedAt: doc.createdAt, editedAt: doc.editedAt ?? null },
      status,
      analysis: run
        ? { id: String(run._id), date: run.completedAt ?? run.updatedAt, mode: run.mode, status: run.status, documentVersion: run.documentVersion, outdated, coverage: run.coverage ?? null }
        : null,
      issues: {
        detected: findings.length,
        byCategory: findings.reduce<Record<string, number>>((m, f) => ((m[f.category] = (m[f.category] ?? 0) + 1), m), {}),
        resolved: findings.filter(decided).length,
        rejected: findings.filter((f) => f.review?.decision === "rejected").length,
        open: open.length,
      },
      remaining: {
        contradictions: open.filter((f) => CONFLICTS.includes(f.category)).map((f) => ({ title: f.title, severity: f.severity })),
        missingInformation: open.filter((f) => f.category === "missing_information" || f.question).map((f) => ({ title: f.title, question: f.question ?? null })),
      },
      verification: {
        findings: verification,
        twin: twin ? { version: twin.version, documentVersion: twin.documentVersion, integrityValid: twin.integrity?.valid ?? null, contradictions: twin.statistics?.contradictions ?? null } : null,
      },
      modifications: { ...decisions, history: revisions.items.slice(0, 20) },
      limitations,
    };
  }

  async summaries(documentId: string) {
    const run = (await AnalysisRunModel.findOne({ documentId, status: { $in: ["completed", "partial"] } }).sort({ createdAt: -1 }).lean()) as Lean | null;
    const analysis = run ? ((await AnalysisSummaryModel.findOne({ runId: run._id }).lean()) as Lean | null) : null;
    const notes = (await SummaryNoteModel.find({ documentId }).sort({ createdAt: -1 }).limit(1).lean()) as Lean[];
    return {
      analysis: analysis ? { summary: analysis.summary, keyPoints: analysis.keyPoints ?? [], actions: (analysis.actions ?? []).map((a: Lean) => ({ text: a.text, priority: a.priority })) } : null,
      structured: notes[0] ? { ...notes[0].data, version: notes[0].version, createdAt: notes[0].createdAt } : null,
    };
  }

  async json(documentId: string, opts: { summary: boolean }) {
    const { doc, blocks, text } = await this.load(documentId);
    const run = (await AnalysisRunModel.findOne({ documentId, status: { $in: ["completed", "partial"] } }).sort({ createdAt: -1 }).lean()) as Lean | null;
    const [facts, findings, passport] = await Promise.all([
      run ? (ExtractedFactModel.find({ runId: run._id }).lean() as Promise<Lean[]>) : Promise.resolve([] as Lean[]),
      run ? (DocumentFindingModel.find({ runId: run._id }).lean() as Promise<Lean[]>) : Promise.resolve([] as Lean[]),
      this.passport(documentId),
    ]);
    return {
      format: "docpulse.document/1",
      exportedAt: new Date().toISOString(),
      document: { id: documentId, title: doc.title, version: doc.version, language: doc.language?.code ?? null, kind: doc.kind },
      content: {
        text,
        blocks: blocks.map((b) => ({ id: b.id, type: b.type, text: b.text, ...(b.level ? { level: b.level } : {}), ...(b.page ? { page: b.page } : {}), ...(b.table ? { table: b.table.rows } : {}), status: b.status })),
      },
      facts: facts.map((f) => ({ id: f.fid, type: f.type, text: f.text, value: f.value ?? null, unit: f.unit ?? null, date: f.date ?? null, evidence: f.evidence })),
      findings: findings.map((f) => ({ id: f.fid, category: f.category, severity: f.severity, title: f.title, explanation: f.explanation, evidence: f.evidence, original: f.original ?? null, proposed: f.proposed ?? null, question: f.question ?? null, review: f.review?.decision ? f.review : null })),
      ...(opts.summary ? { summaries: await this.summaries(documentId) } : {}),
      passport,
    };
  }

  async pdf(documentId: string, opts: { summary: boolean; passport: boolean }): Promise<{ buffer: Buffer; filename: string }> {
    const { doc, blocks } = await this.load(documentId);
    const passport = opts.passport ? await this.passport(documentId) : null;
    const summaries = opts.summary ? await this.summaries(documentId) : null;
    const pdf = new PDFDocument({ size: "A4", margins: { top: 56, bottom: 56, left: 60, right: 60 }, info: { Title: pdfSafe(doc.title), Creator: "DocPulse AI" }, bufferPages: true });
    const chunks: Buffer[] = [];
    pdf.on("data", (c: Buffer) => chunks.push(c));
    const done = new Promise<void>((resolve, reject) => (pdf.on("end", () => resolve()), pdf.on("error", reject)));
    const t = (s: string) => pdfSafe(s);
    const ink = "#1c1b2e";
    const muted = "#6b6886";

    pdf.font("Helvetica-Bold").fontSize(20).fillColor(ink).text(t(doc.title));
    pdf.moveDown(0.2).font("Helvetica").fontSize(9).fillColor(muted).text(t(`Version ${doc.version} · exported ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC · DocPulse AI`));
    pdf.moveDown(1);
    for (const b of blocks) {
      if (!b.text.trim() && !b.table?.rows.length) continue;
      if (b.type === "heading") pdf.moveDown(0.4).font("Helvetica-Bold").fontSize(Math.max(11, 16 - (b.level ?? 1) * 1.5)).fillColor(ink).text(t(b.text)).moveDown(0.3);
      else if (b.type === "list_item") pdf.font("Helvetica").fontSize(10.5).fillColor(ink).text(t(`${b.ordered ? (b.marker ?? "-") : "•"}  ${b.text}`), { indent: 12 }).moveDown(0.15);
      else if (b.type === "table" && b.table) {
        for (const [i, row] of b.table.rows.entries()) pdf.font(i === 0 ? "Helvetica-Bold" : "Helvetica").fontSize(9.5).fillColor(ink).text(t(row.join("  |  ")));
        pdf.moveDown(0.5);
      } else pdf.font("Helvetica").fontSize(10.5).fillColor(ink).text(t(b.text), { align: "left", lineGap: 2 }).moveDown(0.5);
    }

    if (summaries && (summaries.structured || summaries.analysis)) {
      pdf.addPage().font("Helvetica-Bold").fontSize(15).fillColor(ink).text("Structured summary").moveDown(0.5);
      const s = summaries.structured;
      if (s) {
        if (s.purpose) pdf.font("Helvetica").fontSize(10.5).text(t(s.purpose)).moveDown(0.4);
        for (const [title, items] of [["Key points", s.keyPoints], ["Figures", s.figures], ["Dates", s.dates], ["Open issues", s.openIssues]] as [string, string[]][])
          if (items?.length) {
            pdf.font("Helvetica-Bold").fontSize(11).text(title).font("Helvetica").fontSize(10);
            for (const i of items) pdf.text(t(`•  ${i}`), { indent: 10 });
            pdf.moveDown(0.4);
          }
      } else if (summaries.analysis) {
        pdf.font("Helvetica").fontSize(10.5).text(t(summaries.analysis.summary ?? "")).moveDown(0.4);
        for (const k of summaries.analysis.keyPoints) pdf.text(t(`•  ${k}`), { indent: 10 });
      }
    }

    if (passport) {
      pdf.addPage().font("Helvetica-Bold").fontSize(15).fillColor(ink).text("Document Health Passport").moveDown(0.3);
      pdf.font("Helvetica-Oblique").fontSize(9).fillColor(muted).text(t(passport.disclaimer)).moveDown(0.6).fillColor(ink);
      const row = (k: string, v: string) => pdf.font("Helvetica-Bold").fontSize(10).text(t(`${k}: `), { continued: true }).font("Helvetica").text(t(v));
      row("Document", `${passport.document.title} (version ${passport.document.version})`);
      row("Status", STATUS_TEXT[passport.status] ?? passport.status);
      row("Analysis", passport.analysis ? `${passport.analysis.date ? new Date(passport.analysis.date).toISOString().slice(0, 16).replace("T", " ") + " UTC" : "—"} · ${passport.analysis.mode} · document version ${passport.analysis.documentVersion}${passport.analysis.outdated ? " (outdated)" : ""}` : "not analyzed");
      row("Issues", `${passport.issues.detected} detected · ${passport.issues.resolved} resolved · ${passport.issues.rejected} rejected · ${passport.issues.open} open`);
      row("Modifications", `${passport.modifications.applied} applied · ${passport.modifications.rejected} rejected · ${passport.modifications.pending} pending`);
      const v = passport.verification.findings;
      row("Verification", `${v.confirmed} confirmed · ${v.rejected} rejected · ${v.uncertain} uncertain · ${v.unverified} not cross-checked`);
      if (passport.verification.twin) row("Digital Twin", `v${passport.verification.twin.version} · integrity ${passport.verification.twin.integrityValid ? "valid" : "not valid"}`);
      for (const [title, items] of [
        ["Remaining contradictions", passport.remaining.contradictions.map((c) => `${c.title} (${c.severity})`)],
        ["Missing information", passport.remaining.missingInformation.map((m) => m.question || m.title)],
        ["Modification history", passport.modifications.history.map((h: Lean) => `v${h.version} · ${h.source}${h.note ? ` · ${h.note}` : ""}`)],
        ["Coverage and limitations", passport.limitations],
      ] as [string, string[]][]) {
        pdf.moveDown(0.5).font("Helvetica-Bold").fontSize(11).text(title).font("Helvetica").fontSize(9.5);
        if (!items.length) pdf.fillColor(muted).text("None").fillColor(ink);
        for (const i of items.slice(0, 25)) pdf.text(t(`•  ${i}`), { indent: 10 });
      }
    }
    const range = pdf.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      pdf.switchToPage(i);
      pdf.page.margins.bottom = 0; // the footer sits below the text area; without this pdfkit adds a page
      pdf.font("Helvetica").fontSize(8).fillColor(muted).text(`${i + 1} / ${range.count}`, 60, pdf.page.height - 40, { width: pdf.page.width - 120, align: "right", lineBreak: false });
    }
    pdf.end();
    await done;
    const filename = `${doc.title.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^\w-]+/g, "_").slice(0, 60) || "document"}_v${doc.version}.pdf`;
    return { buffer: Buffer.concat(chunks), filename };
  }
}

export const STATUS_TEXT: Record<string, string> = {
  not_analyzed: "Not analyzed",
  analysis_outdated: "Analysis outdated",
  open_critical_issues: "High-severity issues remain open",
  open_issues: "Open issues remain",
  all_findings_reviewed: "All detected findings reviewed",
  no_findings: "No issues detected by the checks that ran (see limitations)",
};

// Standard PDF fonts use WinAnsi: keep French/English letters, map common symbols, drop the rest.
const WINANSI_EXTRA = "€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ";
const MAP: Record<string, string> = { "→": "->", "←": "<-", "−": "-", "≥": ">=", "≤": "<=", "≠": "!=", "≈": "~", "✓": "v", " ": " ", " ": " ", " ": " " };
export function pdfSafe(s: string) {
  return [...String(s ?? "").normalize("NFC")]
    .map((c) => MAP[c] ?? ((c >= " " && c <= "ÿ") || c === "\n" || WINANSI_EXTRA.includes(c) ? c : "?"))
    .join("");
}

export const exportsService = new ExportService();
