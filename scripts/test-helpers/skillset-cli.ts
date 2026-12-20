import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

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

/** Set to `source` to run behavior-level tests against the source entrypoint. */
export const SKILLSET_TEST_CLI_ENV = "SKILLSET_TEST_CLI";

const TEST_SANDBOX_ENV = "SKILLSET_TEST_SANDBOX";

let compiledBinary: string | undefined;

/**
 * The argv that starts the Skillset CLI for a behavior-level test, followed by
 * `args`.
 *
 * Inside a test sandbox (`bun run test`, `test:focused`, `check`) it runs a
 * binary compiled once per sandbox from the current source, the shape users
 * install (SET-629). Outside a sandbox, or with `SKILLSET_TEST_CLI=source`, it
 * runs the source entrypoint under the Bun that runs the test.
 */
export function skillsetCliArgv(...args: readonly string[]): string[] {
  const binary = compiledSkillsetBinary();
  return binary === undefined
    ? [process.execPath, SKILLSET_SOURCE_ENTRYPOINT, ...args]
    : [binary, ...args];
}

/**
 * The per-sandbox compiled CLI, built on first use. Concurrent test processes in
 * one sandbox each compile in a private directory and rename the binary into
 * place, so a reader never sees a partly written binary.
 */
function compiledSkillsetBinary(): string | undefined {
  if (process.env[SKILLSET_TEST_CLI_ENV]?.trim() === "source") return undefined;
  const descriptor = process.env[TEST_SANDBOX_ENV]?.trim();
  if (!descriptor) return undefined;
  if (compiledBinary !== undefined) return compiledBinary;
  const binDir = join(dirname(descriptor), "cli-bin");
  const target = join(binDir, process.platform === "win32" ? "skillset.exe" : "skillset");
  if (!existsSync(target)) {
    // Compile into a private directory under the final basename: Bun embeds the
    // output name as the binary's entrypoint (`Bun.main`), and
    // `scripts/test-cli-invocations.ts` only recognizes `skillset`/`skillset.exe`.
    const staging = join(binDir, `.staging-${process.pid}-${crypto.randomUUID()}`);
    mkdirSync(staging, { recursive: true });
    try {
      const staged = join(staging, basename(target));
      const build = Bun.spawnSync({
        cmd: [process.execPath, "build", "--compile", SKILLSET_SOURCE_ENTRYPOINT, "--outfile", staged],
        cwd: resolve(import.meta.dir, "../.."),
        // A `BUN_OPTIONS` preload (as `scripts/test-cli-invocations.ts` sets) breaks
        // package resolution inside `bun build` on Bun 1.4, so the compile drops it.
        env: { ...process.env, BUN_OPTIONS: undefined },
        stderr: "pipe",
        stdout: "pipe",
      });
      if (build.exitCode !== 0) {
        throw new Error(`could not compile the Skillset CLI for tests:\n${build.stderr.toString()}`);
      }
      try {
        renameSync(staged, target);
      } catch (error) {
        // Another test process in this sandbox won the race; its binary is the same build.
        if (!existsSync(target)) throw error;
      }
    } finally {
      rmSync(staging, { force: true, recursive: true });
    }
  }
  compiledBinary = target;
  return target;
}
