import { beforeAll, describe, expect, test } from "bun:test";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";

import { createTestFixtureRoot } from "../../test-helpers/fixture-root";
import { createTestGitFixtureRoot, initializeTestGitRepository, runTestGit } from "../../test-helpers/git-remote";
import { skillsetCliArgv } from "../../test-helpers/skillset-cli";
import { answer, exitCodeOf, lintNotRun, orchestrate, readLintRun, skillsetAdapter, type FileOutcome } from "./consumer";
import delegated from "./rope-delegates.json";

const skill = (name: string, body = "Body.", description = `Use ${name}.`) => `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;
const at = (name: string) => `.skillset/skills/${name}/SKILL.md`;
const POLICY = "skillset.lint.yaml";
const BAD = "!`a; b`";

const FILES: Readonly<Record<string, string>> = {
  [at("alpha")]: skill("alpha", "{{> shared:long.md}}"),
  [at("beta")]: skill("beta"),
  [at("gamma")]: skill("gamma"),
  ".skillset/shared/long.md": "Short for now.\n",
  "skillset.yaml": "skillset:\n  name: consumer\n  schema: 1\ncompile:\n  targets: [claude, codex]\n",
};
const WARNED = { ...FILES, [POLICY]: "version: 1\nrules: { eval/skill-coverage: warning }\n" };

const write = async (root: string, files: Readonly<Record<string, string>>) => {
  for (const [path, text] of Object.entries(files)) await Bun.write(join(root, path), text);
};

const workspace = async (files: Readonly<Record<string, string>>) => {
  const disposableRoot = await createTestGitFixtureRoot("skillset-lint-consumer-");
  const root = join(disposableRoot, "repo");
  await write(root, files);
  await initializeTestGitRepository(root, { disposableRoot });
  return root;
};

/** The files Ropes would hand over for a whole workspace: what Git would commit, under the adapter's prefixes. */
const planned = async (root: string) => {
  const { pathPrefixes } = skillsetAdapter([]).descriptor;
  const listed = await runTestGit(root, "ls-files", "--cached", "--others", "--exclude-standard");
  return listed.split("\n").filter((path) => pathPrefixes.some((prefix) => path.startsWith(prefix))).toSorted();
};

const standalone = async (root: string, since?: string) => {
  const child = Bun.spawn([...skillsetCliArgv("check", "--only", "lint", "--json", "--root", root), ...(since === undefined ? [] : [`--since=${since}`])], {
    env: process.env, stderr: "ignore", stdout: "pipe",
  });
  const [stdout, exitCode] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  return { envelope: JSON.parse(stdout), exitCode, stdout };
};

const adapter = () => skillsetAdapter(skillsetCliArgv());
const through = async (root: string, paths?: readonly string[], since?: string) =>
  orchestrate(adapter(), { package: ".", paths: paths ?? await planned(root), root, ...(since === undefined ? {} : { since }) });

type Item = { readonly code: string; readonly message: string; readonly path?: string; readonly range?: { readonly line?: number; readonly path: string }; readonly ruleId?: string; readonly severity: string };
type Row = readonly [path: string, id: string, line: number, severity: string, message: string];
/** Every problem the report lists, by the ID, place and severity both routes must agree on, grouped by file as Ropes prints them. */
const reported = ({ envelope }: Awaited<ReturnType<typeof standalone>>): readonly Row[] => {
  const items: Item[] = [...envelope.data.findings, ...envelope.data.unrecognized];
  return items
    .map(({ code, message, path, range, ruleId, severity }): Row => [range?.path ?? path ?? "skillset.yaml", ruleId ?? code, range?.line ?? 1, severity, message])
    // The sort is stable, so each file keeps the order that Skillset gave.
    .toSorted(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
};
const carried = (steps: readonly FileOutcome[]): readonly Row[] =>
  steps.flatMap(({ findings }) => findings.map(({ message, path, range, rule, severity }): Row => [path, rule, range.start.line, severity, message]));
const statuses = (steps: readonly FileOutcome[]) => Object.fromEntries(steps.map(({ path, status }) => [path, status]));

describe("the whole workspace", () => {
  test.each([
    { exit: 0, files: FILES, found: 0, name: "nothing to report" },
    { exit: 0, files: WARNED, found: 3, name: "warnings alone, which Ropes would block on without an advisory level" },
    { exit: 1, files: { ...WARNED, [at("beta")]: skill("beta", `${BAD}\n\n!\`c; d\``) }, found: 5, name: "errors beside warnings" },
    { exit: 2, files: { ...WARNED, [at("beta")]: skill("beta", BAD), [at("gamma")]: skill("gamma", "{{> shared:missing.md}}") }, found: 5, name: "an error, and a render that failed" },
  ])("both routes agree on $name", async ({ exit, files, found }) => {
    const root = await workspace(files);
    const [alone, run] = await Promise.all([standalone(root), through(root)]);
    expect([alone.exitCode, run.exitCode]).toEqual([exit, exit]);
    expect(reported(alone)).toHaveLength(found);
    expect(carried(run.steps)).toEqual(reported(alone));
    // Every file handed over has exactly one answer.
    expect(run.steps.map(({ path }) => path)).toEqual(await planned(root));
  });

  test("a problem in a file that was not handed over is incomplete, never dropped", async () => {
    const root = await workspace({ ...FILES, [at("beta")]: skill("beta", BAD) });
    const run = await through(root, [at("alpha")]);
    expect(run.exitCode).toBe(2);
    expect(run.steps[0]?.reason).toContain(at("beta"));
  });
});

