# E2E: Release Sign-off CLI

Run in a disposable workspace with the repository's `skills/test-manager/scripts/test-manager.mjs`.
Initial condition for all scenarios: `init`, then `create-suite gates`, with two READY cases
`GATES-C001` (P0) and `GATES-C002` (P1).

## S1 — Command run records a gate result with evidence

1. Run `record GATES-C001 --environment local --build <full-hash> --data fixtures --executor ci -- node -e "console.log('ok')"`.
2. Run `record GATES-C002 --environment local --build <full-hash> --data fixtures --executor ci -- node -e "process.exit(3)"`.

Expected: the first appends a PASS row and the second a FAIL row with reason `Command exited with
code 3`. `record` exits 0 and 3 respectively, and each run has a trace file at `gates/evidence/<run-id>/<run-id>_<case>_trace.md` containing the
command and exit status, and `validate` reports `VALID`.

## S2 — PASS without evidence is refused

1. Run `record GATES-C002 --result PASS --environment local --build <full-hash> --data fixtures --executor me`.

Expected: non-zero exit with an evidence error, and `gates/RUNS.md` is byte-for-byte unchanged.

## S3 — Short hash matches, dirty build is named but not counted

1. Append (via `record --result PASS --evidence <suite-relative file>`) a PASS for `GATES-C001` on
   `<short-hash>` and a PASS for `GATES-C002` on `<short-hash> + working tree`.
2. Run `status --build <full-hash> --json`.

Expected: `GATES-C001` is PASS (the latest matching run, recorded on the short hash), and
`GATES-C002` is FAIL (its clean full-hash run). The dirty run is listed under `notCounted` by
Run ID. `status --build "<short-hash> + working tree"` still shows
that exact run and warns that the build is not a clean commit.

## S4 — Stale Studio path is reported

1. Replace `.env.local` with `TEST_MANAGER_SKILL_PATH=/nonexistent/test-manager`.
2. Run `validate`.

Expected: output is `VALID`, with a warning naming `/nonexistent/test-manager`.
