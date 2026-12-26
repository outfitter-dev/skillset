/**
 * A test-only model of the adapter that Ropes would need to run Skillset lint.
 * It matches the `Adapter` interface in `outfitter-dev/ropes` at
 * 196cc2591900b04826a002e6ffb38005aa999991 (`packages/core/src/adapters/adapter.ts`).
 * That is not enough to run it there: Ropes also needs a config key that turns
 * it on, and has no `skillset.enabled` yet. It imports nothing from Ropes and
 * nothing from Skillset. It knows the CLI only by its exit code and JSON.
 *
 * It never decides what a rule means. Whatever it can't verify is `incomplete`.
 */

/** The id a Ropes plan would name this adapter by. */
export const ADAPTER = "skillset";

const ENVELOPE_SCHEMA = "skillset.cli.result@1";
const REPORT_SCHEMA = "skillset.lint.report@1";
const EXIT_CODES: Readonly<Record<string, number>> = { blocked: 1, incomplete: 2, passed: 0 };
/** Where a finding goes when Skillset knows no authored file for it. */
const MANIFEST = "skillset.yaml";

/** Ropes' `Finding`, as far as this adapter fills it. */
export interface Finding {
  readonly enforcement?: { readonly level: "advisory"; readonly source: { readonly kind: "default" } };
  readonly fixable: false;
  readonly message: string;
  readonly path: string;
  readonly range: { readonly start: { readonly column: number; readonly line: number } };
  readonly rule: string;
  readonly severity: "error" | "warning";
  readonly source: typeof ADAPTER;
}

export interface FileOutcome {
  readonly findings: readonly Finding[];
  readonly path: string;
  readonly reason?: string;
  readonly status: "findings" | "incomplete" | "passed";
}

/** Ropes' `StepInput`, with the one field it doesn't have yet. */
export interface StepInput {
  readonly package: string;
  readonly paths: readonly string[];
  readonly root: string;
  /** The Git ref for `--since`. Ropes knows the revision and doesn't pass it to an adapter. */
  readonly since?: string;
}

export interface Probe {
  readonly available: boolean;
  readonly reason?: string;
  readonly version?: string;
}

interface Exit {
  readonly exitCode: number;
  readonly stdout: string;
}

interface LintRun {
  /** Changed source files, for a `--since` run. Their units are always selected. */
  readonly changed?: ReadonlySet<string>;
  readonly findings: readonly Finding[];
  /** Problems a `--since` run counted and didn't list. */
  readonly hidden: number;
  /** Set when Skillset itself says lint could not finish. */
  readonly incomplete?: string;
}

type Read = { readonly ok: false; readonly reason: string } | ({ readonly ok: true } & LintRun);

type Json = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const listOf = (value: unknown): readonly Json[] | undefined => Array.isArray(value) && value.every(isObject) ? value : undefined;
const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const position = (value: unknown): number => typeof value === "number" && Number.isInteger(value) && value > 0 ? value : 1;

const COVERAGE_STATES: ReadonlySet<unknown> = new Set(["disabled", "incomplete", "not-applicable", "ran"]);
/** A state this consumer doesn't know could mean that a rule did not finish. */
const isCoverage = ({ evaluated, ruleId, skipped, state }: Json): boolean =>
  isText(ruleId) && COVERAGE_STATES.has(state) && (evaluated === undefined || isCount(evaluated)) &&
  listOf(skipped)?.every(({ reason, unit }) => isText(reason) && isText(unit)) === true;

/** One finding, or one entry without a rule ID, which Skillset still counts by its severity. */
const findingFrom = (item: Json, id: unknown, place: Json): Finding | undefined => {
  const { message, severity } = item;
  if (!isText(id) || !isText(message) || (severity !== "error" && severity !== "warning")) return undefined;
  return {
    // Ropes blocks on any finding that has no enforcement, and a Skillset warning doesn't block.
    ...(severity === "warning" ? { enforcement: { level: "advisory", source: { kind: "default" } } } : {}),
    fixable: false,
    message,
    path: isText(place.path) ? place.path : MANIFEST,
    range: { start: { column: position(place.column), line: position(place.line) } },
    rule: id,
    severity,
    source: ADAPTER,
  };
};

/**
 * Turns one run into findings, or says why it can't be used. The exit code, the
 * envelope, the status, the counts and the coverage must all tell one story.
 */
