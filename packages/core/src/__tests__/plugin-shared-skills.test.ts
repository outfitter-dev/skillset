import { describe, expect, it } from "bun:test";
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";

import { normalizeSkillsetFixtureFiles } from "../../../../scripts/test-helpers/skillset-config";
import { explainPath } from "../authoring";
import { buildSkillsetResult } from "../build";
import { compareCapability, findCapabilities } from "../capability-crosswalk";
import { checkProviderFormatConformance } from "../provider-format-conformance";
import { parseMarkdown } from "../yaml";

describe("shared plugin skills", () => {
  it("emits one skill and unions standard metadata annotations", async () => {
    const root = await fixture(`
claude:
  frontmatter:
    metadata:
      claude-note: "true"
      shared: same
cursor:
  frontmatter:
    metadata:
      cursor-note: "true"
      shared: same
`);

    const result = await buildSkillsetResult(root);
    expect(result.ok).toBe(true);
    expect(
      result.data.filter((file) => file.path.endsWith("/skills/review/SKILL.md"))
        .map((file) => file.path)
    ).toEqual(["plugins/demo/skills/review/SKILL.md"]);
    expect(result.data.map((file) => file.path)).toEqual(
      expect.arrayContaining([
        "plugins/demo/.claude-plugin/plugin.json",
        "plugins/demo/.cursor-plugin/plugin.json",
        "plugins/demo/plugin.json",
      ])
    );
    expect(
      result.data.some((file) =>
        /plugins\/demo\/(?:agents|chatgpt|claude|cursor)\//u.test(file.path)
      )
    ).toBe(false);
    expect(result.data.map((file) => file.path)).toEqual(
      expect.arrayContaining([
        "plugins/demo/assets/logo.svg",
        "plugins/demo/skills/review/assets/common.txt",
        "plugins/demo/skills/review/assets/local.txt",
      ])
    );
    const parsed = parseMarkdown(
      await readFile(join(root, "plugins/demo/skills/review/SKILL.md"), "utf8"),
      "shared skill"
    );
    expect(parsed.frontmatter).toMatchObject({
      description: "Review changes.", name: "review",
      metadata: { "claude-note": "true", "cursor-note": "true", shared: "same" },
    });
    const sharedFile = result.data.find((file) => file.path === "plugins/demo/skills/review/SKILL.md");
    if (sharedFile === undefined) throw new Error("expected shared package skill");
    expect(checkProviderFormatConformance([
      { content: sharedFile.content, featureId: "plugin-skills", path: sharedFile.path, standardProfile: "agent-plugins-1.0" },
    ])).toEqual({ checkedFiles: 1, issues: [], ok: true });
    const claudeManifest = JSON.parse(
      await readFile(
        join(root, "plugins/demo/.claude-plugin/plugin.json"),
        "utf8"
      )
    ) as { readonly skills?: string | readonly string[] };
    expect(claudeManifest.skills).toBe("./skills/");

    const secondSkill = join(
      root,
      ".skillset/plugins/demo/skills/write/SKILL.md"
    );
    await mkdir(dirname(secondSkill), { recursive: true });
    await Bun.write(
      secondSkill,
      "---\nname: write\ndescription: Write changes.\n---\n\nWrite changes.\n"
    );
    expect((await buildSkillsetResult(root)).ok).toBe(true);
    const expandedManifest = JSON.parse(
      await readFile(
        join(root, "plugins/demo/.claude-plugin/plugin.json"),
        "utf8"
      )
    ) as { readonly skills?: string | readonly string[] };
    expect(expandedManifest.skills).toBe("./skills/");

    const lock = JSON.parse(
      await readFile(join(root, "plugins/skillset.lock"), "utf8")
    ) as {
      readonly items: readonly {
        readonly consumers?: readonly unknown[];
        readonly outputPath?: string;
      }[];
    };
    const sharedSkill = lock.items.find(
      (item) => item.outputPath === "demo/skills/review/SKILL.md"
    );
    expect(sharedSkill?.consumers).toEqual([
      { phase: "baseline", standardProfile: "agent-plugins-1.0" },
      { phase: "delta", target: "claude" },
      { phase: "delta", target: "codex" },
      { phase: "delta", target: "cursor" },
    ]);
    const explanation = await explainPath(
      root,
      "plugins/demo/skills/review/SKILL.md"
    );
    expect(explanation).toMatchObject({
      entries: [
        expect.objectContaining({
          consumers: sharedSkill?.consumers,
          outputPath: "plugins/demo/skills/review/SKILL.md",
        }),
      ],
      kind: "generated",
    });
    expect(explanation.notes).toContain(
      "Provider-only frontmatter (claude, cursor) is preserved when compatible, but recognition of additional keys by each consumer is unverified."
    );
    const sourceExplanation = await explainPath(root, ".skillset/plugins/demo/skills/review/SKILL.md");
    expect(sourceExplanation.notes).toContain(
      "Provider-only frontmatter (claude, cursor) is preserved when compatible, but recognition of additional keys by each consumer is unverified."
    );
  });

  it("rejects provider-scoped allowed-tools leaking into the shared standard", async () => {
    const root = await fixture(`
claude:
  frontmatter:
    allowed-tools: Read
`);
    await expect(buildSkillsetResult(root)).rejects.toThrow(
      "plugin demo skill review provider claude conflicts at allowed-tools"
    );
    expect(await Bun.file(join(root, "plugins/demo/skills/review/SKILL.md")).exists()).toBe(false);
  });

  it("rejects adaptive tool policy whose native rendering would alter the shared baseline", async () => {
    const root = await fixture("tools:\n  read: true");
    await expect(buildSkillsetResult(root)).rejects.toThrow(
      "plugin demo skill review provider claude conflicts at allowed-tools"
    );
  });

  it("retains an explicitly authored baseline policy when provider deltas omit it", async () => {
    const root = await fixture(`
allowed_tools:
  agents: [Read]
`);
    expect((await buildSkillsetResult(root)).ok).toBe(true);
    const output = parseMarkdown(await readFile(join(root, "plugins/demo/skills/review/SKILL.md"), "utf8"), "shared skill");
    expect(output.frontmatter["allowed-tools"]).toBe("Read");
  });

  it("keeps an explicitly authored standard policy in a standards-only package", async () => {
    const root = await fixture(`
allowed_tools:
  agents: [Read]
`);
    await Bun.write(join(root, "skillset.yaml"), "skillset:\n  name: shared-plugin-skill\n  license: none\nclaude: false\ncodex: false\ncursor: false\n");
    expect((await buildSkillsetResult(root)).ok).toBe(true);
    const output = parseMarkdown(await readFile(join(root, "plugins/demo/skills/review/SKILL.md"), "utf8"), "standard skill");
    expect(output.frontmatter["allowed-tools"]).toBe("Read");
  });

  it("rejects the first conflicting provider field", async () => {
    const root = await fixture(`
claude:
  frontmatter:
    shared: claude
cursor:
  frontmatter:
    shared: cursor
`);

    await expect(buildSkillsetResult(root)).rejects.toThrow(
      "plugin demo skill review provider cursor conflicts at shared"
    );
  });

  it("rejects the first conflicting nested provider field", async () => {
    const root = await fixture(`
claude:
  frontmatter:
    shared:
      nested:
        value: claude
cursor:
  frontmatter:
    shared:
      nested:
        value: cursor
`);

    await expect(buildSkillsetResult(root)).rejects.toThrow(
      "plugin demo skill review provider cursor conflicts at shared.nested.value"
    );
  });

  it("rejects provider-specific body bytes after newline normalization", async () => {
    const root = await fixture("", "Use {{$ARGUMENTS}} to review changes.");

    await expect(buildSkillsetResult(root)).rejects.toThrow(
      "plugin demo skill review provider claude conflicts at body"
    );
  });

  it("keeps prompt-argument markers in the shared package when Claude is off", async () => {
    const root = await fixture("", "Use {{$ARGUMENTS}} to review changes.");
    await Bun.write(
      join(root, "skillset.yaml"),
      `skillset:
  name: shared-plugin-skill
  license: none
claude: false
codex: true
cursor: true
`
    );

    const result = await buildSkillsetResult(root);

    expect(result.ok).toBe(true);
    const skill = await readFile(
      join(root, "plugins/demo/skills/review/SKILL.md"),
      "utf8"
    );
    expect(skill).toContain("Use {{$ARGUMENTS}} to review changes.");
    expect(skill).not.toContain("Before using commands");
  });

  it("emits shared resources once across compatible provider renderings", async () => {
    const root = await fixture("");

    const result = await buildSkillsetResult(root);

    expect(result.ok).toBe(true);
    expect(
      result.data.filter((file) =>
        file.path.endsWith("/skills/review/assets/common.txt")
      ).map((file) => file.path)
    ).toEqual(["plugins/demo/skills/review/assets/common.txt"]);
  });

  it("does not emit an empty shared skill when its only standard projection is unsupported", async () => {
    const root = await fixture("metadata:\n  score: 1");
    await Bun.write(
      join(root, "skillset.yaml"),
      "skillset:\n  name: shared-plugin-skill\n  license: none\ncompile:\n  unsupportedDestination: warn\nclaude: false\ncodex: false\ncursor: false\n"
    );

    const result = await buildSkillsetResult(root);
    expect(result.data.map((file) => file.path)).not.toContain(
      "plugins/demo/skills/review/SKILL.md"
    );
    expect(result.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "unsupported-destination-warn",
          featureId: "plugin-skills",
          message: expect.stringContaining("metadata value score must be a string"),
        }),
      ])
    );
  });

  it("flattens grouping directories and names both colliding sources", async () => {
    const root = await fixture(
      "",
      "Review changes.",
      ".skillset/plugins/demo/skills/(engineering)/review/SKILL.md"
    );
    const result = await buildSkillsetResult(root);
    expect(result.data.map((file) => file.path)).toContain(
      "plugins/demo/skills/review/SKILL.md"
    );
    expect(
      result.data.some((file) => file.path.includes("(engineering)"))
    ).toBe(false);

    const second = join(
      root,
      ".skillset/plugins/demo/skills/(writing)/proof/SKILL.md"
    );
    await mkdir(dirname(second), { recursive: true });
    await Bun.write(
      second,
      "---\nname: review\ndescription: Duplicate.\n---\n\nDuplicate.\n"
    );
    await expect(buildSkillsetResult(root)).rejects.toThrow(
      ".skillset/plugins/demo/skills/(engineering)/review/SKILL.md and .skillset/plugins/demo/skills/(writing)/proof/SKILL.md"
    );
  });

  // SET-687: Cursor's MCP and hooks bytes differ from the Agent Plugins
  // mcp.json and the Claude/Codex hooks/hooks.json, so Cursor renders them in
  // its own metadata directory and points its manifest there.
  for (const targets of [
    ["claude", "codex", "cursor"],
    ["claude", "cursor"],
    ["codex", "cursor"],
    ["cursor"],
  ] as const) {
    it(`builds plugin MCP and hooks with targets ${targets.join(", ")}`, async () => {
      const root = await fixture("");
      await Bun.write(
        join(root, "skillset.yaml"),
        `skillset:
  name: shared-plugin-skill
  license: none
compile:
  targets: [${targets.join(", ")}]
  unsupportedDestination: warn
`
      );
      const hooksPath = join(root, ".skillset/plugins/demo/hooks/hooks.json");
      await mkdir(dirname(hooksPath), { recursive: true });
      await Bun.write(
        hooksPath,
        JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ command: "echo check", type: "command" }] }] } })
      );
      await Bun.write(
        join(root, ".skillset/plugins/demo/.mcp.json"),
        JSON.stringify({ mcpServers: { review: { args: ["x.js"], command: "node" } } })
      );

      const result = await buildSkillsetResult(root);
      const byPath = new Map(result.data.map((file) => [file.path, file]));
      const json = (path: string): unknown => {
        const file = byPath.get(path);
        if (file === undefined) throw new Error(`missing ${path}`);
        return JSON.parse(new TextDecoder().decode(file.content));
      };
      expect(json("plugins/demo/.cursor-plugin/plugin.json")).toMatchObject({
        hooks: "./.cursor-plugin/hooks.json",
        mcpServers: "./.cursor-plugin/mcp.json",
      });
      expect(json("plugins/demo/.cursor-plugin/hooks.json")).toEqual({
        hooks: { preToolUse: [{ command: "echo check", type: "command" }] },
        version: 1,
      });
      expect(json("plugins/demo/.cursor-plugin/mcp.json")).toEqual({
        mcpServers: { review: { args: ["x.js"], command: "node", type: "stdio" } },
      });
      expect(json("plugins/demo/mcp.json")).toMatchObject({
        mcpServers: { review: { command: "node" } },
      });
      expect(byPath.has("plugins/demo/hooks/hooks.json")).toBe(targets.length > 1);
      for (const id of ["plugin-manifests", "plugin-mcp", "native-hooks"]) {
        const [capability] = findCapabilities(id);
        if (capability === undefined) {
          throw new Error(`missing ${id}`);
        }
        for (const row of compareCapability(capability, targets)) {
          expect(row.compilerOutput).toBeDefined();
          const output = row.compilerOutput?.replace(/^\.\//u, "");
          expect(byPath.has(`plugins/demo/${output}`)).toBe(true);
        }
      }
    });
  }

  it("coalesces identical target hook bytes into one package file", async () => {
    const root = await fixture("");
    await Bun.write(
      join(root, "skillset.yaml"),
      `skillset:
  name: shared-plugin-skill
  license: none
compile:
  unsupportedDestination: warn
claude: true
codex: true
cursor: true
`
    );
    const hooksPath = join(
      root,
      ".skillset/plugins/demo/hooks/hooks.json"
    );
    await mkdir(dirname(hooksPath), { recursive: true });
    await Bun.write(hooksPath, JSON.stringify({ hooks: {}, version: 1 }));

    const result = await buildSkillsetResult(root);
    expect(
      result.data.filter(
        (file) => file.path === "plugins/demo/hooks/hooks.json"
      )
    ).toHaveLength(1);
  });
});

