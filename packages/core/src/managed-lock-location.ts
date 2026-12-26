import { posix } from "node:path";

import { readOutputConfig, readSkillsetMetadata, targetNames } from "./config";
import { MISSING_PATH_ENOENT, readOptionalText } from "./fs-existence";
import { InputValidationError } from "./input-validation-error";
import { resolveInside } from "./path";
import { AGENT_SKILLS_OUTPUT_ROOT } from "./standard-projections";
import { CLAUDE_RULES_OUTPUT_ROOT } from "./targets";
import type { OutputConfig } from "./types";
import { parseYamlRecord } from "./yaml";

const LOCK_FILE = "skillset.lock";
const WORKSPACE_CONFIG = "skillset.yaml";

/** Where a workspace with no custom output roots keeps its locks. */
export const DEFAULT_LOCK_PATHS: ReadonlySet<string> = new Set(lockPathsForOutputs(readOutputConfig({}, {})));

/** Whether the file name alone allows it. Source and output can hold a file named like a lock. */
export const hasLockName = (path: string): boolean => posix.basename(path) === LOCK_FILE;

/**
 * Whether a lock-named file guards generated output, without a build graph. A
 * known lock location always does, even when its content is damaged. Anywhere
 * else the content must name its own directory as its output root, which an
 * example, a nested workspace's lock, or a fixture does not.
 */
export function isManagedLock(
  path: string,
  content: string | undefined,
  knownLockPaths: ReadonlySet<string> = DEFAULT_LOCK_PATHS
): boolean {
  if (knownLockPaths.has(path) || DEFAULT_LOCK_PATHS.has(path)) return true;
  if (content === undefined || !hasLockName(path)) return false;
  try {
    const value: unknown = JSON.parse(content);
    return typeof value === "object" && value !== null && "outputRoot" in value && value.outputRoot === posix.dirname(path);
  } catch (error) {
    if (error instanceof SyntaxError) return false;
    throw error;
  }
}

/** Every path that could hold the lock of an output, nearest first. */
export function lockCandidates(outputPath: string): readonly string[] {
  const directory = posix.dirname(outputPath);
  const candidate = posix.join(directory, LOCK_FILE);
  return directory === "." || directory === "/" ? [candidate] : [candidate, ...lockCandidates(directory)];
}

/** Lock paths for the workspace's configured output roots, including the defaults. */
export function managedLockPathsForOutputs(outputs: Pick<OutputConfig, "plugins" | "skills">): ReadonlySet<string> {
  return new Set(lockPathsForOutputs(outputs));
}

/**
 * Lock locations this workspace owns. Configured plugin roots stay locks even
 * when the file is missing or damaged; invalid config falls back to the defaults.
 */
export async function readKnownManagedLockPaths(rootPath: string): Promise<ReadonlySet<string>> {
  const content = await readOptionalText(resolveInside(rootPath, WORKSPACE_CONFIG), { missing: MISSING_PATH_ENOENT });
  if (content === undefined) return DEFAULT_LOCK_PATHS;
  try {
    const config = parseYamlRecord(content, WORKSPACE_CONFIG);
    return managedLockPathsForOutputs(readOutputConfig(config, readSkillsetMetadata(config, WORKSPACE_CONFIG)));
  } catch (error) {
    if (error instanceof InputValidationError) return DEFAULT_LOCK_PATHS;
    throw error;
  }
}

function lockPathsForOutputs(outputs: Pick<OutputConfig, "plugins" | "skills">): readonly string[] {
  return [".", AGENT_SKILLS_OUTPUT_ROOT, CLAUDE_RULES_OUTPUT_ROOT, ...targetNames().flatMap((target) => [outputs.plugins[target], outputs.skills[target]])]
    .map((root) => posix.join(root, LOCK_FILE));
}
