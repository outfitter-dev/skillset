import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import path from "node:path";

import {
  buildSkillsetResult,
  createOperationalPathContext,
  diffSkillsetResult,
  ISOLATED_OUT_ROOT,
  resolveOperationalPath,
} from "@skillset/core";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { FOREIGN_TEMPLATE_MARKDOWN } from "../../../../scripts/test-helpers/foreign-template-fixture";
import { adoptSkillset } from "../adopt";
import { importSource } from "../import";

type Owner = "plugin" | "skill";
type Route = "adopt" | "import";

const roundTripFixture = async (route: Route, owner: Owner) => {
  const root = await createTestFixtureRoot(
    `foreign-template-${route}-${owner}-`
  );
  const input =
    route === "import"
      ? path.join(root, "external")
      : path.join(
          root,
          owner === "plugin" ? "plugins/demo" : "skills/imported"
        );
  const skill =
    owner === "plugin" ? path.join(input, "skills/imported") : input;
  const primary = `---\nname: imported\ndescription: Foreign templates.\n---\n\n${FOREIGN_TEMPLATE_MARKDOWN}`;

  await Bun.write(
    path.join(root, "skillset.yaml"),
    "compile:\n  targets: []\n  session_start_hook: off\n"
  );
  if (owner === "plugin") {
    await Bun.write(
      path.join(input, ".claude-plugin/plugin.json"),
      JSON.stringify({
        description: "Demo plugin.",
        name: "demo",
        version: "1.0.0",
      })
    );
  }
  await Bun.write(path.join(skill, "SKILL.md"), primary);
  await Bun.write(
    path.join(skill, "examples/foreign.md"),
    FOREIGN_TEMPLATE_MARKDOWN
  );

  if (route === "import") {
    await importSource({ kind: owner, rootPath: root, sourcePath: input });
  } else {
    const report = await adoptSkillset(root, { write: true });
    expect(report.ok).toBe(true);
  }

  const canonical =
    owner === "plugin"
      ? path.join(root, ".skillset/plugins/demo/skills/imported")
      : path.join(root, ".skillset/skills/imported");
  // Adoption deliberately keeps the original unmanaged tree in place.
  const isolated = route === "adopt";
  const destination = isolated
    ? resolveOperationalPath(
        createOperationalPathContext(root),
        ISOLATED_OUT_ROOT
      )
    : root;
  const output = path.join(
    destination,
    owner === "plugin"
      ? "plugins/demo/skills/imported"
      : ".agents/skills/imported"
  );

  expect(await readFile(path.join(skill, "SKILL.md"), "utf-8")).toBe(primary);
  expect(await readFile(path.join(canonical, "SKILL.md"), "utf-8")).toContain(
    FOREIGN_TEMPLATE_MARKDOWN
  );
  expect(
    await readFile(path.join(canonical, "examples/foreign.md"), "utf-8")
  ).toBe(FOREIGN_TEMPLATE_MARKDOWN);
  const build = await buildSkillsetResult(root, { isolated });
  expect(build.ok).toBe(true);
  expect(await readFile(path.join(output, "SKILL.md"), "utf-8")).toContain(
    FOREIGN_TEMPLATE_MARKDOWN
  );
  expect(
    await readFile(path.join(output, "examples/foreign.md"), "utf-8")
  ).toBe(FOREIGN_TEMPLATE_MARKDOWN);
  const diff = await diffSkillsetResult(root, { isolated });
  expect(diff.ok).toBe(true);
  expect(diff.data.changed).toEqual([]);
  expect(await readFile(path.join(skill, "examples/foreign.md"), "utf-8")).toBe(
    FOREIGN_TEMPLATE_MARKDOWN
  );
};

for (const route of ["import", "adopt"] as const) {
  for (const owner of ["skill", "plugin"] as const) {
    test(`${route} preserves foreign templates in ${owner} source and output`, async () => {
      await roundTripFixture(route, owner);
    });
  }
  test.each([
    ["{{shared:references/common.md}}", "unsupported reference syntax"],
    ["{{> absent}}", "named partial absent"],
  ])(
    `${route} still rejects %s inside foreign sections`,
    async (token, diagnostic) => {
      const root = await createTestFixtureRoot(
        `foreign-template-invalid-${route}-`
      );
      const input = path.join(
        root,
        route === "import" ? "external" : "skills/imported"
      );
      const primary = `---\nname: imported\ndescription: Invalid reference.\n---\n\n{{#if user}}${token}{{/if}}\n`;
      await Bun.write(
        path.join(root, "skillset.yaml"),
        "compile:\n  targets: []\n  session_start_hook: off\n"
      );
      await Bun.write(path.join(input, "SKILL.md"), primary);

      if (route === "import") {
        await expect(
          importSource({ kind: "skill", rootPath: root, sourcePath: input })
        ).rejects.toThrow(diagnostic);
      } else {
        const report = await adoptSkillset(root, { write: true });
        expect(report.ok).toBe(false);
        expect(report.buildError).toContain(diagnostic);
      }
      expect(await readFile(path.join(input, "SKILL.md"), "utf-8")).toBe(
        primary
      );
      expect(
        await Bun.file(
          path.join(root, ".agents/skills/imported/SKILL.md")
        ).exists()
      ).toBe(false);
    }
  );
}
