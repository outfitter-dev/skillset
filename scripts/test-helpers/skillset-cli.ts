import { resolve } from "node:path";

/**
 * The Skillset CLI source entrypoint.
 *
 * Only the source-entrypoint tier uses this path directly: tests that import
 * the CLI in-process, hand the path to a PTY driver or shell script, or assert
 * on the path the CLI records about itself. Every other test that starts the
 * CLI goes through {@link skillsetCliArgv}, and
 * `scripts/__tests__/skillset-cli-spawn-guard.test.ts` keeps it that way.
 */
export const SKILLSET_SOURCE_ENTRYPOINT = resolve(
  import.meta.dir,
  "../../apps/skillset/src/cli.ts"
);

/**
 * The argv that starts the Skillset CLI for a behavior-level test, followed by
 * `args`.
 *
 * It runs the source entrypoint under the Bun that runs the test. This is the
 * one place a later change can retarget behavior-level tests, for example to a
 * binary compiled once per test sandbox (SET-629), without touching each test.
 */
export function skillsetCliArgv(...args: readonly string[]): string[] {
  return [process.execPath, SKILLSET_SOURCE_ENTRYPOINT, ...args];
}
