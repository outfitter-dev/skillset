import type { TargetName } from "@skillset/core/internal/types";
import { isProjectSessionStartTarget, projectSessionStartEntry, projectSessionStartPath } from "@skillset/core/internal/render-project-hooks";
import { getProviderHookEvidence, getProviderRuntimeHookDestination } from "@skillset/provider-evidence";

import { CliUsageError } from "../cli-output";

export type HookRunner = "git" | "husky" | "lefthook" | "pre-commit";

export interface HookPrintOptions {
  readonly agentRuntime: boolean;
  readonly preCommit: boolean;
  readonly prePush: boolean;
  readonly runner?: HookRunner;
  readonly target?: TargetName;
}

const PRE_COMMIT_COMMAND = "skillset change check --staged";
const PRE_PUSH_COMMAND = "skillset change check --since origin/main && skillset check";
const RUNTIME_POST_TOOL_USE_COMMAND = "skillset hooks run post-tool-use";
const RUNTIME_STOP_COMMAND = "skillset hooks run stop";

export function renderHookPrint(options: HookPrintOptions): string {
  validateHookPrintOptions(options);
  if (options.agentRuntime) return renderAgentRuntimeSnippet(options.target);
  if (options.runner === undefined) throw new CliUsageError("skillset: hooks print requires --runner or --agent-runtime");
  const preCommit = options.preCommit || (!options.preCommit && !options.prePush);
  const prePush = options.prePush || (!options.preCommit && !options.prePush);
  return `${renderRunnerSnippet(options.runner, { preCommit, prePush }).trimEnd()}\n`;
}

function validateHookPrintOptions(options: HookPrintOptions): void {
  if (options.agentRuntime && options.runner !== undefined) {
    throw new CliUsageError("skillset: hooks print --agent-runtime cannot be combined with --runner");
  }
  if (options.agentRuntime) {
    if (options.target === undefined) throw new CliUsageError("skillset: hooks print --agent-runtime requires --target");
    requireRuntimeHookDestination(options.target);
    if (options.preCommit || options.prePush) {
      throw new CliUsageError("skillset: hooks print --agent-runtime cannot be combined with --pre-commit or --pre-push");
    }
    return;
  }
  if (options.target !== undefined) {
    throw new CliUsageError("skillset: hooks print --target is only supported with --agent-runtime");
  }
  if (options.runner === undefined) return;
}

function renderRunnerSnippet(
  runner: HookRunner,
  options: { readonly preCommit: boolean; readonly prePush: boolean }
): string {
  if (runner === "lefthook") return renderLefthookSnippet(options);
  if (runner === "husky") return renderHuskySnippet(options);
  if (runner === "pre-commit") return renderPreCommitSnippet(options);
  return renderGitSnippet(options);
}

function renderLefthookSnippet(options: { readonly preCommit: boolean; readonly prePush: boolean }): string {
  const lines = ["# Add to lefthook.yml"];
  if (options.preCommit) {
    lines.push(
      "pre-commit:",
      "  commands:",
      "    skillset-change-check:",
      `      run: ${PRE_COMMIT_COMMAND}`
    );
  }
  if (options.prePush) {
    if (options.preCommit) lines.push("");
    lines.push(
      "pre-push:",
      "  commands:",
      "    skillset-pre-push:",
      `      run: ${PRE_PUSH_COMMAND}`
    );
  }
  return lines.join("\n");
}

function renderHuskySnippet(options: { readonly preCommit: boolean; readonly prePush: boolean }): string {
  const sections: string[] = [];
  if (options.preCommit) {
    sections.push([
      "# .husky/pre-commit",
      "#!/bin/sh",
      ". \"$(dirname \"$0\")/_/husky.sh\" 2>/dev/null || true",
      PRE_COMMIT_COMMAND,
    ].join("\n"));
  }
  if (options.prePush) {
    sections.push([
      "# .husky/pre-push",
      "#!/bin/sh",
      ". \"$(dirname \"$0\")/_/husky.sh\" 2>/dev/null || true",
      PRE_PUSH_COMMAND,
    ].join("\n"));
  }
  return sections.join("\n\n");
}

