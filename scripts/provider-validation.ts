import {
  lstat,
  mkdtemp,
  open,
  realpath,
  rename,
  rm,
  unlink,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import {
  assertProviderValidationFreshness,
  getProviderValidationLane,
  listProviderValidationFreshness,
  listProviderValidationLanes,
  type ProviderValidationLaneId,
} from "../packages/provider-evidence/src/provider-validation";
import {
  assertContained,
  assertPathHasNoSymlinks,
  enumerateProviderArtifacts,
  validateCodexMarketplaceConsumer,
  type CodexMarketplaceConsumerReceipt,
  type ProviderArtifactInventory,
} from "./provider-validation-artifacts";
import {
  stageCursorHookConformanceInputs,
  type InternalAuthoringConformanceResult,
  validateCursorHookConformance,
} from "./provider-validation-hooks";
import { validateChatGptPluginConformance } from "./provider-validation-chatgpt";
import { validateAgentPluginConformance } from "./provider-validation-agent-plugins";
import {
  acquireTools,
  stageValidationInputs,
  type ToolPaths,
} from "./provider-validation-hosted";

export { enumerateProviderArtifacts } from "./provider-validation-artifacts";
export type { ProviderArtifactInventory } from "./provider-validation-artifacts";

export interface ValidationCommand {
  readonly argv: readonly [string, ...string[]];
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly expect: "failure" | "success";
  readonly expectedError?: string;
  readonly lane: ProviderValidationLaneId;
  readonly subject: string;
}

export interface CommandResult {
  readonly exitCode: number;
  readonly stderr: string;
  readonly stdout: string;
}

export interface ProviderValidationReportRow {
  readonly count: number;
  readonly lane: ProviderValidationLaneId;
  readonly result: "failed" | "not-run" | "passed";
  readonly surface: string;
  readonly targets: string;
}

export interface ProviderValidationReport {
  readonly checkedAt: string;
  readonly codexMarketplaceConsumers: readonly CodexMarketplaceConsumerReceipt[];
  readonly failures: readonly {
    readonly diagnostic: string;
    readonly lane:
      | ProviderValidationLaneId
      | "all"
      | "skillset-internal-authoring";
    readonly stage:
      | "acquisition"
      | "freshness"
      | "inventory"
      | "staging"
      | "validation";
  }[];
  readonly limitations: readonly {
    readonly lane: ProviderValidationLaneId;
    readonly text: string;
  }[];
  readonly internalAuthoringConformance: readonly InternalAuthoringConformanceResult[];
  readonly ok: boolean;
  readonly rows: readonly ProviderValidationReportRow[];
}

type CommandRunner = (command: ValidationCommand) => Promise<CommandResult>;

export async function validateHostedCodexMarketplaceConsumers(
  marketplaceRoots: readonly string[],
  codexBin: string
): Promise<readonly CodexMarketplaceConsumerReceipt[]> {
  return Promise.all(
    marketplaceRoots.map((marketplaceRoot) =>
      validateCodexMarketplaceConsumer(marketplaceRoot, codexBin)
    )
  );
}

export function buildValidationCommands(
  inventory: ProviderArtifactInventory,
  tools: ToolPaths,
  staged: {
    readonly agentCanary: string;
    readonly claudeCanary: string;
    readonly cursorCanary: string;
    readonly cursorRoots: readonly string[];
    readonly cursorVersionCanary: string;
    readonly codexCanary: string;
    readonly environment?: Readonly<Record<string, string>>;
  }
): readonly ValidationCommand[] {
  const offlineEnv = {
    ...staged.environment,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_AUTOUPDATER: "1",
    npm_config_offline: "true",
    PIP_NO_INDEX: "1",
    UV_OFFLINE: "1",
  };
  return [
    ...inventory.claudePlugins.map((path) =>
      command(
        "claude-product",
        ["node", tools.claude, "plugin", "validate", path, "--strict"],
        path,
        offlineEnv,
        "success",
        path
      )
    ),
    ...inventory.claudeMarketplaces.map((path) =>
      command(
        "claude-product",
        ["node", tools.claude, "plugin", "validate", path, "--strict"],
        path,
        offlineEnv,
        "success",
        dirname(path)
      )
    ),
    command(
      "claude-product",
      [
        "node",
        tools.claude,
        "plugin",
        "validate",
        staged.claudeCanary,
        "--strict",
      ],
      "negative canary",
      offlineEnv,
      "failure",
      staged.claudeCanary
    ),
    ...inventory.codexPlugins.map((path) =>
      command(
        "codex-authoring",
        [tools.codexPython, tools.codexValidator, path],
        path,
        offlineEnv,
        "success",
        path
      )
    ),
    command(
      "codex-authoring",
      [tools.codexPython, tools.codexValidator, staged.codexCanary],
      "negative canary",
      offlineEnv,
      "failure",
      staged.codexCanary
    ),
    ...staged.cursorRoots.map((path) =>
      command(
        "cursor-authoring",
        ["node", join(path, "scripts/validate-plugins.mjs")],
        path,
        offlineEnv,
        "success",
        path
      )
    ),
    command(
      "cursor-authoring",
      ["node", join(staged.cursorCanary, "scripts/validate-plugins.mjs")],
      "negative canary",
      offlineEnv,
      "failure",
      staged.cursorCanary
    ),
    {
      argv: [
        "node",
        join(staged.cursorVersionCanary, "scripts/validate-plugins.mjs"),
      ],
      cwd: staged.cursorVersionCanary,
      env: offlineEnv,
      expect: "failure",
      expectedError: 'Plugin "canary": manifest versions differ:',
      lane: "cursor-authoring",
      subject: "manifest version canary",
    },
    ...inventory.skills.map((path) =>
      command(
        "agent-skills-reference",
        [
          "uv",
          "run",
          "--offline",
          "--frozen",
          "--no-sync",
          "--project",
          tools.agentSkills,
          "skills-ref",
          "validate",
          dirname(path),
        ],
        path,
        offlineEnv,
        "success",
        dirname(path)
      )
    ),
    command(
      "agent-skills-reference",
      [
        "uv",
        "run",
        "--offline",
        "--frozen",
        "--no-sync",
        "--project",
        tools.agentSkills,
        "skills-ref",
        "validate",
        staged.agentCanary,
      ],
      "negative canary",
      offlineEnv,
      "failure",
      staged.agentCanary
    ),
  ];
}

export async function executeValidationCommands(
  commands: readonly ValidationCommand[],
  runner: CommandRunner,
  checkedAt = new Date().toISOString(),
  internalAuthoringConformance: readonly InternalAuthoringConformanceResult[] = [],
  codexMarketplaceConsumers: readonly CodexMarketplaceConsumerReceipt[] = []
): Promise<ProviderValidationReport> {
  const failures: string[] = [];
  const status = new Map<ProviderValidationLaneId, boolean>();
  for (const lane of listProviderValidationLanes()) status.set(lane.id, true);
  for (const check of internalAuthoringConformance) {
    if (check.result === "passed") continue;
    failures.push(
      boundedDiagnostic(
        `skillset-internal-authoring ${check.id}: ${check.diagnostic ?? "failed"}`
      )
    );
  }
  for (const item of commands) {
    let result: CommandResult;
    try {
      result = await runner(item);
    } catch (error) {
      status.set(item.lane, false);
      failures.push(
        boundedDiagnostic(`${item.lane} ${item.subject}: ${message(error)}`)
      );
      continue;
    }
    const passed =
      item.expect === "success"
        ? result.exitCode === 0
        : result.exitCode !== 0 &&
          (item.expectedError === undefined ||
            result.stderr.includes(item.expectedError));
    if (!passed) {
      status.set(item.lane, false);
      const output =
        result.stderr.trim() || result.stdout.trim() || "no output";
      const expected = item.expectedError
        ? `failure containing ${item.expectedError}`
        : item.expect;
      failures.push(
        boundedDiagnostic(
          `${item.lane} ${item.subject}: expected ${expected}, exit ${result.exitCode}; ${output}`
        )
      );
    }
  }
  const counts = countCommands(commands);
  counts.set(
    "codex-authoring",
    (counts.get("codex-authoring") ?? 0) + codexMarketplaceConsumers.length
  );
  const rows = listProviderValidationLanes().map((lane) => ({
    count: counts.get(lane.id) ?? 0,
    lane: lane.id,
    result:
      status.get(lane.id) === true ? ("passed" as const) : ("failed" as const),
    surface: lane.coveredSurfaces.join(", "),
    targets: lane.targets.join(", "),
  }));
  const boundedFailures = failures.map(boundedDiagnostic);
  const report = {
    checkedAt,
    codexMarketplaceConsumers,
    failures: boundedFailures.map((diagnostic) => ({
      diagnostic,
      lane: diagnostic.split(
        " ",
        1
      )[0] as ProviderValidationReport["failures"][number]["lane"],
      stage: "validation" as const,
    })),
    limitations: listProviderValidationLanes().flatMap((lane) =>
      [
        ...lane.limitations,
        `Internal conformance fallback: ${lane.fallback.surfaces.join(", ")} (${lane.fallback.refs.join(", ")}).`,
      ].map((text) => ({ lane: lane.id, text }))
    ),
    internalAuthoringConformance,
    ok: failures.length === 0,
    rows,
  } satisfies ProviderValidationReport;
  if (failures.length > 0) {
    throw new ProviderValidationFailure(report, boundedFailures);
  }
  return report;
}

export class ProviderValidationFailure extends Error {
  constructor(
    readonly report: ProviderValidationReport,
    readonly failures: readonly string[]
  ) {
    super(
      [
        "skillset: hosted provider validation failed",
        ...failures.map((failure) => `- ${failure}`),
      ].join("\n")
    );
  }
}

export function renderProviderValidationReport(
  report: ProviderValidationReport
): string {
  const freshness = listProviderValidationFreshness(report.checkedAt);
  return [
    "# Hosted provider validation",
    "",
    "| Lane | Targets | Covered surface | Count | Result |",
    "| --- | --- | --- | ---: | --- |",
    ...report.rows.map(
      (row) =>
        `| ${row.lane} | ${row.targets} | ${row.surface} | ${row.count} | ${row.result} |`
    ),
    "",
    "## Pin freshness",
    "",
    `Checked at: ${report.checkedAt}`,
    "",
    "| Lane | Exact pin | Source published | Retrieved | Last successful validation | Age | Status |",
    "| --- | --- | --- | --- | --- | ---: | --- |",
    ...freshness.map((item) => {
      const lane = getProviderValidationLane(item.lane);
      return `| ${item.lane} | ${item.pin} | ${item.sourcePublishedAt} | ${lane.retrievedAt} | [${item.lastSuccessfulValidationAt}](${lane.lastSuccessfulValidation.url}) | ${item.ageDays} days | ${item.status} |`;
    }),
    ...(report.internalAuthoringConformance.length === 0
      ? []
      : [
          "",
          "## Skillset internal authoring conformance",
          "",
          "These Skillset-owned checks cover generated surfaces outside the pinned provider validators: portable Agent Plugins manifests, ChatGPT root manifests, and Cursor hook files. They are authoring conformance only, not product or runtime proof.",
          "",
          "| Check | Attribution | Target | Surface | Result |",
          "| --- | --- | --- | --- | --- |",
          ...report.internalAuthoringConformance.map(
            (check) =>
              `| ${check.id} | ${check.attribution} | ${check.target} | ${check.surface} | ${check.result} |`
          ),
        ]),
    ...(report.codexMarketplaceConsumers.length === 0
      ? []
      : [
          "",
          "## Codex marketplace consumer",
          "",
          "| Catalog | Codex version | Resolved plugins |",
          "| --- | --- | --- |",
          ...report.codexMarketplaceConsumers.map(
            (receipt) =>
              `| ${receipt.catalogName} | ${receipt.codexVersion} | ${receipt.pluginIds.join(", ")} |`
          ),
        ]),
    ...(report.failures.length === 0
      ? []
      : [
          "",
          "## Failure evidence",
          "",
          ...report.failures.map(
            (item) =>
              `- **${item.stage} / ${item.lane}:** ${boundedDiagnostic(item.diagnostic)}`
          ),
        ]),
    "",
    "## Limitations and internal fallback",
    "",
    ...report.limitations.map((item) => `- **${item.lane}:** ${item.text}`),
    "",
  ].join("\n");
}

export interface HostedProviderValidationOptions {
  /**
   * Validate even when the recorded receipt is past its freshness window.
   * Only the maintainer-dispatched refresh run sets this: it is the run whose
   * passing URL and completion time renew `lastSuccessfulValidation`, so it
   * cannot itself be gated on that receipt being fresh.
   */
  readonly refresh?: boolean;
}

export async function runHostedProviderValidation(
  root: string,
  reportPath: string,
  checkedAt = new Date().toISOString(),
  options: HostedProviderValidationOptions = {}
): Promise<ProviderValidationReport> {
  if (process.env.GITHUB_ACTIONS !== "true") {
    throw new Error(
      "skillset: provider validation is hosted-only and requires GITHUB_ACTIONS=true"
    );
  }
  const runnerTemp = process.env.RUNNER_TEMP;
  if (runnerTemp === undefined)
    throw new Error("skillset: provider validation requires RUNNER_TEMP");
  const canonicalRunnerTemp = await realpath(runnerTemp);
  const canonicalReportParent = await realpath(dirname(resolve(reportPath)));
  await assertContained(canonicalRunnerTemp, canonicalReportParent);
  await assertPathHasNoSymlinks(canonicalRunnerTemp, canonicalReportParent);
  await rejectExistingReportSymlink(reportPath);
  let temp: string | undefined;
  let report: ProviderValidationReport | undefined;
  let failure: unknown;
  let stage: ProviderValidationReport["failures"][number]["stage"] =
    "freshness";
  try {
    if (options.refresh !== true) assertProviderValidationFreshness(checkedAt);
    stage = "inventory";
    temp = await mkdtemp(
      join(canonicalRunnerTemp, "skillset-provider-validation-")
    );
    const inventory = await enumerateProviderArtifacts(root);
    stage = "acquisition";
    const tools = await acquireTools(temp);
    stage = "staging";
    const staged = await stageValidationInputs(root, temp, inventory, tools);
    stage = "validation";
    const internalAuthoringConformance = [
      ...(await validateChatGptPluginConformance(
        staged.inventory.pluginPackages
      )),
      ...(await validateAgentPluginConformance(staged.inventory.pluginPackages)),
      ...(await validateCursorHookConformance(
        await stageCursorHookConformanceInputs(temp)
      )),
    ];
    const codexMarketplaceConsumers =
      await validateHostedCodexMarketplaceConsumers(
        staged.codexMarketplaceRoots,
        tools.codex
      );
    try {
      report = await executeValidationCommands(
        buildValidationCommands(staged.inventory, tools, staged),
        spawnCommand,
        checkedAt,
        internalAuthoringConformance,
        codexMarketplaceConsumers
      );
    } catch (error) {
      if (error instanceof ProviderValidationFailure) report = error.report;
      throw error;
    }
  } catch (error) {
    failure = error;
    report ??= createFailedReport(stage, message(error), checkedAt);
  } finally {
    try {
      if (report !== undefined) {
        report = normalizeProviderValidationReport(report, [
          [canonicalRunnerTemp, "$RUNNER_TEMP"],
          [resolve(root), "$CHECKOUT"],
          ...(temp === undefined
            ? []
            : ([[temp, "$VALIDATION_TEMP"]] as const)),
        ]);
        await writeReportAtomic(
          reportPath,
          renderProviderValidationReport(report)
        );
      }
    } finally {
      if (temp !== undefined) await rm(temp, { force: true, recursive: true });
    }
  }
  if (failure !== undefined) {
    if (failure instanceof Error) throw failure;
    throw new Error(message(failure));
  }
  if (report === undefined)
    throw new Error("skillset: provider validation produced no report");
  return report;
}

async function spawnCommand(item: ValidationCommand): Promise<CommandResult> {
  const child = Bun.spawn(
    [...buildNetworkIsolatedArgv(item, process.getuid?.(), process.getgid?.())],
    {
      cwd: item.cwd,
      env: { PATH: "/usr/bin:/bin" },
      stderr: "pipe",
      stdout: "pipe",
    }
  );
  const [exitCode, stderr, stdout] = await Promise.all([
    child.exited,
    new Response(child.stderr).text(),
    new Response(child.stdout).text(),
  ]);
  return { exitCode, stderr, stdout };
}

export function buildNetworkIsolatedArgv(
  item: ValidationCommand,
  uid: number | undefined,
  gid: number | undefined
): readonly [string, ...string[]] {
  if (uid === undefined || gid === undefined)
    throw new Error(
      "skillset: hosted provider validation requires POSIX user identifiers"
    );
  const environment = {
    CI: "1",
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    ...item.env,
  };
  return [
    "/usr/bin/sudo",
    "--non-interactive",
    "/usr/bin/unshare",
    "--net",
    `--setuid=${uid}`,
    `--setgid=${gid}`,
    "--",
    "/usr/bin/env",
    "-i",
    ...Object.entries(environment)
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([key, value]) => `${key}=${value}`),
    ...item.argv,
  ];
}

