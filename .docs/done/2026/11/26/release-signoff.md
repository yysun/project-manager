# Release Sign-off in Test Manager

## Summary

- **`status --build`** counts clean hex-prefix runs toward a full 40-hex commit request. It lists
  runs on that commit with a suffix (dirty tree, worktree, annotation) under `notCounted` and never
  counts them. Every other build identifier matches exactly.
- **`record <case-id>`** appends a validated Run through the same path as the Studio form.
  `record … -- <command>` records an automated gate as PASS or FAIL from its exit code, with a trace
  as evidence, and exits with the command's code.
- **`validate`** warns when `.env.local` points at a missing or malformed Test Manager install.
- **`RELEASES.md`** (optional, schema `test-manager/releases/v1`) records each release's candidate,
  scope (suite or Case rows with reasons), waivers, residual risk, and decision. Assigning a Case to
  a release means editing scope rows, so Case IDs and runs never move. `status --release <name>`
  derives the scoped gate, results with waivers beside them, and the unresolved, unassigned,
  retired, and not-counted lists. Waivers never change a result or the gate.
- **Root gate:** it ignores `COMPLETE` and `RETIRED` suites, and `STATUS.md` adds one derived line
  per release.
- **Studio Releases tab:** a read-only projection. No route records a decision or waiver.
- **Generic:** a release is any named delivery decision, and a build is any identifier. Only
  recognizable hex commits get prefix matching.

## Verification

- `npm test`: build plus 248 Project Manager and 28 Test Manager tests passed.
- `npm run check:syntax`, `npm run test:e2e:tm` (standalone Studio/API smoke), and the
  project-manager, test-manager, and brd-writer quick validators all passed.
- E2E `.docs/tests/test-release-signoff.md` S1–S8 passed. S8 was checked in the in-app browser.
- Read-only compatibility probe on `shiqu-docker/.tests`, base helper (990ddd8) against the new one:
  - Validity, errors, warnings, counts, and the unscoped root gate are identical.
  - Per-case results are identical for all 15 recorded Build strings.
- The base helper reads a root with `RELEASES.md` as VALID, with an "unrecognized root file"
  warning.
- AR (3 rounds), CR (2 rounds per phase), and VR were done by independent reviewers.

## Notes

- The user decided the stored format on 2026-11-26: an optional root `RELEASES.md`, and both root
  gate changes. Mid-run they added the constraint that Test Manager stays generic for every project
  type.
- Unrelated edits in `SKILL.md`, `test-manager.mjs`, and the tests, already present at story start,
  were kept out of every story commit.
- Open non-blocking items:
  - Waiver expiry is free text and isn't checked against dates.
  - `Decided at` is checked by format only.
  - An ACTIVE suite that a release excludes still affects the root gate line. Its effect is limited
    to that line; the release's own line is scoped.
  - A hex-looking build label such as `cafe123` is read as a commit.
- Follow-up outside this repository: move shiqu's `release-0-18` workaround record into
  `RELEASES.md`.

## Final VR result

## VR rerun: Release Sign-off (story 401694a..2507bac, base 990ddd8)

All eight acceptance criteria and the new genericity constraint are complete. Every Phase 1 and Phase 2 plan checkbox is backed by evidence. I verified against `git archive 2507bac` at `/private/tmp/claude-1227099725/-Users-esun--claude-spares-spare-v6nQ3h/79df0477-0f35-4075-9440-4d2d7a96c119/scratchpad/new2`, which excludes the working-tree edits. The base helper came from 990ddd8 and the Phase 1 helper from 8057fce. I edited nothing in the repo, and shiqu `.tests` hashed `4a3caf20dd5a…` before and after every probe.

### Suite-wide checks (2507bac)
- `check:syntax`: OK.
- `npm test`: exit 0. PM suites 248/248, TM suites 28/28.
- `test:e2e:tm` smoke: passed.
- `quick_validate`: valid for project-manager, test-manager and brd-writer.