describe("--since", () => {
  test("both routes select, report and exit alike, and an old problem elsewhere stays out", async () => {
    const root = await workspace({ ...FILES, [at("beta")]: skill("beta", BAD) });
    await write(root, { [at("gamma")]: skill("gamma", "Changed.") });
    const [alone, run] = await Promise.all([standalone(root, "HEAD"), through(root, [at("gamma")], "HEAD")]);
    expect(alone.envelope.data.selection).toMatchObject({ changedPaths: [at("gamma")], notSelected: { errors: 1 }, units: ["workspace", "skill:gamma"] });
    expect([alone.exitCode, run.exitCode]).toEqual([0, 0]);

    await write(root, { [at("gamma")]: skill("gamma", BAD) });
    const [blocked, blockedRun] = await Promise.all([standalone(root, "HEAD"), through(root, [at("gamma")], "HEAD")]);
    expect([blocked.exitCode, blockedRun.exitCode]).toEqual([1, 1]);
    expect(carried(blockedRun.steps)).toEqual(reported(blocked));
    // The whole workspace blocks on the old problem too.
    expect((await through(root)).exitCode).toBe(1);
  });

  test("a file that did not change is not called clean when problems were left out", async () => {
    const root = await workspace({ ...FILES, [at("beta")]: skill("beta", BAD) });
    await write(root, { [at("gamma")]: skill("gamma", "Changed.") });
    const run = await through(root, undefined, "HEAD");
    expect(run.exitCode).toBe(2);
    expect(statuses(run.steps)).toMatchObject({ [at("beta")]: "incomplete", [at("gamma")]: "passed" });
  });

  test("a changed partial reaches its reader, which a list of changed files alone would miss", async () => {
    const root = await workspace({ ...FILES, [POLICY]: "version: 1\nrules: { skill/body-characters: { max: 100, severity: error } }\n" });
    const partial = ".skillset/shared/long.md";
    await write(root, { [partial]: `${"x".repeat(200)}\n` });
    const alone = await standalone(root, "HEAD");
    expect(alone.exitCode).toBe(1);
    expect(reported(alone).map(([path, id]) => [path, id])).toEqual([[at("alpha"), "skill/body-characters"]]);
    const narrow = await through(root, [partial], "HEAD");
    expect(narrow.exitCode).toBe(2);
    expect(narrow.steps[0]?.reason).toContain(at("alpha"));
    // Handing over the whole plan, as `diffScope: "program"` does, carries the finding.
    const wide = await through(root, undefined, "HEAD");
    expect(wide.exitCode).toBe(1);
    expect(carried(wide.steps)).toEqual(reported(alone));
  });

  test("a missing baseline is incomplete on both routes", async () => {
    const root = await workspace(FILES);
    const [alone, run] = await Promise.all([standalone(root, "no-such-ref"), through(root, undefined, "no-such-ref")]);
    expect([alone.exitCode, run.exitCode]).toEqual([2, 2]);
    expect(run.steps[0]?.reason).toContain("no-such-ref");
  });
});

