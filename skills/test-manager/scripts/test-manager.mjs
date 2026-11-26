#!/usr/bin/env node
// Responsibility: manage folder-native test roots, suites, validation, derived status, and Run recording.
// Invariants: preserve authoritative state, append-only runs, atomic writes, and safe local helpers.
// Run rows from Studio and the CLI share one validated append path; candidate status is read-only.

import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { spawn } from "node:child_process";
import { constants as osConstants, homedir } from "node:os";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const skillDir = dirname(scriptDir);
const assetsDir = join(skillDir, "assets");

const ROOT_FILES = ["TESTING.md", "SUITES.md", "STATUS.md"];
const ROOT_HELPER_FILES = new Set(["studio.sh", "studio.cmd"]);
const ROOT_OPTIONAL_FILES = new Set(["RUNNER_PROMPT.md"]);
const SUITE_FILES = ["SUITE.md", "CASES.md", "RUNS.md"];
const SUITE_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CASE_ID = /^[A-Z0-9]+(?:-[A-Z0-9]+)*-C\d{3}$/;
const CASE_STATES = new Set(["DRAFT", "READY", "RETIRED"]);
const PRIORITIES = new Set(["P0", "P1", "P2", "P3"]);
const SUITE_RISKS = new Set(["CRITICAL", "HIGH", "MEDIUM", "LOW"]);
const SUITE_STATES = new Set([
  "PLANNED",
  "ACTIVE",
  "BLOCKED",
  "COMPLETE",
  "RETIRED",
]);
const RESULTS = new Set(["PASS", "FAIL", "BLOCKED", "SKIPPED", "INVALID"]);
const REQUIRED_READY_SECTIONS = [
  "Objective",
  "Preconditions",
  "Test Data",
  "Expected Outcome",
  "Negative Assertions",
  "Evidence Required",
];
const OPTIONAL_CASE_SECTIONS = ["Runner Instructions"];
const RUNNER_PROMPT_FILE = "RUNNER_PROMPT.md";

function promptLines(value) {
  return String(value || "")
    .split("\n")
    .map((line) => line.trim().replace(/^[-*]\s+/, ""))
    .filter(Boolean);
}

function runnerPromptValues(testCase) {
  return {
    "Case ID": testCase.id,
    Title: testCase.title,
    State: testCase.labels?.State || testCase.state || "UNKNOWN",
    Priority: testCase.labels?.Priority || testCase.priority || "UNKNOWN",
    Type: testCase.labels?.Type || "UNKNOWN",
    Automation: testCase.labels?.Automation || "UNKNOWN",
    Owner: testCase.labels?.Owner || "UNASSIGNED",
    ...testCase.labels,
    Objective: testCase.sections?.Objective || "",
    Preconditions: testCase.sections?.Preconditions || "",
    "Test Data": testCase.sections?.["Test Data"] || "",
    "Runner Instructions": testCase.sections?.["Runner Instructions"] || "",
    "Expected Outcome": testCase.sections?.["Expected Outcome"] || "",
    "Negative Assertions": testCase.sections?.["Negative Assertions"] || "",
    "Evidence Required": testCase.sections?.["Evidence Required"] || "",
  };
}

function renderRunnerPromptTemplate(template, testCase, projectedLines = new Map()) {
  const values = runnerPromptValues(testCase);
  const rendered = String(template).replace(
    /\{\{\s*([^{}|]+?)\s*(?:\|\s*([a-z-]+)\s*)?\}\}/g,
    (_match, rawName, filter = "raw") => {
      const name = rawName.trim();
      if (!Object.hasOwn(values, name)) {
        fail(`RUNNER_PROMPT.md uses unknown placeholder: ${name}`);
      }
      const value = String(values[name] || "").trim();
      const count = filter === "first" ? 1 : Infinity;
      projectedLines.set(name, Math.max(count, projectedLines.get(name) ?? 0));
      if (filter === "raw") return value;
      if (filter === "compact") return promptLines(value).join(" ");
      if (filter === "first") return promptLines(value)[0] || "";
      if (filter === "unbullet") return promptLines(value).join("\n");
      fail(`RUNNER_PROMPT.md uses unknown filter: ${filter}`);
    },
  );
  if (/\{\{|\}\}/.test(rendered)) {
    fail("RUNNER_PROMPT.md contains an invalid or unclosed placeholder");
  }
  return rendered.trim();
}

function loadRunnerPromptTemplate(root) {
  const projectTemplate = join(root, RUNNER_PROMPT_FILE);
  const templatePath = existsSync(projectTemplate)
    ? projectTemplate
    : join(assetsDir, "runner-prompt.md");
  const stat = lstatSync(templatePath);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    fail(`Runner Prompt template must be a regular non-symlink file: ${templatePath}`);
  }
  return readFileSync(templatePath, "utf8");
}

function buildRunnerPrompt(
  testCase,
  template = readFileSync(join(assetsDir, "runner-prompt.md"), "utf8"),
) {
  const caseState = testCase.labels?.State || "UNKNOWN";
  if (caseState !== "READY") {
    return [
      "此测试尚未准备好，不要打开或操作目标系统。",
      "Run Context: —",
      "Result: INVALID",
      "Conclusion: 未执行",
      "Evidence: —",
      "Issue / Reason: 测试尚未就绪",
    ].join("\n");
  }

  const projectedLines = new Map();
  const rendered = renderRunnerPromptTemplate(template, testCase, projectedLines);
  const missing = [];
  for (const field of [...REQUIRED_READY_SECTIONS, "Runner Instructions"]) {
    const lines = promptLines(testCase.sections[field]).slice(projectedLines.get(field) ?? 0);
    if (lines.length) missing.push(field + ":\n" + lines.join("\n"));
  }
  // Older and customized templates keep their response format at the end.
  if (missing.length) missing.push("PASS requires evidence for every applicable outcome and negative assertion. Record any unexecuted branch.");
  return [...missing, rendered].join("\n\n");
}

function portableSkillPath(target, home = homedir()) {
  if (!isAbsolute(target) || !isAbsolute(home)) return target;
  const fromHome = relative(home, target);
  if (fromHome === "") return "~/";
  if (
    fromHome === ".." ||
    fromHome.startsWith(`..${sep}`) ||
    isAbsolute(fromHome)
  ) {
    return target;
  }
  return `~/${fromHome.split(sep).join("/")}`;
}

function fail(message) {
  throw new Error(message);
}

