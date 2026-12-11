import { Injectable } from '@angular/core';
import JSZip from 'jszip';
import { Pack, PackDomain } from '../models/pack.model';
import { Question } from '../models/question.model';
import { buildBatches, slugify, todayIsoDate } from '../utils/file-splitter.util';
import { renderQuestionMarkdown } from '../utils/question-markdown.util';

@Injectable({ providedIn: 'root' })
export class ExportService {
  downloadFile(content: string, filename: string): void {
    const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
    this.triggerDownload(blob, filename);
  }

  /** Bundle multiple markdown files into a ZIP and trigger download. */
  async downloadZip(files: { content: string; filename: string }[], zipName: string): Promise<void> {
    const zip = new JSZip();
    for (const file of files) {
      zip.file(file.filename, file.content);
    }
    const blob = await zip.generateAsync({ type: 'blob' });
    this.triggerDownload(blob, zipName);
  }

  /** Saves a ready-made file (zip, docx, …) through the browser's download. */
  downloadBlob(blob: Blob, filename: string): void {
    this.triggerDownload(blob, filename);
  }

  private triggerDownload(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    URL.revokeObjectURL(url);
  }

  buildBatches(questions: Question[], maxPerFile: number): Question[][] {
    return buildBatches(questions, maxPerFile);
  }

  buildMarkdownContent(
    batch: Question[],
    partNum: number,
    totalParts: number,
    pack: Pack,
    /** Extra Markdown appended to a question, keyed by question id (e.g. the user's own answer). */
    appendix?: ReadonlyMap<string, string>,
    /** Practice exams the questions came from (author · version, date). Kept
     * in the file itself so an export of merged attempts stays traceable. */
    sourceInfo?: { label: string; lines: readonly string[] },
  ): string {
    const title = pack.name ? `${pack.name} Study Notes` : 'IT Certification Study Notes';
    const partLine = totalParts > 1 ? ` — Part ${partNum} of ${totalParts}` : '';
    let md = `# ${title}${partLine}`;

    if (pack.exportIntroQuestions?.trim()) {
      md += `\n\n${pack.exportIntroQuestions.trim()}`;
    }

    if (sourceInfo?.lines.length) {
      md += `\n\n${sourceInfo.label}:\n${sourceInfo.lines.map((line) => `- ${line}`).join('\n')}`;
    }

    const domainMap = this.groupByDomain(batch);
    const domainOrder = this.domainOrder(pack.domains, domainMap);

    for (const domainName of domainOrder) {
      const questions = domainMap.get(domainName) ?? [];
      const packDomain = pack.domains.find((d) => d.name === domainName);
      md += `\n\n---\n\n## ${domainName}`;
      if (packDomain?.description) {
        md += `\n\n${packDomain.description}`;
      }
      questions.forEach((q, i) => {
        md += `\n\n---\n\n### Question ${i + 1}: ${q.title}\n\n${renderQuestionMarkdown(q)}`;
        const extra = appendix?.get(q.id);
        if (extra) md += `\n\n${extra}`;
      });
    }

    return `${md}\n`;
  }

  buildFilename(certName: string, suffix: string, packVersion = ''): string {
    const certSlug = certName ? slugify(certName) : '';
    const versionPart = packVersion.trim() ? `-${slugify(packVersion.trim())}` : '';
    const base = certSlug ? `${certSlug}${versionPart}` : 'study';
    return `${base}-${suffix}.md`;
  }

  /** `domain-<order>-<slug>[-<version>].md` — the app's standard per-domain name. */
  buildDomainFilename(domain: PackDomain, packVersion: string, partSuffix = ''): string {
    const prefix = typeof domain.order === 'number' ? `domain-${domain.order}-` : '';
    const slug = slugify(domain.name) || 'domain';
    const versionSuffix = packVersion.trim() ? `-${slugify(packVersion.trim())}` : '';
    return `${prefix}${slug}${versionSuffix}${partSuffix}.md`;
  }

  private groupByDomain(questions: Question[]): Map<string, Question[]> {
    const map = new Map<string, Question[]>();
    for (const q of questions) {
      const key = q.domain || 'General';
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(q);
    }
    return map;
  }

  private domainOrder(packDomains: PackDomain[], present: Map<string, Question[]>): string[] {
    const ordered = packDomains.map((d) => d.name).filter((name) => present.has(name));
    for (const name of present.keys()) {
      if (!ordered.includes(name)) ordered.push(name);
    }
    return ordered;
  }
}
