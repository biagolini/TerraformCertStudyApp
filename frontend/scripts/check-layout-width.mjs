// Fails if a workspace screen caps its own width. Everything under
// /exam/:packId/... must be as wide as the workspace header and tabs above it
// (exam-workspace.component.ts caps the workspace; .ws-body .ui-page lifts the
// .ui-page cap). A per-page max-width made bodies narrower than the header on
// most screens, one page at a time. See .kiro/steering/ui-consistency.md.
// Run: node scripts/check-layout-width.mjs
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..', 'src', 'app', 'features');
// Global pages (no workspace header above them) and the workspace itself.
const ALLOWED_FILES = new Set([
  'home-page.component.ts',
  'settings-page.component.ts',
  'settings.component.ts',
  'profile-page.component.ts',
  'costs-page.component.ts',
  'backup-page.component.ts',
  'login.component.ts',
  'exam-workspace.component.ts',
]);
// A cap this wide or wider can only be a page or card width; narrower ones are
// controls (a select, a search box, an upload helper) and stay allowed.
const MIN_PAGE_PX = 600;
const problems = [];

const walk = (dir) => {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full);
    else if (full.endsWith('.ts') && !full.endsWith('.spec.ts') && !ALLOWED_FILES.has(entry)) {
      readFileSync(full, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (line.includes('@media')) return;
          for (const m of line.matchAll(/max-width:\s*(\d+)px/g)) {
            if (Number(m[1]) >= MIN_PAGE_PX) problems.push(`${full.slice(root.length + 1)}:${i + 1}  ${line.trim().slice(0, 110)}`);
          }
        });
    }
  }
};
walk(root);

if (problems.length) {
  console.error('Workspace screens must not cap their width (see ui-consistency.md, "Page width"):');
  for (const p of problems) console.error('  ' + p);
  process.exit(1);
}
console.log('layout: no workspace screen caps its own width');
