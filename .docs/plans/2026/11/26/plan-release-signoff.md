# Plan: Release Sign-off in Test Manager

REQ: [req-release-signoff](../../../../reqs/2026/11/26/req-release-signoff.md)

Story Git base: `990ddd847d7ccb594c41f67ef0c92dd42d23e9df`. At entry the working tree already had
unrelated edits in `skills/test-manager/SKILL.md`, `scripts/test-manager.mjs`, and
`tests/test-manager.test.mjs` (English non-ready Runner Prompt, description and boundary wording).
They are outside this story and stay unstaged; story commits stage only story hunks.

## Scope of this run

- **Phase 1 (done):** the four "Without stored-format changes" criteria. Milestones: `401694a`,
  `8057fce`, `4bd2f23`.
- **Phase 2:** the four stored-format criteria. On 2026-11-26 the user decided to settle the format
  now: an optional root `RELEASES.md`; the root gate ignores `COMPLETE`/`RETIRED` suites; and
  `STATUS.md` gets per-release gate lines. Mid-run the user also asked that Test Manager stay
  generic for all project types, and that is now a REQ constraint. Phase 2 adds one optional root
  file and changes no existing file's shape. This is a one-way change, approved by the user's
  decision.

## Decisions

- **Build matching (read-only, derived).** A requested build matches a run when the strings are
  equal, as today. In addition, when the request is a full 40-hex commit and the run's Build is a
  lowercase-normalised clean commit of 7–40 hex characters, a run whose hex is a prefix of, or
  equal to, the requested hash matches. This was narrowed from any 7–40 hex request after CR. It
  stops numeric build IDs such as `20261126` from counting toward `2026112601`. The direction is one-way, as the REQ states, so one request can never match two
  different commits. Pass the full commit hash for a release decision.
  A run whose Build starts with a matching 7–40 hex commit and then carries further text
  (`+worktree.…`, ` + working tree`, `+development`, …) doesn't count toward the candidate. Runs
  like this for in-scope Cases are listed under `notCounted`, for any hex request. When the requested build itself starts
  with a hex commit and carries a suffix, status warns that it doesn't identify a clean commit.
  Results only change for a root where one recorded clean hex Build is a prefix of another. That's
  the purpose of criterion 1, and shiqu has no such pair.
- **One append path.** Move Studio's `appendRun` validation and `safeCell` into `test-manager.mjs`
  as the single implementation, and export both. Studio keeps its exported `appendRun(root, payload)`
  signature and API and never accepts a client-supplied Run ID. The row is appended with an append
  write. On validation rollback, only this row is removed, so a concurrent writer's row isn't
  overwritten.
