# Plan: Release Sign-off in Test Manager

REQ: [req-release-signoff](../../../../reqs/2026/11/26/req-release-signoff.md)

Story Git base: `990ddd847d7ccb594c41f67ef0c92dd42d23e9df`. At entry the working tree already had
unrelated edits in `skills/test-manager/SKILL.md`, `scripts/test-manager.mjs`, and
`tests/test-manager.test.mjs` (English non-ready Runner Prompt, description and boundary wording).
They are outside this story and stay unstaged; story commits stage only story hunks.

## Scope of this run

Build the four "Without stored-format changes" criteria. The four "Needs a stored-format decision"
criteria stay blocked on REQ Blocking Question 1. That decision is the user's (persisted format,
existing data), and the REQ recommends making it only after one real shiqu sign-off with the
workaround. Nothing in this plan adds a file, field, or directory to the stored format.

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
- Installed unit: `~/.agents/skills/test-manager` is a standalone symlink to the source. No
  `project-manager@personal` Codex plugin is installed, so there's nothing to refresh.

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
- No one-way change: no stored format, schema, or existing row changes. `record` only appends rows
  that pass the existing validator.
