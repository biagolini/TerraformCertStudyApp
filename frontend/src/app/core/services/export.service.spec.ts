import { describe, expect, it } from 'vitest';
import { Pack } from '../models/pack.model';
import { ExportService } from './export.service';

const pack: Pack = {
  id: 'pack-1',
  name: 'Sample Certification',
  description: '',
  version: '',
  domains: [],
  color: '',
  createdAt: 0,
  updatedAt: 0,
};

describe('ExportService.buildMarkdownContent', () => {
  it('writes the source mock exams when provided', () => {
    const md = new ExportService().buildMarkdownContent([], 1, 1, pack, undefined, {
      label: 'Mock exams taken',
      lines: ['Instructor A · Set 1 (2026-12-01)'],
    });
    expect(md).toContain('Mock exams taken:\n- Instructor A · Set 1 (2026-12-01)');
  });

  it('omits the source block for a bank export', () => {
    const md = new ExportService().buildMarkdownContent([], 1, 1, pack);
    expect(md).not.toContain('Mock exams taken');
  });
});
