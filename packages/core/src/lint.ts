import { readFile, stat } from "./workspace-fs";
import { basename, dirname, join } from "node:path";

import { type LintDiagnostic, type LintSubject, runLintRules } from "@skillset/lint";

import { isOutputSelected } from "./config";
import { validateHookDefinition } from "./hooks";
import {
  findPluginRootScriptLinks,
  findUndeclaredResourceLinks,
  isScriptTargetPath,
} from "./resources";
import { logicalDiagnosticPath, toLogicalDiagnosticPath } from "./path";
import { resolveRenderedSkillCopies } from "./project-use";
import { loadBuildGraph } from "./resolver";
import {
  readAllowedTools,
  readClaudeNativeToolRules,
  readToolsPolicyMetadata,
} from "./skill-policy";
import { targetDescriptor, targetNames } from "./targets";
import type {
  BuildGraph,
  JsonValue,
  LintIssue,
  LintResult,
  SkillsetOptions,
  SourcePlugin,
  SourceSkill,
  TargetName,
} from "./types";

type SkillFeatureId = "plugin-skills" | "standalone-skills";

interface DynamicPattern {
  readonly code: string;
  readonly label: string;
  readonly pattern: RegExp;
}

const CLAUDE_DYNAMIC_PATTERNS: readonly DynamicPattern[] = [
  {
    code: "claude-arguments",
    label: "$ARGUMENTS",
    pattern: /\$ARGUMENTS(?:\[[^\]]+\]|\.[A-Za-z_][A-Za-z0-9_-]*|\b)/,
  },
  {
    code: "claude-positional-argument",
    label: "$0/$1 positional arguments",
    pattern: /(^|[^\w$])\$[01]\b(?!\.\d)/,
  },
  {
    code: "claude-env-substitution",
    label: "${CLAUDE_*} substitution",
    pattern: /\$\{CLAUDE_[A-Z0-9_]+\}/,
  },
  {
    code: "claude-shell-placeholder",
    label: "Claude shell-command placeholder",
    pattern: /(^|\n)\s*!`[^`\n]+`/,
  },
];
const FENCE_PATTERN = /^\s*(?:```|~~~)/u;
const INLINE_CODE_PATTERN = /`[^`]*`/gu;
const SKILLSET_PROMPT_ARGUMENT_PATTERN = /\{\{\s*\$ARGUMENTS(?:\b|\[[0-9]+\]|\.[A-Za-z_][A-Za-z0-9_-]*)\s*\}\}/gu;

export async function lintSkillset(
  rootPath: string,
  options: SkillsetOptions = {}
): Promise<LintResult> {
  const graph = await loadBuildGraph(rootPath, options);
  const result = await inspectBuildGraph(graph);

  const errors = result.issues.filter((issue) => issue.severity === "error");
  if (errors.length > 0) {
    throw new Error(formatLintError(errors));
  }

  return result;
}

/**
 * Collect lint issues without throwing. Used by `skillset status` to aggregate
 * findings alongside other health checks.
 */
export async function inspectSkillset(
  graph: BuildGraph
): Promise<LintResult> {
  return inspectBuildGraph(graph);
}

async function inspectBuildGraph(graph: BuildGraph): Promise<LintResult> {
  const { checkedSkills, issues } = await inspectWithDetail(graph);
  return { checkedSkills, issues: issues.map(({ issue }) => issue) };
}

/** An issue with what its rule knows beyond the reported fields. */
export interface DetailedLintIssue {
  readonly issue: LintIssue;
  /** One-based line in the authored file. */
  readonly line?: number;
  readonly remediation?: string;
}

/** `inspectSkillset` for the lint operation, which also reports lines and remediation. */
export async function inspectWithDetail(
  graph: BuildGraph
): Promise<{ readonly checkedSkills: number; readonly issues: readonly DetailedLintIssue[] }> {
  const result = lintBuildGraph(graph);
  const hookIssues = await lintPluginHooks(graph);
  const resourceIssues = await lintResourceUsage(graph);
  const ruleIssues = await lintSkillRules(graph);
  return {
    checkedSkills: result.checkedSkills,
    issues: [
      ...[...result.issues, ...hookIssues, ...resourceIssues].map((issue) => ({ issue })),
      ...ruleIssues,
    ],
  };
}

/**
 * Run the registered `@skillset/lint` rules over every source skill
 * (plugin-bound and standalone) and map their diagnostics into LintIssues.
 */
async function lintSkillRules(graph: BuildGraph): Promise<readonly DetailedLintIssue[]> {
  const subjects: Array<{
    readonly featureId: SkillFeatureId;
    readonly skill: SourceSkill;
    readonly subject: LintSubject;
  }> = [];
  for (const { featureId, skill } of lintedSkills(graph)) {
    subjects.push({ featureId, skill, subject: await lintSubjectForSkill(graph, skill) });
  }

  return subjects.flatMap(({ featureId, skill, subject }) =>
    runLintRules([subject]).map((diagnostic) => ({
      issue: lintIssueFromDiagnostic(diagnostic, featureId),
      ...(diagnostic.line === undefined ? {} : { line: documentLine(skill, subject, diagnostic.line) }),
      ...(diagnostic.guidance === undefined ? {} : { remediation: diagnostic.guidance.summary }),
    }))
  );
}

/** The body ends the document, so the lines before it are the difference in length. */
function documentLine({ bodySourceLines }: SourceSkill, { body, raw }: LintSubject, line: number): number {
  const lines = (text: string) => text.split(/\r\n|\n|\r/u).length;
  return bodySourceLines?.[line - 1] ?? lines(raw) - lines(body) + line;
}

async function lintSubjectForSkill(graph: BuildGraph, skill: SourceSkill): Promise<LintSubject> {
  return {
    body: skill.body,
    directoryName: basename(dirname(skill.sourcePath)),
    files: [basename(skill.sourcePath)],
    frontmatter: skill.frontmatter,
    kind: "skill",
    path: logicalDiagnosticPath(graph.rootPath, skill.sourcePath),
    raw: await readFile(skill.sourcePath, "utf8"),
  };
}

function lintIssueFromDiagnostic(diagnostic: LintDiagnostic, sourceFeatureId?: SkillFeatureId): LintIssue {
  const featureId = diagnostic.featureId ?? sourceFeatureId;
  return lintIssue({
    code: diagnostic.code === undefined ? diagnostic.rule : `${diagnostic.rule}:${diagnostic.code}`,
    ...(featureId === undefined ? {} : { featureId }),
    message: diagnostic.message,
    path: diagnostic.path,
    severity: diagnostic.severity,
  });
}

async function lintPluginHooks(graph: BuildGraph): Promise<readonly LintIssue[]> {
  const issues: LintIssue[] = [];

  for (const plugin of graph.plugins) {
    for (const target of targetNames()) {
      if (!shouldLintPluginHook(graph, plugin, target)) continue;
      issues.push(...(await lintHookFile(graph, plugin, join("hooks", "hooks.json"), target)));
    }
  }

  return issues;
}

function shouldLintPluginHook(
  graph: BuildGraph,
  plugin: SourcePlugin,
  target: TargetName
): boolean {
  return (
    plugin.targets[target].enabled &&
    isOutputSelected(graph.root.outputs.targetOutputs[target].plugins, plugin.id)
  );
}

async function lintHookFile(
  graph: BuildGraph,
  plugin: SourcePlugin,
  relativeHookPath: string,
  target: TargetName
): Promise<readonly LintIssue[]> {
  const hookPath = join(plugin.path, relativeHookPath);
  if (!(await fileExists(hookPath))) return [];

  const path = logicalDiagnosticPath(graph.rootPath, hookPath);
  let parsed: JsonValue;
  try {
    parsed = JSON.parse(await readFile(hookPath, "utf8")) as JsonValue;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const targetLabel = targetDescriptor(target).displayLabel;
    return [
      lintIssue({
        code: "hook-invalid-json",
        featureId: "plugin-hooks",
        severity: "error",
        path,
        message: `${targetLabel} hook file ${path} is not valid JSON: ${message}`,
      }),
    ];
  }

  try {
    validateHookDefinition(parsed, {
      acceptCompatibilityEnvelope: target === "cursor",
      sourcePath: path,
      target,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return [lintIssue({ code: "hook-target-incompatible", featureId: "plugin-hooks", message, path, severity: "error" })];
  }

  return [];
}

/**
 * SET-15: shared-resource and script authoring diagnostics. Reports undeclared
 * resource links (with a suggested entry), skill bodies that depend on plugin-root
 * script paths instead of skill-local copies, and declared script resources whose
 * source file is missing an executable bit.
 */
async function lintResourceUsage(graph: BuildGraph): Promise<readonly LintIssue[]> {
  const issues: LintIssue[] = [];
  const skills = lintedSkills(graph).map(({ skill }) => skill);

  for (const skill of skills) {
    const path = logicalDiagnosticPath(graph.rootPath, skill.sourcePath);

    for (const undeclared of findUndeclaredResourceLinks(skill.body, skill.resources)) {
      issues.push(lintIssue({
        code: "resource-undeclared-link",
        featureId: "resources",
        severity: "error",
        path,
        message:
          `${path} links to undeclared resource ${undeclared.reference}; ` +
          undeclared.suggestion,
      }));
    }

    for (const offender of findPluginRootScriptLinks(skill.body)) {
      issues.push(lintIssue({
        code: "skill-plugin-root-script",
        featureId: "resources",
        severity: "error",
        path,
        message:
          `${path} links to a plugin-root script path ${offender}; ` +
          "skills should copy scripts skill-local via resources.scripts and reference ./scripts/<name> so the script travels with the generated skill.",
      }));
    }

    for (const resource of skill.resources) {
      if (resource.kind !== "file" || !isScriptTargetPath(resource.targetPath)) continue;
      if (await sourceIsExecutable(resource.sourcePath)) continue;
      issues.push(lintIssue({
        code: "resource-script-not-executable",
        featureId: "resources",
        severity: "error",
        path,
        message:
          `${path} declares script resource ${resource.from} -> ${resource.targetPath}, ` +
          `but ${logicalDiagnosticPath(graph.rootPath, resource.sourcePath)} is not executable. ` +
          "Run chmod +x on the source so the generated skill-local script keeps its executable expectation.",
      }));
    }
  }

  return issues;
}

async function sourceIsExecutable(path: string): Promise<boolean> {
  try {
    const stats = await stat(path);
    return (stats.mode & 0o111) !== 0;
  } catch {
    // Missing/unreadable sources are reported elsewhere (build/resource resolution).
    return true;
  }
}

async function fileExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

export function lintBuildGraph(graph: BuildGraph): LintResult {
  const issues: LintIssue[] = [];
  let checkedSkills = 0;

  for (const { featureId, skill } of lintedSkills(graph)) {
    checkedSkills += 1;
    issues.push(...lintSkill(graph, skill, featureId));
  }

  return { checkedSkills, issues };
}

/**
 * Every source skill whose content reaches an output: plugin and standalone
 * projections plus the draft copies rendered into project skill roots.
 */
function lintedSkills(
  graph: BuildGraph
): readonly { readonly featureId: SkillFeatureId; readonly skill: SourceSkill }[] {
  const entries: { readonly featureId: SkillFeatureId; readonly skill: SourceSkill }[] = [
    ...graph.plugins.flatMap((plugin) =>
      plugin.skills.map((skill) => ({ featureId: "plugin-skills" as const, skill }))
    ),
    ...graph.standaloneSkills.map((skill) => ({ featureId: "standalone-skills" as const, skill })),
  ];
  const seen = new Set(entries.map(({ skill }) => skill.sourcePath));
  for (const copy of resolveRenderedSkillCopies(graph)) {
    if (seen.has(copy.skill.sourcePath)) continue;
    seen.add(copy.skill.sourcePath);
    entries.push({
      featureId: "plugin" in copy ? "plugin-skills" : "standalone-skills",
      skill: copy.skill,
    });
  }
  return entries;
}

function lintSkill(
  graph: BuildGraph,
  skill: SourceSkill,
  featureId: SkillFeatureId
): readonly LintIssue[] {
  const issues: LintIssue[] = [];
  issues.push(...lintToolEscapes(graph, skill));
  issues.push(...lintUnsupportedAllowedTools(graph, skill, "codex"));
  issues.push(...lintUnsupportedAllowedTools(graph, skill, "cursor"));

  if (!skill.targets.codex.enabled) return issues;

  const markdownSearchableBody = maskMarkdownCodeRegions(skill.body);
  if (!graph.root.compile.features.promptArguments && hasSkillsetPromptArguments(skill.body)) {
    const path = logicalDiagnosticPath(graph.rootPath, skill.sourcePath);
    issues.push(lintIssue({
      code: "prompt-arguments-disabled",
      featureId,
      severity: "error",
      path,
      message:
        `${path} uses Skillset prompt argument placeholders while compile.features.promptArguments is false. ` +
        "Enable compile.features.promptArguments or remove the {{$ARGUMENTS...}} placeholders.",
    }));
  }

  const searchableBody = maskSkillsetPromptArguments(markdownSearchableBody);
  const matches = CLAUDE_DYNAMIC_PATTERNS.filter(({ pattern }) => pattern.test(searchableBody));
  if (matches.length === 0) return issues;

  const path = logicalDiagnosticPath(graph.rootPath, skill.sourcePath);
  const labels = matches.map((match) => match.label).join(", ");
  issues.push(lintIssue({
    code: "codex-claude-dynamic-context",
    featureId,
    severity: "error",
    path,
    message:
      `${path} uses Claude dynamic context (${labels}) while Codex output is enabled. ` +
      "Set codex: false for this skill or move the dynamic behavior into a target-safe script/fallback before emitting Codex.",
  }));

  return issues;
}

function maskSkillsetPromptArguments(body: string): string {
  SKILLSET_PROMPT_ARGUMENT_PATTERN.lastIndex = 0;
  return body.replaceAll(SKILLSET_PROMPT_ARGUMENT_PATTERN, "");
}

function hasSkillsetPromptArguments(body: string): boolean {
  SKILLSET_PROMPT_ARGUMENT_PATTERN.lastIndex = 0;
  return SKILLSET_PROMPT_ARGUMENT_PATTERN.test(body);
}

function maskMarkdownCodeRegions(body: string): string {
  let inFence = false;
  return body
    .split(/\r?\n/u)
    .map((line) => {
      if (FENCE_PATTERN.test(line)) {
        inFence = !inFence;
        return "";
      }
      if (inFence) return "";
      return line.replace(INLINE_CODE_PATTERN, "");
    })
    .join("\n");
}

function lintToolEscapes(graph: BuildGraph, skill: SourceSkill): readonly LintIssue[] {
  const path = logicalDiagnosticPath(graph.rootPath, skill.sourcePath);

  try {
    if (skill.targets.claude.enabled) {
      readClaudeNativeToolRules(skill.frontmatter, skill.targets.claude.options, path);
    }
    for (const target of targetNames()) {
      if (target === "claude" || !skill.targets[target].enabled) continue;
      readToolsPolicyMetadata(skill.frontmatter, skill.targets[target].options, target, path);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return [
      lintIssue({
        code: "skill-tools-invalid",
        featureId: "tools-policy",
        severity: "error",
        path,
        message,
      }),
    ];
  }

  return [];
}

function lintUnsupportedAllowedTools(
  graph: BuildGraph,
  skill: SourceSkill,
  target: "codex" | "cursor"
): readonly LintIssue[] {
  if (!skill.targets[target].enabled) return [];
  const path = logicalDiagnosticPath(graph.rootPath, skill.sourcePath);
  const allowedTools = readAllowedTools(skill.frontmatter, target, path);
  if (allowedTools === undefined || allowedTools === false) return [];

  const targetLabel = target === "codex" ? "Codex" : "Cursor";
  const remediation =
    target === "codex"
      ? "Set allowed_tools.codex: false or move Codex tool dependencies into agents/openai.yaml."
      : "Set allowed_tools.cursor: false or express Cursor tool policy through tools.";
  return [
    lintIssue({
      code: `${target}-allowed-tools-unsupported`,
      featureId: "tools-policy",
      severity: "error",
      path,
      message:
        `${path} sets allowed_tools for ${targetLabel}, but ${targetLabel} skills do not currently have a skill-local allowed-tools equivalent. ` +
        remediation,
    }),
  ];
}

function lintIssue(issue: LintIssue): LintIssue {
  const path = toLogicalDiagnosticPath(issue.path);
  return {
    ...issue,
    message: path === issue.path ? issue.message : issue.message.replaceAll(issue.path, path),
    path,
  };
}

function formatLintError(issues: readonly LintIssue[]): string {
  return `skillset: lint failed\n${issues
    .map((issue) => `${issue.path}: ${issue.code}: ${issue.message}`)
    .join("\n")}`;
}