const RECORD_FIELDS = {
  "--result": "result",
  "--environment": "environment",
  "--data": "data",
  "--executor": "executor",
  "--evidence": "evidence",
  "--issue": "issue",
  "--executed-at": "executedAt",
};

function parseArgs(argv) {
  const args = [...argv];
  const command = args.shift();
  const options = {
    root: resolve(process.cwd(), ".tests"),
    json: false,
    write: false,
    caseIds: [],
  };
  const positionals = [];

  while (args.length) {
    const arg = args.shift();
    if (arg === "--root") {
      const value = args.shift();
      if (!value) fail("--root requires a path");
      options.root = resolve(value);
    } else if (arg === "--title") {
      const value = args.shift();
      if (!value) fail("--title requires text");
      options.title = value;
    } else if (arg === "--build" || arg === "--case") {
      if (command !== "status" && !(command === "record" && arg === "--build")) {
        fail(arg + " is not supported by " + (command ?? "this command"));
      }
      const value = args.shift();
      if (!value?.trim() || value.startsWith("--")) fail(arg + " requires a value");
      if (arg === "--case") options.caseIds.push(value);
      else {
        if (options.build) fail("--build accepts one value");
        options.build = value;
      }
    } else if (Object.hasOwn(RECORD_FIELDS, arg)) {
      if (command !== "record") fail(arg + " is only supported by record");
      const value = args.shift();
      if (!value?.trim() || value.startsWith("--")) fail(arg + " requires a value");
      const field = RECORD_FIELDS[arg];
      if (options[field] !== undefined) fail(arg + " accepts one value");
      options[field] = value;
    } else if (arg === "--") {
      if (command !== "record") fail("-- is only supported by record");
      if (!args.length) fail("-- requires a command");
      options.run = args.splice(0);
    } else if (arg === "--json") {
      options.json = true;
    } else if (arg === "--write") {
      options.write = true;
    } else if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg.startsWith("--")) {
      fail(`unknown option: ${arg}`);
    } else {
      positionals.push(arg);
    }
  }

  return { command, options, positionals };
}

function usage() {
  return [
    "Usage:",
    "  test-manager.mjs init [--root <tests-root>] [--title <title>]",
    "  test-manager.mjs create-suite <suite-slug> [--root <tests-root>] [--title <title>]",
    "  test-manager.mjs validate [--root <tests-root>] [--json]",
    "  test-manager.mjs status [--root <tests-root>] [--json] [--write]",
    "  test-manager.mjs status --build <build> [--case <case-id> ...] [--root <tests-root>] [--json]",
    "  test-manager.mjs prompt <case-id> [--root <tests-root>] [--json]",
    "  test-manager.mjs record <case-id> --result <result> --environment <env> --build <build> --data <data>",
    "                  --executor <who> [--evidence <suite-relative paths>] [--issue <reason>] [--executed-at <utc>] [--root <tests-root>]",
    "  test-manager.mjs record <case-id> --environment <env> --build <build> --data <data> --executor <who>",
    "                  [--issue <reason>] [--root <tests-root>] -- <command> [args...]",
    "",
    "record -- runs the command without a shell, records PASS on exit 0 and FAIL otherwise, and exits",
    "with the command's code. The trace, including the last 40 output lines, is written under the",
    "suite's evidence/ directory: review it for secrets. A command ended by a signal (Ctrl-C or a",
    "crash) or that cannot start is not recorded.",
  ].join("\n");
}

function assertRegular(path, label, errors) {
  if (!existsSync(path)) {
    errors.push(`${label} is missing: ${path}`);
    return false;
  }
  const stat = lstatSync(path);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    errors.push(`${label} must be a regular non-symlink file: ${path}`);
    return false;
  }
  return true;
}

function assertDirectory(path, label, errors) {
  if (!existsSync(path)) {
    errors.push(`${label} is missing: ${path}`);
    return false;
  }
  const stat = lstatSync(path);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    errors.push(`${label} must be a real directory, not a symlink: ${path}`);
    return false;
  }
  return true;
}

function readAsset(name) {
  return readFileSync(join(assetsDir, name), "utf8");
}

function renderAsset(name, values) {
  let content = readAsset(name);
  for (const [key, value] of Object.entries(values)) {
    content = content.replaceAll(`{{${key}}}`, String(value));
  }
  return content;
}