async function fixture(
  targetFrontmatter: string,
  body = "Review changes.",
  skillPath = ".skillset/plugins/demo/skills/review/SKILL.md"
): Promise<string> {
  const root = await createTestFixtureRoot("skillset-shared-plugin-skill-");
  const files = normalizeSkillsetFixtureFiles({
    [skillPath]: `---
name: review
description: Review changes.
${targetFrontmatter.trim()}
resources:
  assets:
    - plugin:assets/common.txt
---

${body}
`,
    ".skillset/plugins/demo/skillset.yaml": `
skillset:
  name: demo
  license: none
`,
    ".skillset/plugins/demo/assets/logo.svg": "<svg/>\n",
    ".skillset/plugins/demo/shared/assets/common.txt": "common\n",
    [`${dirname(skillPath)}/assets/local.txt`]: "local\n",
    "skillset.yaml": `
skillset:
  name: shared-plugin-skill
  license: none
claude: true
codex: true
cursor: true
`,
  });
  await Promise.all(
    Object.entries(files).map(([path, content]) =>
      Bun.write(join(root, path), content)
    )
  );
  return root;
}

it("rejects union of provider-only extensions without another consumer projection", async () => {
  const root = await fixture("claude:\n  frontmatter:\n    claude-only: true");
  await expect(buildSkillsetResult(root)).rejects.toThrow("conflicts at claude-only");
});