export const readLintRun = ({ exitCode, stdout }: Exit, since?: string): Read => {
  const no = (reason: string): Read => ({ ok: false, reason: `skillset exited ${exitCode}: ${reason}` });
  let envelope: unknown;
  try {
    envelope = JSON.parse(stdout);
  } catch {
    return no("its output is not one JSON document");
  }
  if (!isObject(envelope)) return no("its output is not a result");
  if (envelope.schemaVersion !== ENVELOPE_SCHEMA) return no(`unknown result schema ${JSON.stringify(envelope.schemaVersion)}`);
  if (envelope.exitCode !== exitCode || envelope.ok !== (exitCode === 0)) return no("its result states another exit code");
  if (envelope.command !== "check") return no("its result is for another command");
  const { data } = envelope;
  if (!isObject(data) || data.schema === undefined) {
    // A usage error, or a workspace, policy or package that can't be read. There is no verdict.
    const message = listOf(envelope.diagnostics)?.find((item) => isText(item.message))?.message;
    return no(isText(message) ? message : "there is no lint report");
  }
  if (data.schema !== REPORT_SCHEMA) return no(`unknown report schema ${JSON.stringify(data.schema)}`);
  const { selection, status, summary } = data;
  if (!isText(status) || !Object.hasOwn(EXIT_CODES, status)) return no(`unknown status ${JSON.stringify(status)}`);
  if (EXIT_CODES[status] !== exitCode) return no(`its status is ${status}`);

  const listed = listOf(data.findings);
  const unrecognized = listOf(data.unrecognized);
  const coverage = listOf(data.coverage);
  if (listed === undefined || unrecognized === undefined || coverage === undefined || !isObject(summary)) return no("the report is malformed");
  if (!coverage.every(isCoverage)) return no("the report has coverage that can't be read");
  const findings: Finding[] = [];
  for (const finding of [
    ...listed.map((item) => findingFrom(item, item.ruleId, isObject(item.range) ? item.range : {})),
    ...unrecognized.map((item) => findingFrom(item, item.code, item)),
  ]) {
    if (finding === undefined) return no("the report has a finding that can't be read");
    findings.push(finding);
  }
  const errors = findings.filter(({ severity }) => severity === "error").length;
  if (summary.errors !== errors || summary.warnings !== findings.length - errors) return no("the report's counts and findings disagree");
  const inState = (state: string) => coverage.filter((rule) => rule.state === state).length;
  const unfinished = inState("incomplete");
  if (summary.rulesIncomplete !== unfinished || summary.rulesRun !== inState("ran")) return no("the report's counts and coverage disagree");

  if ((selection !== undefined) !== (since !== undefined)) return no(since === undefined ? "it checked only changed files, unasked" : "it ignored --since");
  let hidden = 0;
  let changed: ReadonlySet<string> | undefined;
  let missing: readonly Json[] = [];
  if (selection !== undefined) {
    if (!isObject(selection)) return no("the report's selection is no object");
    const evidence = listOf(selection.missingEvidence);
    if (evidence === undefined || !isObject(selection.notSelected) || !Array.isArray(selection.changedPaths) || !selection.changedPaths.every(isText)) {
      return no("the report's selection can't be read");
    }
    if (selection.since !== since) return no(`it measured changes from ${JSON.stringify(selection.since)}`);
    const { errors: hiddenErrors, warnings: hiddenWarnings } = selection.notSelected;
    // A negative count could cancel out a real one, and hide it.
    if (!isCount(hiddenErrors) || !isCount(hiddenWarnings)) return no("its counts of problems left out can't be read");
    hidden = hiddenErrors + hiddenWarnings;
    changed = new Set(selection.changedPaths);
    missing = evidence;
  }

  if ((status === "incomplete") !== (unfinished > 0 || missing.length > 0)) return no(`its status is ${status}, and its evidence says otherwise`);
  if (status !== "incomplete") {
    if ((status === "blocked") !== (errors > 0)) return no(`its status is ${status}, with ${errors} errors`);
    // A report that judged nothing is not a pass.
    if (summary.rulesRun === 0) return no("no rule ran");
  }
  if (status === "passed" && listOf(envelope.diagnostics)?.every(({ severity }) => severity === "info" || severity === "warning") !== true) {
    return no("its status is passed, and its diagnostics say otherwise");
  }
  const cause = missing.find((item) => isText(item.message))?.message;
  return {
    ...(changed === undefined ? {} : { changed }),
    findings,
    hidden,
    ...(status === "incomplete" ? { incomplete: isText(cause) ? cause : `${unfinished} lint rules could not finish` } : {}),
    ok: true,
  };
};

const ALL = (paths: readonly string[], reason: string, findings: readonly Finding[] = []): FileOutcome[] =>
  paths.map((path) => ({ findings: findings.filter((finding) => finding.path === path), path, reason, status: "incomplete" }));

