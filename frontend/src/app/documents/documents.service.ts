import { inject, Injectable, signal } from "@angular/core";
import { HttpClient, HttpErrorResponse, HttpParams } from "@angular/common/http";
import { apiUrl } from "../api-origin";
import { firstValueFrom } from "rxjs";
import { ApiService } from "../api.service";
import type {
  DocRecord,
  DocumentBlock,
  DocumentDetail,
  DocumentPage,
  DuplicateInfo,
  StatusEvent,
} from "./documents.models";

export interface ListParams {
  q?: string;
  kind?: string;
  status?: string;
  sort?: string;
  order?: string;
  page?: number;
  limit?: number;
}

/** Thin client for /api/documents plus live Socket.IO processing events. */
@Injectable({ providedIn: "root" })
export class DocumentsService {
  private http = inject(HttpClient);
  private api = inject(ApiService);
  /** Latest real status event per document id (from the backend pipeline). */
  readonly live = signal<Record<string, StatusEvent>>({});
  /** Bumped whenever a document is created, finished, edited or deleted. */
  readonly changes = signal(0);

  constructor() {
    this.api.socket.on("document:status", (event: StatusEvent) => {
      this.live.update((all) => ({ ...all, [event.id]: event }));
      if (["completed", "failed", "cancelled", "queued"].includes(event.status)) this.changes.update((n) => n + 1);
    });
    for (const name of ["document:updated", "document:deleted"])
      this.api.socket.on(name, () => this.changes.update((n) => n + 1));
  }

  list(params: ListParams) {
    let p = new HttpParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") p = p.set(k, String(v));
    return firstValueFrom(this.http.get<DocumentPage>("/api/documents", { params: p }));
  }
  get(id: string) {
    return firstValueFrom(this.http.get<DocumentDetail>(`/api/documents/${encodeURIComponent(id)}`));
  }
  blocks(id: string, version: "current" | "original" = "current") {
    return firstValueFrom(
      this.http.get<{ blocks: DocumentBlock[] }>(`/api/documents/${encodeURIComponent(id)}/blocks`, { params: { version } }),
    ).then((r) => r.blocks);
  }
  async originalBlob(id: string) {
    return firstValueFrom(this.http.get(`/api/documents/${encodeURIComponent(id)}/original`, { responseType: "blob" }));
  }
  downloadUrl(id: string) {
    return apiUrl(`/api/documents/${encodeURIComponent(id)}/original?download=1`);
  }
  /** Multipart upload with real byte progress events. */
  upload(file: File, options: { title?: string; allowDuplicate?: boolean } = {}) {
    const form = new FormData();
    form.append("file", file, file.name);
    if (options.title) form.append("title", options.title);
    if (options.allowDuplicate) form.append("allowDuplicate", "true");
    return this.http.post<{ document: DocRecord }>("/api/documents/upload", form, { reportProgress: true, observe: "events" });
  }
  createText(title: string, content: string, allowDuplicate = false) {
    return firstValueFrom(this.http.post<{ document: DocRecord }>("/api/documents/text", { title, content, allowDuplicate }));
  }
  rename(id: string, title: string) {
    return firstValueFrom(this.http.patch<{ document: DocRecord }>(`/api/documents/${encodeURIComponent(id)}`, { title }));
  }
  saveContent(id: string, baseVersion: number, content: string) {
    return firstValueFrom(
      this.http.put<{ document: DocRecord; content: { currentText: string }; summary: Record<string, number> }>(
        `/api/documents/${encodeURIComponent(id)}/content`,
        { baseVersion, content },
      ),
    );
  }
  restoreOriginal(id: string, baseVersion: number) {
    return firstValueFrom(
      this.http.put<{ document: DocRecord; content: { currentText: string } }>(`/api/documents/${encodeURIComponent(id)}/content`, {
        baseVersion,
        restoreOriginal: true,
      }),
    );
  }
  retry(id: string) {
    return firstValueFrom(this.http.post(`/api/documents/${encodeURIComponent(id)}/retry`, {}));
  }
  cancel(id: string) {
    return firstValueFrom(this.http.post(`/api/documents/${encodeURIComponent(id)}/cancel`, {}));
  }
  remove(id: string) {
    return firstValueFrom(this.http.delete(`/api/documents/${encodeURIComponent(id)}`));
  }

  static message(error: unknown, fallback = "The request failed. Check that the backend is running.") {
    const e = error as HttpErrorResponse;
    if (e?.status === 0) return "The backend is unreachable. Start it with npm start.";
    return e?.error?.error?.message ?? fallback;
  }
  static duplicate(error: unknown): DuplicateInfo | undefined {
    const e = error as HttpErrorResponse;
    return e?.status === 409 && e.error?.error?.code === "DUPLICATE_DOCUMENT" ? e.error.error.details?.duplicate : undefined;
  }
}
