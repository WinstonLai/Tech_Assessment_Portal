# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

An online tech assessment portal for shortlisting HPB CDOO Data Engineering interns. It is a static React SPA (Vite, TypeScript, Tailwind v4, HashRouter) deployed to GitHub Pages, backed by Supabase (Postgres + RLS, Auth, one Edge Function, Storage). There is no app server: every authorization rule is enforced in Postgres RLS / security-definer functions or in the Edge Function.

## Commands

Node is not installed from Homebrew. The version is pinned in `.node-version` (24, the same file the CI workflow reads; `package.json` `engines` enforces `>=24 <25`) and managed by [fnm](https://github.com/Schniz/fnm) (`brew install fnm`, plus `eval "$(fnm env --use-on-cd --shell zsh)"` in `~/.zshrc`). Run `fnm install` once in the repo, and it switches automatically when you `cd` in.

```bash
npm run dev            # Vite dev server (needs .env.local with VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY)
npm run build          # tsc -p tsconfig.json && vite build
npm run typecheck
npm test               # vitest run
npx vitest run src/lib/marking.test.ts -t "caps at max"   # single test
npm run seed:generate  # private/assessment_content.mjs -> supabase/seed/{questions,answer_key}.sql (+ validation)
npm run data:zip       # HPB_Interview_Materials CSVs -> private/wellnesstrack_sample_data.zip
```

There is no linter configured. `tsconfig.json` excludes `*.test.ts` (they use node APIs), and vitest does not type-check, so test files are not type-checked by any script.
Tests run in node, except `useActiveTimer.test.ts` and `App.test.ts` (route guards), which opt into jsdom with a `// @vitest-environment jsdom` docblock. `exportDocx.test.ts` unzips the generated `.docx` with `jszip` and asserts on its XML. Importing `docx` under Node 26 (not the pinned 24) prints a harmless `localStorage` ExperimentalWarning from the library.

Deploy: pushing to `main` runs `.github/workflows/deploy.yml` (npm ci → test → build with the `VITE_SUPABASE_*` repo secrets → GitHub Pages). Every pull request, Dependabot's included, runs `.github/workflows/ci.yml` (npm ci → typecheck → test → build with placeholder `VITE_SUPABASE_*` values), so a bad change is caught before it reaches `main`. `dependabot.yml` groups `@tiptap/*` and `tailwindcss` + `@tailwindcss/*` so those move together. Live URL: https://winstonlai.github.io/Tech_Assessment_Portal/. Supabase project ref: `giqqreoohsuwrxngxdkq`.

## Confidentiality: the most important constraint

The repo is **public** because free GitHub Pages requires it. Assessment content must never reach git:

- `private/` (gitignored) is the source of truth: `assessment_content.mjs` holds the questions, model answers, keyword rubrics and weights, and it imports `model_code.json`. `private.example/` documents the format.
- `supabase/seed/*.sql` is generated from it and also gitignored. You apply it by pasting it into the Supabase SQL editor; it upserts, so re-running is safe.
- `HPB_Interview_Materials/` (the original Word docs + CSVs) is gitignored.
- Never move question or answer text into `src/` or any committed file. Content changes go: edit `private/assessment_content.mjs` → `npm run seed:generate` → re-run both seed SQL files in Supabase → click "Recalculate auto-scores" on a review page.
- The `VITE_SUPABASE_*` values are compiled into the public JS bundle. Only the anon/publishable key belongs there, never the service-role key.

`scripts/generate-seed.mjs` fails if any question's rubric points don't sum to its `max_score`, if the total isn't 100, or if a regex doesn't compile.
The generated `questions.sql` also aborts (changing nothing) if candidates have answers, or reviewers have scores or comments, for a question id that the new content drops or renames, because `answers` and `marks` cascade-delete with their question. Export those reports first.

## Architecture

**Roles** are resolved client-side in `src/lib/auth.tsx`: a row in `admins` makes the user an admin, a row in `candidates` makes them a candidate, otherwise they have no access. If the lookup itself fails (network or outage) the role is `'error'`, which shows a retry screen rather than "not registered". Route guards in `src/App.tsx` (`RequireCandidate` / `RequireAdmin`) redirect on status (submitted → `/submitted`, and off it again once reopened; inactive or expired → blocked). The real enforcement is server-side.

**Database** (`supabase/migrations/001_init.sql`, `002_answer_limits.sql`, `003_start_on_first_answer.sql`, `004_server_updated_at.sql`, `005_answer_total_cap.sql`, `006_scheduled_start.sql`, all idempotent and applied in order; 002 adds the size caps and inline-PNG check on `answers`, 003 a trigger that stamps `started_at` on the first answer write, 004 a trigger that stamps `answers.updated_at` so the client cannot set it, 005 a trigger capping one candidate's total stored answers at 15 MB (sized so 20 candidates stay ~300 MB of the 500 MB free DB; it only rejects writes that grow a row past the cap, so over-cap candidates can still shrink and submit); apply 004 before deploying a frontend that stops sending `updated_at`; 006 adds the scheduled start and redefines functions from 001, so re-run it after any re-run of 001):
- Helper predicates `is_admin()`, `candidate_has_access()` (active, not expired and, since 006, past `access_starts_at`) and `candidate_can_edit()` (that, plus not submitted) are used by every RLS policy.
- `answer_key` and `marks` are admin-only. `questions` and `assessment_info` are readable only by candidates with valid access. A candidate can write their own `answers` only while `candidate_can_edit()` holds.
- Candidates can SELECT their own `candidates` row but never write it. Timer and status columns change only through the security-definer RPCs `heartbeat()`, `pause_timer()` and `submit_assessment()`, plus the security-definer trigger `answers_mark_started` (migration 003), which sets `started_at` and `in_progress` on a candidate's first answer write.

**Scheduled start** (`candidates.access_starts_at`, null = open immediately): the database enforces it (the two predicates above, plus `heartbeat()` / `submit_assessment()` raising `ACCESS_NOT_STARTED`). `ScheduledGate` shows the waiting screen using the `seconds_until_start()` RPC, so the candidate's clock does not decide. The admin sets it in Add candidate or Edit access; the app only sends the column when it is set or changed. `create` in the Edge Function must be redeployed with it, or the start time is silently ignored (the credentials dialog warns when that happens). Deploy order: 006, Edge Function, then frontend.

**Active-time timer** (client-reported, server-validated; advisory, not tamper-proof):
- `src/lib/useActiveTimer.ts` sends a `heartbeat` every 30 s while the tab is visible and there has been input within 5 min.
- It calls `pause_timer` when the tab is hidden, the candidate is idle, or they use Save & exit. After a failed heartbeat, input events wait 5 s before trying again, so a failing endpoint is not hit on every mouse move.
- The server adds the elapsed time only if the gap since `last_heartbeat_at` is ≤ 90 s (`_bank_active_time`). `pause_timer` sets `last_heartbeat_at` to null so the next heartbeat starts fresh.
- A candidate calling the REST API directly can write answers without heartbeats, so `active_seconds` can only under-report. The trustworthy figure is `submitted_at - started_at` (`elapsedSeconds`, shown as "Elapsed" on `ReviewPage`): `started_at` is stamped by the server when the candidate first opens the assessment page (first `heartbeat()`), and migration 003's trigger stamps it on the first answer write if that comes earlier, so it does not depend on heartbeats. Candidate-facing text and the review tooltip therefore say "from when you first open the assessment", not "from your first answer".

**Candidate accounts** are real Supabase Auth users. They are created or rotated only by the Edge Function `supabase/functions/admin-candidates` (Deno, service-role key, actions `create` / `reset_password` / `delete`). It checks the caller against `admins`. Start time, expiry and enable/disable are plain admin `UPDATE`s on `candidates` from the UI. `delete` only deletes existing candidates (404 otherwise) and never admins. `reset_password` never changes `is_active` (the UI warns if the candidate is still disabled) and does not end existing sessions; only Disable blocks a signed-in candidate.

**Invitation email**: `CredentialsModal` (in `src/pages/admin/CandidateModals.tsx`, with the Add candidate and Edit access dialogs) shows a copyable subject and body from `buildInvitationEmail` (`src/lib/invitationEmail.ts`), which mirrors the email actually sent to candidates. It is pure and unit-tested; if the real wording changes, edit it and its test together.
- Dates in the email are always Singapore time (`formatDateTimeSgt` / `formatDeadlineSgt` in `src/lib/format.ts`, fixed `Asia/Singapore`), not the admin's browser zone. "within N days" is derived from the expiry (`accessDays`, nearest day), not fixed text. The candidates table and expiry picker still use the admin's local time.
- While the start is in the future the email adds an "Access opens" line and counts the days from the start; otherwise the wording is the start-now one.
- `isNew: false` (password reset) produces a short "new login details" message instead of the full invitation, since that candidate may already be mid-assessment.
- The text is built once per issued password (`useMemo`) because it depends on the clock. The one-time password is only visible in this modal, so the date formatters return "—" on an invalid date rather than throwing during render.

**Admin table actions**: each row shows only View / Mark & export; the rest are in `ActionMenu` (position:fixed so the scrolling table cannot clip it; scrolling closes it). Disable, New password, Reopen and Delete confirm first, through `ConfirmModal` (`src/components/ui.tsx`).

**Answers**: one `answers` row per (candidate, question). It holds rich text (Tiptap JSON + HTML + plain text), `code` + `code_language` ('sql' or 'pyspark'), and `diagram_scene` (Excalidraw JSON) + `diagram_png` (a data-URL snapshot used for review and Word export).
- `src/lib/useAutosave.ts` debounces partial patches. It upserts **one row per request** on purpose: a bulk upsert would null out the columns missing from other rows.
- Unsynced patches (and the time of each local edit) are mirrored to localStorage and re-applied on the next load, unless the server already holds a newer copy of that answer (`shouldApplyRecovered` in `src/lib/recovery.ts`); the candidate is told when that happens.
- A save the server rejects for a reason retrying cannot fix (CHECK/size, data, RLS: `isPermanentSaveError` in `src/lib/saveErrors.ts`) is not retried. It shows a persistent "Not saved" notice, blocks submit until resolved, and the next edit to that field tries again. Diagram fields and text/code fields are saved in separate requests so an oversized diagram cannot block the question's text.
- **ERD toolbar** (`src/components/ErdToolbar.tsx`, pure logic in `src/lib/erd.ts`): "+ Table" opens a form (name, `[PK|FK|UK] name type` lines, colour) that inserts a header rectangle over a body rectangle, both square-cornered and grouped, with the columns aligned in monospace. The Relationship buttons (1:1, 1:N, N:1, N:M, 1:1..N) connect two selected tables with an elbow arrow bound to the body rectangles and Excalidraw's native crow's foot arrowheads (`crowfoot_one` / `_many` / `_one_or_many`), or, with a connector selected, change its markers; Swap flips them. Everything saved is plain Excalidraw elements, so review, the PNG re-render and the Word export need nothing extra; the only addition is `customData.erd` (`role`, `tableId`) on the two rectangles so the toolbar can recognise a table. Gotchas: `convertToExcalidrawElements` drops `startBinding`/`endBinding` passed on an arrow skeleton (set them on the converted element, as `applyRelationship` does), and it measures labels with whatever font is loaded at that moment, so `fitTableLabels` resizes each table label from the layout, otherwise the first insert clips the text. Excalidraw 0.18 has no zero-or-one / zero-or-many markers. `DiagramEditor` also defaults hand-drawn shapes to square corners, no sketchiness and elbow arrows.
- `DiagramEditor` has its own debounce and PNG export before it reaches autosave. `src/lib/diagramFlush.ts` lets Save & exit and submit await it (kept separate so Excalidraw stays out of the main bundle).
- Question `answer_type` (`rich_text` | `code` | `diagram_plus_text`) drives which editors `AssessmentPage` renders. Code questions also get an optional notes rich-text box.

**Marking** (`src/lib/marking.ts`) is pure and runs in the admin's browser. `ReviewPage` and the "Auto-score submitted" button on `CandidatesPage` both go through `computeAutoMarks`. A candidate with no `marks` rows is "not marked" (blank in the CSV, left out of the ranking), never 0:
- Candidate-written derived columns are not trusted. Scoring text comes from `rich_text_json` (`richTextToPlain`), never `rich_text_plain`; each source is capped at `MAX_SCAN_CHARS` so a pathological answer cannot freeze the admin's browser via a backtracking pattern. `ReviewPage` renders rich text with `renderAnswerHtml` (from the JSON) and re-renders diagrams from `diagram_scene` (`renderSceneToPng`) instead of showing `rich_text_html` / `diagram_png`; the Word export gets the re-rendered PNG too.
- Each rubric item has case-insensitive regex `patterns`, `match` ('any' or 'all') and a `source`.
  - 'text' means rich text plus the diagram's text labels.
  - 'code' falls back to the notes text if the code box is empty.
- The auto score is the sum of the matched items' points, capped at `max_score`. It is upserted into `marks` together with `rubric_hits`.
- The reviewer's `final_score` overrides it (null means use the auto score), and `effectiveScore` / `sectionTotals` apply that rule everywhere.
- The test suite also checks the real answer key from `private/answer_key.generated.json` when that file exists: each model answer must score ≥ 85% and an off-topic answer ≤ 20%. The test is skipped in CI, where the file is absent.

**Word export** (`src/lib/exportDocx.ts`, `docx` library, client-side) converts prompt and model-answer markdown (via `marked.lexer`) and candidate Tiptap JSON into docx. It embeds `diagram_png` and renders code in monospace. `buildSummaryReport` produces the all-candidates table. Both it and the summary CSV (`buildSummaryCsv`) take their order from `rankSummary` in `src/lib/summary.ts`: only candidates who have **submitted** and have marks are ranked (competition ranking, ties share a rank; an in-progress candidate's partial score never competes), everyone else follows with their status and "not marked" where they have no marks. Both include the server-stamped `elapsed` time. The CSV starts with a UTF-8 BOM so Excel reads non-ASCII names, and every cell goes through `csvCell` (`src/lib/csv.ts`), which prefixes text starting with `= + - @` so spreadsheets do not evaluate it.

Heavy editors are lazy-loaded: `AssessmentPage`, the admin pages and `DiagramEditor` (Excalidraw, around 1 MB). `vite.config.ts` uses `base: './'` with HashRouter so the build works from any Pages sub-path, and defines `process.env.IS_PREACT` for Excalidraw.

## Gotchas

- PostgREST silently truncates responses at 1000 rows. Read whole tables through `fetchAllRows` (`src/lib/paginate.ts`) with a deterministic order, as `CandidatesPage` does for `candidates` and `marks`; a plain `select` would show wrong totals past ~76 candidates.
- `supabase.functions.invoke` errors carry the JSON body in `error.context`; use `errorMessage()` from `src/lib/supabase.ts` to surface it.
- The login page maps only "Invalid login credentials" to the friendly message. Keep other errors visible, because a bad API key was once hidden behind "Incorrect email or password".
- Supabase free projects pause after 7 days without activity.
- CI deploys only the frontend. Migrations, the seed SQL and the Edge Function are applied by hand (SQL editor, `supabase functions deploy admin-candidates`), so a code change that depends on one of them is not live until you do that.
- **Excalidraw unmount:** its `componentWillUnmount` swaps in an empty scene before a parent's effect cleanup runs, so `api.getSceneElements()` / `getFiles()` return nothing there. `DiagramEditor` therefore saves from the latest `onChange` snapshot, never from the imperative API. Do not reintroduce a flush that reads the API during unmount: it overwrites the candidate's diagram with an empty one.
- Use `safeStorage` (`src/lib/safeStorage.ts`) instead of `localStorage` directly; storage access can throw (blocked site data, quota). `ErrorBoundary` wraps the app in `src/main.tsx` so a render error shows a recovery screen instead of a blank page.
- **CSP:** `csp.ts` builds a Content-Security-Policy `<meta>` tag that is injected for `vite build` only (it would break the dev server). The Supabase origin comes from `VITE_SUPABASE_URL`. If you add anything that loads from another host (a font CDN, an embed, another API) or needs inline script/eval, add it there, or it will be blocked in production but work in `npm run dev`. The policy was exercised in a browser against the login page, Excalidraw (drawing, tables, PNG export, Mermaid import), the Tiptap editor and CodeMirror. Excalidraw's fonts are self-hosted: `excalidrawFonts.ts` (a build-only Vite plugin) copies them to `excalidraw-assets/fonts/` and `src/lib/excalidrawAssets.ts` sets `window.EXCALIDRAW_ASSET_PATH`, so no font CDN is in the CSP. `public/frame-guard.js` hides the page when it is framed (a meta CSP cannot set `frame-ancestors`).
- **Dark theme:** `src/lib/theme.ts` toggles a `dark` class on `<html>` (saved under `theme` in localStorage, defaulting to the OS setting), and `public/theme-init.js` applies it before first paint (an external file because the CSP forbids inline scripts). Components are written with light-theme classes; `src/index.css` re-points the `slate` 50-800 and pastel `indigo/emerald/rose/amber/sky` 50/100/200/800/900 shades under `.dark`, so they flip without `dark:` variants. Slate 900/950 are deliberately not remapped (always-dark surfaces: code blocks, modal overlay). Use `bg-surface`, not `bg-white`, for cards and inputs, and `bg-surface-raised` for floating layers (the `Modal` panel, `ActionMenu` popover), which is a step lighter in dark so they stand out from the page and scrim behind. A 600/700 hue used as text needs an explicit `dark:` variant (those shades are also button backgrounds). The login page sits on an always-colourful gradient backdrop (the same in both themes), so keep remapped shades off it (`text-white/70`, not `text-slate-300`). CodeMirror and Excalidraw take the theme as a prop; the diagram PNG export stays light.
- **Dependency overrides:** `package.json` `overrides` pin patched `nanoid`, `lodash-es` and `sass` under Excalidraw, and `postcss-selector-parser` under `@tailwindcss/typography` (which depends on an exact old version). `npm audit` still reports low-severity findings from KaTeX, reached only through Excalidraw's Mermaid import; its fix is outside the range Mermaid accepts. Do not run `npm audit fix --force` (it downgrades Excalidraw). After bumping Excalidraw or the typography plugin, re-check the overrides still apply (`npm ls nanoid lodash-es sass postcss-selector-parser`).