/** One answer for each path handed over, as Ropes requires. */
export const answer = (run: Read, paths: readonly string[]): readonly FileOutcome[] => {
  if (!run.ok) return ALL(paths, run.reason);
  const { changed, findings, hidden, incomplete } = run;
  if (incomplete !== undefined) return ALL(paths, incomplete, findings);
  const planned = new Set(paths);
  const elsewhere = [...new Set(findings.flatMap(({ path }) => planned.has(path) ? [] : [path]))];
  // A finding that no answer can carry would vanish from the result.
  if (elsewhere.length > 0) return ALL(paths, `skillset reported findings for paths that were not handed over: ${elsewhere.join(", ")}`, findings);
  return paths.map((path): FileOutcome => {
    const own = findings.filter((finding) => finding.path === path);
    if (own.length > 0) return { findings: own, path, status: "findings" };
    // `--since` says how many problems it hid and not where, so only a changed file is known to be clean.
    if (hidden > 0 && changed?.has(path) !== true) {
      return { findings: [], path, reason: `--since left out ${hidden} problems, and this file did not change`, status: "incomplete" };
    }
    return { findings: [], path, status: "passed" };
  });
};

/**
 * `command` starts the Skillset CLI. An adapter in Ropes would use `["skillset"]`,
 * found in the repository's own packages first.
 */
export const skillsetAdapter = (command: readonly string[]) => {
  const run = async (args: readonly string[], cwd?: string): Promise<Exit | undefined> => {
    try {
      const child = Bun.spawn([...command, ...args], {
        ...(cwd === undefined ? {} : { cwd }),
        env: { ...process.env, NO_COLOR: "1" },
        stderr: "ignore",
        stdin: "ignore",
        stdout: "pipe",
      });
      const [stdout, exitCode] = await Promise.all([new Response(child.stdout).text(), child.exited]);
      return { exitCode, stdout };
    } catch {
      // Not on PATH, or not executable.
      return undefined;
    }
  };
  /** One run for every path. It is never retried, and never started once for each path. */
  const check = async ({ paths, root, since }: StepInput): Promise<readonly FileOutcome[]> => {
    if (paths.length === 0) return [];
    const exit = await run(
      ["check", "--only", "lint", "--json", "--root", root, ...(since === undefined ? [] : [`--since=${since}`])],
      root
    );
    return exit === undefined ? ALL(paths, "skillset could not be started") : answer(readLintRun(exit, since), paths);
  };
  const probe = async (): Promise<Probe> => {
    const exit = await run(["--version"]);
    if (exit === undefined) return { available: false, reason: "skillset could not be started" };
    const version = /^\d+\.\d+\.\d+(?:-[\w.]+)?$/u.exec(exit.stdout.trim())?.[0];
    return exit.exitCode === 0 && version !== undefined
      ? { available: true, version }
      : { available: false, reason: "skillset gave no version" };
  };
  return {
    check,
    descriptor: {
      // Ropes selects only Markdown and TOML by default, and lint reads YAML, JSON and scripts too.
      contributesDefaultScope: true,
      // Any file can decide what lint finds: a policy, a package, an include, or a directory a rule covers.
      diffScope: "program",
      enabledBy: "skillset.enabled",
      extensions: ["*"],
      id: ADAPTER,
      optIn: true,
      // Planned whatever `include` says, so a workspace with lint on always has a step that must answer.
      owns: [MANIFEST],
      pathPrefixes: [".skillset/", "skillset."],
      platforms: ["darwin", "linux", "win32"],
      programInputs: ["*"],
      tool: "skillset",
      unit: "workspace",
      versionRange: "*",
      writes: false,
    },
    fix: check,
    probe,
  } as const;
};

/** Ropes' `outcomeOf` as an exit code: incomplete wins, and only advisory findings don't block. */
export const exitCodeOf = (steps: readonly FileOutcome[]): 0 | 1 | 2 => {
  if (steps.some(({ status }) => status === "incomplete")) return 2;
  return steps.some(({ findings, status }) =>
    status === "findings" && (findings.length === 0 || findings.some(({ enforcement }) => enforcement?.level !== "advisory"))
  ) ? 1 : 0;
};

/** What the Ropes runner does with one workspace batch: one probe, one check, and no answer is no pass. */
export const orchestrate = async (
  adapter: Pick<ReturnType<typeof skillsetAdapter>, "check" | "probe">,
  input: StepInput
): Promise<{ readonly exitCode: 0 | 1 | 2; readonly steps: readonly FileOutcome[] }> => {
  const probe = await adapter.probe();
  const answers = probe.available ? await adapter.check(input) : ALL(input.paths, probe.reason ?? "skillset is not available");
  const steps = input.paths.map((path) => {
    const own = answers.filter((step) => step.path === path);
    return own.length === 1 && own[0] !== undefined ? own[0] : { findings: [], path, reason: "skillset gave no single answer", status: "incomplete" as const };
  });
  return { exitCode: exitCodeOf(steps), steps };
};

/**
 * Whether a Ropes run left Skillset lint out of its plan. The run's `outcome`
 * covers only the steps in that plan, so it then says nothing about lint. A
 * planned batch is not a pass either: only its own answers are.
 */
export const lintNotRun = ({ plan }: { readonly plan: { readonly batches: readonly { readonly adapter: string }[] } }): boolean =>
  plan.batches.every(({ adapter }) => adapter !== ADAPTER);