function renderPreCommitSnippet(options: { readonly preCommit: boolean; readonly prePush: boolean }): string {
  const lines = [
    "# Add to .pre-commit-config.yaml",
    "repos:",
    "  - repo: local",
    "    hooks:",
  ];
  if (options.preCommit) {
    lines.push(
      "      - id: skillset-change-check",
      "        name: skillset change check",
      `        entry: ${PRE_COMMIT_COMMAND}`,
      "        language: system",
      "        pass_filenames: false",
      "        stages: [pre-commit]"
    );
  }
  if (options.prePush) {
    lines.push(
      "      - id: skillset-pre-push",
      "        name: skillset pre-push checks",
      `        entry: sh -c '${PRE_PUSH_COMMAND}'`,
      "        language: system",
      "        pass_filenames: false",
      "        stages: [pre-push]"
    );
  }
  return lines.join("\n");
}

function renderGitSnippet(options: { readonly preCommit: boolean; readonly prePush: boolean }): string {
  const sections: string[] = [];
  if (options.preCommit) {
    sections.push([
      "# .git/hooks/pre-commit",
      "#!/bin/sh",
      "set -eu",
      PRE_COMMIT_COMMAND,
    ].join("\n"));
  }
  if (options.prePush) {
    sections.push([
      "# .git/hooks/pre-push",
      "#!/bin/sh",
      "set -eu",
      PRE_PUSH_COMMAND,
    ].join("\n"));
  }
  return sections.join("\n\n");
}

function renderAgentRuntimeSnippet(target: TargetName | undefined): string {
  if (target === undefined) throw new CliUsageError("skillset: hooks print --agent-runtime requires --target");
  const path = requireRuntimeHookDestination(target).replace(/^<project>\//u, "");
  const note =
    "Generated suggestion only. Review before adding to project-local runtime config; Skillset does not install or trust hooks.";
  const value = {
    hooks: {
      PostToolUse: [
        {
          matcher: "Write|Edit|MultiEdit|apply_patch",
          hooks: [
            {
              type: "command",
              command: RUNTIME_POST_TOOL_USE_COMMAND,
            },
          ],
        },
      ],
      Stop: [
        {
          hooks: [
            {
              type: "command",
              command: RUNTIME_STOP_COMMAND,
            },
          ],
        },
      ],
    },
  };
  const sessionTarget = isProjectSessionStartTarget(target) ? target : undefined;
  const sessionStart = sessionTarget === undefined
    ? undefined
    : {
        hooks: { SessionStart: [projectSessionStartEntry(sessionTarget)] },
      };
  const sessionPath = sessionTarget === undefined
    ? undefined
    : projectSessionStartPath(sessionTarget);
  return [
    `# ${target} agent runtime hook snippet`,
    ...(sessionStart === undefined || sessionPath === undefined ? [] : [
      `# Suggested committed project SessionStart destination: ${sessionPath}`,
      JSON.stringify(sessionStart, null, 2),
      "",
    ]),
    `# Suggested destination: ${path}`,
    `# ${note}`,
    JSON.stringify(value, null, 2),
    "",
  ].join("\n");
}

function requireRuntimeHookDestination(target: TargetName): string {
  const destination = getProviderRuntimeHookDestination(target, undefined, target === "claude" ? "local" : "project");
  if (destination.status === "unknown") {
    throw new Error(`skillset: hooks print --agent-runtime has no verified destination for --target ${target}: ${destination.reason}`);
  }
  // The suggested snippet nests command handlers under matcher groups in a `hooks` root.
  const { config } = getProviderHookEvidence(target);
  if (config.handlerEnvelope !== "grouped" || !config.rootFields.includes("hooks")) {
    throw new Error(
      `skillset: hooks print --agent-runtime has no snippet for --target ${target}: its hook file uses a ${config.handlerEnvelope} handler envelope with root fields ${config.rootFields.join(", ")}`
    );
  }
  return destination.path;
}
