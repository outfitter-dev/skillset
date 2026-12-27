import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { parseJson } from "../../catalog-routes/parse-fields";
import { createTestFixtureRoot } from "../../test-helpers/fixture-root";

export const PLUGIN = ".skillset/plugins/garden";

export function skill(name: string, description: string, body: string, frontmatter = ""): string {
  return `---\nname: ${name}\ndescription: ${description}\n${frontmatter}---\n\n${body}\n`;
}

export function probes(entries: readonly (readonly [string, string])[]): string {
  const listed = entries.map(([prompt, expected], index) => `  - name: probe ${index + 1}\n    prompt: ${prompt}\n    expect:\n      skill: ${expected}\n`);
  return `activation:\n${listed.join("")}checks:\n  projection: true\n`;
}

export const PLANT_BODY = [
  "# Plant out",
  "",
  "Move seedlings to their beds. Hand the feeding plan to `compost-heap`.",
  "",
  "- [hardening playbook](references/hardening.md) when the seedlings were raised under glass.",
  "",
  "```sh",
  "`fenced-name`",
  "```",
].join("\n");

export const GARDEN: Readonly<Record<string, string>> = {
  "skillset.yaml": "compile:\n  targets: [claude, codex]\n",
  [`${PLUGIN}/skillset.yaml`]: "skillset:\n  name: garden\n  description: An invented garden plugin.\n",
  [`${PLUGIN}/skills/plant-out/SKILL.md`]: skill("plant-out", "Move seedlings from the trays to their beds.", PLANT_BODY),
  [`${PLUGIN}/skills/plant-out/references/hardening.md`]: "# Hardening\n\nLeave the trays outside by day for a week. Then use `prune-hedge`.\n",
  [`${PLUGIN}/skills/prune-hedge/SKILL.md`]: skill("prune-hedge", "Cut the hedge back hard.", "# Prune\n\nCut.", "implicit_invocation: false\n"),
  [`${PLUGIN}/skills/water-beds/SKILL.md`]: skill("water-beds", "Water the beds in the evening.", "# Water\n\nWater."),
  ".skillset/tests/triggers.yaml": probes([
    ["Move the tomato seedlings to bed three.", "plant-out"],
    ["The beds are dry.", "water-beds"],
    ["Give the beds a soak tonight.", "water-beds"],
  ]),
  ".skillset/tests/repeat.yaml": probes([["The beds are dry.", "water-beds"]]),
};

export async function workspace(files: Readonly<Record<string, string>>, parent?: string): Promise<string> {
  const root = parent === undefined ? await createTestFixtureRoot("catalog-routes-") : path.join(parent, "repo");
  for (const [file, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), content);
  }
  return root;
}

export async function readJson(file: string): Promise<unknown> {
  return parseJson(await readFile(file, "utf8"), file);
}
