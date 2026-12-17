# WellnessTrack Tech Assessment Portal

Online technical assessment for HPB CDOO Data Engineering intern candidates.
Static React app (GitHub Pages) + Supabase free tier (Postgres, Auth, Row-Level Security, Edge Function, Storage).

**Candidates** sign in with their email and a password you issue. They answer 13 questions, each with a suitable editor: rich text, a SQL/PySpark code editor with syntax highlighting, or an Excalidraw canvas for the ERD and star-schema questions. Answers autosave. Candidates can *Save & exit* and resume later, and only **active** time is recorded.

**Admins** create candidates, issue or rotate passwords, open access now or at a scheduled time, set access expiry, and review submissions. Each review shows the candidate's answer next to the model answer, a keyword auto-score you can override, and comments. Admins can export a **Word report** per candidate and a summary (Word or CSV) across all candidates.

---

## ⚠️ Confidentiality

A free GitHub Pages site requires a **public** repo, so no assessment content is ever committed:

| Path | Contents | Committed? |
|---|---|---|
| `HPB_Interview_Materials/` | original Word docs + CSVs | ❌ gitignored |
| `private/assessment_content.mjs` | questions, model answers, keyword rubrics (source of truth) | ❌ gitignored |
| `supabase/seed/*.sql` | generated seed SQL | ❌ gitignored |
| `private.example/` | format example only | ✅ |

Questions are served from the database only to signed-in candidates whose access is still valid. Model answers and marks are readable **only by admins** (enforced by RLS).
Keep a backup of `private/` somewhere safe, such as OneDrive. Another option is to host from a **private** repo on Cloudflare Pages or Netlify, both free.

---

## One-time setup (~20 minutes)

