# Release Sign-off in Test Manager

## Problem

A maintainer wants to decide go/no-go for a release from one Test Manager view: what the release
promises, what was checked on the exact candidate build, what failed, what was waived, and what risk
remains. Test Manager has per-build status (`status --build`), immutable runs, and a gate indicator,
but no release concept. Setting up the shiqu 0.18 sign-off (`shiqu-docker/.tests`, 2026-11-26)
needed these workarounds:

- **No release record.** Scope, results snapshot, waivers, residual risk, and the decision are free
  text in a `release-0-18/SUITE.md` section that the validator never reads. The scope is repeated as 16
  `--case` flags in a copied command, and nothing checks that the two lists agree.
- **No release assignment.** Reader-visible changes whose release isn't decided yet (0.17.1 or 0.18)
  sit in a `changes` suite with a free-text `Target Release: UNPLANNED` label. Moving a Case between
  suites would change its ID and orphan its runs, so the label is the only safe option. Nothing
  validates it or uses it to compute scope.
- **The root gate never clears.** Unscoped `status` counts every suite and every build, and it ignores
  suite `state`. A historical suite with 30 never-run P0/P1 Cases keeps the root `STATUS.md` at
  `NOT_READY` permanently, so the root summary can't be used for any release.
- **Build identity is an exact string.** Existing runs record `cd412ed6`,
  `6c791fa60f121c0d1640cfe8c02bcd9001f79a4f`, and `cd412ed6 + working tree`. These don't match each
  other in `status --build`, and nothing warns when a run that a decision depends on was made on a
  dirty working tree.
- **Automated gates need hand-written rows.** Recording `pnpm release:check` or `pnpm test:full` as a
  Run means writing a ledger row by hand. Studio has a form; the CLI has no append command.
- **A stale Studio path goes unnoticed.** `.env.local` pointed `TEST_MANAGER_SKILL_PATH` at a removed
  plugin cache path, and `validate` still reported `VALID`.

## Outcome

A maintainer can open one release view, or run one command, for a named release and candidate build,
and see:

- the release scope with the reason each Case is included or excluded;
- each in-scope Case's result on that build;
- failures, waivers, residual risk, and the recorded decision.

Every part of that view is validated against Cases and Runs, not maintained by hand in two places.

## Acceptance Criteria

### Without stored-format changes

- [x] `status --build` matches a run whose Build is a hex prefix of, or equal to, the requested commit
  hash. It reports runs whose Build carries a dirty or modified suffix as not counting toward the
  candidate, and names them.
- [x] A CLI command appends a validated Run row (same rules as the Studio form) and refuses PASS
  without evidence. A variant runs a given command and records PASS or FAIL from its exit code, with a
  short evidence summary under the suite's `evidence/<run-id>/`.
- [x] `validate` warns when `.env.local` names a `TEST_MANAGER_SKILL_PATH` that does not exist.
- [x] Existing roots, including shiqu's current `.tests`, validate unchanged and produce the same
  per-build results.

### Needs a stored-format decision (see Blocking Questions)

- [x] A release has a validated record in an optional root `RELEASES.md` holding the candidate build, scope (Case IDs with reasons),
  waivers (Case, reason, impact, expiry, decision owner), residual risk, and decision. The
  helper computes the candidate gate from that scope without repeated `--case` flags.
- [x] A Case can be assigned to a release, or left unassigned, without moving suites or changing its
  ID. Assigning means listing it, or its suite, in that release's scope. Reassigning it keeps its
  runs.
- [x] The root summary no longer reports a permanent `NOT_READY` caused only by suites that a
  release scope excludes or that are `COMPLETE`/`RETIRED`. The root gate ignores `COMPLETE` and
  `RETIRED` suites, and `STATUS.md` adds one gate line per release computed from that release's
  scope and candidate.
- [x] Studio shows the release view: candidate, scope, per-Case result on the candidate, waivers, and
  decision. Studio can't record a decision or a waiver on its own.

## Constraints

- `RUNS.md` stays append-only. PASS still requires an evidence-backed, validator-compliant Run.
  A waiver never turns a result into PASS; it stays visible next to the result.
- The gate indicator remains calculated evidence, not approval. Only the recorded decision by the
  named decision owner approves a release.
- Existing v1 roots keep validating. Any new file or field must be optional for roots that don't use
  releases.
- Test Manager core stays product-neutral: no release workflow, CI provider, or tag convention of a
  specific project.
- Studio stays loopback-only and token-protected.
- Test Manager stays generic for every kind of project. Products may be services, libraries, apps,
  documents, data pipelines, or hardware, and may or may not use version control.
  - A release is any named delivery decision: a version, deployment, milestone, or sprint.
  - A build is any identifier: a version, image digest, build number, or commit. Commit-prefix
    matching applies only to recognisable hex commits; every other identifier matches exactly.
  - Release names, scope reasons, waivers, and residual risk are free text. Neither the record nor
    the docs assume a VCS, CI system, package manager, or artifact type.

## Non-Goals

- Running CI, building installers, or creating tags or GitHub releases.
- Importing results from external test reporters (JUnit and similar) beyond the exit-code variant above.
- Changing Case fields, result values, or the meaning of `DRAFT / READY / RETIRED`.

## Resolved Questions

Resolved by the user on 2026-11-26:

1. The stored format is decided now, not after a shiqu sign-off.
2. The release record lives in an optional root `RELEASES.md`, with one section per release.
3. Both: the root gate ignores `COMPLETE` and `RETIRED` suites, and `STATUS.md` adds per-release
   gate lines.

## Original Blocking Questions

1. **When should the stored format be decided?** The shiqu workaround (free-text record in a release
   suite, a `Target Release` label in a `changes` suite) is the reversible version of this feature. It
   hasn't been used for a real sign-off yet. Recommendation: build the criteria that need no
   format change now, run one shiqu sign-off (0.17.1 or 0.18) with the workaround, then decide the
   format based on what that sign-off needed.
2. **Where should the release record live?** As a reserved suite kind (for example
   `release-<version>` with no Cases), or as a new root-level file? The current directory contract
   allows only suites as root subdirectories.
3. **Should suite `state` affect the unscoped root gate?** Or should the root summary instead report
   per release?

## Changed Living Docs

- `skills/test-manager/SKILL.md` (State model and invariants, Studio)
- `skills/test-manager/references/conventions.md` (directory contract, run ledger, traceability)
- `skills/test-manager/references/execution-and-reporting.md` (exit gate and release recommendation)
