import { expect, test } from "bun:test";
import path from "node:path";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { markdownSectionDelimiters } from "../markdown-foreign-sections";
import type { PreprocessContext } from "../preprocess";
import { preprocessText, resolveMarkedPathReferences } from "../preprocess";

const fixture = async (): Promise<PreprocessContext> => {
  const rootPath = await createTestFixtureRoot("skillset-section-");
  return {
    frontmatter: { description: "Demo" },
    rootPath,
    sourcePath: path.join(rootPath, ".skillset/skills/demo/SKILL.md"),
    sourceRoot: ".skillset",
  };
};

test("many active closers cannot pair with an escaped section", () => {
  const text = `${"\\".repeat(20_001)}{{#if user}}${"{{/if}}".repeat(20_000)}`;
  expect(markdownSectionDelimiters(text, []).size).toBe(0);
});

test.each([
  "{{#if user}}{{user.name}}{{/if}}",
  "{{~#if user~}}yes{{~/if~}}",
  "{{~#if user}}yes{{/if~}}",
  "{{#if user~}}yes{{~/if}}",
  "{{~#user~}}{{~^missing~}}no{{~/missing~}}{{~/user~}}",
  "{{#if user}}\\{{#each example}}Hello{{/if}}",
  "{{#if user}}\\{{#if ignored}}Hello{{/if}}",
  "\\{{#if example}}{{#each items}}Hello\\{{/if}}{{/each}}",
  "{{#if mention}}@{{/if}}{{user.name}}",
  "@{{#user}}name@{{/user}}",
  "@{{~#user~}}name@{{~/user~}}",
  "{{#if mention}}@{{else}}no mention{{/if}}",
  "{{#if mention}}@{{^}}no mention{{/if}}",
  '{{#if (eq user.role "admin")}}{{user.name}}{{/if}}',
  "{{#each users as |user|}}{{user.name}}{{/each}}",
  '{{#helpers/show user size="small"}}Photo{{/helpers/show}}',
  "{{#helper user friends}}List{{/helper}}",
  "\\{{#if user}}Literal\\{{/if}}",
  "\\\\{{#if user}}Active{{/if}}",
  "{{ #if user }}{{#each users}}{{name}}{{/each}}{{else}}none{{ /if }}",
  "{{#user.profile}}Hi{{/user.profile}}",
  "{{^empty}}Hi{{/empty}}",
  "{{#.}}item{{/.}}",
  "{{^.}}empty{{/.}}",
  "{{#.}}{{.}}{{/.}}",
  "{{#if ok}}`{{/if}}`{{/if}}",
  "`{{` {{#if ok}}yes{{/if}}",
])(
  "paired template delimiters stay literal in Markdown and native prompts %s",
  async (text) => {
    const context = await fixture();
    expect(await preprocessText(text, context)).toBe(text);
    expect(await resolveMarkedPathReferences(text, context)).toBe(text);
  }
);

test.each([
  "{{/if}}",
  "{{~/if~}}",
  "@{{/if}}",
  "@{{else}}",
  "{{#if user}}@{{else}}",
  "{{~#if user~}}@{{~/each~}}",
  "{{~#if user}}@{{legacy}}not a link{{/if}}",
  "\\{{~#if user~}}{{~/if~}}",
  "{{#if user}}\\\\{{#each items}}{{/if}}",
  "{{/.}}",
  "{{#..}}No{{/..}}",
  "{{#.}}{{/../secret}}",
  "{{#.}}{{/user}}",
  "{{#if user}}{{/each}}",
  "{{#if (eq a b)}}{{/each}}",
  "\\{{#if user}}{{/if}}",
  "{{#if user}}\\{{/if}}",
  "\\\\\\{{#if user}}{{/if}}",
  "{{{#if user}}}{{/if}}",
  "{{#../escape}}No{{/../escape}}",
  "{{#if user}}{{#each users}}{{/if}}{{/each}}",
  "{{#if user}}{{../secret.md}}{{/if}}",
  "{{#if user}}{{shared:references/a.md}}{{/if}}",
  "`{{#if ok}}`{{/if}}",
  "```txt\n{{#if ok}}\n```\n{{/if}}",
  "{{!-- {{#if ok}} --}}{{/if}}",
])(
  "foreign blocks cannot excuse unmatched or retired references %s",
  async (text) => {
    await expect(preprocessText(text, await fixture())).rejects.toThrow(
      "unsupported reference syntax"
    );
  }
);

test("template blocks do not hide active references or variable errors", async () => {
  const context = await fixture();
  const partial = path.join(
    context.rootPath,
    ".skillset/shared/partials/intro.md"
  );
  await Bun.write(partial, "{{this.description}}");
  const dependencies = new Set<string>();
  expect(
    await preprocessText("{{#if user}}{{> intro}}{{/if}}", {
      ...context,
      preprocessDependencies: dependencies,
    })
  ).toBe("{{#if user}}Demo{{/if}}");
  expect([...dependencies]).toEqual([partial]);
  await expect(
    preprocessText("{{#if user}}{{this.absent}}{{/if}}", context)
  ).rejects.toThrow("missing this.absent");
  await Bun.write(partial, "{{/if}}");
  await expect(
    preprocessText("{{#if user}}{{> intro}}", context)
  ).rejects.toThrow("unsupported reference syntax");
});

test("structured input stays strict and an opted-out document stays literal", async () => {
  const context = await fixture();
  const text = "{{#if user}}{{/if}}";
  await expect(
    preprocessText(text, {
      ...context,
      sourcePath: path.join(context.rootPath, "agent.yaml"),
    })
  ).rejects.toThrow("unsupported reference syntax");
  expect(
    await preprocessText(text, {
      ...context,
      frontmatter: { skillset: { preprocess: false } },
    })
  ).toBe(text);
});