function atomicWrite(path, content) {
  const temp = join(
    dirname(path),
    `.${basename(path)}.test-manager-${process.pid}-${randomBytes(6).toString("hex")}`,
  );
  try {
    writeFileSync(temp, content, { encoding: "utf8", flag: "wx" });
    renameSync(temp, path);
  } catch (error) {
    if (existsSync(temp)) unlinkSync(temp);
    throw error;
  }
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function titleFromSlug(slug) {
  return slug
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function suiteId(slug) {
  return slug.toUpperCase();
}

function parseFrontmatter(content) {
  const match = content.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  if (!match) return null;
  const data = {};
  for (const line of match[1].split("\n")) {
    const field = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!field) continue;
    data[field[1]] = field[2].trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  return data;
}

function withoutFencedCode(content) {
  return content.replace(/```[\s\S]*?```/g, "");
}

function sectionBody(block, heading) {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = block.match(
    new RegExp(`^### ${escaped}\\s*$([\\s\\S]*?)(?=^### |$(?![\\s\\S]))`, "m"),
  );
  return match ? match[1].trim() : "";
}

function meaningful(value) {
  const normalized = String(value ?? "").trim();
  return (
    normalized !== "" &&
    normalized !== "—" &&
    !/\bUNDEFINED\b/i.test(normalized)
  );
}

function optionalPlannedDate(value) {
  return (
    value === undefined ||
    value === "UNPLANNED" ||
    /^\d{4}-\d{2}-\d{2}$/.test(value)
  );
}

function parseCases(path, slug, errors, warnings) {
  const content = withoutFencedCode(readFileSync(path, "utf8"));
  const heading = /^## ([A-Z0-9]+(?:-[A-Z0-9]+)*-C\d{3}) — (.+)$/gm;
  const matches = [...content.matchAll(heading)];
  const cases = [];

  for (let index = 0; index < matches.length; index += 1) {
    const match = matches[index];
    const end =
      index + 1 < matches.length ? matches[index + 1].index : content.length;
    const block = content.slice(match.index, end);
    const id = match[1];
    const title = match[2].trim();
    const labels = {};
    for (const label of block.matchAll(/^- ([A-Za-z][A-Za-z /]+):\s*(.+)$/gm)) {
      labels[label[1].trim()] = label[2].trim();
    }

    if (!CASE_ID.test(id)) errors.push(`${id}: invalid Case ID format`);
    if (!id.startsWith(`${suiteId(slug)}-C`)) {
      errors.push(`${id}: Case ID must use suite prefix ${suiteId(slug)}-C`);
    }
    if (!meaningful(title)) errors.push(`${id}: title is missing`);

    const state = labels.State;
    const priority = labels.Priority;
    if (!CASE_STATES.has(state)) errors.push(`${id}: invalid or missing State`);
    if (!PRIORITIES.has(priority))
      errors.push(`${id}: invalid or missing Priority`);
    for (const required of [
      "Type",
      "Requirement / Risk",
      "Automation",
      "Owner",
    ]) {
      if (!labels[required]) errors.push(`${id}: missing label ${required}`);
    }

    const sections = Object.fromEntries(
      [...REQUIRED_READY_SECTIONS, ...OPTIONAL_CASE_SECTIONS].map((name) => [
        name,
        sectionBody(block, name),
      ]),
    );
    if (state === "READY") {
      if (!meaningful(labels["Requirement / Risk"])) {
        errors.push(`${id}: READY case needs a Requirement / Risk`);
      }
      for (const name of REQUIRED_READY_SECTIONS) {
        const body = sections[name];
        if (!meaningful(body)) errors.push(`${id}: READY case needs ${name}`);
      }
    } else if (state === "DRAFT") {
      const missing = REQUIRED_READY_SECTIONS.filter(
        (name) => !meaningful(sections[name]),
      ).length;
      if (missing)
        warnings.push(
          `${id}: DRAFT case has ${missing} incomplete required sections`,
        );
    }

    cases.push({ id, title, state, priority, labels, sections });
  }

  return cases;
}

function parseRuns(path, errors) {
  const lines = readFileSync(path, "utf8").split("\n");
  const rows = [];
  let tableSeen = false;

  for (const line of lines) {
    if (line.startsWith("| Run ID | Case ID |")) {
      tableSeen = true;
      continue;
    }
    if (!tableSeen || !line.startsWith("|")) continue;
    const columns = line
      .split("|")
      .slice(1, -1)
      .map((cell) => cell.trim());
    if (!columns.length || columns.every((cell) => /^-+:?$/.test(cell)))
      continue;
    if (columns.length !== 10) {
      errors.push(`${path}: run row must have 10 columns`);
      continue;
    }
    const [
      runId,
      caseId,
      environment,
      build,
      data,
      result,
      evidence,
      issue,
      executedAt,
      executor,
    ] = columns;
    rows.push({
      runId,
      caseId,
      environment,
      build,
      data,
      result,
      evidence,
      issue,
      executedAt,
      executor,
    });
  }

  if (!tableSeen) errors.push(`${path}: missing canonical run table`);
  return rows;
}

// Resolve evidence locally without fetching external reports or modifying historical runs.
function missingEvidence(suitePath, evidence) {
  const targets = [];
  // A cell may contain both Markdown links and bare paths. Commas inside links belong to the URL.
  const remainder = evidence.replace(/\[[^\]]*\]\((<[^>]+>|(?:[^()\n]|\([^()]*\))+)\)/g, (_, target) => {
    targets.push(target);
    return "";
  });
  for (const part of remainder.split(/[,;]\s+|\s+·\s+/)) {
    const target = part.trim().replace(/^[,;·]+|[,;·]+$/g, "").trim();
    if (target) targets.push(target);
  }
  if (!targets.length) return [evidence];
  return targets.filter((target) => {
    const href = target.replace(/^<|>$/g, "");
    if (/^https?:\/\//i.test(href)) return !URL.canParse(href);
    const path = href.split("#")[0];
    try {
      return !path || !statSync(resolve(suitePath, decodeURIComponent(path)), { throwIfNoEntry: false })?.isFile();
    } catch {
      return true;
    }
  });
}

function parseStepCaseIds(path) {
  if (!existsSync(path)) return [];
  const content = withoutFencedCode(readFileSync(path, "utf8"));
  return [
    ...content.matchAll(/^## ([A-Z0-9]+(?:-[A-Z0-9]+)*-C\d{3})\s*$/gm),
  ].map((match) => match[1]);
}

// Mirror the platform launcher's data-only parsing so a stale Studio path is visible without launching.
function launcherConfigWarnings(root, platform = process.platform, home = homedir()) {
  const config = join(root, ".env.local");
  const configStat = lstatSync(config, { throwIfNoEntry: false });
  if (!configStat) return [];
  if (configStat.isSymbolicLink() || !configStat.isFile()) {
    return [".env.local must be a regular non-symlink file"];
  }
  const values = readFileSync(config, "utf8")
    .split("\n")
    .map((line) => line.replace(/\r$/, ""))
    .filter((line) => line.startsWith("TEST_MANAGER_SKILL_PATH="))
    .map((line) => line.slice("TEST_MANAGER_SKILL_PATH=".length));
  if (values.length !== 1 || !values[0]) {
    return [".env.local must contain exactly one non-empty TEST_MANAGER_SKILL_PATH"];
  }
  const value = values[0];
  const windows = platform === "win32";
  let target;
  if (value.startsWith("~/") || (windows && value.startsWith("~\\"))) target = join(home, value.slice(2));
  else if (value.startsWith("/") || (windows && /^[A-Za-z]:[\\/]/.test(value))) target = value;
  else return [`.env.local TEST_MANAGER_SKILL_PATH must be absolute or start with ~/: ${value}`];
  const studio = join(target, "scripts", "test-manager-studio.mjs");
  const stat = existsSync(studio) ? lstatSync(studio) : null;
  if (!stat || stat.isSymbolicLink() || !stat.isFile()) {
    return [`.env.local TEST_MANAGER_SKILL_PATH does not point to an installed Test Manager: ${value}`];
  }
  return [];
}

function inspectRoot(root) {
  const errors = [];
  const warnings = [];
  const suites = [];
  const allCases = new Map();
  const allRuns = new Map();

  if (!assertDirectory(root, "test root", errors)) {
    return {
      valid: false,
      root,
      errors,
      warnings,
      suites,
      counts: emptyCounts(),
    };
  }

  for (const file of ROOT_FILES) assertRegular(join(root, file), file, errors);
  if (existsSync(join(root, RUNNER_PROMPT_FILE))) {
    assertRegular(
      join(root, RUNNER_PROMPT_FILE),
      RUNNER_PROMPT_FILE,
      errors,
    );
  }
  if (errors.length)
    return {
      valid: false,
      root,
      errors,
      warnings,
      suites,
      counts: emptyCounts(),
    };

  warnings.push(...launcherConfigWarnings(root));

  const rootMeta = parseFrontmatter(
    readFileSync(join(root, "TESTING.md"), "utf8"),
  );
  if (!rootMeta || rootMeta.schema !== "test-manager/root/v1") {
    errors.push("TESTING.md must use schema test-manager/root/v1");
  }

  const entries = readdirSync(root, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    if (
      entry.isFile() &&
      !ROOT_FILES.includes(entry.name) &&
      !ROOT_HELPER_FILES.has(entry.name) &&
      !ROOT_OPTIONAL_FILES.has(entry.name)
    ) {
      warnings.push(`unrecognized root file: ${entry.name}`);
      continue;
    }
    if (!entry.isDirectory()) continue;

    const slug = entry.name;
    const suitePath = join(root, slug);
    if (!SUITE_SLUG.test(slug))
      errors.push(`invalid suite directory name: ${slug}`);
    if (lstatSync(suitePath).isSymbolicLink()) {
      errors.push(`suite must not be a symlink: ${suitePath}`);
      continue;
    }
    for (const file of SUITE_FILES)
      assertRegular(join(suitePath, file), `${slug}/${file}`, errors);
    if (errors.some((item) => item.includes(`${slug}/`))) continue;

    const meta = parseFrontmatter(
      readFileSync(join(suitePath, "SUITE.md"), "utf8"),
    );
    if (!meta || meta.schema !== "test-manager/suite/v1") {
      errors.push(`${slug}/SUITE.md must use schema test-manager/suite/v1`);
      continue;
    }
    if (meta.suite !== slug)
      errors.push(`${slug}/SUITE.md suite must equal ${slug}`);
    if (!SUITE_RISKS.has(meta.risk))
      errors.push(`${slug}: invalid risk ${meta.risk ?? "missing"}`);
    if (!SUITE_STATES.has(meta.state))
      errors.push(`${slug}: invalid state ${meta.state ?? "missing"}`);
    if (!meaningful(meta.title)) errors.push(`${slug}: missing suite title`);
    if (!meta.owner) errors.push(`${slug}: missing owner`);
    if (!optionalPlannedDate(meta.planned_start))
      errors.push(`${slug}: planned_start must be YYYY-MM-DD or UNPLANNED`);
    if (!optionalPlannedDate(meta.planned_end))
      errors.push(`${slug}: planned_end must be YYYY-MM-DD or UNPLANNED`);
    if (
      /^\d{4}-\d{2}-\d{2}$/.test(meta.planned_start ?? "") &&
      /^\d{4}-\d{2}-\d{2}$/.test(meta.planned_end ?? "") &&
      meta.planned_end < meta.planned_start
    ) {
      errors.push(`${slug}: planned_end must not be before planned_start`);
    }

    const cases = parseCases(
      join(suitePath, "CASES.md"),
      slug,
      errors,
      warnings,
    );
    for (const testCase of cases) {
      if (allCases.has(testCase.id))
        errors.push(`duplicate Case ID: ${testCase.id}`);
      allCases.set(testCase.id, { ...testCase, suite: slug });
    }
    const runs = parseRuns(join(suitePath, "RUNS.md"), errors);
    suites.push({ slug, path: suitePath, meta, cases, runs });
  }

  for (const suite of suites) {
    for (const run of suite.runs) {
      if (!run.runId || run.runId === "—")
        errors.push(`${suite.slug}: run is missing Run ID`);
      if (allRuns.has(run.runId)) errors.push(`duplicate Run ID: ${run.runId}`);
      allRuns.set(run.runId, run);
      if (!allCases.has(run.caseId))
        errors.push(`${run.runId}: unknown Case ID ${run.caseId}`);
      if (!RESULTS.has(run.result))
        errors.push(`${run.runId}: invalid Result ${run.result}`);
      if (!meaningful(run.environment))
        errors.push(`${run.runId}: Environment is required`);
      if (!meaningful(run.build))
        errors.push(`${run.runId}: Build is required`);
      if (!meaningful(run.data)) errors.push(`${run.runId}: Data is required`);
      if (!meaningful(run.executor))
        errors.push(`${run.runId}: Executor is required`);
      if (
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(run.executedAt)
      ) {
        errors.push(`${run.runId}: Executed At must be RFC 3339 UTC`);
      }
      if (
        (run.result === "PASS" || run.result === "FAIL") &&
        !meaningful(run.evidence)
      ) {
        errors.push(`${run.runId}: ${run.result} requires Evidence`);
      }
      if (["PASS", "FAIL"].includes(run.result) && meaningful(run.evidence)) {
        const missing = missingEvidence(suite.path, run.evidence);
        if (missing.length) {
          run.missingEvidence = missing;
          warnings.push(`${run.runId}: evidence unavailable: ${missing.join(", ")}`);
        }
      }
      if (
        ["FAIL", "BLOCKED", "SKIPPED", "INVALID"].includes(run.result) &&
        !meaningful(run.issue)
      ) {
        errors.push(
          `${run.runId}: ${run.result} requires Defect / Blocker / reason`,
        );
      }
    }

    for (const id of parseStepCaseIds(join(suite.path, "STEPS.md"))) {
      if (!allCases.has(id))
        errors.push(`${suite.slug}/STEPS.md references unknown Case ID ${id}`);
      if (!id.startsWith(`${suiteId(suite.slug)}-C`)) {
        errors.push(`${suite.slug}/STEPS.md references another suite: ${id}`);
      }
    }
  }

  try {
    const runnerPromptTemplate = loadRunnerPromptTemplate(root);
    for (const testCase of allCases.values()) {
      renderRunnerPromptTemplate(runnerPromptTemplate, testCase);
    }
  } catch (error) {
    errors.push(error.message);
  }

  const counts = calculateCounts(suites);
  return { valid: errors.length === 0, root, errors, warnings, suites, counts };
}

function emptyCounts() {
  return {
    suites: 0,
    cases: 0,
    ready: 0,
    draft: 0,
    retired: 0,
    pass: 0,
    fail: 0,
    blocked: 0,
    skipped: 0,
    invalid: 0,
    notRun: 0,
  };
}

function currentRuns(suites) {
  const current = new Map();
  for (const suite of suites) {
    for (const run of suite.runs) {
      const assessment = run.result === "PASS" && run.missingEvidence
        ? { ...run, recordedResult: run.result, result: "INVALID" }
        : run;
      current.set(run.caseId, assessment);
    }
  }
  return current;
}

function calculateCounts(suites) {
  const counts = emptyCounts();
  counts.suites = suites.length;
  const current = currentRuns(suites);
  for (const suite of suites) {
    for (const testCase of suite.cases) {
      counts.cases += 1;
      if (testCase.state === "READY") counts.ready += 1;
      if (testCase.state === "DRAFT") counts.draft += 1;
      if (testCase.state === "RETIRED") counts.retired += 1;
      if (testCase.state === "RETIRED") continue;
      const run = current.get(testCase.id);
      if (!run) counts.notRun += 1;
      else counts[run.result.toLowerCase()] += 1;
    }
  }
  return counts;
}

function suiteCurrentResult(suite) {
  const current = currentRuns([suite]);
  const activeCases = suite.cases.filter(
    (testCase) => testCase.state !== "RETIRED",
  );
  const results = activeCases.map(
    (testCase) => current.get(testCase.id)?.result ?? "NOT_RUN",
  );
  if (!activeCases.length || results.every((result) => result === "NOT_RUN"))
    return "NOT_RUN";
  if (results.includes("FAIL")) return "FAIL";
  if (results.includes("BLOCKED")) return "BLOCKED";
  if (results.every((result) => result === "PASS")) return "PASS";
  return "PARTIAL";
}

function gateIndicator(report) {
  const current = currentRuns(report.suites);
  const critical = report.suites.flatMap((suite) => suite.cases)
    .filter((item) => item.state !== "RETIRED" && item.priority === "P0")
    .map((item) => current.get(item.id)?.result);
  if (critical.includes("FAIL")) return "FAIL";
  if (critical.includes("BLOCKED")) return "BLOCKED";
  if (report.counts.fail || report.counts.blocked) return "REVIEW";
  if (critical.some((result) => result !== "PASS")) return "NOT_READY";
  const c = report.counts;
  return c.pass > 0 && c.pass === c.cases - c.retired && !c.draft ? "PASS" : "UNKNOWN";
}

const COMMIT_BUILD = /^([0-9a-f]{7,40})(?![0-9a-z])(.*)$/i;

// A Build names a commit when it starts with 7–40 hex characters; any further text marks it modified.
function commitBuild(value) {
  const match = String(value).trim().match(COMMIT_BUILD);
  return match ? { hash: match[1].toLowerCase(), modified: match[2].trim() !== "" } : null;
}

// Exact strings always match. A clean commit Build also matches when it is a prefix of a full 40-hex
// requested commit, so numeric build IDs never prefix-match and one request never mixes two commits.
// Suffixed runs on the requested commit are reported for any hex request but never counted.
function buildMatch(requested, runBuild) {
  if (runBuild === requested) return "match";
  const want = commitBuild(requested);
  const have = commitBuild(runBuild);
  if (!want || want.modified || !have || !want.hash.startsWith(have.hash)) return "other";
  if (have.modified) return "modified";
  return want.hash.length === 40 ? "match" : "other";
}

function candidateStatus(report, build, caseIds) {
  const selected = new Set(caseIds);
  const pending = new Set(selected);
  const suites = [];
  const cases = [];
  const notCounted = [];
  const warnings = [...report.warnings];
  if (commitBuild(build)?.modified) {
    warnings.push(`requested build ${build} carries a modification suffix and does not identify a clean commit`);
  }
  for (const suite of report.suites) {
    const scoped = suite.cases.filter((item) => item.state !== "RETIRED" && (!selected.size || selected.has(item.id)));
    if (!scoped.length) continue;
    const ids = new Set(scoped.map((item) => item.id));
    const runs = suite.runs.filter((run) => ids.has(run.caseId));
    const matched = runs.map((run) => [run, buildMatch(build, run.build)]);
    for (const [run, kind] of matched) {
      if (kind === "modified") notCounted.push({ runId: run.runId, caseId: run.caseId, build: run.build, result: run.result });
    }
    const onBuild = { ...suite, cases: scoped, runs: matched.filter(([, kind]) => kind === "match").map(([run]) => run) };
    suites.push(onBuild);
    const candidateRuns = currentRuns([onBuild]);
    const historicalRuns = currentRuns([{ runs: matched.filter(([, kind]) => kind !== "match").map(([run]) => run) }]);
    for (const item of scoped) {
      pending.delete(item.id);
      const candidate = candidateRuns.get(item.id);
      const previous = historicalRuns.get(item.id);
      cases.push({
        caseId: item.id,
        state: item.state,
        result: candidate?.result ?? "NOT_RUN",
        runId: candidate?.runId ?? null,
        historical: previous
          ? { build: previous.build, runId: previous.runId, result: previous.result }
          : null,
      });
    }
  }
  if (pending.size) fail("Unknown or retired Case ID: " + [...pending].join(", "));
  const counts = calculateCounts(suites);
  return { build, cases, notCounted, counts, gateIndicator: gateIndicator({ suites, counts }), warnings };
}

function safeCell(value, name, { optional = false } = {}) {
  const text = String(value ?? "").trim();
  if (!text && !optional) fail(`${name} is required`);
  if (text.includes("|") || /[\r\n]/.test(text))
    fail(`${name} must not contain pipes or newlines`);
  if (text.length > 500) fail(`${name} is too long`);
  return text || "—";
}

// Validate a Run before writing anything. Callers never choose the Run ID; it derives from time and ledger order.
function prepareRun(root, payload) {
  const suite = safeCell(payload.suite, "suite");
  const caseId = safeCell(payload.caseId, "caseId");
  const environment = safeCell(payload.environment, "environment");
  const build = safeCell(payload.build, "build");
  const data = safeCell(payload.data, "data");
  const result = safeCell(payload.result, "result");
  const evidence = safeCell(payload.evidence, "evidence", { optional: true });
  const issue = safeCell(payload.issue, "defect / blocker", { optional: true });
  const executor = safeCell(payload.executor, "executor");
  const executedAt = String(payload.executedAt || new Date().toISOString());
  if (!RESULTS.has(result)) fail(`invalid result: ${result}`);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(executedAt)) {
    fail("executedAt must be RFC 3339 UTC");
  }
  if ((result === "PASS" || result === "FAIL") && !meaningful(evidence)) {
    fail(`${result} requires evidence`);
  }
  if (
    ["FAIL", "BLOCKED", "SKIPPED", "INVALID"].includes(result) &&
    !meaningful(issue)
  ) {
    fail(`${result} requires a defect, blocker, waiver, or reason`);
  }

  const report = inspectRoot(root);
  if (!report.valid) fail(`test root is invalid: ${report.errors.join("; ")}`);
  const targetSuite = report.suites.find((item) => item.slug === suite);
  if (!targetSuite || !targetSuite.cases.some((item) => item.id === caseId)) {
    fail(`case does not belong to suite: ${suite}/${caseId}`);
  }
  const ordinal =
    targetSuite.runs.filter((run) => run.caseId === caseId).length + 1;
  const compactTime = executedAt.replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const runId = `${compactTime}-${caseId}-R${ordinal}`;
  return {
    root,
    suitePath: targetSuite.path,
    runId,
    result,
    evidence,
    row: `| ${runId} | ${caseId} | ${environment} | ${build} | ${data} | ${result} | ${evidence} | ${issue} | ${executedAt} | ${executor} |`,
  };
}

// Append one row without rewriting other writers' rows; rollback removes only this row.
function commitRun(prepared) {
  const { root, suitePath, runId, result, evidence, row } = prepared;
  if (["PASS", "FAIL"].includes(result)) {
    const missing = missingEvidence(suitePath, evidence);
    if (missing.length) fail("Evidence unavailable: " + missing.join(", "));
  }
  const path = join(suitePath, "RUNS.md");
  const previous = readFileSync(path, "utf8");
  if (previous.endsWith("\n") && !previous.endsWith("\n\n")) appendFileSync(path, `${row}\n`, "utf8");
  else atomicWrite(path, `${previous.trimEnd()}\n${row}\n`);
  const validation = inspectRoot(root);
  if (!validation.valid) {
    const lines = readFileSync(path, "utf8").split("\n");
    const index = lines.lastIndexOf(row);
    if (index !== -1) lines.splice(index, 1);
    atomicWrite(path, lines.join("\n"));
    fail(`run rejected by validation: ${validation.errors.join("; ")}`);
  }
  atomicWrite(join(root, "SUITES.md"), registryMarkdown(validation));
  atomicWrite(join(root, "STATUS.md"), statusMarkdown(validation));
  return { ok: true, runId };
}

function appendRun(root, payload) {
  return commitRun(prepareRun(root, payload));
}

function registryMarkdown(report) {
  const rows = report.suites
    .sort((a, b) => a.slug.localeCompare(b.slug))
    .map(
      (suite) =>
        `| ${suite.slug} | ${suite.meta.title} | ${suite.meta.risk} | ${suite.meta.state} | ${suite.meta.owner} | ${suite.cases.length} | ${suiteCurrentResult(suite)} |`,
    );
  return [
    "# Test Suites",
    "",
    "This registry is derived from suite state. Regenerate it with `test-manager.mjs status --write`.",
    "",
    "<!-- TEST-MANAGER:SUITES:START -->",
    "",
    "| Suite | Title | Risk | State | Owner | Cases | Current result |",
    "| ----- | ----- | ---- | ----- | ----- | ----: | -------------- |",
    ...rows,
    "",
    "<!-- TEST-MANAGER:SUITES:END -->",
    "",
  ].join("\n");
}

function statusMarkdown(report) {
  const c = report.counts;
  return [
    "# Test Status",
    "",
    "This file is derived. Regenerate it with `test-manager.mjs status --write`.",
    "",
    "<!-- TEST-MANAGER:STATUS:START -->",
    "",
    `- Generated at: ${new Date().toISOString()}`,
    `- Suites: ${c.suites}`,
    `- Cases: ${c.cases} total / ${c.ready} ready / ${c.draft} draft / ${c.retired} retired`,
    `- Current results: ${c.pass} pass / ${c.fail} fail / ${c.blocked} blocked / ${c.skipped} skipped / ${c.invalid} invalid / ${c.notRun} not run`,
    `- Quality gate indicator: ${gateIndicator(report)}`,
    "",
    "The gate indicator is calculated evidence, not release approval. Review TESTING.md exit criteria and residual risk before deciding.",
    "",
    "<!-- TEST-MANAGER:STATUS:END -->",
    "",
  ].join("\n");
}

function serializable(report) {
  return {
    valid: report.valid,
    root: report.root,
    errors: report.errors,
    warnings: report.warnings,
    counts: report.counts,
    gateIndicator: report.valid ? gateIndicator(report) : "INVALID_STATE",
    suites: report.suites.map((suite) => ({
      slug: suite.slug,
      title: suite.meta.title,
      risk: suite.meta.risk,
      state: suite.meta.state,
      owner: suite.meta.owner,
      plannedStart: /^\d{4}-\d{2}-\d{2}$/.test(suite.meta.planned_start ?? "")
        ? suite.meta.planned_start
        : null,
      plannedEnd: /^\d{4}-\d{2}-\d{2}$/.test(suite.meta.planned_end ?? "")
        ? suite.meta.planned_end
        : null,
      cases: suite.cases.length,
      runs: suite.runs.length,
      currentResult: suiteCurrentResult(suite),
    })),
  };
}

function initialize(root, title) {
  if (existsSync(root)) {
    const stat = lstatSync(root);
    if (stat.isSymbolicLink() || !stat.isDirectory())
      fail(`test root is not a real directory: ${root}`);
    const entries = readdirSync(root);
    if (entries.length) {
      const report = inspectRoot(root);
      if (!report.valid)
        fail(`refusing to overwrite non-empty invalid test root: ${root}`);
      return {
        created: false,
        root,
        message: "valid test root already exists",
      };
    }
  }

  const parent = dirname(root);
  if (!existsSync(parent) || !lstatSync(parent).isDirectory()) {
    fail(`parent directory does not exist: ${parent}`);
  }
  const candidate = join(
    parent,
    `.test-manager-init-${process.pid}-${randomBytes(8).toString("hex")}`,
  );
  mkdirSync(candidate, { recursive: false });
  try {
    const values = {
      TITLE: title ?? `${basename(dirname(root))} Testing`,
      DATE: today(),
    };
    writeFileSync(
      join(candidate, "TESTING.md"),
      renderAsset("root-testing.md", values),
      "utf8",
    );
    copyFileSync(
      join(assetsDir, "root-suites.md"),
      join(candidate, "SUITES.md"),
    );
    copyFileSync(
      join(assetsDir, "runner-prompt.md"),
      join(candidate, RUNNER_PROMPT_FILE),
    );
    writeFileSync(
      join(candidate, "STATUS.md"),
      renderAsset("root-status.md", { GENERATED_AT: new Date().toISOString() }),
      "utf8",
    );
    writeFileSync(
      join(candidate, ".env.local"),
      `TEST_MANAGER_SKILL_PATH=${portableSkillPath(skillDir)}\n`,
      "utf8",
    );
    writeFileSync(join(candidate, ".gitignore"), "/.env.local\n", "utf8");
    copyFileSync(join(assetsDir, "studio.sh"), join(candidate, "studio.sh"));
    chmodSync(join(candidate, "studio.sh"), 0o755);
    copyFileSync(join(assetsDir, "studio.cmd"), join(candidate, "studio.cmd"));
    if (existsSync(root)) {
      if (readdirSync(root).length)
        fail(`test root became non-empty during initialization: ${root}`);
      rmSync(root, { recursive: false });
    }
    renameSync(candidate, root);
  } catch (error) {
    if (existsSync(candidate))
      rmSync(candidate, { recursive: true, force: true });
    throw error;
  }
  return { created: true, root, message: "test root initialized" };
}

function createSuite(root, slug, title) {
  if (!SUITE_SLUG.test(slug)) fail(`invalid suite slug: ${slug}`);
  const report = inspectRoot(root);
  if (!report.valid)
    fail(`test root is invalid; run validate before creating a suite`);
  const target = join(root, slug);
  if (existsSync(target)) fail(`suite already exists: ${target}`);
  const candidate = join(
    root,
    `.test-manager-suite-${process.pid}-${randomBytes(8).toString("hex")}`,
  );
  const values = {
    SUITE: slug,
    SUITE_ID: suiteId(slug),
    TITLE: title ?? titleFromSlug(slug),
  };
  mkdirSync(candidate, { recursive: false });
  try {
    writeFileSync(
      join(candidate, "SUITE.md"),
      renderAsset("suite.md", values),
      "utf8",
    );
    writeFileSync(
      join(candidate, "CASES.md"),
      renderAsset("cases.md", values),
      "utf8",
    );
    writeFileSync(
      join(candidate, "RUNS.md"),
      renderAsset("runs.md", values),
      "utf8",
    );
    renameSync(candidate, target);
  } catch (error) {
    if (existsSync(candidate))
      rmSync(candidate, { recursive: true, force: true });
    throw error;
  }
  const updated = inspectRoot(root);
  if (!updated.valid)
    fail(`created suite failed validation: ${updated.errors.join("; ")}`);
  atomicWrite(join(root, "SUITES.md"), registryMarkdown(updated));
  atomicWrite(join(root, "STATUS.md"), statusMarkdown(updated));
  return { root, suite: slug, path: target, message: "suite created" };
}

function printValidation(report, asJson) {
  if (asJson) {
    process.stdout.write(`${JSON.stringify(serializable(report), null, 2)}\n`);
    return;
  }
  console.log(report.valid ? "VALID" : "INVALID");
  console.log(`Root: ${report.root}`);
  console.log(`Suites: ${report.counts.suites}; Cases: ${report.counts.cases}`);
  for (const warning of report.warnings) console.log(`Warning: ${warning}`);
  for (const error of report.errors) console.log(`Error: ${error}`);
}

function printStatus(report, asJson) {
  if (asJson) {
    process.stdout.write(`${JSON.stringify(serializable(report), null, 2)}\n`);
    return;
  }
  const c = report.counts;
  console.log(`Test root: ${report.root}`);
  console.log(`Suites: ${c.suites}`);
  console.log(
    `Cases: ${c.cases} total; ${c.ready} ready; ${c.draft} draft; ${c.retired} retired`,
  );
  console.log(
    `Current: ${c.pass} pass; ${c.fail} fail; ${c.blocked} blocked; ${c.skipped} skipped; ${c.invalid} invalid; ${c.notRun} not run`,
  );
  console.log(`Quality gate indicator: ${gateIndicator(report)}`);
}

function caseSuite(root, caseId) {
  const report = inspectRoot(root);
  if (!report.valid) fail(`test root is invalid: ${report.errors.join("; ")}`);
  const suite = report.suites.find((item) => item.cases.some((testCase) => testCase.id === caseId));
  if (!suite) fail(`Case not found: ${caseId}`);
  return suite.slug;
}

function recordPayload(root, caseId, options) {
  return {
    suite: caseSuite(root, caseId),
    caseId,
    environment: options.environment,
    build: options.build,
    data: options.data,
    executor: options.executor,
    issue: options.issue,
  };
}

function lastLines(text, count = 40) {
  const lines = text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
  return lines.slice(-count).join("\n");
}

function fenced(text) {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((match) => match[0].length));
  const fence = "`".repeat(longest + 1);
  return `${fence}text\n${text}\n${fence}`;
}

function shellWord(value) {
  return /^[A-Za-z0-9_./:=@%+-]+$/.test(value) ? value : JSON.stringify(value);
}

// Run a gate command once and record its exit status as an ordinary validated Run.
async function recordCommand(root, caseId, options) {
  for (const [flag, field] of [["--result", "result"], ["--evidence", "evidence"], ["--executed-at", "executedAt"]]) {
    if (options[field] !== undefined) fail(`${flag} cannot be combined with -- <command>`);
  }
  const base = recordPayload(root, caseId, options);
  prepareRun(root, { ...base, result: "BLOCKED", issue: base.issue ?? "pre-run check" });

  const startedAt = new Date();
  const [command, ...args] = options.run;
  const captured = { stdout: "", stderr: "" };
  const outcome = await new Promise((resolveOutcome) => {
    const child = spawn(command, args, { stdio: ["inherit", "pipe", "pipe"] });
    for (const stream of ["stdout", "stderr"]) {
      child[stream].on("data", (chunk) => {
        process[stream].write(chunk);
        captured[stream] = (captured[stream] + chunk.toString("utf8")).slice(-65536);
      });
    }
    child.on("error", (error) => resolveOutcome({ error }));
    child.on("close", (code, signal) => resolveOutcome({ code, signal }));
  });
  const finishedAt = new Date();
  if (outcome.error) fail(`could not start command: ${outcome.error.message}; nothing recorded`);
  if (outcome.signal) {
    console.error(`test-manager: command ended by ${outcome.signal}; nothing recorded`);
    process.exitCode = 128 + (osConstants.signals[outcome.signal] ?? 0);
    return null;
  }

  const result = outcome.code === 0 ? "PASS" : "FAIL";
  const issue = base.issue ?? (result === "FAIL" ? `Command exited with code ${outcome.code}` : undefined);
  const executedAt = startedAt.toISOString();
  const draft = prepareRun(root, { ...base, result, issue, executedAt, evidence: "pending" });
  const evidence = `evidence/${draft.runId}/${draft.runId}_${caseId}_trace.md`;
  const prepared = prepareRun(root, { ...base, result, issue, executedAt, evidence });
  if (prepared.runId !== draft.runId) fail("run ledger changed while recording; nothing recorded");

  const workspace = realpathSync(dirname(root));
  const cwd = relative(workspace, realpathSync(process.cwd())).split(sep).join("/") || ".";
  const trace = [
    `# Command run ${prepared.runId}`,
    "",
    `- Case: ${caseId}`,
    `- Command: ${options.run.map(shellWord).join(" ")}`,
    `- Working directory (relative to the test root's workspace): ${cwd}`,
    `- Started: ${startedAt.toISOString()}`,
    `- Finished: ${finishedAt.toISOString()}`,
    `- Exit code: ${outcome.code}`,
    `- Result: ${result}`,
    "",
    "## stdout (last 40 lines)",
    "",
    fenced(lastLines(captured.stdout)),
    "",
    "## stderr (last 40 lines)",
    "",
    fenced(lastLines(captured.stderr)),
    "",
  ].join("\n");

  mkdirSync(join(prepared.suitePath, "evidence"), { recursive: true });
  const runDir = join(prepared.suitePath, "evidence", prepared.runId);
  mkdirSync(runDir);
  try {
    writeFileSync(join(prepared.suitePath, evidence), trace, { encoding: "utf8", flag: "wx" });
    commitRun(prepared);
  } catch (error) {
    rmSync(runDir, { recursive: true, force: true });
    throw error;
  }
  console.log(`Recorded ${prepared.runId} ${result}`);
  process.exitCode = outcome.code;
  return { runId: prepared.runId, result };
}

async function main() {
  const { command, options, positionals } = parseArgs(process.argv.slice(2));
  if (options.help || !command) {
    console.log(usage());
    return;
  }

  if (command === "init") {
    if (positionals.length) fail("init accepts no positional arguments");
    const result = initialize(options.root, options.title);
    console.log(`${result.message}: ${result.root}`);
    return;
  }

  if (command === "create-suite") {
    if (positionals.length !== 1)
      fail("create-suite requires exactly one suite slug");
    const result = createSuite(options.root, positionals[0], options.title);
    console.log(`${result.message}: ${result.path}`);
    return;
  }

  if (command === "validate") {
    if (positionals.length) fail("validate accepts no positional arguments");
    const report = inspectRoot(options.root);
    printValidation(report, options.json);
    if (!report.valid) process.exitCode = 1;
    return;
  }

  if (command === "status") {
    if (positionals.length) fail("status accepts no positional arguments");
    const report = inspectRoot(options.root);
    if (!report.valid) {
      printValidation(report, options.json);
      process.exitCode = 1;
      return;
    }
    if (options.caseIds.length && !options.build) fail("--case requires --build");
    if (options.build) {
      if (options.write) fail("Candidate status is read-only. Omit --write.");
      const snapshot = candidateStatus(report, options.build, options.caseIds);
      if (options.json) console.log(JSON.stringify(snapshot, null, 2));
      else {
        console.log(`Candidate ${snapshot.build}: ${snapshot.gateIndicator}`);
        for (const item of snapshot.cases) {
          const history = item.historical ? ` (historical: ${item.historical.result} on ${item.historical.build}, ${item.historical.runId})` : "";
          console.log(`${item.caseId}: ${item.result}${item.runId ? " " + item.runId : ""}${history}`);
        }
        for (const run of snapshot.notCounted) {
          console.log(`Not counted (modified build): ${run.runId} ${run.caseId} ${run.result} on ${run.build}`);
        }
        for (const warning of snapshot.warnings) console.log("Warning: " + warning);
      }
      return;
    }
    if (options.write) {
      atomicWrite(join(options.root, "SUITES.md"), registryMarkdown(report));
      atomicWrite(join(options.root, "STATUS.md"), statusMarkdown(report));
    }
    printStatus(report, options.json);
    return;
  }

  if (command === "record") {
    if (positionals.length !== 1) fail("record requires exactly one Case ID");
    const caseId = positionals[0];
    if (options.run) {
      await recordCommand(options.root, caseId, options);
      return;
    }
    const result = appendRun(options.root, {
      ...recordPayload(options.root, caseId, options),
      result: options.result,
      evidence: options.evidence,
      executedAt: options.executedAt,
    });
    console.log(`Recorded ${result.runId} ${options.result}`);
    return;
  }

  if (command === "prompt") {
    if (positionals.length !== 1)
      fail("prompt requires exactly one Case ID");
    const report = inspectRoot(options.root);
    if (!report.valid) {
      printValidation(report, options.json);
      process.exitCode = 1;
      return;
    }
    const caseId = positionals[0];
    const testCase = report.suites
      .flatMap((suite) => suite.cases)
      .find((candidate) => candidate.id === caseId);
    if (!testCase) fail(`Case not found: ${caseId}`);
    const prompt = buildRunnerPrompt(
      testCase,
      loadRunnerPromptTemplate(options.root),
    );
    const output = {
      caseId,
      prompt,
    };
    console.log(options.json ? JSON.stringify(output, null, 2) : prompt);
    return;
  }

  fail(`unknown command: ${command}`);
}

if (basename(process.argv[1] ?? "") === "test-manager.mjs") {
  main().catch((error) => {
    console.error(`test-manager: ${error.message}`);
    process.exitCode = 1;
  });
}

export {
  RESULTS,
  appendRun,
  atomicWrite,
  buildRunnerPrompt,
  createSuite,
  currentRuns,
  gateIndicator,
  initialize,
  inspectRoot,
  launcherConfigWarnings,
  loadRunnerPromptTemplate,
  meaningful,
  missingEvidence,
  portableSkillPath,
  registryMarkdown,
  renderRunnerPromptTemplate,
  safeCell,
  statusMarkdown,
};
