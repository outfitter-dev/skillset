import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { buildSkillsetResult } from "../build";

const fixture = async (): Promise<string> => {
  const root = await createTestFixtureRoot("plugin-readme-preprocessing-");
  await Bun.write(
    path.join(root, "skillset.yaml"),
    "skillset:\n  name: readme-preprocessing\ncompile:\n  session_start_hook: off\n  unsupportedDestination: warn\nclaude: true\ncodex: true\ncursor: true\n"
  );
  await Bun.write(
    path.join(root, ".skillset/plugins/demo/skillset.yaml"),
    "skillset:\n  name: demo\n  description: Demo plugin.\n"
  );
  await Bun.write(
    path.join(root, ".skillset/plugins/demo/skills/demo/SKILL.md"),
    "---\nname: demo\ndescription: Demo skill.\n---\n\nBody.\n"
  );
  return root;
};

test("canonical plugin README renders variables and partials with lock provenance", async () => {
  const root = await fixture();
  await Bun.write(
    path.join(root, ".skillset/plugins/demo/README.md"),
    [
      "---",
      "title: Canonical Demo",
      "---",
      "# {{this.title}}",
      "",
      "{{> plugin:intro}}",
      "",
      "Source: `{{skillset.source_path}}`",
      "Parent: `{{parent.name}}`",
      "",
    ].join("\n")
  );
  await Bun.write(
    path.join(root, ".skillset/plugins/demo/shared/partials/intro.md"),
    "Shared introduction for {{this.title}}.\n"
  );

  const result = await buildSkillsetResult(root);
  expect(result.ok).toBe(true);
  expect(
    await readFile(path.join(root, "plugins/demo/README.md"), "utf-8")
  ).toBe(
    [
      "---",
      "title: Canonical Demo",
      "---",
      "# Canonical Demo",
      "",
      "Shared introduction for Canonical Demo.",
      "",
      "",
      "Source: `.skillset/plugins/demo/README.md`",
      "Parent: `demo`",
      "",
    ].join("\n")
  );

  const lock = JSON.parse(
    await readFile(path.join(root, "plugins/skillset.lock"), "utf-8")
  ) as {
    items: {
      files?: string[];
      preprocessDependencies?: string[];
    }[];
  };
  const readmeOwners = lock.items.filter((item) =>
    item.files?.includes("demo/README.md")
  );
  expect(readmeOwners.length).toBeGreaterThan(0);
  for (const item of readmeOwners) {
    expect(item.preprocessDependencies).toContain(
      ".skillset/plugins/demo/shared/partials/intro.md"
    );
  }
});

test("a README partial can emit a thematic break without introducing YAML", async () => {
  const root = await fixture();
  const source = path.join(root, ".skillset/plugins/demo");
  await Bun.write(path.join(source, "shared/partials/intro.md"), "---\n");
  await Bun.write(path.join(source, "README.md"), "{{> plugin:intro}}\n\nGuide.\n");
  await buildSkillsetResult(root);
  expect(await readFile(path.join(root, "plugins/demo/README.md"), "utf-8")).toMatch(
    /^---\n+\s*Guide\./
  );
  expect(
    await readFile(path.join(root, "plugins/demo/shared/partials/intro.md"), "utf-8")
  ).toBe("---\n");
});

for (const scope of ["shared", "plugin"]) {
  test(`a README-linked ${scope} document can start with a partial's thematic break`, async () => {
    const root = await fixture();
    const source = path.join(root, ".skillset/plugins/demo");
    const shared = scope === "plugin" ? path.join(source, "shared") : path.join(root, ".skillset/shared");
    await Bun.write(path.join(root, ".skillset/shared/partials/intro.md"), "---\n");
    await Bun.write(path.join(shared, "references/details.md"), "{{> intro}}\n\nDetails.\n");
    await Bun.write(path.join(source, "README.md"), `Details: @{{${scope}:references/details.md}}\n`);

    const result = await buildSkillsetResult(root);
    expect(result.ok).toBe(true);
    const details = path.join(root, "plugins/demo/shared/references/details.md");
    expect(await readFile(details, "utf-8")).toMatch(/^---\n+\s*Details\./);
  });
}

test("thematic breaks from partials do not hide missing README links", async () => {
  const root = await fixture();
  await Bun.write(path.join(root, ".skillset/shared/partials/intro.md"), "---\n");
  await Bun.write(
    path.join(root, ".skillset/plugins/demo/README.md"),
    "{{> intro}}\n\n[missing](absent.md)\n\n---\n\nAfter.\n"
  );
  await expect(buildSkillsetResult(root)).rejects.toThrow(
    /bundle Markdown link.*absent\.md/
  );
});

test("plain canonical plugin README keeps its exact bytes", async () => {
  const root = await fixture();
  const source = "# Plain README\r\n\r\nNo templates here.\r\n";
  await Bun.write(path.join(root, ".skillset/plugins/demo/README.md"), source);

  const result = await buildSkillsetResult(root);
  expect(result.ok).toBe(true);
  expect(
    await readFile(path.join(root, "plugins/demo/README.md"), "utf-8")
  ).toBe(source);
});

test("canonical plugin README keeps exact bytes when template-like text is inactive", async () => {
  const root = await fixture();
  const source = [
    "\uFEFF# Literal examples",
    "",
    '<Component style={{ color: "red" }} />',
    "",
    "```md",
    "{{> plugin:missing}}",
    "```",
    "",
    "An unmatched literal {{ stays authored.",
    "",
  ].join("\r\n");
  await Bun.write(path.join(root, ".skillset/plugins/demo/README.md"), source);

  const result = await buildSkillsetResult(root);
  expect(result.ok).toBe(true);
  expect(
    await readFile(path.join(root, "plugins/demo/README.md"), "utf-8")
  ).toBe(source);
});