### Per-criterion table

| # | Criterion | Status | Evidence |
|---|---|---|---|
| 1 | `status --build` hex prefix match, names dirty/modified runs | complete | **E2E S3 rerun:** a full-hash request returns C001 PASS on the short-hash run and C002 FAIL on the clean run. The dirty run appears in `notCounted`. A suffixed request warns. Phase 1 vs Phase 2 output is identical on all 15 shiqu builds. The full-hash narrowing (note A) is now in `SKILL.md`, the references and the plan. |
| 2 | CLI `record` with Studio's rules; refuses PASS without evidence; command variant with an evidence trace | complete | **S1:** exits 0 and 3, PASS row and FAIL row ("Command exited with code 3"), trace files written, root VALID. **S2:** "PASS requires evidence", exit 1, `RUNS.md` unchanged. The shared append path and the Phase 1 spot-checks still apply, since Phase 2 doesn't touch the record code. |
| 3 | `validate` warns on a stale `TEST_MANAGER_SKILL_PATH` | complete | **S4:** VALID plus a warning naming `/nonexistent/test-manager`. **Note B is fixed (4bd2f23):** a dangling `.env.local` symlink now gives VALID plus "must be a regular non-symlink file". |
| 4 | Existing roots, including shiqu, validate unchanged with the same per-build results | complete | **Old 990ddd8 vs new 2507bac on shiqu:** <ul><li>valid, errors, warnings, counts: identical</li><li>unscoped root gate: NOT_READY / NOT_READY</li><li>`validate` and `status` text: identical</li><li>status JSON: identical apart from the new `gateExcludedSuites` (`[]`) and `releases` (`[]`)</li><li>all 15 Build strings: per-case result, runId and historical identical, DIFFS=[]</li><li>additions: only `notCounted` and the suffixed-request warning</li></ul>shiqu has 5 ACTIVE suites and 1 PLANNED, none COMPLETE or RETIRED, and no `RELEASES.md`. |
| 5 | Validated release record in optional `RELEASES.md`; gate computed from its scope without `--case` | complete | **Code:** `parseReleases`, `releaseScope`, `releaseStatus` and `status --release`. **S5:** step 1 shows C001 PASS in scope, C002 out of scope with its reason, gate PASS. Step 2 shows C002 FAIL with the waiver beside it, gate REVIEW (not PASS), `unresolved` empty. `status --write` adds the "- Release 1.0: …" line. **S6** and my error-prone checks all return INVALID with the right message for: <ul><li>unknown target</li><li>GO with Decided at "—"</li><li>duplicate target</li><li>waiver naming an unknown Case</li><li>wrong table header</li><li>bad schema</li><li>MAYBE scope with an empty reason</li><li>duplicate release</li><li>GO with an UNASSIGNED owner</li><li>Decided at "yesterday"</li><li>waiver missing Impact</li><li>missing Candidate label</li><li>symlinked `RELEASES.md`</li></ul>Extra labels and sections stay VALID. A GO with an unresolved Case warns. Runs executed after Decided at are flagged `afterDecision`. Combining `--release` with `--build` or `--write`, or naming an unknown release, exits 1. The 990ddd8 helper reads a root with `RELEASES.md` as VALID with an "unrecognized root file" warning. |
| 6 | Assign or unassign a Case without moving suites or changing IDs; reassignment keeps runs | complete | I moved GATES-C002 from release 1.0 to a new release "Sprint 42 (2026-12)" by editing scope rows only. In 1.0, C002 became unassigned. In Sprint 42 it is in scope with its original run R1 (FAIL). `RUNS.md` and `CASES.md` are byte-identical before and after. A Case row overrides its suite row (tested). Retiring a Case listed IN keeps the root VALID, warns, and lists the Case under "Retired (skipped)". |
| 7 | Root summary no longer stuck at NOT_READY from closed or excluded suites; per-release `STATUS.md` lines | complete (see note 1) | **S7:** a `legacy` suite with a never-run READY P0 Case gives a root gate of PASS (`gateExcludedSuites` `['legacy']`) when the suite is COMPLETE or RETIRED. It gives NOT_READY when the suite is ACTIVE or PLANNED. `STATUS.md` has one release line per release plus a footer saying closed suites are excluded. `candidateStatus` still uses the scoped gate, which is why criterion 4's per-build results are unchanged. |
| 8 | Studio release view; Studio can't record a decision or waiver | complete | **Studio on the S5 root:** `/api/state` without a token returns 401. With the token, `releases` carries candidate, decision, owner, gate, cases with results, reasons and waivers, excluded rows and residual risk. POST to `/api/release`, `/api/releases`, `/api/waiver` and `/api/decision` all return 404. `RELEASES.md` is unchanged, and the only routes are GET assets/state and POST `/api/case` and `/api/run`. Server binds to 127.0.0.1. **In-app browser, Releases tab:** shows candidate, gate REVIEW, decision UNDECIDED, owner, in-scope rows with results and the waiver (impact, expiry, owner), the out-of-scope `LEGACY-C001` with its reason, the not-counted run and the residual risk. The tab contains no button, input, form or textarea. A reason containing `<img onerror>` rendered as escaped text, with 0 `img` elements created. |
| G | Genericity constraint | complete | **Exact matching for non-hex identifiers:** `1.2.3`, `sha256:…`, `20261126-rc1`, `4521` and `v2.4.0` each match exactly. `1.2`, `2.4.0`, `sha256:9f86d08` and `2026112601` stay NOT_RUN, with no `notCounted` entries and no commit warnings. **Release with no version control:** "春季里程碑 / Spring milestone", candidate `v2.4.0`, owner 王芳, an extra "Deployment target" label and a hardware waiver validated, and `--release` rendered it. **No project-specific terms:** no shiqu, pnpm, GitHub or CI references in the helper or `conventions.md` (`.gitignore` is the only Git mention). The docs describe a release as a version, deployment, milestone or sprint, and a build as a version, digest, build number or commit. |