test("a package that is missing or partly there is never a pass, and the reason is kept", async () => {
  const manifest = JSON.stringify({
    namespace: "acme",
    rules: { "acme/short": { count: "bodyCharacters", examples: [{ expect: "pass", facts: { bodyCharacters: 5 } }, { expect: "finding", facts: { bodyCharacters: 6 } }], max: 5, message: "Too long", severity: "error", subject: "skill" } },
    version: 1,
  });
  const installed = "node_modules/acme-rules";
  const pinned = { ...FILES, [POLICY]: "version: 1\npackages: { acme: { name: acme-rules, version: 1.0.0 } }\n" };
  const local = { ...FILES, [POLICY]: "version: 1\npackages: { acme: ./lint/acme }\n" };
  const metadata = JSON.stringify({ name: "acme-rules", version: "1.0.0" });
  const cases: readonly (readonly [string, Readonly<Record<string, string>>])[] = [
    ["not installed", pinned],
    ["another version", { ...pinned, [`${installed}/package.json`]: JSON.stringify({ name: "acme-rules", version: "1.0.1" }), [`${installed}/skillset.lint-package.json`]: manifest }],
    ["installed without its manifest", { ...pinned, [`${installed}/package.json`]: metadata }],
    ["a manifest cut short", { ...pinned, [`${installed}/package.json`]: metadata, [`${installed}/skillset.lint-package.json`]: manifest.slice(0, 60) }],
    ["no directory", local],
    ["a directory without a manifest", { ...local, "lint/acme/README.md": "Rules.\n" }],
  ];
  for (const [name, files] of cases) {
    const root = await workspace(files);
    const [alone, run] = await Promise.all([standalone(root), through(root)]);
    // Alone, exit 1 means "blocked" or "could not start". Only the missing report tells them apart.
    expect([name, alone.exitCode, alone.envelope.data, run.exitCode]).toEqual([name, 1, {}, 2]);
    expect(run.steps.every(({ status }) => status === "incomplete")).toBe(true);
    expect(run.steps[0]?.reason).toContain(alone.envelope.diagnostics[0].message);
  }
  // The same package, whole, gives its own rule's ID on both routes.
  const root = await workspace({ ...local, "lint/acme/skillset.lint-package.json": manifest });
  const [alone, run] = await Promise.all([standalone(root), through(root)]);
  expect([alone.exitCode, run.exitCode]).toEqual([1, 1]);
  expect(carried(run.steps).map(([, rule]) => rule)).toContain("acme/short");
  expect(carried(run.steps)).toEqual(reported(alone));
}, 60_000);

