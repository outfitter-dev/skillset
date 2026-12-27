import { spawnSync } from "node:child_process";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { testGitEnv } from "../../../../scripts/test-helpers/git-remote";

type Files = Readonly<Record<string, string | Uint8Array>>;

export const GUIDE = ".skillset/skills/guide/SKILL.md";
export const DETAIL = ".skillset/skills/guide/references/detail.md";
const STEPS = Array.from({ length: 12 }, (_one, index) => `Step ${index + 1} of the guide.`).join("\n");
const guide = (body: string) => `---\nname: guide\ndescription: Use it for the guide.\n---\n\n${body}\n`;
const LINK = "Read [the detail](references/detail.md).";

/** One skill whose body is over the limit the policy sets, with a reference that the body links. */
export const FIX_WORKSPACE = {
  "skillset.lint.yaml": "version: 1\nrules:\n  skill/body-characters: { max: 200 }\n",
  "skillset.yaml": "compile:\n  targets: [claude, codex]\n",
  [DETAIL]: "Some detail.\n",
  [GUIDE]: guide(`${LINK}\n\n${STEPS}`),
} as const satisfies Files;

/** Cuts the body and drops the reference, but keeps the link to it. */
export const BREAKING = { [DETAIL]: undefined, [GUIDE]: guide(LINK) } as const;
/** Moves the steps into the reference that the body links. */
export const MOVING = { [DETAIL]: `Some detail.\n\n${STEPS}\n`, [GUIDE]: guide(LINK) } as const;

/** Write files under a new directory, and give its path. */
export async function writeTree(files: Files): Promise<string> {
  const root = await createTestFixtureRoot("lint-fix-");
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}

/** The patch that Git writes for a change to some files of a workspace. A path set to undefined is deleted. */
export async function patchOf(files: Files, change: Readonly<Record<string, string | undefined>>, executable: readonly string[] = []): Promise<string> {
  const root = await writeTree(files);
  const git = (...args: string[]): string => {
    const { status, stderr, stdout } = spawnSync("git", ["-C", root, ...args], { encoding: "utf8", env: testGitEnv() });
    if (status !== 0) throw new Error(stderr);
    return stdout;
  };
  git("init", "-q");
  git("add", "-A");
  git("-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-qm", "base");
  for (const [path, content] of Object.entries(change)) {
    if (content === undefined) await rm(join(root, path));
    else {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), content);
    }
  }
  for (const path of executable) await chmod(join(root, path), 0o755);
  git("add", "-A");
  return git("diff", "--cached");
}
