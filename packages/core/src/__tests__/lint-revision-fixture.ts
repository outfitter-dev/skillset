import { spawnSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { testGitEnv } from "../../../../scripts/test-helpers/git-remote";
import { writeTree } from "./lint-fix-fixture";

export const git = (root: string, ...args: readonly string[]): string => {
  const { status, stderr, stdout } = spawnSync("git", ["-C", root, ...args], { encoding: "utf8", env: testGitEnv() });
  if (status !== 0) throw new Error(stderr);
  return stdout.trim();
};

/** Write files over the ones there. */
export async function write(root: string, files: Readonly<Record<string, string>>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
}

/** Commit everything there under a tag, and give the commit. */
export const commit = (root: string, name: string): string => {
  git(root, "add", "-A");
  git(root, "-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-qm", name, "--allow-empty");
  git(root, "tag", name);
  return git(root, "rev-parse", "HEAD");
};

export const skillFile = (name: string, body = "Do the work.") => `---\nname: ${name}\ndescription: Use it for ${name}.\n---\n\n${body}\n`;
export const PLUGIN = ".skillset/plugins/kit";
export const WORKSPACE = { "skillset.yaml": "compile:\n  targets: [claude, codex]\n" };
export const skills = (count: number): Record<string, string> =>
  Object.fromEntries(Array.from({ length: count }, (_one, index) => [`${PLUGIN}/skills/skill-${index}/SKILL.md`, skillFile(`skill-${index}`)]));
export const plugin = (count: number): Record<string, string> => ({
  ...WORKSPACE,
  [`${PLUGIN}/skillset.yaml`]: "skillset:\n  name: kit\n  description: A kit.\n",
  ...skills(count),
});

/** A new directory with these files, and an empty repository around them. */
export async function repository(files: Readonly<Record<string, string>>): Promise<string> {
  const root = await writeTree(files);
  git(root, "init", "-q");
  return root;
}