async function rejectExistingReportSymlink(path: string): Promise<void> {
  try {
    if ((await lstat(path)).isSymbolicLink())
      throw new Error(
        `skillset: provider validation rejects symlink report target ${path}`
      );
  } catch (error) {
    if (isMissing(error)) return;
    throw error;
  }
}

async function writeReportAtomic(
  path: string,
  contents: string
): Promise<void> {
  await rejectExistingReportSymlink(path);
  const temporaryDirectory = await mkdtemp(
    join(dirname(path), ".skillset-provider-report-")
  );
  const temporary = join(temporaryDirectory, "report.md");
  try {
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(contents, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rejectExistingReportSymlink(path);
    await rename(temporary, path);
  } catch (error) {
    throw error;
  } finally {
    await unlink(temporary).catch(() => undefined);
    await rm(temporaryDirectory, { force: true, recursive: true });
  }
}

export function normalizeProviderValidationReport(
  report: ProviderValidationReport,
  replacements: readonly (readonly [string, string])[]
): ProviderValidationReport {
  const orderedReplacements = [...replacements].toSorted(
    ([left], [right]) => right.length - left.length
  );
  return {
    ...report,
    failures: report.failures.map((failure) => ({
      ...failure,
      diagnostic: boundedDiagnostic(
        orderedReplacements.reduce(
          (value, [source, replacement]) =>
            value.replaceAll(source, replacement),
          failure.diagnostic
        )
      ),
    })),
  };
}

function command(
  lane: ProviderValidationLaneId,
  argv: readonly [string, ...string[]],
  subject: string,
  env: Readonly<Record<string, string>>,
  expect: ValidationCommand["expect"],
  cwd: string
): ValidationCommand {
  return {
    argv,
    cwd,
    env,
    expect,
    lane,
    subject,
  };
}

function countCommands(
  commands: readonly ValidationCommand[]
): Map<ProviderValidationLaneId, number> {
  const counts = new Map<ProviderValidationLaneId, number>();
  for (const item of commands) {
    if (item.expect === "failure") continue;
    counts.set(item.lane, (counts.get(item.lane) ?? 0) + 1);
  }
  return counts;
}

function createFailedReport(
  stage: ProviderValidationReport["failures"][number]["stage"],
  diagnostic: string,
  checkedAt: string
): ProviderValidationReport {
  return {
    checkedAt,
    codexMarketplaceConsumers: [],
    failures: [
      {
        diagnostic: boundedDiagnostic(diagnostic),
        lane: "all",
        stage,
      },
    ],
    limitations: listProviderValidationLanes().flatMap((lane) =>
      [
        ...lane.limitations,
        `Internal conformance fallback: ${lane.fallback.surfaces.join(", ")} (${lane.fallback.refs.join(", ")}).`,
      ].map((text) => ({ lane: lane.id, text }))
    ),
    internalAuthoringConformance: [],
    ok: false,
    rows: listProviderValidationLanes().map((lane) => ({
      count: 0,
      lane: lane.id,
      result: "not-run",
      surface: lane.coveredSurfaces.join(", "),
      targets: lane.targets.join(", "),
    })),
  };
}

function boundedDiagnostic(value: string): string {
  const normalized = value.replaceAll(/\s+/g, " ").trim();
  const limit = 500;
  const marker = " … [truncated] … ";
  if (normalized.length <= limit) return normalized;
  const tailLength = 120;
  return `${normalized.slice(0, limit - marker.length - tailLength)}${marker}${normalized.slice(-tailLength)}`;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function main(args: readonly string[]): Promise<void> {
  const refresh = args.length === 4 && args[3] === "--refresh";
  if (
    (args.length !== 3 && !refresh) ||
    args[0] !== "run" ||
    args[1] !== "--report"
  ) {
    throw new Error(
      "skillset: expected provider-validation run --report <path> [--refresh]"
    );
  }
  const report = await runHostedProviderValidation(
    process.cwd(),
    resolve(args[2]!),
    undefined,
    { refresh }
  );
  process.stdout.write(renderProviderValidationReport(report));
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(message(error));
    process.exitCode = 1;
  });
}
