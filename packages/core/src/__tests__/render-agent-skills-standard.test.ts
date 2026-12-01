import { describe, expect, test } from "bun:test";
import { rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";

import { getStandardProfile, type StandardProfileId } from "@skillset/provider-evidence";

import { normalizeSkillsetFixtureFiles } from "../../../../scripts/test-helpers/skillset-config";
import { explainPath } from "../authoring";
import { readContainedLicenseFile } from "../licenses";
import { renderBuildGraph } from "../render";
import { pushSkillRenderedFile } from "../render-agent-skills";
import {
  agentSkillStandardProjectionIssues,
  asAgentSkillStandardFile,
  classifyAgentSkillStandard,
} from "../render-agent-skills-standard";
import { collectRenderResults } from "../render-result-collector";
import { textFile } from "../render-support";
import { loadBuildGraph } from "../resolver";
import type { BuildGraph, RenderedFile, SourceSkill } from "../types";
import { parseMarkdown } from "../yaml";

const decoder = new TextDecoder();

describe("pushSkillRenderedFile containment", () => {
  const push = (targetSkillDir: string, filePath: string): void =>
    pushSkillRenderedFile(
      [],
      asAgentSkillStandardFile(textFile(filePath, "x"), "skill:demo"),
      targetSkillDir,
      new Set(),
      "demo"
    );

  test("accepts a file inside the generated skill directory", () => {
    expect(() => push("/out/skills/demo", "/out/skills/demo/SKILL.md")).not.toThrow();
  });

  test("refuses the directory itself, its parent, and a parent-relative escape", () => {
    for (const filePath of ["/out/skills/demo", "/out/skills", "/out/skills/other/x"]) {
      expect(() => push("/out/skills/demo", filePath)).toThrow(
        "demo would write outside generated skill directory"
      );
    }
  });
});

describe("Agent Skills standard rendering", () => {
  test("copies implied resources into the Agent Plugins skill package", async () => {
    const graph = adopted(
      await fixtureGraph({
        "skillset.yaml": `
skillset:
  name: implied-package-resources
claude: false
codex: false
cursor: false
`,
        ".skillset/shared/references/workspace.md": "Workspace guide\n",
        ".skillset/plugins/demo/shared/templates/plugin.txt": "Plugin template\n",
        ".skillset/plugins/demo/skillset.yaml": `
skillset:
  name: demo
codex: false
`,
        ".skillset/plugins/demo/skills/portable/SKILL.md": `
---
name: portable
description: A portable implied-resource skill.
---

Read @{{shared:references/workspace.md}}.
Use @{{plugin:templates/plugin.txt}}.
`,
      }),
      ["agent-plugins-1.0", "agent-skills"]
    );

    const rendered = await renderBuildGraph(graph);
    const root = "plugins/demo/skills/portable";
    expect(paths(rendered)).toContain(`${root}/references/workspace.md`);
    expect(paths(rendered)).toContain(`${root}/templates/plugin.txt`);
    expect(text(rendered, `${root}/SKILL.md`)).toContain(
      "@references/workspace.md"
    );
    expect(text(rendered, `${root}/SKILL.md`)).toContain("@templates/plugin.txt");
    expect(lockItems(rendered, "plugins/skillset.lock")).toContainEqual(
      expect.objectContaining({
        files: expect.arrayContaining([
          "demo/skills/portable/references/workspace.md",
          "demo/skills/portable/templates/plugin.txt",
        ]),
        name: "portable",
      })
    );
  });

  test("renders the whitelisted baseline, resources, and inherited license in root and package projections", async () => {
    const graph = adopted(
      await fixtureGraph({
        "skillset.yaml": `
skillset:
  name: standard-skills
  license: MIT
compile:
  skillset:
    metadata: true
codex: false
`,
        ".skillset/skills/review/SKILL.md": `
---
name: review
description: Review a change.
compatibility: Requires Git.
metadata:
  team: core
allowed_tools:
  agents: [Read, Search]
tools:
  read: true
supports:
  packages: []
---

Read references/guide.md.
`,
        ".skillset/shared/guide.md": "# Guide\n",
        ".skillset/plugins/demo/skillset.yaml": `
skillset:
  name: demo
codex: false
`,
        ".skillset/plugins/demo/skills/helper/SKILL.md": `
---
name: helper
description: Help with the repository.
resources:
  references:
    - shared:guide.md
---

Use references/guide.md.
`,
      }),
      ["agent-plugins-1.0", "agent-skills"]
    );

    const rendered = await renderBuildGraph(graph);
    expect(paths(rendered)).toEqual(
      expect.arrayContaining([
        ".agents/skills/review/SKILL.md",
        ".agents/skills/review/LICENSE.txt",
        "plugins/demo/skills/helper/SKILL.md",
        "plugins/demo/skills/helper/references/guide.md",
      ])
    );
    expect(paths(rendered)).not.toContain(
      ".agents/skills/review/agents/openai.yaml"
    );
    expect(paths(rendered)).not.toContain(
      ".agents/skills/review/.skillset.tools.yaml"
    );

    const markdown = parseMarkdown(
      text(rendered, ".agents/skills/review/SKILL.md"),
      "rendered review skill"
    );
    expect(markdown.frontmatter).toEqual({
      name: "review",
      description: "Review a change.",
      license: "MIT",
      compatibility: "Requires Git.",
      metadata: {
        team: "core",
        version: expect.any(String),
        "skillset.schema": expect.any(String),
      },
      "allowed-tools": "Read Search",
    });
    expect(markdown.frontmatter).not.toHaveProperty("tools");
    expect(markdown.frontmatter).not.toHaveProperty("supports");

    const rootItems = lockItems(rendered, ".agents/skills/skillset.lock");
    expect(rootItems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          consumers: [{ phase: "baseline", standardProfile: "agent-skills" }],
          kind: "standalone-skill",
          name: "review",
          owner: { standardProfile: "agent-skills" },
          role: "standard",
        }),
      ])
    );
    expect(lockItems(rendered, "plugins/skillset.lock")).toContainEqual(
      expect.objectContaining({
        consumers: expect.arrayContaining([
          { phase: "baseline", standardProfile: "agent-plugins-1.0" },
        ]),
        kind: "plugin-skill",
        name: "helper",
        owner: { standardProfile: "agent-plugins-1.0" },
        plugin: "demo",
        role: "standard",
      })
    );
    expect(
      await explainPath(
        graph.rootPath,
        "plugins/demo/skills/helper/SKILL.md"
      )
    ).toMatchObject({
      entries: [expect.objectContaining({ role: "standard" })],
      kind: "generated",
    });
  });

  test("uses the resolved license for both frontmatter and the bundled notice", async () => {
    const graph = adopted(
      await fixtureGraph({
        "skillset.yaml": `
skillset:
  name: resolved-license
  license: MIT
codex: false
`,
        ".skillset/skills/review/SKILL.md": `
---
name: review
description: Review a change.
license: Apache-2.0
---

Review the change.
`,
      }),
      ["agent-skills"]
    );

    const rendered = await renderBuildGraph(graph);
    expect(
      parseMarkdown(
        text(rendered, ".agents/skills/review/SKILL.md"),
        "rendered review skill"
      ).frontmatter.license
    ).toBe("MIT");
    expect(text(rendered, ".agents/skills/review/LICENSE.txt")).toContain(
      "SPDX-License-Identifier: MIT"
    );
    expect(text(rendered, ".agents/skills/review/LICENSE.txt")).not.toContain(
      "Apache-2.0"
    );
  });

  test.each([
    ["workspace", ".skillset/LICENSE.txt"],
    ["plugin", ".skillset/plugins/demo/LICENSE.txt"],
    ["skill", ".skillset/plugins/demo/skills/review/LICENSE.txt"],
  ])(
    "rejects a %s license symlink that escapes the source root",
    async (_scope, licensePath) => {
      const root = await fixtureRoot({
        "skillset.yaml": `
skillset:
  name: escaped-license
codex: false
`,
        ".skillset/plugins/demo/skillset.yaml": `
skillset:
  name: demo
codex: false
`,
        ".skillset/plugins/demo/skills/review/SKILL.md": `
---
name: review
description: Review a change.
---

Review the change.
`,
      });
      const outside = await createTestFixtureRoot("skillset-outside-license-");
      const secretPath = join(outside, "secret.txt");
      await Bun.write(secretPath, "outside-secret\n");
      await symlink(secretPath, join(root, licensePath));
      const graph = adopted(await loadBuildGraph(root), ["agent-skills"]);

      await expect(renderBuildGraph(graph)).rejects.toThrow(
        "license file resolves outside its source scope"
      );
    }
  );

  test("rejects a license path swapped after its file handle opens", async () => {
    const root = await fixtureRoot({
      ".skillset/skills/review/LICENSE.txt": "safe-license",
      ".skillset/skills/review/SKILL.md": `
---
name: review
description: Review a change.
---

Review.
`,
      "skillset.yaml": "skillset:\n  name: license-race\n",
    });
    const outside = await createTestFixtureRoot("skillset-license-race-");
    const outsideSecret = join(outside, "secret.txt");
    await Bun.write(outsideSecret, "outside-secret\n");
    const licensePath = join(root, ".skillset/skills/review/LICENSE.txt");

    await expect(
      readContainedLicenseFile({
        label: ".skillset/skills/review/SKILL.md",
        licensePath,
        rootPath: root,
        scopePath: join(root, ".skillset/skills/review"),
        sourceRootPath: join(root, ".skillset"),
        testHooks: {
          afterOpen: async () => {
            await rm(licensePath);
            await symlink(outsideSecret, licensePath);
          },
        },
      })
    ).rejects.toThrow("license file changed during containment validation");
  });

  test("rejects license bytes mutated while its file handle is being read", async () => {
    const root = await fixtureRoot({
      ".skillset/skills/review/LICENSE.txt": "safe-license",
      ".skillset/skills/review/SKILL.md": `
---
name: review
description: Review a change.
---

Review.
`,
      "skillset.yaml": "skillset:\n  name: license-read-race\n",
    });
    const licensePath = join(root, ".skillset/skills/review/LICENSE.txt");

    await expect(
      readContainedLicenseFile({
        label: ".skillset/skills/review/SKILL.md",
        licensePath,
        rootPath: root,
        scopePath: join(root, ".skillset/skills/review"),
        sourceRootPath: join(root, ".skillset"),
        testHooks: {
          afterRead: async () => {
            await writeFile(licensePath, "mutated-license-content\n", "utf8");
          },
        },
      })
    ).rejects.toThrow("license file changed while it was being read");
  });

  test.each([
    [
      "plugin into workspace",
      ".skillset/plugins/demo/LICENSE.txt",
      ".skillset/private-workspace.txt",
    ],
    [
      "skill into plugin",
      ".skillset/plugins/demo/skills/review/LICENSE.txt",
      ".skillset/plugins/demo/private-plugin.txt",
    ],
    [
      "skill into workspace",
      ".skillset/plugins/demo/skills/review/LICENSE.txt",
      ".skillset/private-workspace.txt",
    ],
  ])(
    "rejects a %s license symlink that escapes its declaring scope",
    async (_case, licensePath, targetPath) => {
      const root = await fixtureRoot({
        "skillset.yaml": `
skillset:
  name: escaped-license-scope
codex: false
`,
        ".skillset/private-workspace.txt": "workspace-secret",
        ".skillset/plugins/demo/private-plugin.txt": "plugin-secret",
        ".skillset/plugins/demo/skillset.yaml": `
skillset:
  name: demo
codex: false
`,
        ".skillset/plugins/demo/skills/review/SKILL.md": `
---
name: review
description: Review a change.
---

Review the change.
`,
      });
      await symlink(join(root, targetPath), join(root, licensePath));
      const graph = adopted(await loadBuildGraph(root), ["agent-skills"]);

      await expect(renderBuildGraph(graph)).rejects.toThrow(
        "license file resolves outside its source scope"
      );
    }
  );

  test("keeps authored metadata but does not synthesize metadata or allowed-tools when disabled", async () => {
    const graph = adopted(
      await fixtureGraph({
        "skillset.yaml": `
skillset:
  name: minimal-standard-metadata
compile:
  skillset:
    metadata: false
claude: false
codex: false
cursor: false
`,
        ".skillset/skills/review/SKILL.md": `
---
name: review
description: Review a change.
metadata:
  team: core
allowed_tools: [Read]
tools:
  read: true
---

Review the change.
`,
      }),
      ["agent-skills"]
    );

    const rendered = await renderBuildGraph(graph);
    const frontmatter = parseMarkdown(
      text(rendered, ".agents/skills/review/SKILL.md"),
      "rendered review skill"
    ).frontmatter;
    expect(frontmatter.metadata).toEqual({ team: "core" });
    expect(frontmatter).not.toHaveProperty("allowed-tools");
    expect(frontmatter).not.toHaveProperty("tools");
  });

  test.each([
    { fields: "implicit_invocation:\n  codex: true\n", anchor: "guide/agents/openai.yaml" },
    { fields: "tools:\n  read: true\n", anchor: "guide/.skillset.tools.yaml" },
    { fields: "", anchor: undefined },
  ])("keeps auxiliary-only lock anchors with $fields", async ({ fields, anchor }) => {
    const graph = adopted(await fixtureGraph({
      "skillset.yaml": "skillset:\n  name: auxiliary-anchor\nclaude: false\ncodex: true\ncursor: false\n",
      ".skillset/skills/guide/SKILL.md": `---\nname: guide\ndescription: Guide tasks.\n${fields}---\n\nGuide tasks.\n`,
      ".skillset/skills/guide/AAA/SKILL.md": "Unstructured resource.\n",
    }), ["agent-skills"]);
    const rendered = await renderBuildGraph(graph);
    const items = lockItems(rendered, ".agents/skills/skillset.lock");
    expect(items).toContainEqual(expect.objectContaining({
      outputPath: "guide/SKILL.md", owner: { standardProfile: "agent-skills" },
      files: expect.arrayContaining(["guide/AAA/SKILL.md", "guide/SKILL.md"]),
    }));
    const deltas = items.filter((item) => item.role === "bundle");
    expect(deltas).toHaveLength(anchor === undefined ? 0 : 1);
    if (anchor !== undefined) expect(deltas[0]).toMatchObject({
      outputPath: anchor, files: [anchor], owner: { target: "codex" },
      consumers: [{ phase: "delta", target: "codex" }],
    });
  });

  test("coalesces the standard baseline with Codex and keeps sidecars Codex-owned", async () => {
    const graph = adopted(
      await fixtureGraph({
        "skillset.yaml": `
skillset:
  name: coalesced-skills
claude: false
codex: true
cursor: false
`,
        ".skillset/skills/guide/SKILL.md": `
---
name: guide
description: Guide the task.
implicit_invocation:
  codex: true
allowed_tools:
  agents: [Read]
tools:
  read: true
---

Guide the task.
`,
      }),
      ["agent-skills"]
    );

    const rendered = await renderBuildGraph(graph);
    expect(
      rendered.filter((file) => file.path === ".agents/skills/guide/SKILL.md")
    ).toHaveLength(1);
    expect(paths(rendered)).toEqual(
      expect.arrayContaining([
        ".agents/skills/guide/SKILL.md",
        ".agents/skills/guide/agents/openai.yaml",
        ".agents/skills/guide/.skillset.tools.yaml",
      ])
    );

    const items = lockItems(rendered, ".agents/skills/skillset.lock").filter(
      (item) => item.name === "guide"
    );
    expect(items).toHaveLength(2);
    expect(items).toContainEqual(
      expect.objectContaining({
        consumers: [
          { phase: "baseline", standardProfile: "agent-skills" },
          { phase: "delta", target: "codex" },
        ],
        files: expect.arrayContaining(["guide/SKILL.md"]),
        outputPath: "guide/SKILL.md",
        owner: { standardProfile: "agent-skills" },
        role: "standard",
      })
    );
    expect(items).toContainEqual(
      expect.objectContaining({
        consumers: [{ phase: "delta", target: "codex" }],
        files: ["guide/.skillset.tools.yaml", "guide/agents/openai.yaml"],
        outputPath: "guide/.skillset.tools.yaml",
        owner: { target: "codex" },
        role: "bundle",
      })
    );

    const results = collectRenderResults(graph, rendered, {
      claudeMarketplacePlugins: [],
      includedPaths: new Set(paths(rendered)),
    });
    expect(results).toContainEqual(
      expect.objectContaining({
        featureId: "standalone-skills",
        sourceUnit: "skill:guide",
        standardProfile: "agent-skills",
        status: "rendered",
      })
    );
    expect(results).toContainEqual(
      expect.objectContaining({
        featureId: "standalone-skills",
        sourceUnit: "skill:guide",
        target: "codex",
      })
    );
    const guideResults = results.filter(
      (result) =>
        result.featureId === "standalone-skills" &&
        result.sourceUnit === "skill:guide"
    );
    expect(guideResults).toHaveLength(2);
    expect(
      guideResults.find((result) => result.target === "codex")?.outputs
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: ".agents/skills/guide/SKILL.md" }),
        expect.objectContaining({
          path: ".agents/skills/guide/agents/openai.yaml",
        }),
        expect.objectContaining({
          path: ".agents/skills/guide/.skillset.tools.yaml",
        }),
      ])
    );
  });

  test("carries prompt-argument guidance in the shared baseline Codex reuses", async () => {
    const graph = adopted(
      await fixtureGraph({
        "skillset.yaml": `
skillset:
  name: prompt-argument-skills
claude: false
codex: true
cursor: false
`,
        ".skillset/skills/review/SKILL.md": `
---
name: review
description: Review a change.
---

Run {{$ARGUMENTS.topic}}.
`,
      }),
      ["agent-skills"]
    );

    const rendered = await renderBuildGraph(graph);
    const skills = rendered.filter(
      (file) => file.path === ".agents/skills/review/SKILL.md"
    );
    expect(skills).toHaveLength(1);
    expect(new TextDecoder().decode(skills[0]?.content)).toMatch(
      /\nBefore using commands, replace `\{\{\$ARGUMENTS\.\.\.\}\}` placeholders with the user's supplied arguments\.\n+Run \{\{\$ARGUMENTS\.topic\}\}\.\n$/u
    );
  });

  test("keeps plugin-owned skills in their standard package without a root copy", async () => {
    const graph = adopted(
      await fixtureGraph({
        "skillset.yaml": `
skillset:
  name: plugin-skill-consumer
claude: false
codex: true
cursor: false
`,
        ".skillset/plugins/demo/skillset.yaml": `
skillset:
  name: demo
codex: true
`,
        ".skillset/plugins/demo/skills/helper/SKILL.md": `
---
name: helper
description: Help with the repository.
implicit_invocation:
  codex: true
tools:
  read: true
---

Help with the repository.
`,
      }),
      ["agent-plugins-1.0"]
    );

    const rendered = await renderBuildGraph(graph);
    expect(paths(rendered)).toContain(
      "plugins/demo/skills/helper/SKILL.md"
    );
    expect(paths(rendered)).not.toContain(".agents/skills/helper/SKILL.md");
    expect(paths(rendered)).not.toContain(
      ".agents/skills/helper/agents/openai.yaml"
    );
    expect(paths(rendered)).not.toContain(
      ".agents/skills/helper/.skillset.tools.yaml"
    );
    expect(lockItems(rendered, "plugins/skillset.lock")).toContainEqual(
      expect.objectContaining({
        consumers: expect.arrayContaining([
          { phase: "baseline", standardProfile: "agent-plugins-1.0" },
        ]),
        name: "helper",
        owner: { standardProfile: "agent-plugins-1.0" },
        role: "standard",
      })
    );
  });

  test("rejects a custom Codex skill root before standard projection", async () => {
    await expect(
      fixtureGraph({
        "skillset.yaml": `
skillset:
  name: rejected-custom-codex-root
claude: false
codex:
  skills:
    path: generated/codex-skills
cursor: false
`,
        ".skillset/skills/review/SKILL.md": `
---
name: review
description: Review a change.
codex:
  frontmatter:
    provider-only: true
---

Review the change.
`,
      })
    ).rejects.toThrow("codex.skills.path");
  });

  test.each([
    [
      "Codex frontmatter",
      `
codex:
  frontmatter:
    provider-only: true
`,
      "Review the change.",
    ],
  ])(
    "fails coalescing when %s requires incompatible SKILL.md bytes",
    async (_name, extraFrontmatter, body) => {
      const graph = adopted(
        await fixtureGraph({
          "skillset.yaml": `
skillset:
  name: incompatible-codex-delta
claude: false
codex: true
cursor: false
`,
          ".skillset/skills/review/SKILL.md": `
---
name: review
description: Review a change.
${extraFrontmatter}
---

${body}
`,
        }),
        ["agent-skills"]
      );

      await expect(renderBuildGraph(graph)).rejects.toThrow(
        "requires incompatible bytes"
      );
    }
  );

  test("keeps standard-invalid source available to a provider and reports only the standard projection unsupported", async () => {
    const graph = adopted(
      await fixtureGraph({
        "skillset.yaml": `
skillset:
  name: invalid-standard-skill
claude: false
codex: true
cursor: false
`,
        ".skillset/skills/review/SKILL.md": `
---
name: review
description: Review a change.
metadata:
  score: 1
---

Review the change.
`,
      }),
      ["agent-skills"]
    );

    const rendered = await renderBuildGraph(graph);
    const item = lockItems(rendered, ".agents/skills/skillset.lock").find(
      (candidate) => candidate.name === "review"
    );
    expect(item).toBeDefined();
    expect(item).not.toHaveProperty("consumers");
    expect(item).not.toHaveProperty("owner");

    const results = collectRenderResults(graph, rendered, {
      claudeMarketplacePlugins: [],
      includedPaths: new Set(paths(rendered)),
    });
    expect(results).toContainEqual(
      expect.objectContaining({
        diagnostics: [
          expect.objectContaining({ code: "agent-skills-metadata-string" }),
        ],
        featureId: "standalone-skills",
        policy: "unsupported:error",
        sourceUnit: "skill:review",
        standardProfile: "agent-skills",
        status: "unsupported",
      })
    );
    const standard = results.find(
      (result) =>
        result.sourceUnit === "skill:review" &&
        result.standardProfile === "agent-skills"
    );
    const profile = getStandardProfile("agent-skills");
    expect(
      standard?.evidence?.map((evidence) => ({
        ref: evidence.ref,
        verifiedAt: evidence.verifiedAt,
      }))
    ).toEqual(
      profile.provenance.snapshots.map((snapshot) => ({
        ref: snapshot.url,
        verifiedAt: profile.provenance.observedAt,
      }))
    );
    expect(results).toContainEqual(
      expect.objectContaining({
        featureId: "standalone-skills",
        sourceUnit: "skill:review",
        status: "rendered",
        target: "codex",
      })
    );
  });

  test("keeps dependency-bearing plugin skills packaged while rejecting individual publication", async () => {
    const graph = adopted(
      await fixtureGraph({
        "skillset.yaml": `
skillset:
  name: dependent-plugin-skills
claude: false
codex: false
cursor: false
`,
        ".skillset/plugins/demo/skillset.yaml": `
skillset:
  name: demo
codex: false
`,
        ".skillset/plugins/demo/skills/dependent/SKILL.md": `
---
name: dependent
description: Requires a companion plugin.
dependencies:
  plugins:
    - name: runtime-tools
      range: ^1.0.0
---

Use the runtime.
`,
        ".skillset/plugins/demo/skills/sibling/SKILL.md": `
---
name: sibling
description: Shares the containing plugin dependency.
---

Use the sibling.
`,
      }),
      ["agent-plugins-1.0", "agent-skills"]
    );

    const rendered = await renderBuildGraph(graph);
    expect(paths(rendered)).not.toContain(".agents/skills/dependent/SKILL.md");
    expect(paths(rendered)).not.toContain(".agents/skills/sibling/SKILL.md");
    expect(paths(rendered)).toEqual(
      expect.arrayContaining([
        "plugins/demo/skills/dependent/SKILL.md",
        "plugins/demo/skills/sibling/SKILL.md",
      ])
    );

    const results = collectRenderResults(graph, rendered, {
      claudeMarketplacePlugins: [],
      includedPaths: new Set(paths(rendered)),
    });
    expect(results).not.toContainEqual(
      expect.objectContaining({
        standardProfile: "agent-skills",
        sourceUnit: expect.stringMatching(/^plugin\.demo\.skill:/),
      })
    );
  });

  test("publishes self-contained plugin skills without copying unrelated plugin capabilities", async () => {
    const graph = adopted(
      await fixtureGraph({
        "skillset.yaml": `
skillset:
  name: portable-plugin-skills
  license: MIT
claude: false
codex: false
cursor: false
`,
        ".skillset/shared/guide.md": "PORTABLE-GUIDE\n",
        ".skillset/plugins/demo/.mcp.json": `
{"mcpServers":{"demo":{"command":"demo-server"}}}
`,
        ".skillset/plugins/demo/subagents/reviewer.md": "Review changes.\n",
        ".skillset/plugins/demo/commands/review.md": "Review a change.\n",
        ".skillset/plugins/demo/hooks/plugin-cleanup/hook.json": `
{"events":["Stop"],"run":{"command":"echo cleanup"}}
`,
        ".skillset/plugins/demo/skillset.yaml": `
skillset:
  name: demo
mcp: true
hooks:
  Stop: [plugin-cleanup]
codex: false
`,
        ".skillset/plugins/demo/skills/portable/SKILL.md": `
---
name: portable
description: A self-contained plugin skill.
resources:
  references: [shared:guide.md]
---

Use references/guide.md.
`,
        ".skillset/plugins/demo/skills/hooked/SKILL.md": `
---
name: hooked
description: A skill with a local hook.
---

Run the hook.
`,
        ".skillset/plugins/demo/skills/hooked/hooks/cleanup/hook.json": `
{"events":["Stop"],"run":{"command":"echo cleanup"}}
`,
      }),
      ["agent-plugins-1.0", "agent-skills"]
    );

    const rendered = await renderBuildGraph(graph);
    expect(paths(rendered)).toEqual(
      expect.arrayContaining([
        "plugins/demo/skills/portable/SKILL.md",
        "plugins/demo/skills/portable/LICENSE.txt",
        "plugins/demo/skills/portable/references/guide.md",
        "plugins/demo/skills/hooked/SKILL.md",
      ])
    );
    expect(paths(rendered)).not.toContain(
      ".agents/skills/portable/SKILL.md"
    );
    expect(paths(rendered)).not.toContain(".agents/skills/hooked/SKILL.md");
    expect(
      paths(rendered).some((renderedPath) =>
        renderedPath.startsWith(".agents/skills/portable/hooks/")
      )
    ).toBe(false);
    expect(
      paths(rendered).some((renderedPath) =>
        renderedPath.startsWith(".agents/skills/portable/agents/")
      )
    ).toBe(false);
    expect(
      text(rendered, "plugins/demo/skills/portable/SKILL.md")
    ).toContain(
      "Use references/guide.md."
    );
    expect(
      text(rendered, "plugins/demo/skills/portable/LICENSE.txt")
    ).toContain("MIT License");

    const issues = agentSkillStandardProjectionIssues(graph, undefined);
    expect(issues).not.toContainEqual(
      expect.objectContaining({
        standardProfile: "agent-skills",
        skill: expect.objectContaining({ id: "hooked" }),
      })
    );
    expect(
      issues.some(
        (item) =>
          item.skill.id === "portable" &&
          item.standardProfile === "agent-skills"
      )
    ).toBe(false);
  });

  test("flattens grouped package skills without creating a root copy", async () => {
    const graph = adopted(
      await fixtureGraph({
        "skillset.yaml": `
skillset:
  name: nested-package-skill
codex: false
`,
        ".skillset/plugins/demo/skillset.yaml": `
skillset:
  name: demo
codex: false
`,
        ".skillset/plugins/demo/skills/nested/helper/SKILL.md": `
---
name: helper
description: Help with the repository.
---

Help.
`,
      }),
      ["agent-plugins-1.0", "agent-skills"]
    );

    const rendered = await renderBuildGraph(graph);
    expect(paths(rendered)).not.toContain(".agents/skills/helper/SKILL.md");
    expect(paths(rendered)).toContain(
      "plugins/demo/skills/helper/SKILL.md"
    );
    expect(agentSkillStandardProjectionIssues(graph, undefined)).not.toContainEqual(
      expect.objectContaining({
        standardProfile: "agent-plugins-1.0",
        skill: expect.objectContaining({ id: "helper" }),
      })
    );
  });

  test("keeps same-name standalone and plugin skills in separate standard placements", async () => {
    const skill = `
---
name: shared
description: Shared skill.
---

Same body.
`;
    const graph = adopted(
      await fixtureGraph({
        "skillset.yaml": `
skillset:
  name: duplicate-skill
codex: false
`,
        ".skillset/skills/shared/SKILL.md": skill,
        ".skillset/plugins/demo/skillset.yaml": `
skillset:
  name: demo
codex: false
`,
        ".skillset/plugins/demo/skills/shared/SKILL.md": skill,
      }),
      ["agent-plugins-1.0", "agent-skills"]
    );

    const rendered = await renderBuildGraph(graph);
    expect(paths(rendered)).toEqual(
      expect.arrayContaining([
        ".agents/skills/shared/SKILL.md",
        "plugins/demo/skills/shared/SKILL.md",
      ])
    );
  });

  test.each([
    [
      "name length",
      (skill: SourceSkill) => ({
        ...skill,
        frontmatter: { ...skill.frontmatter, name: "a".repeat(65) },
      }),
      "agent-skills-name-limit",
    ],
    [
      "name shape",
      (skill: SourceSkill) => ({
        ...skill,
        frontmatter: { ...skill.frontmatter, name: "Bad--Name" },
      }),
      "agent-skills-name-shape",
    ],
    [
      "name-directory mismatch",
      (skill: SourceSkill) => ({
        ...skill,
        metadata: { ...skill.metadata, name: "other" },
      }),
      "agent-skills-name-directory",
    ],
    [
      "description length",
      (skill: SourceSkill) => ({
        ...skill,
        frontmatter: {
          ...skill.frontmatter,
          description: "x".repeat(1025),
        },
      }),
      "agent-skills-description-limit",
    ],
    [
      "compatibility length",
      (skill: SourceSkill) => ({
        ...skill,
        frontmatter: {
          ...skill.frontmatter,
          compatibility: "😀".repeat(501),
        },
      }),
      "agent-skills-compatibility-limit",
    ],
  ])(
    "classifies invalid standard %s without throwing",
    async (_name, mutate, code) => {
      const graph = await fixtureGraph({
        "skillset.yaml": `
skillset:
  name: classification
codex: false
`,
        ".skillset/skills/review/SKILL.md": `
---
name: review
description: Review changes.
---

Review.
`,
      });
      const skill = mutate(graph.standaloneSkills[0] as SourceSkill);
      expect(classifyAgentSkillStandard(graph, undefined, skill)).toEqual(
        expect.objectContaining({
          issue: expect.objectContaining({ code }),
          status: "unsupported",
        })
      );
    }
  );

  test.each(["file", "directory"])(
    "rejects a declared resource whose %s symlink escapes the source root",
    async (kind) => {
      const root = await fixtureRoot({
        "skillset.yaml": `
skillset:
  name: resource-containment
codex: false
`,
        ".skillset/shared/.keep": "keep",
        ".skillset/skills/review/SKILL.md": `
---
name: review
description: Review a change.
resources:
  references:
    - shared:escaped
---

Review the change.
`,
      });
      const outside = await createTestFixtureRoot("skillset-outside-resource-");
      const target =
        kind === "file" ? join(outside, "secret.txt") : join(outside, "secret");
      if (kind === "file") {
        await Bun.write(target, "outside-secret\n");
      } else {
        await Bun.write(join(target, "secret.txt"), "outside-secret\n");
      }
      await symlink(target, join(root, ".skillset/shared/escaped"));

      await expect(loadBuildGraph(root)).rejects.toThrow(
        "resources source resolves outside the source root"
      );
    }
  );

  test.each(["file", "directory"])(
    "rejects a declared resource whose %s symlink escapes its shared namespace",
    async (kind) => {
      const root = await fixtureRoot({
        "skillset.yaml": `
skillset:
  name: resource-namespace-containment
codex: false
`,
        ".skillset/shared/.keep": "keep",
        ".skillset/rules/private.md": "private-rules",
        ".skillset/rules/private/secret.md": "private-directory",
        ".skillset/skills/review/SKILL.md": `
---
name: review
description: Review a change.
resources:
  references:
    - shared:escaped
---

Review the change.
`,
      });
      const target =
        kind === "file"
          ? join(root, ".skillset/rules/private.md")
          : join(root, ".skillset/rules/private");
      await symlink(target, join(root, ".skillset/shared/escaped"));

      await expect(loadBuildGraph(root)).rejects.toThrow(
        "resources source resolves outside the source root"
      );
    }
  );
});

