import { Injectable, inject } from '@angular/core';
import { environment } from '../../../environments/environment';
import { AuthService } from './auth.service';

/**
 * Opens the original PDF (exam paper or answer key) an imported question
 * came from, on its page when the browser supports it. Each file is
 * downloaded once per session through a presigned GET and kept in memory
 * as a Blob URL, shared by every question of that paper, so reopening a
 * question or moving through a mock exam never fetches the same file again.
 * Nothing is fetched at login: a student with many banks would otherwise
 * pull every paper on each visit. See docs/question-import-pipeline.md.
 */
@Injectable({ providedIn: 'root' })
export class SourcePdfService {
  private readonly auth = inject(AuthService);
  private readonly blobs = new Map<string, Promise<string>>();

  /** Opens `fileKey` (`source/{jobId}/{file}.pdf`) at `page` in a new tab.
   * The tab is opened synchronously, inside the click, so pop-up blockers
   * allow it; the PDF is loaded into it once it is in memory. */
  async open(fileKey: string, page?: number | null): Promise<void> {
    const tab = typeof window !== 'undefined' ? window.open('', '_blank') : null;
    try {
      const url = await this.blobUrl(fileKey);
      const target = pdfPageUrl(url, page);
      if (tab) tab.location.href = target;
      else window.open(target, '_blank');
    } catch (err) {
      tab?.close();
      throw err;
    }
  }

  /** Downloads the given files in the background (a mock exam calls this
   * with the PDFs of the questions it drew). Failures are ignored here;
   * open() retries and reports them. */
  prefetch(fileKeys: Iterable<string>): void {
    for (const key of new Set(fileKeys)) {
      if (!key) continue;
      void this.blobUrl(key).catch(() => undefined);
    }
  }

  private blobUrl(fileKey: string): Promise<string> {
    let pending = this.blobs.get(fileKey);
    if (!pending) {
      pending = this.download(fileKey);
      this.blobs.set(fileKey, pending);
      // A failed download is not cached, so the next click tries again.
      pending.catch(() => this.blobs.delete(fileKey));
    }
    return pending;
  }

  private async download(fileKey: string): Promise<string> {
    const token = await this.auth.getValidToken();
    const res = await fetch(`${environment.apiUrl}/data/assets/presign?key=${encodeURIComponent(fileKey)}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error('Could not open the original PDF.');
    const { url } = (await res.json()) as { url: string };
    const pdf = await fetch(url);
    if (!pdf.ok) throw new Error('Could not open the original PDF.');
    const blob = new Blob([await pdf.arrayBuffer()], { type: 'application/pdf' });
    return URL.createObjectURL(blob);
  }
}

/** `#page=N` is the PDF open parameter Chrome, Edge and Firefox honor;
 * Safari (above all on iPhone) may ignore it and open the first page, which
 * is why the links also show the page number. */
export function pdfPageUrl(url: string, page?: number | null): string {
  return page && page > 0 ? `${url}#page=${Math.floor(page)}` : url;
}
