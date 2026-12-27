/* eslint-disable func-style -- Fixture helpers are plain functions shared by the refactor suites. */
/* eslint-disable unicorn/import-style -- Named path helpers keep fixture paths compact. */

import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, readlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { buildSkillset } from "../build";
import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";

export const SKILLS = ".skillset/skills";

export function skill(name: string, description: string, body: string, frontmatter = ""): string {
  return `---\nname: ${name}\ndescription: ${description}\n${frontmatter}---\n\n${body}\n`;
}

export const WHEEL_DESCRIPTION = "True a wobbling wheel.";
export const WHEEL_BODY = "# True a wheel\n\nRead references/spoke-tension.md before the first turn.";
export const GEARS_DESCRIPTION = "Index the rear derailleur.";
export const GEARS_BODY = "# Tune gears\n\nTurn the barrel adjuster a quarter at a time.";
export const TUBE_SKILL = skill("patch-tube", "Patch a punctured tube.", "# Patch a tube\n\nRoughen, glue, press. Hand a buckled rim to `true-wheel`.");

/** An invented bicycle workshop: three skills, one of them with a companion file. */
export const WORKSHOP: Readonly<Record<string, string>> = {
  [`${SKILLS}/patch-tube/SKILL.md`]: TUBE_SKILL,
  [`${SKILLS}/true-wheel/SKILL.md`]: skill("true-wheel", WHEEL_DESCRIPTION, WHEEL_BODY),
  [`${SKILLS}/true-wheel/references/spoke-tension.md`]: "# Spoke tension\n\nQuarter turns, opposite pairs.\n",
  [`${SKILLS}/tune-gears/SKILL.md`]: skill("tune-gears", GEARS_DESCRIPTION, GEARS_BODY),
  "skillset.yaml": "skillset:\n  name: workshop\ncompile:\n  targets: [claude, codex]\n",
};

export const FOLD = {
  from: `${SKILLS}/true-wheel`,
  operation: "fold",
  to: `${SKILLS}/tune-gears/references/true-wheel.md`,
} as const;

export const EXTRACT = {
  description: WHEEL_DESCRIPTION,
  from: FOLD.to,
  operation: "extract",
  to: FOLD.from,
} as const;

export async function write(root: string, files: Readonly<Record<string, string>>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content, "utf8");
  }
}

/** A built workshop, with `files` added to it or replacing its own. */
export async function workshop(files: Readonly<Record<string, string>> = {}, base = WORKSHOP): Promise<string> {
  const root = await createTestFixtureRoot("skillset-source-refactor-");
  await write(root, { ...base, ...files });
  await buildSkillset(root);
  return root;
}

/** Every file and link under `root` with a hash of its bytes, so two snapshots are equal only byte for byte. */
export async function tree(root: string): Promise<Readonly<Record<string, string>>> {
  const found: Record<string, string> = {};
  const walk = async (directory: string, prefix: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      const name = `${prefix}${entry.name}`;
      if (entry.isSymbolicLink()) found[name] = `link:${await readlink(path)}`;
      else if (entry.isDirectory()) await walk(path, `${name}/`);
      else found[name] = createHash("sha256").update(await readFile(path)).digest("hex");
    }
  };
  await walk(root, "");
  return found;
}