- **CLI `record`.** `record <case-id> --result … --environment … --build … --data … --executor …
  [--evidence …] [--issue …] [--executed-at …]` appends one row through the shared path. The suite
  is derived from the Case. `--evidence` is suite-relative, the same as in Studio. The command
  variant is `record <case-id> --environment … --build … --data … --executor … [--issue …] --
  <command> [args…]`:
  - Before spawning, it validates the root, the Case, the required fields, and the flags.
    `--result`, `--evidence`, or `--executed-at` combined with `--` is an error.
  - It runs the argv without a shell in the current directory and streams its output.
  - It records PASS on exit 0. Otherwise it records FAIL with reason `Command exited with code N`,
    unless `--issue` is given.
  - When the child ends from a signal (for example the user's Ctrl-C, or a crash), or the spawn
    fails, nothing is recorded and no directory is left behind. A signal exits with 128+n. Usage
    text states that a crashed gate isn't recorded.
  - After the child exits, it creates `<suite>/evidence/<run-id>/` with a non-recursive mkdir that
    fails if the directory exists. It writes `<run-id>_<case-id>_trace.md` there: the command, the
    working directory relative to the test root's workspace, start/end time, exit code, and the last
    40 lines of stdout and stderr. If the append is rejected, it removes only that directory.
  - Exit status: the recorded command's exit code (0 for PASS). Any refusal exits 1 with a
    `test-manager:` message on stderr, and recorded runs print `Recorded <run-id> <result>` on
    stdout, so callers can tell the two apart.
  - Without a shell, Windows can't launch `.cmd` shims such as `pnpm.cmd`. Call
    `cmd /c pnpm …` there. Every non-zero exit is recorded as FAIL, so triage should still separate
    environment failures from product failures.
- **Launcher config warning.** `inspectRoot` reads `.env.local` as data, using the launcher rules:
  - It warns when `.env.local` is a symlink, or when the key is missing, duplicated, empty, or
    not valid for the current platform's launcher: absolute or `~/` on macOS/Linux (`studio.sh`), and
    also `~\` and drive paths on Windows (`studio.cmd`).
  - It warns when `<path>/scripts/test-manager-studio.mjs` isn't a regular, non-symlink file.
  - A root without `.env.local` gets no warning, and validity is unchanged.
- **Compatibility probe acceptance.** Against shiqu, `valid`, `errors`, `counts`, and the gate
  indicator must be identical. For every distinct recorded Build string, each case's
  `result`/`runId`/`historical` must also be identical. Only new warnings and `notCounted` may be
  added.

## Tasks

- [x] Record story base and scope (this file).
- [x] `skills/test-manager/scripts/test-manager.mjs`: add commit-aware build matching to
  `candidateStatus`, plus `notCounted` and a suffixed-request warning in JSON and text output.
- [x] `skills/test-manager/scripts/test-manager.mjs`: move the run append (`safeCell`, rules, Run ID,
  atomic append, rollback, derived file refresh) into core. Add the `record` command with field
  flags and the `-- <command>` variant. Update usage.
- [x] `skills/test-manager/scripts/test-manager-studio.mjs`: delegate `appendRun` to core with no
  Run ID override.
- [x] `skills/test-manager/scripts/test-manager.mjs`: add the `.env.local` skill-path warning to
  `inspectRoot`.
- [x] `skills/test-manager/tests/test-manager.test.mjs`: cover the following.
  - Build matching: a short-hash run matches a full-hash request; a full-hash run doesn't match a
    short-hash request; `1` and `abc123` never prefix-match.
  - A suffixed run is named in `notCounted` and not counted. An exact suffixed request keeps its
    result and warns.
  - `record`:
    - PASS without evidence is refused.
    - A field append works.
    - The command variant records PASS or FAIL, writes the evidence file, and follows the exit-status
      rule.
    - Refusal happens before spawning, including `--result`, `--evidence`, or `--executed-at`
      combined with `--`.
    - A spawn failure or signal records nothing and leaves no directory.
  - Rollback removes only this run's own row.
  - `.env.local` warnings: missing path, symlink, duplicate key, empty value, relative path, valid
    path, and absent file.
- [x] Living docs: `SKILL.md` command list and release-decision invariant; `references/conventions.md`
  launcher config and Build identity in the run ledger; `references/execution-and-reporting.md`
  exit gate build matching and recording automated gates.
- [x] Compatibility probe: run the new helper read-only against `shiqu-docker/.tests` and the
  base-commit helper on the same root. Pass by the probe acceptance rule in Decisions.
- [x] E2E: execute `.docs/tests/test-release-signoff.md` in a temporary workspace.
- [x] Installed unit: confirm `~/.agents/skills/test-manager` is still the standalone symlink to the
  source, and refresh `project-manager@personal` if a Codex plugin installation exists.

## Progress

- Milestone `401694a`: build matching, `record`, shared append path, `.env.local` warning, tests,
  living docs. Verified with Test Manager suites on the staged tree (23/23) and the shiqu
  compatibility probe (all 15 recorded Build strings identical; only `notCounted` and suffixed-request
  warnings added).
- Milestone `8057fce`: prefix matching now counts only for full 40-hex requests (CR finding).
- After VR: a dangling-symlink `.env.local` now warns as well.
- CR passed (independent reviewer, 2 rounds). VR is incomplete: the four in-scope criteria are
  complete, and the four stored-format criteria are blocked on REQ Blocking Question 1. DD and GC
  wait for that decision.
- Phase 2 verification:
  - Test Manager suites pass (28/28).
  - The shiqu probe is identical, including the unscoped root gate (`NOT_READY`, no excluded
    suites, no releases).
  - The base-commit helper reads a root with `RELEASES.md` as VALID with an "unrecognized root
    file" warning.
  - E2E S5–S8 pass. S8 was checked in the in-app browser: no controls in the Releases tab, and
    `POST /api/release` returns 404.
- Phase 2 milestones: `1d7827a`, plus `2507bac` with the CR fixes: the Case example was restored
  after the Release records section was misplaced, duplicate labels/sections and a dangling
  `RELEASES.md` became errors, and the release-only warnings were narrowed.
- Phase 2 CR passed (independent reviewer, 2 rounds). VR passed: all eight criteria plus the
  genericity constraint.
- Installed unit: `~/.agents/skills/test-manager` is a standalone symlink to the source. No
  `project-manager@personal` Codex plugin is installed, so there's nothing to refresh.

## Phase 2 decisions

- **Generic build identity.** Prefix counting still needs a full 40-hex request, and run Builds of
  7–40 hex still prefix-match it. A *request* that isn't a full hash is read as a commit only when
  its hex token contains a letter `a–f`. Date, version, and build-number requests such as
  `20261126`, `20261126-rc1`, or `1.2.3` therefore match exactly and list no "not counted" runs.
  They don't trigger the modified-build warning either. Image digests (`sha256:…`) and versions
  aren't hex tokens, so they always match exactly.
- **`RELEASES.md` (optional, authoritative, human/agent authored).** Format:

  ```markdown
  ---
  schema: test-manager/releases/v1
  ---

  # Releases

  ## <release name>

  - Candidate: <build identifier | UNDEFINED>
  - Decision owner: <name | UNASSIGNED>
  - Decision: UNDECIDED | GO | NO_GO
  - Decided at: <YYYY-MM-DD | RFC 3339 UTC | —>

  ### Scope

  | Target | Scope | Reason |
  | ------ | ----- | ------ |
  | <suite-slug or Case ID> | IN / OUT | <why> |

  ### Waivers

  | Case ID | Reason | Impact | Expiry | Decision owner |
  | ------- | ------ | ------ | ------ | -------------- |

  ### Residual risk

  - <free text>
  ```

  - **Validation (errors make the root invalid; a root without the file is unaffected):**
    - The file is a regular non-symlink file with the schema above.
    - Release names are non-empty, unique, and contain no `|`.
    - All four labels are present, and Decision is one of the three values.
    - GO or NO_GO needs a meaningful Candidate and Decision owner, plus a date in Decided at.
    - Each scope Target is an existing suite slug or Case ID, appears once, uses IN or OUT, and has a
      meaningful Reason.
    - Each waiver names an existing Case, with all fields meaningful and at most one waiver per Case.
    - Lifecycle changes after writing stay **warnings**, so a decided record never has to be
      rewritten. That covers a RETIRED Case listed IN, which is skipped and listed as retired, and a
      waiver on a Case that is no longer in effective scope.
    - Extra `- Label:` lines and unknown `###` sections are kept and ignored, so projects can add
      tags, artifact digests, links, or pending-decision lists. Labels, `IN`/`OUT`, and decision
      values are English tokens; every value is free text in any language.
  - **Effective scope:** a Case row overrides its suite's row; RETIRED Cases in an included suite
    are skipped. A Case with no row is unassigned. Assigning or reassigning a Case means editing
    rows, so Case IDs and runs never move.
  - **Release status (derived, read-only):** for in-scope Cases, `candidateStatus(report,
    candidate, inScopeIds)`. With no candidate or an empty scope, every in-scope Case is NOT_RUN
    and the gate is UNKNOWN. Each entry carries its scope reason and any waiver. A waiver never
    changes a result or the gate. `unresolved` lists in-scope Cases that aren't PASS and have no
    waiver. Out-of-scope Cases are listed with their reasons. `unassigned` lists non-retired Cases
    without a row, and `retired` lists in-scope rows skipped because the Case was retired.
    `notCounted` is passed through.
  - **Decision checks (warnings, derived):**
    - A GO with `unresolved` Cases gives a warning.
    - For a GO or NO_GO, any counted candidate run executed after Decided at is flagged as
      `afterDecision` on its Case, with a warning. Times compare as RFC 3339; a date-only value
      compares by date.
- **CLI:** `status --release <name> [--json] [--root]` is read-only and is rejected together with
  `--build`, `--case`, or `--write`. An unknown release is an error.
- **Root gate:** `rootGateIndicator(report)` evaluates only suites that aren't COMPLETE or RETIRED,
  with their own counts. JSON output adds `gateExcludedSuites` (the slugs left out) next to the
  root-wide counts, so the different sets are explicit. `RELEASES.md` joins `ROOT_OPTIONAL_FILES`. It replaces `gateIndicator(report)` in `STATUS.md`, plain `status`, the
  JSON output, and the Studio aggregate. `candidateStatus` still uses `gateIndicator` on its own
  scope, so `status --build` per-build results don't change.
- **Older helpers:** an older helper reads a root with `RELEASES.md` as VALID, with an
  "unrecognized root file" warning. Its `status --write` rewrites `STATUS.md` without release lines
  and with the old root gate. That's acceptable, because `STATUS.md` is derived. The docs say so,
  and the base-commit helper is checked once.
- **`STATUS.md`:** after the gate line, one line per release: `- Release <name>: <gate> on
  <candidate> · decision <DECISION>`. The footer says the root gate excludes COMPLETE and RETIRED
  suites.
- **Studio:** a read-only **Releases** tab driven by `statePayload().releases`. It shows the
  candidate, decision, owner, decided-at, gate, the in-scope table (Case, suite, result, run,
  reason, waiver), the out-of-scope table, not-counted runs, the unresolved list, and residual risk.
  Without `RELEASES.md` it shows an empty state that names the file. No API route writes
  `RELEASES.md`, so decisions and waivers are recorded only by editing the authoritative file. The
  Suite filter doesn't apply to this tab.
- **Not added:** no `create-release` command and no `init` template. The documented format is
  enough, so the file stays optional and appears only for projects that use it.

## Phase 2 tasks

- [x] `skills/test-manager/scripts/test-manager.mjs`: the generic request rule (the letter
  rule applies only to requests that aren't a full 40-hex hash; run Builds of 7–40 hex keep
  prefix-matching a full-hash request), `RELEASES.md` parsing and validation in `inspectRoot`, `releaseStatus`,
  `rootGateIndicator`, per-release `STATUS.md` lines, and `status --release`; update usage.
- [x] `skills/test-manager/scripts/test-manager-studio.mjs`: add `releases` to `statePayload`, use
  the root gate.
- [x] `skills/test-manager/ui/studio.html`, `studio.js`, `studio.css`: the read-only Releases tab.
- [x] Tests (`skills/test-manager/tests/test-manager.test.mjs`):
  - Release validation errors. Retiring a Case listed IN or waived by a decided release keeps the
    root valid, with a warning.
  - GO with unresolved Cases warns, and a run after Decided at is flagged.
  - The unassigned list.
  - Effective scope, including the override, retired skipping, and unassigned Cases.
  - Waivers that stay visible without changing a result.
  - Unresolved Cases, no candidate, and empty scope.
  - `status --release` text and JSON, plus refused flag combinations.
  - `STATUS.md` release lines.
  - The root gate ignoring COMPLETE/RETIRED suites.
  - Date-style builds staying exact-only, and an all-digit short-hash run still counting toward a
    full-hash request.
  - Studio state including releases, and no write route.
- [x] Demo fixture `tests/test-manager/create-browser-fixture.mjs`: add a `RELEASES.md` so the tab
  has data, keeping `demo-fixture.test.mjs` green.
- [x] Living docs: `SKILL.md`, `references/conventions.md`, `references/execution-and-reporting.md`.
  Cover the generic wording, `RELEASES.md` authority and format, the release decision flow, the
  root gate rule, and the Studio Releases tab.
- [x] Compatibility probe on shiqu: same acceptance rule as phase 1, with the unscoped root gate
  also identical (shiqu has no COMPLETE/RETIRED suites).
- [x] E2E: run the phase 2 scenarios in `.docs/tests/test-release-signoff.md`, including the Studio
  Releases tab in the in-app browser.
- [x] Older-helper check: the base-commit helper validates a root that has `RELEASES.md`.
- [x] Installed unit: recheck the standalone symlink and the Codex plugin cache.

## Validation

- `npm run check:syntax`, `npm test` (builds and runs all PM and TM suites), `npm run test:e2e:tm`.
- `python3 ~/.codex/skills/.system/skill-creator/scripts/quick_validate.py` for
  `skills/project-manager` and `skills/test-manager`.
- The compatibility probe above.

## Risks

- Prefix matching could pull a different commit's run into a candidate. This is mitigated by the
  7-character minimum on both sides, one-way prefix matching, and matching only clean hex Builds.
- Command output in evidence may contain secrets, and `.tests` is usually committed. Only a 40-line
  tail and a relative working directory are kept. `record` usage and `SKILL.md` state that the tail
  is written under `.tests`.
- Phase 1 makes no one-way change. Phase 2 adds `RELEASES.md` (`test-manager/releases/v1`), a
  one-way format change the user approved on 2026-11-26. It's optional, existing roots are
  unaffected, and older helpers only warn.
- Most likely phase 2 failure: a real sign-off needs a field the record can't express. The early
  signal is free text piling up in ignored sections. Extra labels and sections are kept, so this
  costs no data.