describe("output that can't be trusted", () => {
  let passed: Record<string, any>;
  let blocked: Record<string, any>;
  let selected: Record<string, any>;
  beforeAll(async () => {
    const root = await workspace({ ...FILES, [at("beta")]: skill("beta", BAD) });
    blocked = (await standalone(root)).envelope;
    await write(root, { [at("gamma")]: skill("gamma", "Changed.") });
    await rm(join(root, at("beta")));
    passed = (await standalone(root)).envelope;
    // Nothing is wrong anywhere, so this run has no problems to leave out.
    const clean = await workspace(FILES);
    await write(clean, { [at("gamma")]: skill("gamma", "Changed.") });
    selected = (await standalone(clean, "HEAD")).envelope;
  });
  const outcomes = (exitCode: number, stdout: string, since?: string) =>
    answer(readLintRun({ exitCode, stdout }, since), [at("alpha"), at("beta"), "skillset.yaml"]);
  const verdict = (exitCode: number, stdout: string, since?: string) => exitCodeOf(outcomes(exitCode, stdout, since));
  /** The exit code with the exact reason, so that a check can't pass because another one failed first. */
  const refusal = (exitCode: number, stdout: string, since?: string): readonly unknown[] =>
    [verdict(exitCode, stdout, since), ...new Set(outcomes(exitCode, stdout, since).map(({ reason }) => reason))];
  const refused = (exitCode: number, reason: string): readonly unknown[] => [2, `skillset exited ${exitCode}: ${reason}`];

  test("the unchanged documents are read, and so is one with keys this consumer doesn't know", () => {
    expect(verdict(0, JSON.stringify(passed))).toBe(0);
    expect(verdict(1, JSON.stringify(blocked))).toBe(1);
    expect(verdict(0, JSON.stringify(selected), "HEAD")).toBe(0);
    expect(verdict(0, JSON.stringify({ ...passed, data: { ...passed.data, later: true }, later: true }))).toBe(0);
    // A diagnostic below an error does not contradict a pass.
    expect(verdict(0, JSON.stringify({ ...passed, diagnostics: [{ code: "x", message: "x", severity: "info" }, { code: "x", message: "x", severity: "warning" }] }))).toBe(0);
  });

  test("an exit code that Skillset does not use for lint, or that disagrees with the body, is incomplete", () => {
    for (const exitCode of [1, 2, 3, 4, 127, 130, 137, 139]) expect(refusal(exitCode, JSON.stringify(passed))).toEqual(refused(exitCode, "its result states another exit code"));
    for (const exitCode of [0, 2, 3]) expect(refusal(exitCode, JSON.stringify(blocked))).toEqual(refused(exitCode, "its result states another exit code"));
    for (const exitCode of [0, 1, 2, 3, 137]) expect(refusal(exitCode, "")).toEqual(refused(exitCode, "its output is not one JSON document"));
  });

  test("truncated, doubled and foreign output is incomplete", () => {
    const text = JSON.stringify(passed);
    const cuts = [1, 100, Math.floor(text.length / 2), text.length - 1].map((cut) => text.slice(0, cut));
    for (const stdout of [...cuts, `${text}\n${text}`, `note\n${text}`, "skillset: lint passed"]) {
      expect(refusal(0, stdout)).toEqual(refused(0, "its output is not one JSON document"));
    }
    for (const stdout of ["null", "[]", "0", "true"]) expect([stdout, ...refusal(0, stdout)]).toEqual([stdout, ...refused(0, "its output is not a result")]);
    expect(refusal(0, "{}")).toEqual(refused(0, "unknown result schema undefined"));
  });

  test("a body that contradicts itself, or that another version wrote, is incomplete", () => {
    const { data } = passed;
    const ran = data.coverage.findIndex(({ state }: { state: string }) => state === "ran");
    const off = data.coverage.findIndex(({ state }: { state: string }) => state === "disabled");
    const report = (changes: object) => ({ ...passed, data: { ...data, ...changes } });
    const counted = (changes: object) => report({ summary: { ...data.summary, ...changes } });
    // The rule was off, so changing its entry moves no count.
    const covered = (changes: object) => report({ coverage: data.coverage.with(off, { ...data.coverage[off], ...changes }) });
    const found = (changes: object) => report({ findings: [{ message: "x", ruleId: "skill/x", severity: "warning", ...changes }], summary: { ...data.summary, warnings: 1 } });
    const diagnosed = (diagnostics: unknown) => ({ ...passed, diagnostics });
    const unfinished = data.coverage.with(ran, { ...data.coverage[ran], state: "incomplete" });
    const error = { code: "x", message: "x", severity: "error" };
    const COUNTS = "the report's counts and findings disagree";
    const RULES = "the report's counts and coverage disagree";
    const COVERAGE = "the report has coverage that can't be read";
    const FINDING = "the report has a finding that can't be read";
    const DIAGNOSTICS = "its status is passed, and its diagnostics say otherwise";
    const EXIT = "its result states another exit code";
    const MALFORMED = "the report is malformed";
    const edits: Readonly<Record<string, readonly [envelope: object, reason: string]>> = {
      "another command": [{ ...passed, command: "build" }, "its result is for another command"],
      "another envelope version": [{ ...passed, schemaVersion: "skillset.cli.result@2" }, 'unknown result schema "skillset.cli.result@2"'],
      "another report version": [report({ schema: "skillset.lint.report@2" }), 'unknown report schema "skillset.lint.report@2"'],
      "an unknown status": [report({ status: "skipped" }), 'unknown status "skipped"'],
      "a result with another exit code": [{ ...passed, exitCode: 1 }, EXIT],
      "a result that is not ok": [{ ...passed, ok: false }, EXIT],
      "a block that the exit code calls a pass": [{ ...blocked, exitCode: 0, ok: true }, "its status is blocked"],
      "a pass without a report": [{ ...passed, data: {} }, "there is no lint report"],
      "a pass without data": [{ ...passed, data: null }, "there is no lint report"],
      "a pass without findings": [report({ findings: undefined }), MALFORMED],
      "a pass without unrecognized problems": [report({ unrecognized: undefined }), MALFORMED],
      "a pass without coverage": [report({ coverage: undefined }), MALFORMED],
      "a pass without a summary": [report({ summary: undefined }), MALFORMED],
      "coverage with an entry that is no object": [report({ coverage: [...data.coverage, "ran"] }), MALFORMED],
      "coverage in an unknown state": [covered({ state: "timed-out" }), COVERAGE],
      "coverage without a state": [covered({ state: undefined }), COVERAGE],
      "coverage without a rule": [covered({ ruleId: undefined }), COVERAGE],
      "coverage with a count below zero": [covered({ evaluated: -1 }), COVERAGE],
      "coverage without its skipped units": [covered({ skipped: undefined }), COVERAGE],
      "coverage with a skip that gives no reason": [covered({ skipped: [{ unit: "skill:alpha" }] }), COVERAGE],
      "coverage with a skip that names no unit": [covered({ skipped: [{ reason: "draft" }] }), COVERAGE],
      "a finding without a rule": [found({ ruleId: undefined }), FINDING],
      "a finding without a message": [found({ message: undefined }), FINDING],
      "a finding with an unknown severity": [found({ severity: "fatal" }), FINDING],
      "a pass that lists an error": [report({ findings: blocked.data.findings }), COUNTS],
      "a pass with an unmapped error": [report({ unrecognized: [error] }), COUNTS],
      "one error counted and none listed": [counted({ errors: 1 }), COUNTS],
      "one warning counted and none listed": [counted({ warnings: 1 }), COUNTS],
      "one unfinished rule counted and none listed": [counted({ rulesIncomplete: 1 }), RULES],
      "one more rule counted than ran": [counted({ rulesRun: data.summary.rulesRun + 1 }), RULES],
      "a pass with a rule that could not finish": [report({ coverage: unfinished }), RULES],
      "the same, counted": [report({ coverage: unfinished, summary: { ...data.summary, rulesIncomplete: 1, rulesRun: data.summary.rulesRun - 1 } }), "its status is passed, and its evidence says otherwise"],
      "a pass that lists and counts an error": [report({ findings: blocked.data.findings, summary: { ...data.summary, errors: 1 } }), "its status is passed, with 1 errors"],
      "a pass in which no rule ran": [report({ coverage: [], summary: { ...data.summary, rulesRun: 0 } }), "no rule ran"],
      "a pass with an error diagnostic": [diagnosed([error]), DIAGNOSTICS],
      "a pass with a diagnostic of unknown severity": [diagnosed([{ ...error, severity: "fatal" }]), DIAGNOSTICS],
      "a pass without diagnostics": [diagnosed(undefined), DIAGNOSTICS],
      "a selection nobody asked for": [selected, "it checked only changed files, unasked"],
    };
    for (const [name, [envelope, reason]] of Object.entries(edits)) expect([name, ...refusal(0, JSON.stringify(envelope))]).toEqual([name, ...refused(0, reason)]);
    // A block without an error is as doubtful as a pass with one.
    const empty = { ...blocked, data: { ...blocked.data, findings: [], summary: { ...blocked.data.summary, errors: 0 } } };
    expect(refusal(1, JSON.stringify(empty))).toEqual(refused(1, "its status is blocked, with 0 errors"));
  });

  test("--since that was ignored, measured from another ref, or can't be read is incomplete", () => {
    expect(refusal(0, JSON.stringify(passed), "HEAD")).toEqual(refused(0, "it ignored --since"));
    expect(refusal(0, JSON.stringify(selected), "main")).toEqual(refused(0, 'it measured changes from "HEAD"'));
    const { data } = selected;
    const { selection } = data;
    expect(selection.notSelected).toMatchObject({ errors: 0, warnings: 0 });
    const left = (counts: object) => ({ ...selection, notSelected: { ...selection.notSelected, ...counts } });
    const UNREADABLE = "the report's selection can't be read";
    const LEFT = "its counts of problems left out can't be read";
    const edits: Readonly<Record<string, readonly [selection: unknown, reason: string]>> = {
      "a list": [[], "the report's selection is no object"],
      "null": [null, "the report's selection is no object"],
      "no list of missing evidence": [{ ...selection, missingEvidence: undefined }, UNREADABLE],
      "no counts": [{ ...selection, notSelected: undefined }, UNREADABLE],
      "no changed paths": [{ ...selection, changedPaths: undefined }, UNREADABLE],
      "a changed path that is no text": [{ ...selection, changedPaths: [1] }, UNREADABLE],
      "counts that cancel out": [left({ errors: 1, warnings: -1 }), LEFT],
      "the same, the other way round": [left({ errors: -1, warnings: 1 }), LEFT],
      "half an error": [left({ errors: 0.5 }), LEFT],
      "an error count in text": [left({ errors: "0" }), LEFT],
      "no warning count": [left({ warnings: undefined }), LEFT],
      "missing evidence": [{ ...selection, missingEvidence: [{ code: "baseline-unavailable", message: "x" }] }, "its status is passed, and its evidence says otherwise"],
    };
    for (const [name, [edited, reason]] of Object.entries(edits)) {
      expect([name, ...refusal(0, JSON.stringify({ ...selected, data: { ...data, selection: edited } }), "HEAD")]).toEqual([name, ...refused(0, reason)]);
    }
    // One problem of either kind that was left out is enough to doubt a file that did not change.
    for (const counts of [{ errors: 1 }, { warnings: 1 }]) {
      expect(refusal(0, JSON.stringify({ ...selected, data: { ...data, selection: left(counts) } }), "HEAD")).toEqual([2, "--since left out 1 problems, and this file did not change"]);
    }
  });

  test("a real run of another check, and the answer of a version without lint, are incomplete", async () => {
    const root = await workspace(FILES);
    const child = Bun.spawnSync([...skillsetCliArgv("build", "--yes", "--root", root)]);
    expect(child.exitCode).toBe(0);
    const outputs = Bun.spawnSync([...skillsetCliArgv("check", "--only", "outputs", "--json", "--root", root)]);
    expect(outputs.exitCode).toBe(0);
    expect(refusal(0, outputs.stdout.toString())).toEqual(refused(0, "there is no lint report"));
    // What the published 0.31.0 prints for `check --only lint --json`.
    const old = { changes: [], command: "check", data: {}, diagnostics: [{ code: "cli.usage", message: "skillset: expected --only outputs", severity: "error" }], exitCode: 2, kind: "diagnostics", meta: {}, ok: false, schemaVersion: "skillset.cli.result@1" };
    expect(refusal(2, JSON.stringify(old))).toEqual(refused(2, "skillset: expected --only outputs"));
  });
});

