import path from "node:path";

import { widestAccess, writingIn, type LintAccess, type LintAccessByUnit } from "@skillset/lint";
import type { LintObservation } from "@skillset/schema";

import { readString } from "./config";
import { isExplicitOnly, type WorkspaceObservation } from "./lint-facts";
import { logicalDiagnosticPath } from "./path";
import { targetDescriptor, targetNames } from "./targets";
import type { BuildGraph, JsonRecord, JsonValue, TargetName } from "./types";
import { isJsonRecord, parseMarkdown } from "./yaml";

/**
 * What each live skill and project agent may do on each target, read from the
 * files the target loads. A setting that a target only records is not access,
 * so it is not here.
 */
export function accessOf(
  graph: BuildGraph,
  { described, facts }: Pick<WorkspaceObservation, "described" | "facts">
): LintObservation<LintAccessByUnit> {
  if (described.state !== "observed") return described;
  const { files, skills } = described.value;
  const byUnit = new Map<string, Map<TargetName, LintAccess>>();
  const add = (unit: string, target: TargetName, access: LintAccess) => {
    const targets = byUnit.get(unit) ?? new Map<TargetName, LintAccess>();
    const known = targets.get(target);
    targets.set(target, known === undefined ? access : widestAccess(known, access));
    byUnit.set(unit, targets);
  };
  for (const skill of skills) {
    for (const consumer of skill.artifact.consumers) {
      if (consumer.phase !== "delta") continue;
      const explicit = isExplicitOnly(skill, files, consumer.target);
      for (const { unit } of skill.units) add(unit.id, consumer.target, skillAccess(skill.frontmatter, consumer.target, explicit));
    }
  }
  for (const agent of graph.projectAgents) {
    const source = logicalDiagnosticPath(graph.rootPath, agent.sourcePath);
    const unit = facts.units.find(({ kind, path: file }) => kind === "agent" && file === source);
    if (unit === undefined) continue;
    for (const target of targetNames()) {
      const descriptor = targetDescriptor(target);
      const root = readString(graph.root.targets[target].options, "projectRoot") ?? descriptor.projectRoot;
      const file = files.get(path.posix.join(root, "agents", `${agent.outputName}.${descriptor.projectAgentExtension}`));
      if (file === undefined) continue;
      add(unit.id, target, agentAccess(new TextDecoder().decode(file.content), file.path, target));
    }
  }
  return { state: "observed", value: byUnit };
}

function skillAccess(frontmatter: JsonRecord, target: TargetName, explicitOnly: boolean): LintAccess {
  const limits = explicitOnly ? ["waits for a person to invoke it"] : [];
  // Skillset gives tools to a skill only on Claude. Elsewhere its tool policy is a record.
  return target === "claude"
    ? { denials: toolList(frontmatter["disallowed-tools"]), grants: toolList(frontmatter["allowed-tools"]), limits }
    : { denials: [], grants: [], limits };
}

function agentAccess(text: string, file: string, target: TargetName): LintAccess {
  switch (target) {
    case "claude": {
      const { disallowedTools, memory, permissionMode, tools } = parseMarkdown(text, file).frontmatter;
      const mode = typeof permissionMode === "string" ? permissionMode : "default";
      // Claude ignores what is in parentheses here and removes the whole tool.
      const denials = toolList(disallowedTools).map(toolName);
      const listed = tools === undefined ? ["*"] : [
        ...toolList(tools),
        // Memory comes with these tools, and they reach files outside its directory too.
        ...(MEMORY_SCOPES.has(memory) ? ["Read", "Write", "Edit"] : []),
      ];
      return {
        // A list leaves out every other tool.
        denials: tools === undefined ? denials : ["*"],
        grants: [...new Set(listed)].filter((entry) => !denials.includes(toolName(entry))),
        limits: MODE_LIMITS[mode] ?? ASKS,
      };
    }
    case "codex": {
      const parsed: unknown = Bun.TOML.parse(text);
      const agent = isJsonRecord(parsed) ? parsed : {};
      const sandbox = agent.sandbox_mode;
      // Without its own mode an agent inherits one, and these settings can apply to it.
      const workspace = sandbox !== "read-only" && isJsonRecord(agent.sandbox_workspace_write) ? agent.sandbox_workspace_write : {};
      const roots = Array.isArray(workspace.writable_roots) ? workspace.writable_roots : [];
      return {
        denials: [],
        grants: sandbox === "danger-full-access" ? ["*"] : [
          ...(workspace.network_access === true ? ["network access for commands"] : []),
          ...roots.map((root) => writingIn(String(root))),
        ],
        limits: [
          ...(sandbox === "read-only" ? ["limited to reading"] : []),
          ...(sandbox === "read-only" || sandbox === "workspace-write" ? ["kept from writing outside the workspace"] : []),
        ],
      };
    }
    case "cursor":
      return {
        denials: [],
        grants: [],
        limits: parseMarkdown(text, file).frontmatter.readonly === true ? ["limited to reading"] : [],
      };
  }
}

const MEMORY_SCOPES: ReadonlySet<unknown> = new Set(["local", "project", "user"]);

const toolName = (entry: string): string => entry.replace(/\(.*\)$/u, "");

const CHECKED = "has its calls approved or checked";
const ASKS = ["asks before edits", "asks before commands", CHECKED] as const;

/** What each Claude permission mode holds an agent to. Any other mode asks, as the default does. */
const MODE_LIMITS: Readonly<Record<string, readonly string[]>> = {
  acceptEdits: ["asks before commands", CHECKED],
  // A classifier approves calls in place of a person.
  auto: [CHECKED],
  bypassPermissions: [],
  dontAsk: [...ASKS, "runs in dontAsk mode"],
  plan: [...ASKS, "runs in plan mode"],
};

/** Claude reads a YAML list, or one string split by commas or spaces outside parentheses. */
function toolList(value: JsonValue | undefined): readonly string[] {
  if (typeof value === "string") return value.match(/[^\s,()]+(?:\([^)]*\))?/gu) ?? [];
  return Array.isArray(value) ? value.filter((entry) => typeof entry === "string") : [];
}