### Plan checkboxes
- **Phase 1:** all evidenced (previous VR, re-confirmed by S1–S4 above).
- **Phase 2 helper, Studio and UI:** confirmed in the diff and behaviour above.
- **Phase 2 tests:** the five new tests cover the release record, validation and retirement, the closed-suite root gate, generic builds (including an all-digit short hash still counting toward a full-hash request), and Studio read-only with no write route.
- **Demo fixture:** writes `RELEASES.md`; `demo-fixture.test.mjs` passes inside `npm test`.
- **Living docs:** the three files are updated with only the intended hunks, and the Case example is intact against base.
- **shiqu probe:** reproduced above.
- **E2E S1–S8:** I re-ran all eight. S8 used both the API and the in-app browser.
- **Older-helper check:** reproduced.
- **Installed unit:** `~/.agents/skills/test-manager` points to the repo's `skills/test-manager`, and `~/.codex/plugins/cache/personal` is empty.

### Notes (non-blocking)
1. **Criterion 7 behaves as the criterion's resolved wording says.** An ACTIVE suite that a release excludes still holds the root gate line at NOT_READY. That release's own `STATUS.md` line shows its scoped gate. If the user expected the root line itself to clear, that needs a new decision.
2. **REQ bookkeeping:** at 2507bac the four stored-format checkboxes in the REQ are still `[ ]`. The in-scope four are `[x]`.
3. **No Phase 2 review record:** the plan's "CR passed" entry covers only Phase 1. No CR record is persisted for 1d7827a or 2507bac.
4. **Minor validation and heuristic gaps:**
   - Decided at is checked by format only, so `2026-13-45` would be accepted.
   - A build label that happens to be 7 or more hex characters including a letter (for example `cafe123`) is read as a commit.

VR passed: all acceptance criteria complete