function adopted(
  graph: BuildGraph,
  profiles: readonly StandardProfileId[]
): BuildGraph {
  return {
    ...graph,
    standardProjections: {
      adopted: profiles,
      adoptionReceiptHashes: Object.fromEntries(
        profiles.map((profile) => [profile, TEST_RECEIPT_HASH])
      ),
    },
  };
}

const TEST_RECEIPT_HASH = `sha256:${"a".repeat(64)}` as const;

function paths(rendered: readonly RenderedFile[]): readonly string[] {
  return rendered.map((file) => file.path);
}

function text(rendered: readonly RenderedFile[], path: string): string {
  const file = rendered.find((candidate) => candidate.path === path);
  if (file === undefined) throw new Error(`missing rendered file ${path}`);
  return decoder.decode(file.content);
}

function lockItems(
  rendered: readonly RenderedFile[],
  path: string
): Array<Record<string, unknown>> {
  const lock = JSON.parse(text(rendered, path)) as {
    items: Array<Record<string, unknown>>;
  };
  return lock.items;
}

async function fixtureGraph(
  files: Record<string, string>
): Promise<BuildGraph> {
  return loadBuildGraph(await fixtureRoot(files));
}

async function fixtureRoot(files: Record<string, string>): Promise<string> {
  const root = await createTestFixtureRoot("skillset-agent-skills-");
  for (const [path, content] of Object.entries(
    normalizeSkillsetFixtureFiles(files)
  )) {
    await Bun.write(join(root, path), `${content.trim()}\n`);
  }
  return root;
}
