import { expect, test } from "bun:test";
import { basename, dirname } from "node:path";

import { SKILLSET_SOURCE_ENTRYPOINT, skillsetCliArgv } from "../test-helpers/skillset-cli";

// SET-629: inside a test sandbox, behavior-level CLI tests run a binary compiled
// once per sandbox; outside one they fall back to the source entrypoint.

test("inside a test sandbox the helper starts the per-sandbox compiled binary", () => {
  const sandboxDescriptor = process.env.SKILLSET_TEST_SANDBOX?.trim();
  if (!sandboxDescriptor || process.env.SKILLSET_TEST_CLI?.trim() === "source") {
    expect(skillsetCliArgv("--version").slice(0, 2)).toEqual([process.execPath, SKILLSET_SOURCE_ENTRYPOINT]);
    return;
  }
  const argv = skillsetCliArgv("--version");
  expect(argv).toHaveLength(2);
  expect(dirname(dirname(argv[0] ?? ""))).toBe(dirname(sandboxDescriptor));
  expect(basename(argv[0] ?? "")).toMatch(/^skillset(?:\.exe)?$/u);
  expect(skillsetCliArgv("--help")[0]).toBe(argv[0]);
  const run = Bun.spawnSync({ cmd: argv, stderr: "pipe", stdout: "pipe" });
  expect(run.exitCode).toBe(0);
  expect(run.stdout.toString().trim()).toMatch(/\d+\.\d+\.\d+/u);
});
