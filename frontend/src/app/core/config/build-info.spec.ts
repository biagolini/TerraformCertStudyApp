import { describe, expect, it } from 'vitest';
import { formatBuildTime } from './build-info';

describe('formatBuildTime', () => {
  it('returns an empty string for a missing or invalid value', () => {
    expect(formatBuildTime('')).toBe('');
    expect(formatBuildTime('not a date')).toBe('');
  });

  it('formats as YYYY-MM-DD HH:mm followed by the zone', () => {
    expect(formatBuildTime('2026-12-08T03:00:30Z')).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2} \S+/);
  });
});
