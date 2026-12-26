import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "bun:test";

import { readChangedFilesFromGit } from "../changeset-awareness";
import {
  createTestGitFixtureRoot,
  initializeTestGitRepository,
  runTestGit,
} from "../../../../scripts/test-helpers/git-remote";
import { skillsetCliArgv } from "../../../../scripts/test-helpers/skillset-cli";

const COMMANDS = [
  ["change", "status"],
  ["change", "check"],
  ["check", "--ci"],
] as const;

for (const command of COMMANDS) {
  test(`${command.join(" ")} treats --since only as a ref`, async () => {
    const root = await fixture();
    const neighbor = join(root, "neighbor.txt");

    const result = await runCli(...command, `--since=--output=${neighbor}`, "--root", root);

    expect(result.exitCode).not.toBe(0);
    expect(result.stdout + result.stderr).toContain(`unknown Git ref --output=${neighbor}`);
    expect(await readFile(neighbor, "utf8")).toBe("keep me\n");
  });
}

test("changed-file lookup treats the base only as a ref", async () => {
  const root = await fixture();
  const neighbor = join(root, "neighbor.txt");

  await expect(readChangedFilesFromGit(root, `--output=${neighbor}`)).rejects.toThrow();

  expect(await readFile(neighbor, "utf8")).toBe("keep me\n");
});

test("--since accepts branches, tags, and abbreviated commits", async () => {
  const root = await fixture();
  await runTestGit(root, "tag", "-a", "v1", "-m", "v1");
  const short = (await runTestGit(root, "rev-parse", "--short", "HEAD")).trim();

  for (const ref of ["HEAD", "main", "v1", short]) {
    const result = await runCli("change", "status", "--since", ref, "--root", root);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
  }
});

test("--since accepts a commit-message search and peels the commit it finds", async () => {
  const root = await fixture();
  const head = (await runTestGit(root, "rev-parse", "HEAD")).trim();
  const subject = (await runTestGit(root, "log", "-1", "--format=%s")).trim();

  const result = await runCli("change", "status", "--since", `:/${subject}`, "--json", "--root", root);

  expect(result.stderr).toBe("");
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain(head);
});

test("--since reports a value that names no commit as an unknown ref", async () => {
  const root = await fixture();

  for (const ref of ["HEAD^{tree}", "^HEAD", ":/no such message"]) {
    const result = await runCli("change", "status", "--since", ref, "--root", root);
    expect(result.exitCode).not.toBe(0);
    expect(result.stdout + result.stderr).toContain(`unknown Git ref ${ref}`);
  }
});

async function fixture(): Promise<string> {
  const disposableRoot = await createTestGitFixtureRoot("skillset-change-since-ref-");
  const root = await mkdtemp(join(disposableRoot, "repo-"));
  await mkdir(join(root, ".skillset/skills/demo"), { recursive: true });
  await writeFile(join(root, "skillset.yaml"), "skillset:\n  name: since-ref-test\n  version: 0.1.0\nclaude: true\ncodex: false\n", "utf8");
  await writeFile(
    join(root, ".skillset/skills/demo/SKILL.md"),
    "---\nname: demo\ndescription: Demo skill.\nversion: 0.1.0\n---\n\nBody.\n",
    "utf8"
  );
  await writeFile(join(root, "neighbor.txt"), "keep me\n", "utf8");
  await initializeTestGitRepository(root, { disposableRoot });
  return root;
}

async function runCli(...args: readonly string[]) {
  const proc = Bun.spawn({ cmd: [...skillsetCliArgv(), ...args], stderr: "pipe", stdout: "pipe" });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stderr, stdout };
}
