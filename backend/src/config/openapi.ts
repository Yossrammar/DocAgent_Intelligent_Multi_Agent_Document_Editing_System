const error = {
  description: "Safe error response",
  content: {
    "application/json": {
      schema: {
        type: "object",
        properties: {
          error: {
            type: "object",
            properties: {
              code: { type: "string" },
              message: { type: "string" },
              state: { type: "string" },
            },
          },
        },
      },
    },
  },
};
const get = (summary: string) => ({
  get: {
    summary,
    responses: {
      200: { description: "Current measured service state or local usage" },
      503: error,
    },
  },
});
const post = (
  summary: string,
  properties: object,
  required: string[] = [],
) => ({
  post: {
    summary,
    requestBody: {
      required: true,
      content: {
        "application/json": {
          schema: {
            type: "object",
            additionalProperties: false,
            properties,
            required,
          },
        },
      },
    },
    responses: {
      200: { description: "Verified response (may be cached)" },
      400: error,
      409: error,
      429: error,
      502: error,
      503: error,
      504: error,
    },
  },
});
const idParam = [{ name: "id", in: "path", required: true, schema: { type: "string" } }];
const errors = { 400: error, 404: error, 409: error, 413: error, 415: error, 422: error, 429: error, 503: error };
const json = (schema: object) => ({ required: true, content: { "application/json": { schema } } });
const SourceRef = {
  type: "object",
  description: "Only fields the format can provide are present; positions are never fabricated.",
  properties: {
    origin: { type: "string", enum: ["pdf_text", "pdf_ocr", "docx", "txt", "markdown", "image_ocr", "text_input", "user_edit"] },
    page: { type: "integer" }, paragraph: { type: "integer" }, section: { type: "integer" },
    blockIndex: { type: "integer" }, line: { type: "integer" },
    region: { type: "object", properties: { x0: { type: "number" }, y0: { type: "number" }, x1: { type: "number" }, y1: { type: "number" } } },
    label: { type: "string", example: "Page 2, paragraph 4" },
  },
};
const DocumentBlock = {
  type: "object",
  properties: {
    id: { type: "string", description: "Stable id (b_… extracted, n_… user-created)" },
    type: { type: "string", enum: ["heading", "paragraph", "list_item", "table", "caption", "unknown"] },
    text: { type: "string" }, order: { type: "integer" }, level: { type: "integer" }, page: { type: "integer" },
    parentId: { type: "string" }, source: SourceRef, ocrConfidence: { type: "number", description: "Only when supplied by Tesseract" },
    table: { type: "object", properties: { rows: { type: "array", items: { type: "array", items: { type: "string" } } } } },
    status: { type: "string", enum: ["extracted", "edited", "new"] }, originId: { type: "string" },
  },
};
const runParam = [{ name: "runId", in: "path", required: true, schema: { type: "string" } }];
const twinParam = [{ name: "id", in: "path", required: true, schema: { type: "string" }, description: "Digital Twin id" }];
const pageParams = ["page", "limit"].map((name) => ({ name, in: "query", schema: { type: "integer" } }));
const twinPaths = {
  "/documents/{id}/twin": {
    post: {
      summary: "Generate a Digital Twin from the latest validated analysis of the current version (deterministic; 200 when an identical twin exists)",
      parameters: idParam,
      requestBody: json({
        type: "object",
        properties: {
          analysisId: { type: "string" },
          enrich: { type: "boolean", description: "Optional single batched AI request (entity kinds, relationships); requires consent" },
          consent: { type: "boolean" },
        },
      }),
      responses: { 200: { description: "Reused" }, 201: { description: "Generated; twin:progress Socket.IO events" }, ...errors },
    },
    get: { summary: "Current twin with freshness (stale reasons, newer analysis); { twin: null } when none has been generated", parameters: idParam, responses: { 200: { description: "Twin" }, ...errors } },
  },
  "/documents/{id}/twins": { get: { summary: "Twin version history (immutable snapshots)", parameters: idParam, responses: { 200: { description: "Versions" }, ...errors } } },
  "/twins": { get: { summary: "Latest twin of each document", responses: { 200: { description: "Twins" }, ...errors } } },
  "/twins/{id}": { get: { summary: "Twin with statistics, integrity, coverage and freshness", parameters: twinParam, responses: { 200: { description: "Twin" }, ...errors } } },
  "/twins/{id}/nodes": {
    get: {
      summary: "Nodes (paginated)",
      parameters: [...twinParam, ...pageParams, ...["type", "verification", "origin", "q"].map((name) => ({ name, in: "query", schema: { type: "string" } }))],
      responses: { 200: { description: "Nodes" }, ...errors },
    },
  },
  "/twins/{id}/nodes/{nodeId}": {
    get: {
      summary: "Node with sources (and their state in the current document), relationships, related findings and upstream/downstream calculation dependencies",
      parameters: [...twinParam, { name: "nodeId", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: { description: "Node detail" }, ...errors },
    },
  },
  "/twins/{id}/edges": {
    get: {
      summary: "Relationships (paginated) with endpoint labels",
      parameters: [...twinParam, ...pageParams, ...["type", "origin", "derivation", "node"].map((name) => ({ name, in: "query", schema: { type: "string" } }))],
      responses: { 200: { description: "Edges" }, ...errors },
    },
  },
  "/twins/{id}/statistics": { get: { summary: "Graph statistics", parameters: twinParam, responses: { 200: { description: "Statistics" }, ...errors } } },
  "/twins/{id}/validate": { get: { summary: "Re-validate graph integrity against the current document", parameters: twinParam, responses: { 200: { description: "Integrity report" }, ...errors } } },
  "/twins/{id}/compare/{versionId}": {
    get: {
      summary: "Added, removed and modified facts between two versions (twin id or version number)",
      parameters: [...twinParam, { name: "versionId", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: { description: "Comparison" }, ...errors },
    },
  },
};
const analysisPaths = {
  "/analyses": {
    post: {
      summary: "Start a multi-agent analysis of the current document version (requires consent: true; reuses an identical completed analysis)",
      requestBody: json({
        type: "object",
        required: ["documentId", "mode", "consent"],
        properties: {
          documentId: { type: "string" },
          mode: { type: "string", enum: ["quick", "deep", "targeted"] },
          tasks: { type: "array", items: { type: "string", enum: ["facts", "writing", "contradictions", "missing", "research", "verification", "summary"] } },
          research: { type: "boolean", description: "Opt-in Tavily fact-checking of public claims (deep/targeted)" },
          consent: { type: "boolean", enum: [true], description: "Explicit confirmation that document text may be sent to free external AI providers" },
          force: { type: "boolean" },
        },
      }),
      responses: { 200: { description: "Identical analysis reused" }, 202: { description: "Queued; follow analysis:progress Socket.IO events" }, ...errors },
    },
    get: {
      summary: "List analyses (newest first)",
      parameters: [{ name: "documentId", in: "query", schema: { type: "string" } }, { name: "limit", in: "query", schema: { type: "integer", maximum: 50 } }],
      responses: { 200: { description: "Runs with status, document version, outdated flag, coverage, budget and quality indicators" }, ...errors },
    },
  },
  "/analyses/agents": { get: { summary: "The eight agents with their real execution statistics", responses: { 200: { description: "Agents" }, ...errors } } },
  "/analyses/{runId}": { get: { summary: "Run, per-agent executions (provider, model, duration, tokens, shared requests) and summary", parameters: runParam, responses: { 200: { description: "Run detail" }, ...errors } } },
  "/analyses/{runId}/findings": {
    get: {
      summary: "Source-linked findings (evidence, severity, proposed text, calculations, verification, citations, disagreements)",
      parameters: [...runParam, ...["category", "severity", "status"].map((name) => ({ name, in: "query", schema: { type: "string" }, description: "Comma-separated" }))],
      responses: { 200: { description: "Findings" }, ...errors },
    },
  },
  "/analyses/{runId}/facts": { get: { summary: "Extracted facts with verified source references", parameters: runParam, responses: { 200: { description: "Facts" }, ...errors } } },
  "/analyses/{runId}/cancel": { post: { summary: "Cancel a queued or running analysis (partial results kept)", parameters: runParam, responses: { 200: { description: "Cancelled" }, ...errors } } },
  "/analyses/{runId}/retry": { post: { summary: "Retry a failed, partial or cancelled analysis of the same version", parameters: runParam, responses: { 202: { description: "Queued" }, ...errors } } },
};
const documentPaths = {
  "/documents/upload": {
    post: {
      summary: "Upload a document (PDF, DOCX, TXT, MD, PNG, JPG, WebP); processed asynchronously",
      requestBody: { required: true, content: { "multipart/form-data": { schema: { type: "object", required: ["file"], properties: { file: { type: "string", format: "binary" }, title: { type: "string" }, allowDuplicate: { type: "boolean" } } } } } },
      responses: { 202: { description: "Accepted; follow document:status Socket.IO events or GET /documents/{id}/status" }, ...errors },
    },
  },
  "/documents/text": {
    post: {
      summary: "Create a document from direct text (Markdown headings supported)",
      requestBody: json({ type: "object", required: ["title", "content"], properties: { title: { type: "string" }, content: { type: "string" }, allowDuplicate: { type: "boolean" } } }),
      responses: { 202: { description: "Accepted" }, ...errors },
    },
  },
  "/documents": {
    get: {
      summary: "List documents with search, filters, sort and pagination",
      parameters: [
        { name: "q", in: "query", schema: { type: "string" } },
        { name: "kind", in: "query", schema: { type: "string", enum: ["pdf", "docx", "txt", "markdown", "image", "text_input"] } },
        { name: "status", in: "query", schema: { type: "string", enum: ["processing", "completed", "failed", "cancelled"] } },
        { name: "sort", in: "query", schema: { type: "string", enum: ["createdAt", "updatedAt", "title", "size"] } },
        { name: "order", in: "query", schema: { type: "string", enum: ["asc", "desc"] } },
        { name: "page", in: "query", schema: { type: "integer" } },
        { name: "limit", in: "query", schema: { type: "integer", maximum: 50 } },
      ],
      responses: { 200: { description: "Paginated documents: items, total, page, limit, pages and library-wide counts by status" }, ...errors },
    },
  },
  "/documents/{id}": {
    get: { summary: "Document metadata, statistics, quality report and text", parameters: idParam, responses: { 200: { description: "Document" }, ...errors } },
    patch: { summary: "Rename a document", parameters: idParam, requestBody: json({ type: "object", required: ["title"], properties: { title: { type: "string" } } }), responses: { 200: { description: "Updated" }, ...errors } },
    delete: { summary: "Delete a document, its content and its stored original file", parameters: idParam, responses: { 204: { description: "Deleted" }, ...errors } },
  },
  "/documents/{id}/status": { get: { summary: "Processing stage and real progress when known", parameters: idParam, responses: { 200: { description: "Status" }, ...errors } } },
  "/documents/{id}/blocks": {
    get: {
      summary: "Structured blocks with stable ids and source references",
      parameters: [...idParam, { name: "version", in: "query", schema: { type: "string", enum: ["current", "original"] } }],
      responses: { 200: { description: "Blocks", content: { "application/json": { schema: { type: "object", properties: { blocks: { type: "array", items: DocumentBlock } } } } } }, ...errors },
    },
  },
  "/documents/{id}/original": {
    get: {
      summary: "Original file (sandboxed, no-store). Text formats are always served as text/plain",
      parameters: [...idParam, { name: "download", in: "query", schema: { type: "string", enum: ["1", "true", "0", "false"] } }],
      responses: { 200: { description: "File bytes" }, ...errors },
    },
  },
  "/documents/{id}/pages/{page}/image": {
    get: {
      summary: "PDF page rendered to PNG on the server (preview; the browser never parses the PDF)",
      parameters: [...idParam, { name: "page", in: "path", required: true, schema: { type: "integer", minimum: 1 } }],
      responses: { 200: { description: "PNG image", content: { "image/png": {} } }, ...errors },
    },
  },
  "/documents/{id}/content": {
    put: {
      summary: "Save edited content (original extraction is never modified) or restore the original",
      parameters: idParam,
      requestBody: json({ oneOf: [
        { type: "object", required: ["baseVersion", "content"], properties: { baseVersion: { type: "integer" }, content: { type: "string" } } },
        { type: "object", required: ["baseVersion", "restoreOriginal"], properties: { baseVersion: { type: "integer" }, restoreOriginal: { type: "boolean", enum: [true] } } },
      ] }),
      responses: { 200: { description: "Saved; includes a block traceability summary" }, ...errors },
    },
  },
  "/documents/{id}/retry": { post: { summary: "Retry a failed or cancelled extraction", parameters: idParam, responses: { 202: { description: "Re-queued" }, ...errors } } },
  "/documents/{id}/cancel": { post: { summary: "Cancel queued or running processing", parameters: idParam, responses: { 200: { description: "Cancellation requested" }, ...errors } } },
};
export const openapi = {
  openapi: "3.0.3",
  info: {
    title: "DocPulse AI — Phase 4",
    version: "0.4.0",
    description:
      "Local single-workspace development API (no authentication yet). Explicit AI tests do not fall back to another provider. Documents are extracted locally and never sent to AI providers. No secrets or filesystem paths are returned.",
  },
  servers: [{ url: "/api" }],
  paths: {
    "/health": get("Backend liveness"),
    "/health/database": get("Live MongoDB ping"),
    "/ai/providers": get(
      "Provider capabilities, configuration and verified health",
    ),
    "/ai/usage": get("Durable UTC request counters and token totals"),
    "/research/status": get("Tavily health and conservative monthly credits"),
    "/ai/test": post(
      "Minimal LLM connection test",
      {
        provider: { type: "string", enum: ["gemini", "groq", "openrouter"] },
        model: { type: "string" },
        prompt: { type: "string", maxLength: 500 },
        json: { type: "boolean" },
      },
      ["provider"],
    ),
    "/research/test": post("Basic search only", {
      query: { type: "string", maxLength: 200 },
    }),
    ...documentPaths,
    ...analysisPaths,
    ...twinPaths,
  },
  components: { schemas: { DocumentBlock, SourceRef } },
};
