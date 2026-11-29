# Wayneday — notes for Claude

Wayneday (ระบบจัดเวร) arranges medical students' duty shifts around a hospital's resident/staff roster.
Owner: Pleuk (MDCU78). The app is in Thai and English; the owner writes in English, users are Thai.
README.md describes features; DEPLOY.md is the step-by-step hosting guide (Supabase + Render + Google).

## Commands

- `npm run dev` — app + API on http://localhost:5173 (Vite dev server mounts the Express API)
- `npm test` — node:test, `src/**/*.test.ts` and `server/**/*.test.ts`. `TEST_DATABASE_URL=postgres://… npm test` also runs the API tests on Postgres.
- `npx tsc -b`, `npm run lint` (oxlint; two old warnings in useSession.ts and RosterTab.tsx are known)
- `npm run build` then `npm start` — production server (dist/ + /api), port 8787
- `npm run build:demo` — phone demo in dist-demo/ (the API runs in the browser, src/demo/demoApi.ts); `dist-demo/artifact.html` is the single-page version

Node ≥ 22.18 runs the TypeScript server directly (type stripping, `.ts` imports, erasable syntax only).

## Layout

- `src/shared/` — used by browser, worker, server and tests: types, calendar (shift runs/counts, points, shift times, presentation sources), students.ts (the student arranger, counting, rules report, per-cell issues, hand-arranging targets, presenters), solver.ts (generate mode), ops.ts (swaps, joins, answer log), ai.ts (prompt + import), i18n.ts + th.ts
- `server/` — api.ts (Express routes; `cleanConfig` validates everything stored), store.ts (Postgres via DATABASE_URL, else JSON files; saves are version compare-and-swap with retry), auth.ts (Google ID token → signed account token, `X-Wayneday-Account` header), limit.ts (rate limits)
- `src/components/` — SetupTab + SetupExtras (calendar, students card, points box, presenter diagram `PresenterFlow`, hospital roster, hosts), AvailabilityTab, RosterTab, RosterTable, Swaps, CalendarExport, Hosts
- TabGuide.tsx: the "how this tab works" card at the top of each tab, per tab × host/student × school roster/new roster; dismissed per device in localStorage. Update its text when a tab's flow changes (and the key in `keyOf` when cards people already dismissed should show again). School-roster Roster cards differ once a roster is published. The host's Next steps checklist (SessionPage) has its own school-roster steps; public/guide.html has a #school section.
- `public/guide.html` (first-time guide, TH/EN), `public/privacy.html`, logo files

## Conventions

