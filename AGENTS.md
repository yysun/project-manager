# Repository Instructions

## Agent Plugin packaging

- The repository root is the single Agent Plugins 1.0 package and source of truth for the canonical
  `skills/project-manager/`, `skills/test-manager/`, and `skills/brd-writer/` installable skills.
- Do not recreate `dist/plugin/`, `plugins/project-manager/`, or a repository-local Codex marketplace;
  duplicate skill identities and generated package copies have undefined precedence.
- Develop and test the complete local plugin as `project-manager@personal`, with the personal
  marketplace source pointing at the repository root. Do not also install or symlink
  `skills/project-manager/`, `skills/test-manager/`, or `skills/brd-writer/` into the user skill directory while that
  plugin is enabled; the plugin-owned `project-manager:project-manager`,
  `project-manager:test-manager`, and `project-manager:brd-writer` identities are the canonical
  development surface while the plugin is enabled. For a standalone Test Manager setup,
  keep the bundle uninstalled and link only the canonical `skills/test-manager/` directory
  into the user’s shared agent skills directory. Verify discovery from a fresh task.
- Codex materializes the local plugin into its managed cache. After rebuilding or changing any
  plugin-packaged file in a plugin installation, refresh the complete installation with
  `codex plugin add project-manager@personal --json`, then use a new task to test the refreshed
  skills, MCP server, and App. Never symlink or edit the managed cache directly.
- After an edit that affects `skills/project-manager/` or the MCP App runtime, run
  `npm run build:plugin` and commit the generated root `bin/` and `ui/` directories. After changing
  plugin release metadata or `src/version.ts`, run the complete `npm run build` so the standalone
  Project Manager Studio artifacts also carry the new version.
- `plugin.json` is the canonical release version. Change it only with
  `npm run release:version -- <semver>` so the skill and MCP App runtime stay synchronized.
- After any edit that could affect an installed plugin or standalone skill, sync the complete
  affected installable unit before considering the work complete: use the repository root for the
  plugin and the complete applicable `skills/project-manager/`, `skills/test-manager/`, or `skills/brd-writer/` directory
  for a skill-only installation. Sync after rebuilding so the installed copy includes current
  generated artifacts. A verified standalone symlink already exposes the complete source skill.
  Preserve the selected installation mode. Never sync only the edited files or modify cache snapshots directly.
- Keep Test Manager's default managed root at `<cwd>/.tests`, preserve case design state separately
  from execution result, keep `RUNS.md` append-only, and never create PASS without a
  validator-compliant evidence-backed Run.
- Keep Test Manager Studio loopback-only and token-protected for every API read and write.
- Validate the root package, run the complete test suite, run both skill quick validators, and run
  the temporary-workspace Test Manager Studio/API smoke test before considering affected work complete.
