---
name: design-system-update
description: Update the Studium design-system mirror (design-system/ folder) after a UI change - mirror a changed design token into design-system/styles.css, edit a hand-authored foundation or component preview, recapture a changed screen from the running app with neutral sample data, and publish the changed files to the claude.ai/design project. Use when the user asks to update, recapture or sync the design system, or when a change touched _variables.scss, _ui.scss or a captured screen.
---

# Updating the design system

`design-system/` mirrors `frontend/src/styles/_variables.scss` and the real component CSS 1:1. It is not generated from a compiled component library (this is Angular, not React). `design-system/README.md` explains how it is built; read it before a capture.

## What is hand-authored and what is captured

- Hand-authored: `foundations/`, `components/` (except `app-shell.html`) and `screens/login.html`. Edit them directly.
- Captured from the running app (rendered DOM plus the CSS rules that apply to it): `components/app-shell.html` and every other file in `screens/`. A changed screen is recaptured, never hand-edited.
- A design token changed in `_variables.scss` is copied to `design-system/styles.css` by hand, same name and value. A change to `_ui.scss` is reflected in `components/ui-primitives.html` (its `<style>` block is `_ui.scss` compiled verbatim).
- Every preview file's first line is an `<!-- @dsCard group="..." -->` marker that builds the Design System pane's card index. Keep it as line 1.

## Capturing a screen

1. Run the app locally (`npm start` in `frontend/`) signed in as the user.
2. Use neutral sample data only, because the repo is public: masked email, bank authors "Instructor A" / "Instructor B" with example.com links, file names like "my-export", a sample certification instead of the one the user studies, and other certifications removed from the switcher. Sample content may be set in the page's memory for the capture; it is never saved to the user's account.
3. Capture the rendered DOM and the CSS rules that apply to it, following `design-system/README.md`, and replace the screen file. Keep the `@dsCard` marker on line 1.
4. Before committing, grep the captured file for the user's real email, bank authors, certification and domain; none may remain.

## Publishing

The folder is published to a claude.ai/design project named "Cert Study Assistant" and kept in sync by hand. The sync runs from Claude Code through its `DesignSync` tool (`list_projects` to find the project by that name, `finalize_plan` with the changed paths, then `write_files`); Kiro has no equivalent tool, so from Kiro, list the changed paths and tell the user to run the sync from Claude Code. Never commit the project's URL or id; look it up by name each time.

One-off full-screen mockups (not token-level, not kept in sync) use Claude Code's `/design` skill instead, which publishes a separate, disposable artifact rather than updating this project.
