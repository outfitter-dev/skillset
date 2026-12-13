import { expect, test } from "bun:test";
import path from "node:path";

import { buildSkillset, diffSkillset } from "@skillset/core";

import { collectSourceInventory } from "../change-status";
import { contractFixture, sourceInventoryUnit } from "./contract-test-helpers";

const source = ".skillset/subagents/reviewer.md";
const bodyFile = ".skillset/shared/partials/body.md";
const promptFile = ".skillset/shared/partials/prompt.md";
const guide = ".skillset/shared/references/guide.md";
const prompt =
  "{{> prompt}} {{this.description}} {{user.name}} @{{shared:references/guide.md}}";

const fixture = (targets: string, frontmatter: string) =>
  contractFixture({
    "skillset.yaml": `compile:\n  targets: [${targets}]`,
    [source]: `---\ndescription: Review.\n${frontmatter}\n---\n\n{{> body}} {{this.description}} {{user.name}}\n`,
    [bodyFile]: "Begin.",
    [promptFile]: "Read.",
    [guide]: "Guide.",
  });

const inventory = async (root: string) =>
  sourceInventoryUnit(await collectSourceInventory(root), "agent:reviewer");

const lockedInputs = async (root: string, output: string) => {
  const lock = await Bun.file(path.join(root, "skillset.lock")).json();
  return lock.items.find(
    (item: { outputPath: string }) => item.outputPath === output
  )?.preprocessDependencies;
};

test.each([
  ["claude", `initialPrompt: "${prompt}"`],
  ["claude", `claude:\n  initialPrompt: "${prompt}"`],
  ["cursor", `initialPrompt: "${prompt}"`],
  ["cursor", `cursor:\n  initialPrompt: "${prompt}"`],
])(
  "native %s prompt only consumes marked links in %s",
  async (provider, frontmatter) => {
    const root = await fixture(provider, frontmatter);
    await buildSkillset(root);
    const output = `.${provider}/agents/reviewer.md`;
    const generated = await Bun.file(path.join(root, output)).text();
    expect(generated).toContain("Begin.\n Review. {{user.name}}");
    expect(generated).toContain(
      "{{> prompt}} {{this.description}} {{user.name}} @../../.skillset/shared/references/guide.md"
    );
    const before = await inventory(root);
    expect(await lockedInputs(root, output)).toEqual([bodyFile, guide]);
    expect(before.sourcePaths).toEqual([bodyFile, guide, source]);
    await Bun.write(path.join(root, promptFile), "Changed.");
    expect(await inventory(root)).toEqual(before);
    const diff = await diffSkillset(root);
    expect(diff.changed).toEqual([]);
  }
);

test("Codex tracks the effective prompt and explicit instructions, excluding shadowed inputs", async () => {
  const root = await fixture(
    "codex",
    `initialPrompt: "{{> unused}}"
codex:
  initialPrompt: "${prompt}"
  developer_instructions: "{{> instructions}}"`
  );
  const instructions = ".skillset/shared/partials/instructions.md";
  await Bun.write(path.join(root, instructions), "Overridden.");
  await buildSkillset(root);
  const output = ".codex/agents/reviewer.toml";
  const generated = await Bun.file(path.join(root, output)).text();
  expect(generated).toContain("Overridden.");
  expect(Bun.TOML.parse(generated)).toMatchObject({
    developer_instructions: expect.stringContaining(
      "Read.\n Review. {{user.name}} @../../.skillset/shared/references/guide.md"
    ),
  });
  const before = await inventory(root);
  expect(await lockedInputs(root, output)).toEqual([
    instructions,
    promptFile,
    guide,
  ]);
  expect(before.sourcePaths).toEqual([instructions, promptFile, guide, source]);
  await Bun.write(path.join(root, bodyFile), "Unused.");
  expect(await inventory(root)).toEqual(before);
  await Bun.write(path.join(root, promptFile), "Changed.");
  const after = await inventory(root);
  expect(after.hash).not.toBe(before.hash);
  const diff = await diffSkillset(root);
  expect(diff.changed).toContain(output);
});

test("an agent shared with Codex tracks the union of effective inputs", async () => {
  const root = await fixture("claude, codex", `initialPrompt: "${prompt}"`);
  await buildSkillset(root);
  expect(await lockedInputs(root, ".claude/agents/reviewer.md")).toEqual([
    bodyFile,
    guide,
  ]);
  expect(await lockedInputs(root, ".codex/agents/reviewer.toml")).toEqual([
    bodyFile,
    promptFile,
    guide,
  ]);
  const agent = await inventory(root);
  expect(agent.sourcePaths).toEqual([bodyFile, promptFile, guide, source]);
});

test("an opted-out agent preserves all fields without acquiring dependencies", async () => {
  const root = await fixture(
    "codex",
    `skillset:\n  preprocess: false\ninitialPrompt: "${prompt}"`
  );
  await buildSkillset(root);
  const generated = await Bun.file(
    path.join(root, ".codex/agents/reviewer.toml")
  ).text();
  expect(generated).toContain(prompt);
  expect(generated).toContain("{{> body}}");
  const agent = await inventory(root);
  expect(agent.sourcePaths).toEqual([source]);
});