- Every user-facing string goes through `t('English text', { vars })`; add the Thai to `src/shared/th.ts`. A test fails if a literal t() key has no Thai entry or a translation drops a `{placeholder}`. Vocabulary: เวร, นิสิต, แพทย์ประจำบ้าน, อาจารย์, ผู้จัด / ผู้จัดร่วม, หลบเวร.
- Hospital mode (default): residents/staff come from the typed hospital roster (`config.duty`); shift-slot requirements are student places (optional place/job, `min`–`count`); only students are arranged and only students present. `config.noDuty` leaves the hospital roster blank: read it through `dutyOf(config)`, not `config.duty`.
- New config fields need: the type in types.ts, cleaning in server/api.ts `cleanConfig`, a default in `normalizeSession` if old sessions lack it, the AI prompt in ai.ts if it's a rule, and a test.
- Engine features to know: equal share (`students.auto`, ±1 shift within each `shareGroups` group of students who can take the same places, capped by the least available student), points (`students.points`, `config.datePoints`), multi-day shifts (`endDays`, no overlapping shifts per student), presenter `sources` (shift/place, count, day before / same day), one-day presentations (`dates`, no weekdays), places by dates (`Member.periods`; check places with `coversJob(m, jobId, date)`, never `m.jobs` directly).
- School roster mode (`config.baseline`): importRoster.ts reads the school's sheet (merged cells come filled from ExcelJS; read `.text` in a try, an empty merged cell throws), adjust.ts changes it by trades only (places never change), weighed by `config.priorities` (host order) and each `MemberResponse.priorities` (personal order: days, exams, spacing, pattern, companions, and doctors — only with a typed hospital roster; also `offer`). With a baseline there is no personal order: `personalCriteria` returns nothing, the card is hidden and saved orders count as the default. Keeping the school's shifts counts the same for everyone (not a personal wish). priorities.ts turns a personal order into multipliers relative to the default order (1 = unchanged), used by both arrangeStudents and adjust.ts; only criteria in `personalCriteria(config)` are shown. Test fixtures live in fixtures.ts. `Member.busy` blocks times; `studentResponse` never asks for gaps closer than the baseline already has. Exams (`config.exams`) add points (`examPoints`; a shift overlapping one counts in full — students come after the exam) and remove student places only with `examBlocks` or `examRest` (`examClash`) in calendar.ts. With a premade roster its numbers aren't checked (trades never change them) and people's marks against it are requests (`wish`), not rule breaks.
- Marks are per shift or per day: whole-day ✕ in `unavailable`, one-shift ✕ in `blocked`, `avoid` entries with an optional `shiftId`. Read them with `markOn` / `cantWork` / `avoidLevel(r, date, shiftId)` and write with `setMark` (types.ts), never `unavailable.includes` directly. Reasons stay one per date. `minInterval` may be 0 for students (two shifts the same day, back to back); the generate-mode solver treats it as 1.
- Trades (premade roster): `MemberResponse.wants` (shifts to trade in), locks = 🔒 keep, marks = trade out; `PublicSession.trades` holds `TradeProposal`s — host sends them (`suggestTrades`, from `tradesBetween(start, option.students)`, which finds two-person swaps first, then 3–6-person ones, then longer chains, and splits chains so each person is in a trade once; up to 12 people), members agree/decline, host approves. Everyone answers and trades on `workingStudents(session)` = the school's roster in Setup with approved trades made (nothing needs publishing); approving also applies the trade to `schedule.students` when there is one it fits; others that no longer fit go stale. Notes and reasons are private to the member and hosts (`visibleResponses`). The host's "Make the roster" (SchoolOptions) runs adjustRoster from `plannedStudents` (working + agreed trades) and sends the picked option's trades. `tradeModel` (adjust.ts) holds the cells, costs and who-may-take-what shared by adjustRoster and `findTradesFor` (the Roster tab's "Find a trade for a shift": swaps for one shift ranked by the other person's answers, `whyNot` reasons, three-way trades when no swap suits). Anyone in a trade can `proposeTrade` it (POST /sessions/:code/propose-trade; `TradeProposal.by`, the proposer has agreed); the host's resend of suggestions keeps proposals. With a premade roster, tapping your own shift in the roster opens the trade finder on it, and the old swap requests are hidden (unless some are still open). sheet.ts + GET /api/sessions/:code/sheet.csv?tab=roster|people|trades give the premade roster as it stands in the school's layout (Thai, ↺ = traded), by person and the trades, for a Google Sheet to pull in live with IMPORTDATA (only what the code already shows: no notes or reasons); `tab=projected` = as if every open trade went through (`projectedStudents`). Any roster previewed on the Roster tab (an option, a pasted plan via the AI import, hand edits) can be sent as trades (`SendPreviewTrades`, from `plannedStudents`). Hosts see answers that contradict each other (`answerConflicts`, conflicts.ts) beside each note on the Availability tab and can change anyone's shifts and trades there (with the edit-others reason). `MemberResponse.spread` = asked for spread-out shifts (only counts with a premade roster when chosen).
- Keep real students' names out of committed tests and fixtures (use synthetic names).
- Browser checks: Playwright is used for screenshots/e2e (scripts were kept outside the repo). In tests, select buttons by exact role name; the Next-steps checklist reuses words like "Find arrangements".

## Deploy

Render (render.yaml) builds the default branch `claude/cool-franklin-oudt4v` and redeploys on push. Env: DATABASE_URL (Supabase session pooler; table `wayneday_sessions` with RLS on), GOOGLE_CLIENT_ID, SESSION_SECRET, optional HOST_EMAILS (who may create rosters). See DEPLOY.md.

## Open ideas (not built)

- Optional LINE login for members; members currently use name + PIN.
