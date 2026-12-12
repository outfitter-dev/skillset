import { expect, test } from "bun:test";
import path from "node:path";

import { buildSkillset, diffSkillset } from "@skillset/core";

import { collectSourceInventory } from "../change-status";
import { contractFixture } from "./contract-test-helpers";

test("Cursor Markdown keeps foreign sections and code examples in both build and inventory", async () => {
  const source = ".skillset/_cursor/rules/repo.mdc";
  const policy = ".skillset/shared/partials/policy.md";
  const root = await contractFixture({
    "skillset.yaml": "compile:\n  targets: [cursor]",
    [source]: `---
description: Review.
---

{{#if user}}{{user.name}}{{/if}}
\`{{> example}}\`\n\n{{> policy}}`,
    [policy]: "Follow {{this.description}}",
  });
  await buildSkillset(root);
  const rule = await Bun.file(path.join(root, ".cursor/rules/repo.mdc")).text();
  expect(rule).toContain("{{#if user}}{{user.name}}{{/if}}");
  expect(rule).toContain("`{{> example}}`");
  expect(rule).toContain("Follow Review.");
  const inventory = await collectSourceInventory(root);
  expect(
    inventory.units.find((unit) => unit.sourcePath === source)?.sourcePaths
  ).toEqual([source, policy]);
});

test("shared plugin agents keep prompt frontmatter native and preprocess only the body", async () => {
  const prompt =
    "{{> missing}} {{this.description}} @{{shared:references/unread.md}}";
  const root = await contractFixture({
    ".skillset/plugins/demo/shared/partials/hello.md":
      "Follow {{this.description}}",
    ".skillset/plugins/demo/skillset.yaml": "skillset:\n  name: demo",
    ".skillset/plugins/demo/subagents/reviewer.md": `---
name: reviewer
description: Review.
initialPrompt: "${prompt}"
---

{{> plugin:hello}} {{ user.name }}`,
    "skillset.yaml": "compile:\n  targets: [claude]",
  });
  await buildSkillset(root);
  const agent = await Bun.file(
    path.join(root, "plugins/demo/agents/reviewer.md")
  ).text();
  expect(agent).toContain(prompt);
  expect(agent).toContain("Follow Review.");
  expect(agent).toContain("{{ user.name }}");
});

test("grouped live and draft skills retain the same partial scopes and literal text", async () => {
  const body = "{{> intro}} {{> plugin:intro}} {{ user.name }}";
  const source = ".skillset/plugins/demo/skills/(team)";
  const root = await contractFixture({
    ".skillset/plugins/demo/shared/partials/intro.md": "Plugin {{this.name}}",
    ".skillset/plugins/demo/skillset.yaml": "skillset:\n  name: demo",
    ".skillset/shared/partials/intro.md": "Workspace {{this.name}}",
    "skillset.yaml": `compile:
  targets: [claude]
  unsupportedDestination: warn
plugins:
  internal_use:
    skills:
      demo: true
    drafts:
      demo: override`,
    [`${source}/guide/SKILL.md`]: `---\nname: guide\ndescription: Live example.\n---\nLive ${body}`,
    [`${source}/_drafts/guide/SKILL.md`]: `---\nname: guide\ndescription: Draft example.\n---\nDraft ${body}`,
  });
  await buildSkillset(root);
  const live = await Bun.file(
    path.join(root, "plugins/demo/skills/guide/SKILL.md")
  ).text();
  const draft = await Bun.file(
    path.join(root, ".claude/skills/guide/SKILL.md")
  ).text();
  expect(live).toContain("Live Workspace guide");
  expect(draft).toContain("Draft Workspace guide");
  for (const output of [live, draft]) {
    expect(output).toContain("Plugin guide");
    expect(output).toContain("{{ user.name }}");
  }
  const diff = await diffSkillset(root);
  expect(diff.changed).toEqual([]);
});
