---
inclusion: always
---

# UI Consistency: Reuse Before Creating

A new control must look and behave like the same kind of control elsewhere in the app. Inconsistent pieces in this codebase came from building a control from scratch without looking at how the app already does it.

## Before writing any UI

1. Search the code for an existing control of the same kind (`grep` the feature folders and `shared/components/`) and copy its structure, classes and behavior. Only build something new when nothing similar exists.
2. Read `design-system/components/ui-primitives.html` and use its `ui-*` classes (`src/styles/_ui.scss`) before adding component-local CSS.
3. Match the surrounding area: the same button size and variant as its neighbors (a header action row uses plain `ui-btn`, not `ui-btn-sm`), the same icon via `<app-icon>`, the same i18n pattern (reuse existing keys, such as `notes.sortBy`, instead of duplicating them).

## Page width

Every screen under `/exam/:packId/...` is as wide as the workspace header and tabs above it. The workspace (`exam-workspace.component.ts`) is the only thing that caps the width; a page or card inside it never sets its own `max-width`. Build the page on `.ui-page` (`.ws-body .ui-page` lifts its cap) or on a card with no width limit. Only global pages (Home, Settings, Profile, Costs, Backup), modals and individual controls (a select, a search box) have a fixed width. Inconsistent widths crept in exactly this way: each screen got its own 640/960/1180px cap when it was written. `node scripts/check-layout-width.mjs` fails on a new one.

## Fixing a pattern means fixing every copy

When a bug or inconsistency is reported on one screen, assume it repeats. Before fixing, search the whole app for the same pattern (`grep` the property, class or call), fix every occurrence in the same change, and say how many were found. Fixing only the screen in the report leaves the user to find the rest one by one.

## Patterns already in the app

| Need | Use | Where it lives |
|---|---|---|
| Sort a list | Trigger button ("Sort by: <field>") opening a menu of fields with a check mark, plus an A to Z / Z to A segmented control; the choice is stored in `AppSettings` | `features/notes/note-sort-menu.component.ts`, `features/banks/bank-sort-menu.component.ts` |
| Page container in a workspace (full workspace width) | `.ui-page` | `_ui.scss` |
| Choose one of a few options inline | `ui-segmented` | `_ui.scss` |
| Search box | `ui-search` with `ui-input` | `_ui.scss` |
| Icon-only action | `ui-btn ui-btn-icon` with `aria-label` and `title` | see `ui-icons.md` |
| Link to an imported question's original PDF and answer key | `<app-source-links>` | `shared/components/source-links.component.ts` |
| Mark a question as not counting (with a reason, and undo) | `<app-disregard-control>` | `shared/components/disregard-control.component.ts` |
| Student's self-assessment of a mock-exam answer (confidence, cause, export decision) | `<app-answer-feedback>` | `shared/components/answer-feedback.component.ts` |
| Keyword search over questions (all/any keyword, word by word or exact phrase) | `<app-keyword-filter>` with `search.util.ts` | `shared/components/keyword-filter.component.ts` |

## Do not

- Do not use a native `<select>` for toolbar or header controls. The OS draws its popup with its own colors, so it turns dark on the light theme. Use the menu pattern above. A native `<select>` is acceptable only in a form field styled with `ui-input`.
- Do not persist a UI preference in `localStorage` when a sibling control stores it in `AppSettings` (it then follows the user across browsers).
- Do not create a second component for something that exists; extract the shared part instead and tell the user.

## When a new reusable control is added

Add it to the table above, document it in `docs/frontend.md`, and note that the affected `design-system/screens/` captures need to be retaken (they are recaptured from the running app, never hand-edited; see the `design-system-update` skill).
