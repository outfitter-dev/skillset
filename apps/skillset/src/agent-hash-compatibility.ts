import { targetNames } from "@skillset/core";
import { readString } from "@skillset/core/internal/config";
import {
  isMissingPathError,
  MISSING_PATH_ENOENT_OR_ENOTDIR,
} from "@skillset/core/internal/fs-existence";
import { InputValidationError } from "@skillset/core/internal/input-validation-error";
import {
  formatPreprocessDependency,
  preprocessText,
} from "@skillset/core/internal/preprocess";
import { selectorForProjectAgent } from "@skillset/core/internal/source-unit-selector";
import type {
  BuildGraph,
  SourceProjectAgent,
} from "@skillset/core/internal/types";

import type { SourceUnit } from "./change-status";

// Compatibility belongs only to this inventory read. Never serialize an old
// digest into a new lock, change record, release or public status report.
const historicalHashes = new WeakMap<SourceUnit, string>();

export const includesSourceHash = (
  hashes: readonly string[],
  expected: string,
  unit: SourceUnit | undefined
): boolean => {
  if (hashes.includes(expected)) {
    return true;
  }
  if (unit?.hash !== expected) {
    return false;
  }
  const historical = historicalHashes.get(unit);
  return historical !== undefined && hashes.includes(historical);
};

export interface PendingEvidence {
  readonly sourceHashes: ReadonlyMap<string, readonly string[]>;
}

// Older inventories visited even disabled or overridden prompts, except the
// Cursor override. Reconstruct that exact input set only for disputed evidence.
const historicalInputs = async (
  graph: BuildGraph,
  agent: SourceProjectAgent
) => {
  const dependencies = new Set<string>();
  const inputs = [
    agent.body,
    readString(agent.frontmatter, "initialPrompt"),
    ...targetNames()
      .filter((target) => target !== "cursor")
      .map((target) =>
        readString(agent.targets[target].options, "initialPrompt")
      ),
    readString(agent.targets.codex.options, "developer_instructions"),
  ];
  await Array.fromAsync(inputs, async (input) => {
    if (input === undefined) {
      return;
    }
    await preprocessText(input, {
      frontmatter: agent.frontmatter,
      preprocessDependencies: dependencies,
      rootPath: graph.rootPath,
      sourcePath: agent.sourcePath,
      sourceRoot: graph.sourceRoot,
    });
  });
  return [...dependencies].map((path) =>
    formatPreprocessDependency(graph.rootPath, path)
  );
};

export const verifyStoredAgentHashes = async (
  graph: BuildGraph,
  units: readonly SourceUnit[],
  stored: ReadonlyMap<string, string> | undefined,
  pending: readonly PendingEvidence[],
  hashAgent: (
    graph: BuildGraph,
    agent: SourceProjectAgent,
    dependencies: readonly string[]
  ) => Promise<string>
): Promise<void> => {
  if (graph.projectAgents.length === 0 || (!stored?.size && !pending.length)) {
    return;
  }
  const byId = new Map(units.map((unit) => [unit.id, unit]));
  await Array.fromAsync(graph.projectAgents, async (agent) => {
    const id = selectorForProjectAgent(agent.outputName);
    const unit = byId.get(id);
    if (!unit) {
      return;
    }
    const saved = stored?.get(id);
    const disputed = pending.some((entry) => {
      const hashes = entry.sourceHashes.get(id);
      return hashes?.length && !hashes.includes(unit.hash);
    });
    if (!disputed && (saved === undefined || saved === unit.hash)) {
      return;
    }

    try {
      const inputs = await historicalInputs(graph, agent);
      const paths = new Set(inputs);
      // The old digest must cover every current input. In particular it
      // cannot vouch for a newly tracked Cursor override's marked links.
      if (
        !unit.sourcePaths.every(
          (path) => path === unit.sourcePath || paths.has(path)
        )
      ) {
        return;
      }
      if (paths.size <= unit.sourcePaths.length - 1) {
        return;
      }
      historicalHashes.set(unit, await hashAgent(graph, agent, inputs));
    } catch (error) {
      // An obsolete partial may no longer exist or be valid. Without proof
      // leave the original mismatch visible. Propagate unexpected failures.
      if (
        error instanceof InputValidationError ||
        isMissingPathError(error, MISSING_PATH_ENOENT_OR_ENOTDIR)
      ) {
        return;
      }
      throw error;
    }
  });
};