test("an inactive README template keeps its CRLF header and body", async () => {
  const root = await fixture();
  const source = "\uFEFF---\r\ntitle: Café\r\n---\r\n```md\r\n{{> missing}}\r\n```\r\n";
  await Bun.write(path.join(root, ".skillset/plugins/demo/README.md"), source);

  await buildSkillsetResult(root);
  expect(await readFile(path.join(root, "plugins/demo/README.md"), "utf-8")).toBe(source);
});

test("canonical plugin README preprocessing opt-out keeps exact bytes", async () => {
  const root = await fixture();
  const source =
    "\uFEFF---\r\nskillset: { preprocess: false }\r\n---\r\n{{this.missing}} {{> plugin:missing}}\r\n";
  await Bun.write(path.join(root, ".skillset/plugins/demo/README.md"), source);

  const result = await buildSkillsetResult(root);
  expect(result.ok).toBe(true);
  expect(
    await readFile(path.join(root, "plugins/demo/README.md"), "utf-8")
  ).toBe(source);
});

test("canonical plugin README rejects target-dependent shared-package bytes", async () => {
  const root = await fixture();
  await Bun.write(
    path.join(root, ".skillset/plugins/demo/README.md"),
    "Argument: {{$ARGUMENTS}}\n"
  );

  await expect(buildSkillsetResult(root)).rejects.toMatchObject({
    code: "plugin-package-path-conflict",
  });
});

test("canonical plugin README coalesces an identical linked resource graph", async () => {
  const root = await fixture();
  await Bun.write(
    path.join(root, ".skillset/plugins/demo/README.md"),
    "Details: @{{plugin:references/details.md}}\n"
  );
  await Bun.write(
    path.join(root, ".skillset/plugins/demo/shared/references/details.md"),
    "Shared details.\n"
  );

  const result = await buildSkillsetResult(root);
  expect(result.ok).toBe(true);
  expect(
    await readFile(
      path.join(root, "plugins/demo/shared/references/details.md"),
      "utf-8"
    )
  ).toBe("Shared details.\n");
  const lock = JSON.parse(
    await readFile(path.join(root, "plugins/skillset.lock"), "utf-8")
  ) as {
    items: {
      files?: string[];
      preprocessDependencies?: string[];
    }[];
  };
  const readmeOwners = lock.items.filter((item) =>
    item.files?.includes("demo/README.md")
  );
  expect(readmeOwners.length).toBeGreaterThan(0);
  for (const item of readmeOwners) {
    expect(item.preprocessDependencies).toContain(
      ".skillset/plugins/demo/shared/references/details.md"
    );
  }
});

test("canonical plugin README compatibility uses resources registered by sibling package docs", async () => {
  const root = await fixture();
  const source = path.join(root, ".skillset/plugins/demo");
  await Bun.write(
    path.join(source, "README.md"),
    "---\ntitle: Demo\n---\n# {{this.title}}\n\nDetails: [guide](plugin:references/guide.md)\n"
  );
  await Bun.write(
    path.join(source, "shared/references/index.md"),
    "Unrelated argument: {{$ARGUMENTS}}\nGuide: @{{plugin:references/guide.md}}\n"
  );
  await Bun.write(
    path.join(source, "shared/references/guide.md"),
    "Shared guide.\n"
  );

  const result = await buildSkillsetResult(root);
  expect(result.ok).toBe(true);
  expect(
    await readFile(path.join(root, "plugins/demo/README.md"), "utf-8")
  ).toBe("---\ntitle: Demo\n---\n# Demo\n\nDetails: [guide](shared/references/guide.md)\n");
});

test("canonical plugin README preserves unknown Handlebars triples beside active Skillset tokens", async () => {
  const root = await fixture();
  const source = [
    "---",
    "title: Canonical Demo",
    "---",
    "# {{this.title}}",
    "",
    "Inline Handlebars: {{{body}}}",
    "Path expression: {{{user/name}}}",
    "Marker-like text: @{{{user/name}}} {{{ literal/$&/name }}}",
    "",
    "```hbs",
    "{{{fencedBody}}}",
    "{{unknown}}",
    "```",
    "",
    "Skillset escape: {{{this.title}}}",
    "",
  ].join("\n");
  await Bun.write(path.join(root, ".skillset/plugins/demo/README.md"), source);

  const result = await buildSkillsetResult(root);
  expect(result.ok).toBe(true);
  expect(
    await readFile(path.join(root, "plugins/demo/README.md"), "utf-8")
  ).toBe(
    source
      .replace("# {{this.title}}", "# Canonical Demo")
      .replace("{{{this.title}}}", "{{this.title}}")
  );
});

test("canonical plugin README rejects a target-dependent linked resource graph", async () => {
  const root = await fixture();
  await Bun.write(
    path.join(root, ".skillset/plugins/demo/README.md"),
    "Details: @{{plugin:references/details.md}}\n"
  );
  await Bun.write(
    path.join(root, ".skillset/plugins/demo/shared/references/details.md"),
    "Argument: {{$ARGUMENTS}}\n"
  );

  await expect(buildSkillsetResult(root)).rejects.toMatchObject({
    code: "plugin-package-path-conflict",
    path: "plugins/demo/shared/references/details.md",
  });
});
