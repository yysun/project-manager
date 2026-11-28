// Responsibility: verify managed-root invariants, launcher behavior, Studio APIs, and run history.
// Test isolation: every fixture uses a disposable temporary workspace removed after the suite.
// Recent change: keep Runner Prompt behavior project-owned and reject profile-specific CLI policy.

import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { once } from "node:events";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  buildRunnerPrompt,
  createSuite,
  initialize,
  inspectRoot,
  launcherConfigWarnings,
  loadRunnerPromptTemplate,
  portableSkillPath,
} from "../scripts/test-manager.mjs";
import {
  appendRun,
  startStudio,
  statePayload,
  updateCase,
} from "../scripts/test-manager-studio.mjs";
import {
  barGeometry,
  datePercent,
  dayDiff,
  rangeDays,
  rangeContains,
  timelineContentWidth,
  timelineLayout,
  timelineMarkers,
  timelineRange,
  timelineScaleTicks,
} from "../ui/timeline-model.mjs";

const tempRoots = [];
const managerScript = fileURLToPath(
  new URL("../scripts/test-manager.mjs", import.meta.url),
);
const studioHtml = fileURLToPath(new URL("../ui/studio.html", import.meta.url));

function treeSnapshot(root, current = root) {
  return Object.fromEntries(
    readdirSync(current, { withFileTypes: true }).flatMap((entry) => {
      const path = join(current, entry.name);
      if (entry.isDirectory()) return Object.entries(treeSnapshot(root, path));
      return [[path.slice(root.length + 1), readFileSync(path, "utf8")]];
    }),
  );
}

function fixture() {
  const workspace = mkdtempSync(join(tmpdir(), "test-manager-test-"));
  tempRoots.push(workspace);
  const root = join(workspace, ".tests");
  initialize(root, "Fixture Testing");
  createSuite(root, "checkout", "Checkout");
  return { workspace, root, suite: join(root, "checkout") };
}

function setSuitePlan(suite, plannedStart, plannedEnd) {
  const path = join(suite, "SUITE.md");
  let content = readFileSync(path, "utf8");
  if (/^planned_start:.*$/m.test(content)) {
    content = content.replace(
      /^planned_start:.*$/m,
      `planned_start: ${plannedStart}`,
    );
  } else {
    content = content.replace(
      /^owner:.*$/m,
      (owner) => `${owner}\nplanned_start: ${plannedStart}`,
    );
  }
  if (/^planned_end:.*$/m.test(content)) {
    content = content.replace(/^planned_end:.*$/m, `planned_end: ${plannedEnd}`);
  } else {
    content = content.replace(
      /^planned_start:.*$/m,
      (start) => `${start}\nplanned_end: ${plannedEnd}`,
    );
  }
  writeFileSync(path, content, "utf8");
}

function readyCase() {
  return `# Checkout Test Cases

## CHECKOUT-C001 — Submit a valid payment

- State: READY
- Priority: P0
- Type: BUSINESS_E2E
- Requirement / Risk: PAY-R01
- Automation: AI_BROWSER
- Owner: QA
- Planned Start: 2026-08-28
- Planned End: 2026-08-29

### Objective

Prove that an authorized payment creates one order and one payment fact.

### Preconditions

- A clean cart and approved test account exist.

### Test Data

- PAY-D01

### Runner Instructions

- Use /browser to open the prepared checkout UI.
- Complete the payment through visible controls; stop before retrying an uncertain submission.

### Expected Outcome

- The order persists and reconciles from a second view.

### Negative Assertions

- No duplicate charge or orphan order exists.

### Evidence Required

- Before, after, order ID, payment ID, and reconciliation evidence.
`;
}

function draftCase() {
  return `# Checkout Test Cases

## CHECKOUT-C001 — Incomplete draft

- State: DRAFT
- Priority: P1
- Type: BUSINESS_E2E
- Requirement / Risk: UNDEFINED
- Automation: MANUAL
- Owner: UNASSIGNED
- Planned Start: UNPLANNED
- Planned End: UNPLANNED

### Objective

UNDEFINED
`;
}

test.after(() => {
  for (const root of tempRoots) rmSync(root, { recursive: true, force: true });
});

