import { MCP_OUTPUT_ROOTS } from "./mcp-output";
import { posix } from "node:path";

import { readOutputConfig, targetNames } from "./config";
import { AGENT_SKILLS_OUTPUT_ROOT } from "./standard-projections";
import { CLAUDE_RULES_OUTPUT_ROOT } from "./targets";

const LOCK_FILE = "skillset.lock";

/** Where a workspace with no custom output roots keeps its locks. */
export const DEFAULT_LOCK_PATHS: ReadonlySet<string> = new Set(defaultLockPaths());

/** Whether the file name alone allows it. Source and output can hold a file named like a lock. */
export const hasLockName = (path: string): boolean => posix.basename(path) === LOCK_FILE;

/**
 * Whether a lock-named file guards generated output, without a build graph. A
 * default location always does, even when its content is damaged. Anywhere
 * else the content must name its own directory as its output root, which an
 * example, a nested workspace's lock, or a fixture does not.
 */
export function isManagedLock(path: string, content: string | undefined): boolean {
  if (DEFAULT_LOCK_PATHS.has(path)) return true;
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

function defaultLockPaths(): readonly string[] {
  const { plugins, skills } = readOutputConfig({}, {});
  return [".", ...MCP_OUTPUT_ROOTS.map(({ path }) => path), AGENT_SKILLS_OUTPUT_ROOT, CLAUDE_RULES_OUTPUT_ROOT, ...targetNames().flatMap((target) => [plugins[target], skills[target]])]
    .map((root) => posix.join(root, LOCK_FILE));
}
