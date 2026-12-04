// Writes the synthetic demo documents to ./samples (npm run samples).
// They contain no personal or confidential information.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as F from "./generate.js";

const out = fileURLToPath(new URL("../../../samples/", import.meta.url));
mkdirSync(out, { recursive: true });
const scan = F.makeTextImage(["Rapport d'inspection numérisé", "Les travaux de rénovation sont terminés.", "The inspection report was scanned on site."], "jpeg");
const files: Record<string, Buffer> = {
  "rapport-annuel-2026.pdf": F.makeTextPdf(F.PDF_PAGES, "Rapport annuel 2026"),
  "rapport-inspection-scanne.pdf": F.makeImagePdf([scan]),
  "plan-mobilite-durable.docx": await F.makeDocx(),
  "notes-de-reunion.txt": Buffer.from(F.SAMPLE_TEXT),
  "guide-demarrage.md": Buffer.from(F.SAMPLE_MARKDOWN),
  "affiche-ocr.png": F.makeTextImage(F.OCR_LINES, "png").data,
};
for (const [name, data] of Object.entries(files)) writeFileSync(join(out, name), data);
console.log(`Wrote ${Object.keys(files).length} sample documents to ${out}`);