test("initializes a valid folder-native test root and suite", () => {
  const { root } = fixture();
  const report = inspectRoot(root);
  assert.equal(report.valid, true);
  assert.deepEqual(report.warnings, []);
  assert.equal(report.counts.suites, 1);
  assert.equal(report.counts.cases, 0);
  const suiteCharter = readFileSync(join(root, "checkout", "SUITE.md"), "utf8");
  assert.match(suiteCharter, /^planned_start: UNPLANNED$/m);
  assert.match(suiteCharter, /^planned_end: UNPLANNED$/m);
  assert.match(
    readFileSync(join(root, "SUITES.md"), "utf8"),
    /\| checkout \| Checkout \|/,
  );
  assert.equal(existsSync(join(root, "studio.sh")), true);
  assert.equal(existsSync(join(root, "studio.cmd")), true);
  assert.equal(existsSync(join(root, "RUNNER_PROMPT.md")), true);
  assert.deepEqual(readdirSync(root).sort(), [
    ".env.local",
    ".gitignore",
    "RUNNER_PROMPT.md",
    "STATUS.md",
    "SUITES.md",
    "TESTING.md",
    "checkout",
    "studio.cmd",
    "studio.sh",
  ]);
  assert.match(
    readFileSync(join(root, "RUNNER_PROMPT.md"), "utf8"),
    /\{\{Runner Instructions \| unbullet\}\}/,
  );
  assert.equal(statSync(join(root, "studio.sh")).mode & 0o777, 0o755);
  assert.equal(
    readFileSync(join(root, ".gitignore"), "utf8"),
    "/.env.local\n",
  );
  const config = readFileSync(join(root, ".env.local"), "utf8");
  assert.match(config, /^TEST_MANAGER_SKILL_PATH=.+\n$/);
  const configuredSkillPath = config
    .trim()
    .slice("TEST_MANAGER_SKILL_PATH=".length);
  assert.equal(
    configuredSkillPath.startsWith("~/") || isAbsolute(configuredSkillPath),
    true,
  );

  const syntheticHome = join(tmpdir(), "test-manager-home");
  assert.equal(
    portableSkillPath(
      join(syntheticHome, ".codex", "skills", "test-manager"),
      syntheticHome,
    ),
    "~/.codex/skills/test-manager",
  );
  const outsideHome = dirname(syntheticHome);
  assert.equal(portableSkillPath(outsideHome, syntheticHome), outsideHome);

  const launch = spawnSync(join(root, "studio.sh"), ["--help"], {
    encoding: "utf8",
  });
  assert.equal(launch.status, 0, launch.stderr);
  assert.match(launch.stdout, /Usage: test-manager-studio\.mjs/);

  const absoluteSkillPath = configuredSkillPath.startsWith("~/")
    ? resolve(homedir(), configuredSkillPath.slice(2))
    : configuredSkillPath;
  writeFileSync(
    join(root, ".env.local"),
    `TEST_MANAGER_SKILL_PATH=~/${basename(absoluteSkillPath)}\n`,
    "utf8",
  );
  const homeRelativeLaunch = spawnSync(join(root, "studio.sh"), ["--help"], {
    encoding: "utf8",
    env: { ...process.env, HOME: dirname(absoluteSkillPath) },
  });
  assert.equal(homeRelativeLaunch.status, 0, homeRelativeLaunch.stderr);
  assert.match(
    homeRelativeLaunch.stdout,
    /Usage: test-manager-studio\.mjs/,
  );

  const invalidHomeLaunch = spawnSync(join(root, "studio.sh"), ["--help"], {
    encoding: "utf8",
    env: { ...process.env, HOME: "relative/home" },
  });
  assert.equal(invalidHomeLaunch.status, 2);
  assert.match(invalidHomeLaunch.stderr, /HOME must be absolute/);

  writeFileSync(
    join(root, ".env.local"),
    "TEST_MANAGER_SKILL_PATH=relative/skill\n",
    "utf8",
  );
  const relativeLaunch = spawnSync(join(root, "studio.sh"), ["--help"], {
    encoding: "utf8",
  });
  assert.equal(relativeLaunch.status, 2);
  assert.match(relativeLaunch.stderr, /must be absolute or start with ~\//);

  const windowsLauncher = readFileSync(join(root, "studio.cmd"), "utf8");
  assert.match(windowsLauncher, /USERPROFILE/);
  assert.ok(
    windowsLauncher.includes(
      'set "TEST_MANAGER_SKILL_PATH=%USERPROFILE%\\%TEST_MANAGER_SKILL_PATH:~2%"',
    ),
  );
});

test("validates optional Suite plan dates and projects them into Studio state", () => {
  const { root, suite } = fixture();
  const charter = join(suite, "SUITE.md");
  writeFileSync(
    charter,
    readFileSync(charter, "utf8").replace(/^planned_(?:start|end):.*\n/gm, ""),
    "utf8",
  );
  let report = inspectRoot(root);
  assert.equal(report.valid, true, report.errors.join("\n"));
  assert.equal(statePayload(root).suites[0].plannedStart, null);
  assert.equal(statePayload(root).suites[0].plannedEnd, null);

  setSuitePlan(suite, "2026-08-25", "2026-09-12");
  report = inspectRoot(root);
  assert.equal(report.valid, true, report.errors.join("\n"));
  assert.equal(report.suites[0].meta.planned_start, "2026-08-25");
  assert.equal(report.suites[0].meta.planned_end, "2026-09-12");
  assert.deepEqual(
    {
      plannedStart: statePayload(root).suites[0].plannedStart,
      plannedEnd: statePayload(root).suites[0].plannedEnd,
    },
    { plannedStart: "2026-08-25", plannedEnd: "2026-09-12" },
  );

  setSuitePlan(suite, "2026-09-12", "2026-08-25");
  report = inspectRoot(root);
  assert.equal(report.valid, false);
  assert.match(report.errors.join("\n"), /planned_end must not be before planned_start/);
});

test("validates a ready case, schedules it, and records an evidence-backed pass", () => {
  const { root, suite } = fixture();
  writeFileSync(join(suite, "CASES.md"), readyCase(), "utf8");

  let report = inspectRoot(root);
  assert.equal(report.valid, true, report.errors.join("\n"));
  assert.equal(report.counts.ready, 1);

  updateCase(root, {
    suite: "checkout",
    caseId: "CHECKOUT-C001",
    state: "READY",
    plannedStart: "2026-09-01",
    plannedEnd: "2026-09-03",
  });
  assert.match(
    readFileSync(join(suite, "CASES.md"), "utf8"),
    /- Planned Start: 2026-09-01/,
  );

  mkdirSync(join(suite, "evidence/run-1"), { recursive: true });
  writeFileSync(join(suite, "evidence/run-1/after.png"), "fixture evidence");
  const run = appendRun(root, {
    suite: "checkout",
    caseId: "CHECKOUT-C001",
    environment: "test",
    build: "abc123",
    data: "PAY-D01",
    result: "PASS",
    evidence: "evidence/run-1/after.png",
    issue: "",
    executor: "QA",
    executedAt: "2026-09-01T12:30:00Z",
  });
  assert.match(run.runId, /CHECKOUT-C001-R1$/);

  report = inspectRoot(root);
  assert.equal(report.valid, true, report.errors.join("\n"));
  assert.equal(report.counts.pass, 1);
  assert.equal(report.counts.notRun, 0);
});

test("projects optional Runner Instructions and a complete copy-ready prompt", () => {
  const { root, suite } = fixture();
  writeFileSync(join(suite, "CASES.md"), readyCase(), "utf8");

  const report = inspectRoot(root);
  assert.equal(report.valid, true, report.errors.join("\n"));
  const testCase = report.suites[0].cases[0];
  assert.match(
    testCase.sections["Runner Instructions"],
    /Use \/browser/,
  );

  const template = loadRunnerPromptTemplate(root);
  const prompt = buildRunnerPrompt(testCase, template);
  assert.match(prompt, /^Use \/browser to open the prepared checkout UI\./);
  assert.match(prompt, /Case: CHECKOUT-C001 — Submit a valid payment/);
  assert.match(prompt, /Objective: Prove that an authorized payment/);
  assert.match(prompt, /Test data: PAY-D01/);
  assert.match(prompt, /Expected: The order persists/);
  assert.match(prompt, /No duplicate charge or orphan order exists/);
  assert.match(prompt, /Before, after, order ID, payment ID, and reconciliation evidence/);
  assert.match(prompt, /Return only:/);
  assert.match(prompt, /Run Context: executed at \| environment \| build \| data ID/);
  assert.match(prompt, /Issue \/ Reason:/);

  const projected = statePayload(root).suites[0].cases[0];
  assert.equal(projected.runnerInstructions, testCase.sections["Runner Instructions"]);
  assert.equal(projected.runnerPrompt, prompt);
});

test("generates the same Runner Prompt from core CLI without Studio", () => {
  const { root, suite } = fixture();
  writeFileSync(join(suite, "CASES.md"), readyCase(), "utf8");
  const report = inspectRoot(root);
  const testCase = report.suites[0].cases[0];
  const result = spawnSync(
    process.execPath,
    [managerScript, "prompt", testCase.id, "--root", root],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    result.stdout.trim(),
    buildRunnerPrompt(testCase, loadRunnerPromptTemplate(root)),
  );
});

test("preserves literal project-owned Runner Prompt stdout and JSON", () => {
  const { root, suite } = fixture();
  writeFileSync(join(suite, "CASES.md"), readyCase(), "utf8");
  writeFileSync(
    join(root, "RUNNER_PROMPT.md"),
    "{{Runner Instructions | unbullet}}\n\nDEFAULT {{Case ID}}\n",
    "utf8",
  );

  const args = ["prompt", "CHECKOUT-C001", "--root", root];
  const plain = spawnSync(process.execPath, [managerScript, ...args], {
    encoding: "utf8",
  });
  assert.equal(plain.status, 0, plain.stderr);
  const projectText = "Use /browser to open the prepared checkout UI.\nComplete the payment through visible controls; stop before retrying an uncertain submission.\n\nDEFAULT CHECKOUT-C001";
  assert.ok(plain.stdout.endsWith(projectText + "\n"));
  assert.match(plain.stdout, /No duplicate charge or orphan order exists/);

  const json = spawnSync(
    process.execPath,
    [managerScript, ...args, "--json"],
    { encoding: "utf8" },
  );
  assert.equal(json.status, 0, json.stderr);
  assert.equal(
    json.stdout,
    `${JSON.stringify(
      {
        caseId: "CHECKOUT-C001",
        prompt: plain.stdout.trimEnd(),
      },
      null,
      2,
    )}\n`,
  );
});

test("rejects removed execution-profile flags without mutation", () => {
  const { root, suite } = fixture();
  writeFileSync(join(suite, "CASES.md"), readyCase(), "utf8");
  const before = treeSnapshot(root);
  const result = spawnSync(
    process.execPath,
    [
      managerScript,
      "prompt",
      "CHECKOUT-C001",
      "--root",
      root,
      "--profile",
      "goal-based-ui",
    ],
    { encoding: "utf8" },
  );

  assert.equal(result.status, 1);
  assert.match(result.stderr, /unknown option: --profile/);
  assert.deepEqual(treeSnapshot(root), before);
});

test("uses a project-owned Runner Prompt template in core, CLI, and Studio", () => {
  const { root, suite } = fixture();
  const multipleOutcomes = readyCase()
    .replace("from a second view.", "from a second view.\n- Receipt sent")
    .replace("No duplicate charge or orphan order exists.", "Receipt sent twice.");
  writeFileSync(join(suite, "CASES.md"), multipleOutcomes, "utf8");
  writeFileSync(
    join(root, "RUNNER_PROMPT.md"),
    "{{Runner Instructions | unbullet}}\n\nTASK {{Case ID}}: {{Objective | compact}}\nEXPECT: {{Expected Outcome | first}}\nFORBIDDEN: {{Negative Assertions}}\n",
    "utf8",
  );
  const report = inspectRoot(root);
  assert.equal(report.valid, true, report.errors.join("\n"));
  const testCase = report.suites[0].cases[0];
  const template = loadRunnerPromptTemplate(root);
  const prompt = buildRunnerPrompt(testCase, template);
  assert.match(prompt, /Use \/browser/);
  assert.match(prompt, /^Receipt sent$/m);
  assert.match(prompt, /FORBIDDEN: - Receipt sent twice/);
  assert.match(prompt, /TASK CHECKOUT-C001: Prove that an authorized payment/);
  assert.match(prompt, /EXPECT: The order persists/);
  assert.equal(statePayload(root).suites[0].cases[0].runnerPrompt, prompt);

  const cli = spawnSync(
    process.execPath,
    [managerScript, "prompt", testCase.id, "--root", root],
    { encoding: "utf8" },
  );
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(cli.stdout.trim(), prompt);
});

test("rejects unknown project-owned Runner Prompt placeholders", () => {
  const { root, suite } = fixture();
  writeFileSync(join(suite, "CASES.md"), readyCase(), "utf8");
  writeFileSync(
    join(root, "RUNNER_PROMPT.md"),
    "TASK {{Case ID}}: {{Project-Specific Secret}}\n",
    "utf8",
  );

  const report = inspectRoot(root);
  assert.equal(report.valid, false);
  assert.match(
    report.errors.join("\n"),
    /RUNNER_PROMPT\.md uses unknown placeholder: Project-Specific Secret/,
  );
});

test("keeps Runner Instructions optional for READY cases", () => {
  const { root, suite } = fixture();
  const withoutInstructions = readyCase().replace(
    /\n### Runner Instructions\n\n- Use \/browser to open the prepared checkout UI\.\n- Complete the payment through visible controls; stop before retrying an uncertain submission\.\n/,
    "",
  );
  writeFileSync(join(suite, "CASES.md"), withoutInstructions, "utf8");

  const report = inspectRoot(root);
  assert.equal(report.valid, true, report.errors.join("\n"));
  assert.equal(report.suites[0].cases[0].sections["Runner Instructions"], "");
  assert.match(
    buildRunnerPrompt(
      report.suites[0].cases[0],
      loadRunnerPromptTemplate(root),
    ),
    /^Case: CHECKOUT-C001/,
  );
});

test("shows the same non-ready warning in core, CLI, and Studio without exposing Case identity", () => {
  const { root, suite } = fixture();
  writeFileSync(join(suite, "CASES.md"), draftCase(), "utf8");
  const report = inspectRoot(root);
  assert.equal(report.valid, true, report.errors.join("\n"));
  const testCase = report.suites[0].cases[0];
  const prompt = buildRunnerPrompt(testCase, loadRunnerPromptTemplate(root));

  assert.equal(
    prompt.split("\n", 1)[0],
    "This case is not ready. Do not open or operate the target system.",
  );
  assert.doesNotMatch(prompt, /CHECKOUT-C001|Incomplete draft|Case State/);
  assert.match(prompt, /^Result: INVALID$/m);
  assert.match(prompt, /^Conclusion: Not executed$/m);
  assert.match(prompt, /^Issue \/ Reason: Case is not ready$/m);
  assert.equal(statePayload(root).suites[0].cases[0].runnerPrompt, prompt);

  const cli = spawnSync(
    process.execPath,
    [managerScript, "prompt", testCase.id, "--root", root],
    { encoding: "utf8" },
  );
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(cli.stdout.trim(), prompt);
});

test("rejects promotion of an incomplete draft and restores exact state", () => {
  const { root, suite } = fixture();
  const before = draftCase();
  writeFileSync(join(suite, "CASES.md"), before, "utf8");
  assert.equal(inspectRoot(root).valid, true);

  assert.throws(
    () =>
      updateCase(root, {
        suite: "checkout",
        caseId: "CHECKOUT-C001",
        state: "READY",
        plannedStart: "",
        plannedEnd: "",
      }),
    /update rejected by validation/,
  );
  assert.equal(readFileSync(join(suite, "CASES.md"), "utf8"), before);
});

test("rejects PASS without evidence and leaves the run ledger unchanged", () => {
  const { root, suite } = fixture();
  writeFileSync(join(suite, "CASES.md"), readyCase(), "utf8");
  const before = readFileSync(join(suite, "RUNS.md"), "utf8");

  assert.throws(
    () =>
      appendRun(root, {
        suite: "checkout",
        caseId: "CHECKOUT-C001",
        environment: "test",
        build: "abc123",
        data: "PAY-D01",
        result: "PASS",
        evidence: "",
        issue: "",
        executor: "QA",
      }),
    /PASS requires evidence/,
  );
  assert.equal(readFileSync(join(suite, "RUNS.md"), "utf8"), before);
});

test("release gates preserve critical failures across case order and require valid passes", () => {
  const { root, suite } = fixture();
  const first = readyCase();
  const second = first.replaceAll("CHECKOUT-C001", "CHECKOUT-C002");
  const ledger = join(suite, "RUNS.md");
  const header = readFileSync(ledger, "utf8");
  const writeResult = (id, result) => writeFileSync(ledger,
    header + `| r1 | ${id} | test | B | sample | ${result} | https://example.com/report | test reason | 2026-09-01T00:00:00Z | QA |\n`);
  for (const source of [first + second, second + first]) {
    writeFileSync(join(suite, "CASES.md"), source);
    writeResult("CHECKOUT-C002", "FAIL");
    assert.equal(statePayload(root).gateIndicator, "FAIL");
    writeResult("CHECKOUT-C002", "BLOCKED");
    assert.equal(statePayload(root).gateIndicator, "BLOCKED");
  }
  writeFileSync(join(suite, "CASES.md"), first.replace("Priority: P0", "Priority: P1"));
  for (const result of ["INVALID", "SKIPPED", "PASS"]) {
    writeResult("CHECKOUT-C001", result);
    assert.equal(statePayload(root).gateIndicator, result === "PASS" ? "PASS" : "UNKNOWN");
  }
  writeFileSync(join(suite, "CASES.md"), first.replace("State: READY", "State: RETIRED"));
  assert.equal(statePayload(root).gateIndicator, "UNKNOWN");
});

test("candidate reports scope exact builds and cases without rewriting historical evidence", () => {
  const { root, suite } = fixture();
  writeFileSync(join(suite, "CASES.md"), readyCase() + readyCase().replaceAll("C001", "C002"));
  const receipt = join(suite, "receipt with spaces.txt");
  writeFileSync(receipt, "Captured receipt");
  const evidence = "[receipt](receipt%20with%20spaces.txt#receipt)";
  const run = { suite: "checkout", caseId: "CHECKOUT-C001", environment: "qa", data: "sample",
    executor: "QA", build: "old", result: "PASS", evidence, executedAt: "2026-09-01T01:00:00Z" };
  appendRun(root, run);
  appendRun(root, { ...run, caseId: "CHECKOUT-C002", build: "new" });
  const status = (...args) => spawnSync(process.execPath,
    [managerScript, "status", "--root", root, "--json", ...args], { encoding: "utf8" });
  const before = treeSnapshot(root);
  assert.throws(() => appendRun(root, { ...run, evidence: evidence + ", missing.txt" }), /Evidence unavailable: missing.txt/);
  const result = JSON.parse(status("--build", "new").stdout);
  assert.deepEqual(result.cases.map((item) => item.result), ["NOT_RUN", "PASS"]);
  assert.equal(result.cases[0].historical.build, "old");
  assert.equal(result.gateIndicator, "NOT_READY");
  assert.equal(JSON.parse(status("--build", "new", "--case", "CHECKOUT-C002").stdout).gateIndicator, "PASS");
  assert.notEqual(status("--build", "new", "--case", "UNKNOWN-C001").status, 0);
  assert.notEqual(status("--build", "new", "--write").status, 0);
  assert.notEqual(status("--build", "new", "--build", "old").status, 0);
  assert.deepEqual(treeSnapshot(root), before);

  rmSync(receipt);
  const suiteState = statePayload(root);
  assert.equal(suiteState.suites[0].runs[0].result, "PASS");
  assert.equal(suiteState.suites[0].cases[1].currentRun.result, "INVALID");
  assert.equal(JSON.parse(status("--build", "new", "--case", "CHECKOUT-C002").stdout).gateIndicator, "NOT_READY");
  const ledger = readFileSync(join(suite, "RUNS.md"), "utf8");
  assert.throws(() => appendRun(root, run), /Evidence unavailable/);
  assert.equal(readFileSync(join(suite, "RUNS.md"), "utf8"), ledger);
});

test("Timeline uses Project Manager-style UTC weekly scale and readable width", () => {
  const range = timelineRange([
    { plannedStart: "2026-12-30", plannedEnd: "2027-01-02" },
    { plannedStart: "2027-03-08", plannedEnd: "2027-03-10" },
  ]);
  assert.deepEqual(range, { start: "2026-12-27", end: "2027-03-13" });
  assert.equal(rangeDays(range), 77);
  assert.equal(dayDiff("2027-03-07", "2027-03-09"), 2);
  assert.ok(timelineScaleTicks(range).some((date) => date.startsWith("2027-")));
  assert.equal(timelineContentWidth(range), 1020);
  assert.equal(
    timelineContentWidth({ start: "2026-01-01", end: "2026-04-30" }),
    1584,
  );
  assert.deepEqual(barGeometry("2026-12-30", "2027-01-02", range), {
    left: (3 / 77) * 100,
    width: (4 / 77) * 100,
  });
  assert.equal(datePercent("2026-12-27", range), (0.5 / 77) * 100);
  assert.equal(rangeContains("2027-01-01", range), true);
  assert.equal(rangeContains("2027-03-14", range), false);
  assert.deepEqual(
    timelineRange([
      { plannedStart: "2027-01-01", plannedEnd: "2027-01-02" },
      { plannedStart: "2026-12-20", plannedEnd: "2027-03-20" },
    ]),
    { start: "2026-12-17", end: "2027-03-23" },
  );

  const suiteOnly = timelineLayout(
    [{ id: "ALPHA-C001", suiteTitle: "Alpha", plannedStart: null, plannedEnd: null }],
    [
      {
        slug: "alpha",
        title: "Alpha",
        plannedStart: "2027-01-05",
        plannedEnd: "2027-01-12",
      },
      {
        slug: "beta",
        title: "Beta",
        plannedStart: "2027-01-08",
        plannedEnd: "2027-01-19",
      },
    ],
  );
  assert.deepEqual(suiteOnly.range, {
    start: "2027-01-02",
    end: "2027-01-22",
  });
  assert.deepEqual(suiteOnly.bounds, {
    start: "2027-01-05",
    end: "2027-01-19",
  });
  assert.equal(suiteOnly.scheduled.length, 0);
  assert.equal(suiteOnly.unscheduled.length, 1);
  assert.equal(suiteOnly.ordered.length, 1);
  assert.deepEqual(
    timelineMarkers([
      {
        slug: "alpha",
        title: "Alpha",
        plannedStart: "2027-01-05",
        plannedEnd: "2027-01-12",
      },
    ]),
    [
      { date: "2027-01-05", kind: "start", label: "Alpha start", suite: "alpha" },
      { date: "2027-01-12", kind: "target", label: "Alpha target", suite: "alpha" },
    ],
  );
});

test("serves token-protected Studio state and static Kanban UI", async () => {
  const { root, suite } = fixture();
  writeFileSync(join(suite, "CASES.md"), readyCase(), "utf8");
  setSuitePlan(suite, "2026-08-25", "2026-09-12");
  const studio = startStudio({ root, port: 0, open: false });
  const { url, token, port } = await studio.ready;

  try {
    const unauthorized = await fetch(`http://127.0.0.1:${port}/api/state`);
    assert.equal(unauthorized.status, 401);

    const authorized = await fetch(`http://127.0.0.1:${port}/api/state`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(authorized.status, 200);
    const payload = await authorized.json();
    assert.equal(payload.suites[0].cases[0].id, "CHECKOUT-C001");
    assert.equal(payload.suites[0].plannedStart, "2026-08-25");
    assert.equal(payload.suites[0].plannedEnd, "2026-09-12");

    const page = await fetch(url);
    assert.equal(page.status, 200);
    const pageText = await page.text();
    assert.match(pageText, /Test Manager Studio/);
    assert.doesNotMatch(pageText, /\p{Script=Han}/u);

    const script = await fetch(`http://127.0.0.1:${port}/studio.js`);
    assert.equal(script.status, 200);
    assert.doesNotMatch(await script.text(), /\p{Script=Han}/u);
  } finally {
    studio.server.close();
    await once(studio.server, "close");
  }
});

function cli(args, options = {}) {
  return spawnSync(process.execPath, [managerScript, ...args], { encoding: "utf8", ...options });
}

function twoCaseFixture() {
  const context = fixture();
  writeFileSync(join(context.suite, "CASES.md"), readyCase() + readyCase().replaceAll("C001", "C002"));
  writeFileSync(join(context.suite, "receipt.txt"), "Captured receipt");
  return context;
}

test("candidate status matches clean commit prefixes and names modified builds", () => {
  const { root } = twoCaseFixture();
  const short = "cd412ed6";
  const full = short + "a".repeat(32);
  const run = { suite: "checkout", environment: "qa", data: "sample", executor: "QA",
    result: "PASS", evidence: "receipt.txt" };
  appendRun(root, { ...run, caseId: "CHECKOUT-C001", build: short, executedAt: "2026-09-01T01:00:00Z" });
  const dirty = appendRun(root, { ...run, caseId: "CHECKOUT-C002", build: short + " + working tree",
    executedAt: "2026-09-01T02:00:00Z" }).runId;
  const status = (build) => JSON.parse(cli(["status", "--root", root, "--json", "--build", build]).stdout);

  const onFull = status(full);
  assert.deepEqual(onFull.cases.map((item) => item.result), ["PASS", "NOT_RUN"]);
  assert.deepEqual(onFull.notCounted.map((item) => item.runId), [dirty]);
  assert.match(cli(["status", "--root", root, "--build", full]).stdout,
    new RegExp(`Not counted \\(modified build\\): ${dirty} CHECKOUT-C002 PASS`));

  appendRun(root, { ...run, caseId: "CHECKOUT-C002", build: full.toUpperCase(), executedAt: "2026-09-01T03:00:00Z" });
  assert.deepEqual(status(full).cases.map((item) => item.result), ["PASS", "PASS"]);
  const onShort = status(short);
  assert.deepEqual(onShort.cases.map((item) => item.result), ["PASS", "NOT_RUN"]);
  assert.equal(onShort.cases[1].historical.build, full.toUpperCase());
  assert.deepEqual(onShort.notCounted.map((item) => item.runId), [dirty]);
  assert.deepEqual(status(short.slice(0, 7)).cases.map((item) => item.result), ["NOT_RUN", "NOT_RUN"]);

  const exactDirty = status(short + " + working tree");
  assert.deepEqual(exactDirty.cases.map((item) => item.result), ["NOT_RUN", "PASS"]);
  assert.deepEqual(exactDirty.notCounted, []);
  assert.ok(exactDirty.warnings.some((warning) => /does not identify a clean commit/.test(warning)));

  appendRun(root, { ...run, caseId: "CHECKOUT-C002", build: "20261126", executedAt: "2026-09-01T03:30:00Z" });
  assert.equal(status("2026112601").cases[1].result, "NOT_RUN");
  for (const build of ["1", "abc123"]) {
    appendRun(root, { ...run, caseId: "CHECKOUT-C001", build, executedAt: "2026-09-01T04:00:00Z" });
    const request = build + "f".repeat(40 - build.length);
    const report = status(request);
    assert.deepEqual(report.cases.map((item) => item.result), ["NOT_RUN", "NOT_RUN"], build);
    assert.deepEqual(report.notCounted, []);
  }
});

test("record appends validated rows and refuses PASS without evidence", () => {
  const { root, suite } = twoCaseFixture();
  const fields = ["--root", root, "--environment", "qa", "--build", "b1", "--data", "sample", "--executor", "QA"];
  const ledger = readFileSync(join(suite, "RUNS.md"), "utf8");
  const refused = cli(["record", "CHECKOUT-C001", "--result", "PASS", ...fields]);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /PASS requires evidence/);
  assert.equal(readFileSync(join(suite, "RUNS.md"), "utf8"), ledger);
  assert.notEqual(cli(["record", "CHECKOUT-C001", "--result", "PASS", "--evidence", "missing.txt", ...fields]).status, 0);
  assert.notEqual(cli(["record", "UNKNOWN-C001", "--result", "BLOCKED", "--issue", "env", ...fields]).status, 0);
  assert.equal(readFileSync(join(suite, "RUNS.md"), "utf8"), ledger);

  const recorded = cli(["record", "CHECKOUT-C001", "--result", "PASS", "--evidence", "receipt.txt",
    "--executed-at", "2026-09-01T01:00:00Z", ...fields]);
  assert.equal(recorded.status, 0, recorded.stderr);
  assert.equal(recorded.stdout.trim(), "Recorded 20260901T010000Z-CHECKOUT-C001-R1 PASS");
  assert.equal(inspectRoot(root).suites[0].runs[0].evidence, "receipt.txt");
  assert.match(readFileSync(join(root, "STATUS.md"), "utf8"), /1 pass/);
});

test("record runs a gate command once and records its exit status with a trace", () => {
  const { workspace, root, suite } = twoCaseFixture();
  const fields = ["--root", root, "--environment", "local", "--build", "b1", "--data", "fixtures", "--executor", "ci"];
  const run = (caseId, script, extra = []) =>
    cli(["record", caseId, ...fields, ...extra, "--", process.execPath, "-e", script], { cwd: workspace });

  const passed = run("CHECKOUT-C001", "console.log('gate ok')");
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.stdout, /gate ok/);
  const passRun = inspectRoot(root).suites[0].runs[0];
  assert.equal(passRun.result, "PASS");
  assert.equal(passRun.evidence, `evidence/${passRun.runId}/${passRun.runId}_CHECKOUT-C001_trace.md`);
  const trace = readFileSync(join(suite, passRun.evidence), "utf8");
  assert.match(trace, /- Exit code: 0/);
  assert.match(trace, /- Working directory \(relative to the test root's workspace\): \.$/m);
  assert.match(trace, /gate ok/);
  assert.doesNotMatch(trace, new RegExp(workspace.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

  const failed = run("CHECKOUT-C002", "console.error('broken'); process.exit(3)");
  assert.equal(failed.status, 3);
  const failRun = inspectRoot(root).suites[0].runs[1];
  assert.equal(failRun.result, "FAIL");
  assert.equal(failRun.issue, "Command exited with code 3");
  assert.match(readFileSync(join(suite, failRun.evidence), "utf8"), /broken/);
  assert.equal(cli(["validate", "--root", root]).stdout.split("\n")[0], "VALID");

  const before = treeSnapshot(root);
  const marker = join(workspace, "spawned.txt");
  const touch = `require('fs').writeFileSync(${JSON.stringify(marker)}, 'x')`;
  for (const extra of [["--result", "PASS"], ["--evidence", "receipt.txt"], ["--executed-at", "2026-09-01T01:00:00Z"]]) {
    const refused = run("CHECKOUT-C001", touch, extra);
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /cannot be combined with -- <command>/);
  }
  const noExecutor = cli(["record", "CHECKOUT-C001", "--root", root, "--environment", "local", "--build", "b1",
    "--data", "fixtures", "--", process.execPath, "-e", touch]);
  assert.match(noExecutor.stderr, /executor is required/);
  assert.equal(existsSync(marker), false);

  const missing = cli(["record", "CHECKOUT-C001", ...fields, "--", join(workspace, "no-such-command")]);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /could not start command.*nothing recorded/);
  const killed = run("CHECKOUT-C001", "process.kill(process.pid, 'SIGTERM')");
  assert.equal(killed.status, 143);
  assert.match(killed.stderr, /ended by SIGTERM; nothing recorded/);
  assert.deepEqual(treeSnapshot(root), before);
});

test("run append keeps table rows joined and rollback removes only its own row", () => {
  const { root, suite } = twoCaseFixture();
  const path = join(suite, "RUNS.md");
  writeFileSync(path, readFileSync(path, "utf8").trimEnd());
  const run = { suite: "checkout", caseId: "CHECKOUT-C001", environment: "qa", build: "b1", data: "sample",
    executor: "QA", result: "PASS", evidence: "receipt.txt", executedAt: "2026-09-01T01:00:00Z" };
  appendRun(root, run);
  assert.equal(inspectRoot(root).suites[0].runs.length, 1);

  // A foreign row that already uses the next Run ID makes the new append fail validation.
  const foreign = "| 20260901T020000Z-CHECKOUT-C001-R2 | CHECKOUT-C002 | qa | b1 | sample | BLOCKED | — | env down | 2026-09-01T02:00:00Z | QA |";
  writeFileSync(path, readFileSync(path, "utf8") + foreign + "\n");
  const ledger = readFileSync(path, "utf8");
  assert.throws(() => appendRun(root, { ...run, executedAt: "2026-09-01T02:00:00Z" }), /duplicate Run ID/);
  assert.equal(readFileSync(path, "utf8"), ledger);
});

test("validate warns about a stale or malformed Studio skill path", () => {
  const { workspace, root } = fixture();
  const config = join(root, ".env.local");
  assert.deepEqual(launcherConfigWarnings(root), []);
  const home = join(workspace, "home");
  mkdirSync(join(home, "skill", "scripts"), { recursive: true });
  writeFileSync(join(home, "skill", "scripts", "test-manager-studio.mjs"), "");
  const cases = [
    ["TEST_MANAGER_SKILL_PATH=~/skill\n", "darwin", null],
    ["TEST_MANAGER_SKILL_PATH=/nonexistent/test-manager\n", "darwin", /does not point to an installed Test Manager: \/nonexistent\/test-manager/],
    ["TEST_MANAGER_SKILL_PATH=~/skill\nTEST_MANAGER_SKILL_PATH=~/skill\n", "darwin", /exactly one non-empty/],
    ["TEST_MANAGER_SKILL_PATH=\n", "darwin", /exactly one non-empty/],
    ["OTHER=1\n", "darwin", /exactly one non-empty/],
    ["TEST_MANAGER_SKILL_PATH=relative/skill\n", "darwin", /must be absolute/],
    ["TEST_MANAGER_SKILL_PATH=~\\skill\n", "darwin", /must be absolute/],
    ["TEST_MANAGER_SKILL_PATH=~\\missing\r\n", "win32", /does not point/],
  ];
  for (const [content, platform, expected] of cases) {
    writeFileSync(config, content);
    const warnings = launcherConfigWarnings(root, platform, home);
    if (expected) assert.match(warnings.join("\n"), expected, content);
    else assert.deepEqual(warnings, [], content);
  }

  writeFileSync(config, "TEST_MANAGER_SKILL_PATH=/nonexistent/test-manager\n");
  const validation = cli(["validate", "--root", root]);
  assert.equal(validation.status, 0);
  assert.match(validation.stdout, /^VALID$/m);
  assert.match(validation.stdout, /Warning: .env.local TEST_MANAGER_SKILL_PATH does not point/);

  rmSync(config);
  symlinkSync(join(home, "skill"), config);
  assert.match(launcherConfigWarnings(root).join("\n"), /regular non-symlink/);
  rmSync(config);
  symlinkSync(join(workspace, "missing-env"), config);
  assert.match(launcherConfigWarnings(root).join("\n"), /regular non-symlink/);
  rmSync(config);
  assert.deepEqual(launcherConfigWarnings(root), []);
});

const FULL = "cd412ed6" + "a".repeat(32);

function releasesFile(sections) {
  return `---\nschema: test-manager/releases/v1\n---\n\n# Releases\n\n${sections.join("\n")}`;
}

function release(name, { candidate = FULL, owner = "Release owner", decision = "UNDECIDED", decidedAt = "—",
  scope = [], waivers = [], risk = "- Long sessions rely on automated coverage.", extra = "" } = {}) {
  const scopeRows = scope.map(([target, value, reason]) => `| ${target} | ${value} | ${reason} |`).join("\n");
  const waiverRows = waivers.map((row) => `| ${row.join(" | ")} |`).join("\n");
  return `## ${name}\n\n- Candidate: ${candidate}\n- Decision owner: ${owner}\n- Decision: ${decision}\n- Decided at: ${decidedAt}\n${extra}\n### Scope\n\n| Target | Scope | Reason |\n| ------ | ----- | ------ |\n${scopeRows}\n\n### Waivers\n\n| Case ID | Reason | Impact | Expiry | Decision owner |\n| ------- | ------ | ------ | ------ | -------------- |\n${waiverRows}\n\n### Residual risk\n\n${risk}\n`;
}

function releaseFixture() {
  const context = twoCaseFixture();
  const { root, suite } = context;
  createSuite(root, "legacy", "Legacy");
  writeFileSync(join(root, "legacy", "CASES.md"), readyCase().replaceAll("CHECKOUT", "LEGACY").replace("Priority: P0", "Priority: P1"));
  const run = { suite: "checkout", environment: "qa", data: "sample", executor: "QA", evidence: "receipt.txt" };
  appendRun(root, { ...run, caseId: "CHECKOUT-C001", build: "cd412ed6", result: "PASS", executedAt: "2026-09-01T01:00:00Z" });
  appendRun(root, { ...run, caseId: "CHECKOUT-C002", build: FULL, result: "FAIL", issue: "DEF-1", executedAt: "2026-09-01T02:00:00Z" });
  return { ...context, statusFor: (name) => JSON.parse(cli(["status", "--root", root, "--json", "--release", name]).stdout) };
}

test("release records derive scope, results, waivers, and unresolved Cases", () => {
  const { root, statusFor } = releaseFixture();
  writeFileSync(join(root, "RELEASES.md"), releasesFile([
    release("1.0", { scope: [["checkout", "IN", "every release"], ["CHECKOUT-C002", "OUT", "not shipped"]],
      extra: "- Tag: v1.0\n- Artifact digest: sha256:abc\n" }),
    release("1.1", { scope: [["checkout", "IN", "every release"], ["legacy", "OUT", "frozen"]],
      waivers: [["CHECKOUT-C002", "known flake", "low", "1.2", "Release owner"]] }),
    release("Q4 launch", { candidate: "UNDEFINED", scope: [["CHECKOUT-C001", "IN", "launch path"]] }),
  ]));
  assert.equal(inspectRoot(root).valid, true, inspectRoot(root).errors.join("\n"));

  const first = statusFor("1.0");
  assert.deepEqual(first.cases.map((item) => [item.caseId, item.result, item.reason]), [["CHECKOUT-C001", "PASS", "every release"]]);
  assert.deepEqual(first.excluded.map((item) => [item.caseId, item.reason]), [["CHECKOUT-C002", "not shipped"]]);
  assert.deepEqual(first.unassigned.map((item) => item.caseId), ["LEGACY-C001"]);
  assert.equal(first.gateIndicator, "PASS");
  assert.deepEqual(first.unresolved, []);

  const second = statusFor("1.1");
  assert.deepEqual(second.cases.map((item) => item.result), ["PASS", "FAIL"]);
  assert.equal(second.cases[1].waiver.reason, "known flake");
  assert.equal(second.gateIndicator, "FAIL", "a waiver never clears a P0 failure from the gate");
  assert.deepEqual(second.unresolved, []);
  assert.deepEqual(second.excluded.map((item) => item.caseId), ["LEGACY-C001"]);

  const noCandidate = statusFor("Q4 launch");
  assert.equal(noCandidate.candidate, null);
  assert.equal(noCandidate.gateIndicator, "UNKNOWN");
  assert.deepEqual(noCandidate.unresolved, ["CHECKOUT-C001"]);

  const text = cli(["status", "--root", root, "--release", "1.1"]).stdout;
  assert.match(text, /^Release 1\.1: FAIL on cd412ed6a+ · decision UNDECIDED$/m);
  assert.match(text, /CHECKOUT-C002: FAIL .* \[waived: known flake; impact: low; expires: 1\.2; owner: Release owner\]/);
  assert.match(text, /^Residual risk:\n- Long sessions/m);
  for (const extra of [["--build", FULL], ["--case", "CHECKOUT-C001"], ["--write"]]) {
    assert.notEqual(cli(["status", "--root", root, "--release", "1.1", ...extra]).status, 0);
  }
  assert.match(cli(["status", "--root", root, "--release", "9.9"]).stderr, /Unknown release: 9\.9/);

  assert.equal(cli(["status", "--root", root, "--write"]).status, 0);
  const status = readFileSync(join(root, "STATUS.md"), "utf8");
  assert.match(status, /^- Release 1\.0: PASS on cd412ed6a+ · decision UNDECIDED$/m);
  assert.match(status, /^- Release Q4 launch: UNKNOWN on no candidate · decision UNDECIDED$/m);
  assert.doesNotMatch(readFileSync(join(root, "STATUS.md"), "utf8"), /unrecognized/);
  assert.deepEqual(inspectRoot(root).warnings, []);
});

test("release validation rejects authoring mistakes and tolerates later retirement", () => {
  const { root, suite, statusFor } = releaseFixture();
  const write = (...sections) => writeFileSync(join(root, "RELEASES.md"), releasesFile(sections));
  const errors = () => inspectRoot(root).errors.join("\n");
  write(release("1.0", { scope: [["NOPE-C001", "IN", "typo"], ["checkout", "MAYBE", ""]] }), release("1.0"));
  assert.match(errors(), /unknown scope target NOPE-C001/);
  assert.match(errors(), /scope for checkout must be IN or OUT/);
  assert.match(errors(), /scope for checkout needs a Reason/);
  assert.match(errors(), /duplicate release/);
  write(release("1.0", { decision: "GO", owner: "UNASSIGNED", candidate: "UNDEFINED" }));
  assert.match(errors(), /GO needs a Candidate/);
  assert.match(errors(), /GO needs a Decision owner/);
  assert.match(errors(), /GO needs a Decided at date/);
  write(release("1.0", { decision: "SHIP", decidedAt: "yesterday", waivers: [["CHECKOUT-C009", "x", "y", "z", "o"]] }));
  assert.match(errors(), /Decision must be UNDECIDED, GO, or NO_GO/);
  assert.match(errors(), /Decided at must be/);
  assert.match(errors(), /waiver names unknown Case CHECKOUT-C009/);
  writeFileSync(join(root, "RELEASES.md"), "# Releases\n");
  assert.match(errors(), /schema test-manager\/releases\/v1/);
  write(release("1.0", { extra: "- Decision: GO\n" }) + "\n### Scope\n\n| Target | Scope | Reason |\n| --- | --- | --- |\n");
  assert.match(errors(), /duplicate label Decision/);
  assert.match(errors(), /duplicate Scope section/);
  rmSync(join(root, "RELEASES.md"));
  symlinkSync(join(root, "missing-releases.md"), join(root, "RELEASES.md"));
  assert.match(errors(), /RELEASES.md must be a regular non-symlink file/);
  rmSync(join(root, "RELEASES.md"));

  write(release("1.0", { decision: "GO", decidedAt: "2026-09-01T01:30:00Z",
    scope: [["checkout", "IN", "every release"], ["CHECKOUT-C002", "IN", "fix ships"]],
    waivers: [["CHECKOUT-C002", "accepted", "low", "1.1", "Release owner"]] }));
  assert.equal(inspectRoot(root).valid, true, errors());
  const decided = statusFor("1.0");
  assert.equal(decided.cases[1].afterDecision, true);
  assert.equal(decided.cases[0].afterDecision, false);
  assert.ok(decided.warnings.some((warning) => /recorded after the decision: .*CHECKOUT-C002-R1/.test(warning)));

  const studio = updateCase(root, { suite: "checkout", caseId: "CHECKOUT-C002", state: "RETIRED" });
  assert.equal(studio.ok, true);
  const report = inspectRoot(root);
  assert.equal(report.suites[0].cases[1].state, "RETIRED");
  assert.equal(report.valid, true, report.errors.join("\n"));
  assert.match(report.warnings.join("\n"), /CHECKOUT-C002 is RETIRED and skipped from scope/);
  assert.match(report.warnings.join("\n"), /waiver for CHECKOUT-C002 no longer matches an in-scope Case/);
  const after = statusFor("1.0");
  assert.deepEqual(after.retired.map((item) => item.caseId), ["CHECKOUT-C002"]);
  assert.deepEqual(after.cases.map((item) => item.caseId), ["CHECKOUT-C001"]);
  writeFileSync(join(suite, "CASES.md"), readFileSync(join(suite, "CASES.md"), "utf8") + "\n## CHECKOUT-C003 — Draft\n\n- State: DRAFT\n- Priority: P3\n- Type: UI\n- Requirement / Risk: UNDEFINED\n- Automation: MANUAL\n- Owner: QA\n");
  assert.ok(inspectRoot(root).warnings.some((warning) => /DRAFT case/.test(warning)));
  assert.equal(statusFor("1.0").warnings.some((warning) => /DRAFT case/.test(warning)), false);

  write(release("1.0", { decision: "GO", decidedAt: "2026-09-02", scope: [["legacy", "IN", "legacy path"]] }));
  assert.ok(statusFor("1.0").warnings.some((warning) => /records GO with unresolved Cases: LEGACY-C001/.test(warning)));
});

test("root gate ignores closed suites while candidate status keeps per-build results", () => {
  const { root } = twoCaseFixture();
  const run = { suite: "checkout", environment: "qa", data: "sample", executor: "QA", evidence: "receipt.txt", result: "PASS", build: FULL };
  appendRun(root, { ...run, caseId: "CHECKOUT-C001", executedAt: "2026-09-01T01:00:00Z" });
  appendRun(root, { ...run, caseId: "CHECKOUT-C002", executedAt: "2026-09-01T02:00:00Z" });
  const gate = () => JSON.parse(cli(["status", "--root", root, "--json"]).stdout);
  assert.equal(gate().gateIndicator, "PASS");
  createSuite(root, "legacy", "Legacy");
  writeFileSync(join(root, "legacy", "CASES.md"), readyCase().replaceAll("CHECKOUT", "LEGACY"));
  assert.equal(gate().gateIndicator, "NOT_READY");
  const suitePath = join(root, "legacy", "SUITE.md");
  for (const closed of ["COMPLETE", "RETIRED"]) {
    writeFileSync(suitePath, readFileSync(suitePath, "utf8").replace(/^state: .*$/m, `state: ${closed}`));
    assert.equal(gate().gateIndicator, "PASS");
    assert.deepEqual(gate().gateExcludedSuites, ["legacy"]);
    assert.equal(gate().counts.cases, 3);
    assert.equal(statePayload(root).gateIndicator, "PASS");
    assert.equal(JSON.parse(cli(["status", "--root", root, "--json", "--build", FULL]).stdout).gateIndicator, "NOT_READY");
  }
});

test("generic builds stay exact while short hex hashes keep prefix matching", () => {
  const { root } = twoCaseFixture();
  const run = { suite: "checkout", environment: "qa", data: "sample", executor: "QA", evidence: "receipt.txt", result: "PASS" };
  appendRun(root, { ...run, caseId: "CHECKOUT-C001", build: "20261126-rc1", executedAt: "2026-09-01T01:00:00Z" });
  appendRun(root, { ...run, caseId: "CHECKOUT-C002", build: "12345678", executedAt: "2026-09-01T02:00:00Z" });
  const status = (build) => JSON.parse(cli(["status", "--root", root, "--json", "--build", build]).stdout);
  const dated = status("20261126");
  assert.deepEqual(dated.notCounted, []);
  assert.equal(dated.warnings.some((warning) => /clean commit/.test(warning)), false);
  assert.equal(status("20261126-rc1").cases[0].result, "PASS");
  assert.equal(status("20261126-rc1").warnings.some((warning) => /clean commit/.test(warning)), false);
  assert.equal(status("12345678" + "0".repeat(32)).cases[1].result, "PASS");
  assert.equal(status("1.2.3").cases.every((item) => item.result === "NOT_RUN"), true);
});

test("Studio projects releases read-only and exposes no release write route", async () => {
  const { root } = releaseFixture();
  writeFileSync(join(root, "RELEASES.md"), releasesFile([release("1.0", { scope: [["checkout", "IN", "every release"]] })]));
  const before = readFileSync(join(root, "RELEASES.md"), "utf8");
  const payload = statePayload(root);
  assert.equal(payload.releases.length, 1);
  assert.equal(payload.releases[0].release, "1.0");
  assert.deepEqual(payload.releases[0].cases.map((item) => item.result), ["PASS", "FAIL"]);
  const studio = startStudio({ root, port: 0, open: false });
  const { token, port } = await studio.ready;
  try {
    for (const path of ["/api/release", "/api/releases", "/api/waiver", "/api/decision"]) {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ release: "1.0", decision: "GO" }),
      });
      assert.equal(response.status, 404, path);
    }
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/state`)).status, 401);
    const page = await (await fetch(`http://127.0.0.1:${port}/studio.js`)).text();
    assert.match(page, /renderReleases/);
  } finally {
    studio.server.close();
    await once(studio.server, "close");
  }
  assert.equal(readFileSync(join(root, "RELEASES.md"), "utf8"), before);
});