### 1. Supabase project
1. Create a free project at <https://supabase.com>.
2. **Authentication → Sign In / Providers → Email**: keep Email enabled. Turn **off** “Allow new users to sign up” and turn **off** “Confirm email”. Candidates are created only by the admin function.
3. **SQL Editor** → run, in order:
   1. `supabase/migrations/001_init.sql`
   2. `supabase/migrations/002_answer_limits.sql` (size caps on answers and the inline-PNG check on diagram snapshots; skipping it leaves those protections off)
   3. `supabase/seed/questions.sql` (generate first, see below)
   4. `supabase/seed/answer_key.sql`
   5. `supabase/migrations/003_start_on_first_answer.sql` (the server also stamps the start time on the first saved answer, so **Elapsed** stays reliable for candidates who skip the timer; needed for that figure to be trustworthy)
   6. `supabase/migrations/004_server_updated_at.sql` (server stamps `answers.updated_at`; **apply this before deploying the frontend that stops sending it**, otherwise edits to an existing answer keep their old timestamp)
   7. `supabase/migrations/005_answer_total_cap.sql` (caps one candidate's total stored answers at 15 MB, so 20 candidates stay near 300 MB of the 500 MB free database; safe to apply while candidates are working, as it never blocks edits that do not grow an answer)
   8. `supabase/migrations/006_scheduled_start.sql` (optional scheduled start time, enforced by the database; **apply it, then redeploy the `admin-candidates` function, before deploying the frontend**. If you ever re-run `001_init.sql`, re-run this one afterwards)

   To check that the limits are active, run `select conname from pg_constraint where conrelid = 'public.answers'::regclass;`. The result should include `answers_size_limits` and `answers_diagram_png_format`.
4. **Storage → `assessment-data` bucket** (created by the migration) → upload `private/wellnesstrack_sample_data.zip`.

Node is pinned in `.node-version` (24) and managed with [fnm](https://github.com/Schniz/fnm), not a global Homebrew install. Install it once with `brew install fnm`, add `eval "$(fnm env --use-on-cd --shell zsh)"` to `~/.zshrc`, then run `fnm install` inside the repo.

Generate the seed SQL and the data zip locally:
```bash
npm install
npm run seed:generate   # validates rubric totals (=100) and writes supabase/seed/*.sql
npm run data:zip        # writes private/wellnesstrack_sample_data.zip from HPB_Interview_Materials/
```

#### Hardening checklist (Supabase dashboard, no code)
- Confirm **Allow new users to sign up** is really off: the anon key is public, so with sign-up on anyone can create an account and obtain a signed-in token.
- **Authentication → Attack Protection**: enable leaked-password protection and review the rate limits.
- Admin accounts can read every candidate's data and the answer key, and they are **password-only**: the app has no MFA enrol/challenge screens and the RLS policies do not require an `aal2` session, so turning on TOTP in the dashboard adds no protection today. Use a long, unique password per admin, and add admins sparingly. (Real MFA needs a challenge UI plus an `aal2` check in `is_admin()`.)
- After a hiring decision, delete candidates you no longer need (**Delete** on the candidates page) so personal data is not kept longer than necessary.

### 2. Admin account(s)
1. **Authentication → Users → Add user** → your email plus a strong password (tick *Auto confirm*).
2. SQL Editor:
   ```sql
   insert into public.admins (user_id, email)
   select id, email from auth.users where email = 'you@example.com';
   ```
   Repeat for colleagues who should be able to review.

### 3. Edge Function (password issuing)
Using the Supabase CLI (`brew install supabase/tap/supabase`):
```bash
supabase login
supabase link --project-ref <your-project-ref>
supabase functions deploy admin-candidates
```
Alternatively, in the Dashboard go to **Edge Functions → Deploy a new function → Via editor**, name it `admin-candidates`, and paste in `supabase/functions/admin-candidates/index.ts`.
The function rejects any caller who is not in `admins`.

### 4. GitHub Pages
1. Push this repo to GitHub.
2. **Settings → Secrets and variables → Actions** → add `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`. Both are in Supabase under **Project Settings → API**. The anon key is designed to be public, because RLS protects the data.
3. **Settings → Pages → Source: GitHub Actions**.
4. Push to `main`. The workflow in `.github/workflows/deploy.yml` runs the tests, builds the site and deploys it. The URL is `https://<user>.github.io/<repo>/`.
5. Optionally, set **Authentication → URL Configuration → Site URL** in Supabase to that URL.

### Local development
```bash
cp .env.example .env.local   # fill in URL + anon key
npm run dev                  # http://localhost:5173
npm test                     # marking unit tests (+ answer-key checks when private/ exists)
```

---

## Day-to-day use

1. Sign in at the portal URL with your admin account. You'll land on **Candidates**.
2. **+ Add candidate** → enter the email and name, then choose:
   - **Start now** (default): access opens immediately.
   - **Schedule a start time**: the candidate can sign in, but sees only a waiting screen until then; the database refuses them the questions and sample data. The page unlocks by itself at the agreed time.

   Set the access expiry (defaults to 3 days from now, or from the scheduled start). A password is generated and shown **once**, along with a ready-to-paste **invitation email** that states the start time if there is one. The portal does not send email: copy it now and send it when you like (your mail client's *Schedule send* works well).

   Each row has one button (**View** or **Mark & export**); every other action is in its **⋯** menu.
3. To rotate a candidate's password, or to give them a password again after their access expired, choose **⋯ → New password**. The old password stops working for new sign-ins, and if access had expired it's extended by 3 days. It does **not** re-enable a disabled candidate (choose **Enable** for that) and does not sign out someone who is already signed in.
   **Disable** blocks a candidate immediately, even if they are signed in (it asks you to confirm). **Edit access**, or a click on the date, changes the start time and expiry. An email you already sent keeps its old dates.
4. When a candidate submits, click **Mark & export**:
   - Auto-scores come from the keyword rubric. Each check shows ✓ or ✗.
   - To override a score, type a final score. Leave it blank to keep the auto score. Add comments for colleagues.
   - Click **Export to Word**. You can choose to include the keyword checks and the model answers. The report includes diagrams as images and code in a monospace font.
5. **Summary CSV / Summary Word** list candidates in the same order, with a subtotal per section and the **Elapsed** time. Only candidates who have **submitted** are ranked, best total first; tied totals share a rank. Candidates who are still in progress (their score reflects partial answers) or have no scores follow without a rank. Scores are only stored once a candidate has been auto-scored, which happens when you open their review page. Click **Auto-score submitted** first to score everyone in one go. Candidates without scores show as "not marked". The CSV opens correctly in Excel, including non-English names.
6. **⋯ → Reopen** unlocks a submitted assessment, for example if a candidate submitted by mistake.

### How the active-time timer works
- While the tab is visible and the candidate has used the keyboard or mouse in the last **5 minutes**, the browser sends a heartbeat every 30 s.
- The **server** adds the time since the previous heartbeat, but only if the gap is ≤ 90 s. When the candidate hides the tab, goes idle or clicks *Save & exit*, `pause_timer()` banks the time and stops the clock.
- Closing the laptop or losing the network therefore never counts as active time.
- Active time is reported by the candidate's browser and only *validated* by the server (a gap over 90 s earns nothing, so it cannot be inflated). It is not tamper-proof against someone calling the API directly, who could save answers and submit without sending heartbeats and so under-report it.
- For a figure the candidate cannot shorten, the review page also shows **Elapsed**: the time from the server-stamped start to submission. The start is when the candidate first opens the assessment page (their first heartbeat), or their first saved answer if that comes earlier. It includes breaks, so use it as a cross-check on active time, not a replacement.

### Marking scheme (100)
13 questions, 100 marks in total. The per-question weights are part of the confidential content, so they live only in `private/assessment_content.mjs`.
To change weights, rubric items or wording, edit `private/assessment_content.mjs`. Then run `npm run seed:generate` and re-run both seed files in the SQL editor. Re-running is safe: rows are upserted. The questions seed aborts, changing nothing, if candidates already have answers or reviewer marks for a question id that the new content drops or renames, because deleting that question would cascade-delete them. Export those reports first. Then open any review page and click **Recalculate auto-scores**.

The keyword auto-score is a **suggestion**. It checks for the key techniques named in each question's rubric (kept in `private/`, never in this repo). It cannot judge whether a candidate's reasoning is correct, so always review before you share the report.

---

## Project layout
```
src/
  pages/LoginPage.tsx
  pages/candidate/   WelcomePage, AssessmentPage (editors, autosave, timer, review & submit), SubmittedPage,
                     ScheduledGate (waiting screen before a scheduled start)
  pages/admin/       CandidatesPage (accounts, passwords, expiry, summary export) + CandidateModals, ReviewPage (marking, Word export)
  components/        RichTextEditor (Tiptap), CodeEditor (CodeMirror), DiagramEditor (Excalidraw), LoginBackdrop,
                     CandidateHeader, ErrorBoundary, ActionMenu (row ⋯ menu), ui
  pages/admin/AdminHeader.tsx        header with sign-out and theme toggle
  lib/               supabase (client, error messages), auth (roles), types, format (dates, Singapore-time helpers, elapsed)
                     useActiveTimer (heartbeat / pause), useAutosave (debounced, offline-safe saves),
                     saveErrors (permanent vs retryable failures), recovery (stale local edits), diagramFlush,
                     safeStorage (localStorage that never throws), paginate (reads past PostgREST's 1000-row cap),
                     marking (auto-scoring, totals), summary (ranking + summary CSV), exportDocx (Word reports),
                     csv (spreadsheet-safe cells), invitationEmail (copyable invitation text),
                     markdown (sanitising), answerHtml + tiptapExtensions (reviewer rendering of rich text),
                     diagramScene + diagramSnapshot (safe scene handling, PNG re-render), excalidrawAssets,
                     theme (light/dark, saved in localStorage)
  lib/*.test.ts      unit tests (vitest; the timer tests run in jsdom)
public/              frame-guard.js (anti-framing) and theme-init.js (theme before first paint); external files because the CSP forbids inline scripts
csp.ts               Content-Security-Policy meta tag, added to production builds only
excalidrawFonts.ts   build plugin that self-hosts Excalidraw's fonts (no font CDN)
.github/             deploy workflow (test, build, GitHub Pages) and Dependabot config
supabase/
  migrations/001_init.sql            tables, RLS, heartbeat/pause/submit RPCs, storage policies
  migrations/002_answer_limits.sql   size caps and inline-PNG check on answers
  migrations/003_start_on_first_answer.sql   trigger: started_at is also stamped by the server on the first answer write
  migrations/004_server_updated_at.sql       trigger: answers.updated_at is stamped by the server
  migrations/005_answer_total_cap.sql        trigger: caps a candidate's total stored answers (15 MB)
  migrations/006_scheduled_start.sql         optional scheduled start: access_starts_at, enforced in RLS and RPCs
  functions/admin-candidates/        create / reset_password / delete candidate accounts
scripts/generate-seed.mjs            private content -> seed SQL (+ validation)
scripts/package-sample-data.sh       CSVs -> zip for Storage
```

## Free-tier notes
- If a Supabase free project has no activity for **7 days**, it pauses. Open the dashboard and click *Restore* before sending invitations, or sign in to the admin page every few days during a hiring round.
- Free-tier limits (500 MB database, 50k monthly active users) are far above what this needs. Diagram snapshots are around 50–300 KB per candidate.