describe("starting Skillset", () => {
  /** A stand-in `skillset` that records each start, then runs `then`. */
  const recorder = async (then: string) => {
    const directory = await createTestFixtureRoot("skillset-lint-recorder-");
    const log = join(directory, "calls.jsonl");
    const script = join(directory, "skillset.ts");
    await Bun.write(script, [
      `import { appendFileSync } from "node:fs";`,
      `const args = process.argv.slice(2);`,
      `appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");`,
      `const real = () => Bun.spawnSync([...${JSON.stringify(skillsetCliArgv())}, ...args], { env: process.env });`,
      `if (args[0] === "--version") { process.stdout.write(real().stdout); process.exit(0); }`,
      then,
    ].join("\n"));
    const calls = async () => (await readFile(log, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    return { calls, command: [process.execPath, script] };
  };

  test.each([
    { exit: 1, name: "a run that blocks", then: `const run = real(); process.stdout.write(run.stdout); process.exitCode = run.exitCode;` },
    { exit: 2, name: "a crash with no output", then: `process.exit(70);` },
    { exit: 2, name: "a run killed after it printed a pass", then: `const run = real(); process.stdout.write(run.stdout.toString()); await Bun.sleep(50); process.kill(process.pid, "SIGKILL");` },
  ])("$name starts it once for every file, and never again", async ({ exit, name, then }) => {
    const blocks = name === "a run that blocks";
    const root = await workspace(blocks ? { ...FILES, [at("beta")]: skill("beta", BAD) } : FILES);
    const { calls, command } = await recorder(then);
    const paths = await planned(root);
    expect(paths.length).toBeGreaterThan(3);
    const run = await orchestrate(skillsetAdapter(command), { package: ".", paths, root });
    expect(run.exitCode).toBe(exit as 1 | 2);
    expect(await calls()).toEqual([["--version"], ["check", "--only", "lint", "--json", "--root", root]]);
  });

  test("no binary is incomplete for every file, from the probe and from the check", async () => {
    const root = await workspace(FILES);
    const missing = skillsetAdapter([join(root, "no-such-skillset")]);
    const input = { package: ".", paths: await planned(root), root };
    expect(await missing.probe()).toMatchObject({ available: false });
    for (const steps of [(await orchestrate(missing, input)).steps, await missing.check(input)]) {
      expect(exitCodeOf(steps)).toBe(2);
      expect(steps.map(({ path }) => path)).toEqual(input.paths);
      expect(steps.every(({ reason }) => reason?.includes("could not be started"))).toBe(true);
    }
  });

  test("a binary that gives no version, or fails while giving one, is not available", async () => {
    const directory = await createTestFixtureRoot("skillset-lint-version-");
    const script = join(directory, "skillset.ts");
    for (const [body, available] of [[`console.log("1.2.3");`, true], [`console.log("hello");`, false], [`console.log("1.2.3"); process.exit(1);`, false]] as const) {
      await Bun.write(script, body);
      expect(await skillsetAdapter([process.execPath, script]).probe()).toMatchObject({ available });
    }
  });

  test("an adapter that leaves a file out, or answers twice for it, has not passed it", async () => {
    const clean = (path: string): FileOutcome => ({ findings: [], path, status: "passed" });
    const run = await orchestrate(
      { check: async () => ["a", "c", "c"].map(clean), probe: async () => ({ available: true }) },
      { package: ".", paths: ["a", "b", "c"], root: "." }
    );
    expect(run).toMatchObject({ exitCode: 2, steps: [{ status: "passed" }, { status: "incomplete" }, { status: "incomplete" }] });
  });

  test("a tool that is not available has not passed, whatever its check would say", async () => {
    const run = await orchestrate(
      { check: async () => [{ findings: [], path: "a", status: "passed" }], probe: async () => ({ available: false }) },
      { package: ".", paths: ["a"], root: "." }
    );
    expect(run).toMatchObject({ exitCode: 2, steps: [{ reason: "skillset is not available", status: "incomplete" }] });
  });

  test("a check of no files starts nothing", async () => {
    const { calls, command } = await recorder("");
    const adapted = skillsetAdapter(command);
    expect(await adapted.check({ package: ".", paths: [], root: "." })).toEqual([]);
    await adapted.probe();
    expect(await calls()).toEqual([["--version"]]);
  });

  test("an answer that claims findings and lists none still blocks", () => {
    expect(exitCodeOf([{ findings: [], path: "a", status: "findings" }])).toBe(1);
  });
});

test("a delegates entry alone gives no verdict, though the Ropes run is clean", () => {
  // Recorded from `rope check --json` at 196cc2591900b04826a002e6ffb38005aa999991, in a
  // workspace where `skillset check --only lint` exits 1. Skillset was never started.
  // Its ropes.toml turned the Markdown and TOML checks off and had one `[delegates.skillset]`
  // entry for lint. `rope doctor --fix` ran first, so Ropes' own setup files were in order and
  // its own checks passed. The JSON is trimmed to the keys that matter here.
  expect(delegated.outcome).toBe("clean");
  expect(delegated.plan.paths.filter((entry) => "delegated" in entry).map(({ path }) => path)).toEqual([at("alpha"), at("beta"), "skillset.yaml"]);
  expect(lintNotRun(delegated)).toBe(true);
  expect(lintNotRun({ plan: { batches: [...delegated.plan.batches, { adapter: "skillset" }] } })).toBe(false);
});
