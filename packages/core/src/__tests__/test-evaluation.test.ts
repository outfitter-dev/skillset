import { describe, expect, it } from "bun:test";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";

import {
  evaluateSkillsetTestRuntime,
  evaluateSkillsetTestWorkspace,
  loadSkillsetTestDeclaration,
  stageSkillsetTestWorkspace,
  stageSkillsetSourceWorkspace,
  type SkillsetRuntimeProbeRequest,
} from "@skillset/core/internal/test-evaluation";

const SOURCE = `
---
name: demo
description: Demo skill.
---

Demo body.
`;

describe("Core test evaluation", () => {
  it("stages native root guidance for filtered tests and full runtime workspaces", async () => {
    const guidance = "# Authored\r\n\r\n{{literal}}\r\n";
    const root = await fixture({
      "skillset.yaml": "workspace:\n  nativeAgents: true\ncompile:\n  targets: [claude]\n",
      "AGENTS.md": guidance,
      ".skillset/skills/demo/SKILL.md": SOURCE,
      ".skillset/tests.yaml": "demo:\n  select:\n    skills:\n      primary: [demo]\n  checks:\n    projection: true\n",
    });
    await writeFile(join(root, "AGENTS.md"), guidance);
    const { graph, declaration } = await loadSkillsetTestDeclaration(root, "demo");
    const parent = await createTestFixtureRoot("skillset-native-stage-");
    for (const kind of ["test", "source"] as const) {
      const staged = join(parent, kind);
      await mkdir(staged);
      if (kind === "test") await stageSkillsetTestWorkspace(root, graph, declaration, staged);
      else await stageSkillsetSourceWorkspace(root, graph, staged);
      expect(await readFile(join(staged, "AGENTS.md"), "utf8")).toBe(guidance);
      const result = await evaluateSkillsetTestWorkspace(staged, graph, declaration, {});
      expect(result.buildError).toBeUndefined();
      expect(await readFile(join(staged, ".claude/CLAUDE.md"), "utf8")).toContain("{{literal}}");
    }
  });
  it("exposes resolved runtime claims on declared activation probes", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: claim-root
compile:
  targets: [codex]
`,
      ".skillset/plugins/tools/.mcp.json": `
{"mcpServers":{"github":{"command":"github-mcp"}}}
`,
      ".skillset/plugins/tools/skillset.yaml": `
skillset:
  name: tools
mcp: true
`,
      ".skillset/tests.yaml": `
claim:
  checks:
    projection: true
  activation:
    - prompt: Check GitHub.
      expect:
        plugin: tools
      targets: [codex]
      runtime:
        claims:
          - capability: mcp-server
            subject: github
        expect:
          contains: github
`,
    });

    const { declaration } = await loadSkillsetTestDeclaration(root, "claim");
    expect(declaration.activationProbes[0]?.runtime).toMatchObject({
      claims: [{ capability: "mcp-server", subject: "github" }],
      resolvedClaims: [
        {
          claim: { capability: "mcp-server", subject: "github" },
          requirementIds: ["activation:codex:mcp-server:github:proven"],
        },
      ],
    });
  });

  it("stages a caller-owned workspace, evaluates static checks, and normalizes fake-probe assertions", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: evaluation-root
claude: true
codex: false
cursor: false
`,
      ".skillset/skills/demo/SKILL.md": SOURCE,
      ".skillset/tests.yaml": `
demo:
  select:
    skills:
      primary: [demo]
  checks:
    projection: true
    files:
      - path: .claude/skills/demo/SKILL.md
        contains: Demo body.
  activation:
    - name: live demo
      prompt: Say demo.
      expect:
        skill: demo
      runtime:
        expect:
          contains: accepted
`,
    });
    const stagingRoot = await createTestFixtureRoot("skillset-test-evaluation-");
    const workspacePath = join(stagingRoot, "workspace");
    await mkdir(workspacePath, { recursive: true });

    const { declaration, graph } = await loadSkillsetTestDeclaration(
      root,
      "demo"
    );
    await stageSkillsetTestWorkspace(root, graph, declaration, workspacePath);
    const evaluation = await evaluateSkillsetTestWorkspace(
      workspacePath,
      graph,
      declaration,
      {
        buildMode: "all",
        sourceDir: graph.sourceDir,
        targetFilter: declaration.targets,
      }
    );
    const requests: SkillsetRuntimeProbeRequest[] = [];
    const runtime = await evaluateSkillsetTestRuntime(
      workspacePath,
      declaration,
      { sourceDir: graph.sourceDir },
      {
        run: async (request) => {
          requests.push(request);
          return {
            command: ["fake", request.target],
            response: "accepted",
            state: "passed",
          };
        },
      },
      evaluation
    );

    expect(evaluation.ok).toBe(true);
    expect(evaluation.checks.map((check) => check.kind)).toEqual([
      "projection",
      "contains",
    ]);
    expect(
      await Bun.file(
        join(workspacePath, ".claude/skills/demo/SKILL.md")
      ).text()
    ).toContain("Demo body.");
    expect(requests).toEqual([
      expect.objectContaining({
        name: "demo-live-demo-claude",
        prompt: "Say demo.",
        promptProvenance: "inline",
        target: "claude",
        workspacePath,
      }),
    ]);
    expect(runtime).toEqual([
      expect.objectContaining({
        assertions: [expect.objectContaining({ kind: "contains", ok: true })],
        ok: true,
        target: "claude",
      }),
    ]);
  });

  it("reports a missing runtime render before invoking the probe", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: missing-runtime-root
claude: true
codex: false
cursor: false
`,
      ".skillset/skills/demo/SKILL.md": SOURCE,
      ".skillset/tests.yaml": `
missing:
  select:
    skills:
      primary: [demo]
  checks:
    projection: true
  activation:
    - prompt: Say missing.
      expect:
        skill: absent
      runtime:
        expect:
          contains: absent
`,
    });
    const stagingRoot = await createTestFixtureRoot("skillset-test-evaluation-");
    const workspacePath = join(stagingRoot, "workspace");
    await mkdir(workspacePath, { recursive: true });
    let calls = 0;

    const { declaration, graph } = await loadSkillsetTestDeclaration(
      root,
      "missing"
    );
    await stageSkillsetTestWorkspace(root, graph, declaration, workspacePath);
    const evaluation = await evaluateSkillsetTestWorkspace(
      workspacePath,
      graph,
      declaration,
      {
        buildMode: "all",
        sourceDir: graph.sourceDir,
        targetFilter: declaration.targets,
      }
    );
    const runtime = await evaluateSkillsetTestRuntime(
      workspacePath,
      declaration,
      { sourceDir: graph.sourceDir },
      {
        run: async () => {
          calls += 1;
          return { command: [], state: "passed" };
        },
      },
      evaluation
    );

    expect(evaluation.ok).toBe(true);
    expect(calls).toBe(0);
    expect(runtime).toEqual([
      expect.objectContaining({
        failureClass: "render",
        ok: false,
        state: "failed",
      }),
    ]);
  });

  it("fails build-only evaluation when projection returns a blocked result", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: blocked-evaluation-root
claude: false
codex: true
cursor: false
`,
      ".skillset/rules/app/root.md": "# Generated instructions\n",
      ".skillset/tests.yaml": `
blocked:
  checks:
    projection: true
`,
      "app/AGENTS.md": "# Unmanaged instructions\n",
    });

    const loaded = await loadSkillsetTestDeclaration(
      root,
      "blocked"
    );
    const { graph } = loaded;
    const declaration = {
      ...loaded.declaration,
      checks: [{ kind: "build" as const }],
    };
    const evaluation = await evaluateSkillsetTestWorkspace(
      root,
      graph,
      declaration,
      {
        buildMode: "all",
        sourceDir: graph.sourceDir,
        targetFilter: declaration.targets,
      }
    );

    expect(evaluation.ok).toBe(false);
    expect(evaluation.buildError).toBe(
      "skillset: build blocked by unmanaged-output-collision"
    );
    expect(evaluation.checks).toEqual([{
      detail: "skillset: build blocked by unmanaged-output-collision",
      kind: "build",
      ok: false,
    }]);
    expect(evaluation.generatedFiles).toBeGreaterThan(0);
    expect(evaluation.rendered.length).toBe(evaluation.generatedFiles);
    expect(evaluation.renderResults.length).toBeGreaterThan(0);
    expect(await readFile(join(root, "app/AGENTS.md"), "utf8")).toBe(
      "# Unmanaged instructions\n"
    );
    expect(await Bun.file(join(root, ".skillset/snapshots")).exists()).toBe(
      false
    );
  });

  it("SET-647: treats a missing exists-check path as absence and raises ELOOP", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: existence-root
compile:
  targets: [codex]
`,
      ".skillset/skills/demo/SKILL.md": SOURCE,
      ".skillset/tests.yaml": `
presence:
  checks:
    files:
      - path: missing-check.txt
      - path: loop
`,
    });
    const stagingRoot = await createTestFixtureRoot(
      "skillset-test-evaluation-existence-"
    );
    const workspacePath = join(stagingRoot, "workspace");
    await mkdir(workspacePath, { recursive: true });

    const { declaration, graph } = await loadSkillsetTestDeclaration(
      root,
      "presence"
    );
    await stageSkillsetTestWorkspace(root, graph, declaration, workspacePath);
    const missing = await evaluateSkillsetTestWorkspace(
      workspacePath,
      graph,
      declaration,
      {
        buildMode: "all",
        sourceDir: graph.sourceDir,
        targetFilter: declaration.targets,
      }
    );
    expect(missing.ok).toBe(false);
    expect(missing.checks).toContainEqual({
      detail: "path does not exist",
      kind: "exists",
      ok: false,
      path: "missing-check.txt",
    });
    expect(missing.checks).toContainEqual({
      detail: "path does not exist",
      kind: "exists",
      ok: false,
      path: "loop",
    });

    const loopPath = join(workspacePath, "loop");
    await symlink(basename(loopPath), loopPath);
    await expect(
      evaluateSkillsetTestWorkspace(workspacePath, graph, declaration, {
        buildMode: "all",
        sourceDir: graph.sourceDir,
        targetFilter: declaration.targets,
      })
    ).rejects.toMatchObject({ code: "ELOOP", path: loopPath });
  });

  it("SET-647: raises when a test declaration path is a symlink loop", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: declaration-loop-root
compile:
  targets: [codex]
`,
      ".skillset/skills/demo/SKILL.md": SOURCE,
      ".skillset/tests.yaml": `
presence:
  checks:
    projection: true
`,
    });
    const testsPath = join(root, ".skillset/tests.yaml");
    await rm(testsPath);
    await symlink(basename(testsPath), testsPath);

    await expect(loadSkillsetTestDeclaration(root, "presence")).rejects.toMatchObject({
      code: "ELOOP",
      path: testsPath,
    });
  });

  it("expects an opted-out Cursor plugin license to be omitted", async () => {
    await expectCursorPluginLicense("none", undefined);
  });

  it("expects a resolved Cursor plugin license in the manifest", async () => {
    await expectCursorPluginLicense("MIT", "MIT");
  });

  it("recursively merges a partial Cursor manifest author override", async () => {
    const { checks, manifest } = await evaluatePluginManifest(
      "cursor",
      `
skillset:
  name: tools
  author:
    name: Canonical Author
    email: canonical@example.com
cursor:
  manifest:
    author:
      name: Cursor Author
`
    );

    expect(checks).toContainEqual({ kind: "pluginManifests", ok: true });
    expect(manifest.author).toEqual({
      email: "canonical@example.com",
      name: "Cursor Author",
    });
  });

  it("recursively merges a partial Codex manifest interface override", async () => {
    const { checks, manifest } = await evaluatePluginManifest(
      "codex",
      `
skillset:
  name: tools
  listing:
    display_name: Canonical Tools
codex:
  manifest:
    interface:
      category: Productivity
`
    );

    expect(checks).toContainEqual({ kind: "pluginManifests", ok: true });
    expect(manifest.extensions?.["com.openai"]?.interface).toMatchObject({
      category: "Productivity",
      displayName: "Canonical Tools",
    });
  });

  it("refuses assertion text that is not a non-empty string", async () => {
    const probe = (expect: string) => `
demo:
  checks:
    projection: true
  activation:
    - prompt: Say demo.
      expect:
        skill: demo
      runtime:
        expect: ${expect}
`;
    const fileCheck = (contains: string) => `
demo:
  checks:
    files:
      - path: .claude/skills/demo/SKILL.md
        contains: ${contains}
`;
    const load = async (tests: string) => {
      const root = await fixture({
        "skillset.yaml": `
skillset:
  name: evaluation-root
claude: true
codex: false
cursor: false
`,
        ".skillset/skills/demo/SKILL.md": SOURCE,
        ".skillset/tests.yaml": tests,
      });
      return loadSkillsetTestDeclaration(root, "demo");
    };

    for (const text of ["500", "true", '""', "[forbidden, secret]"]) {
      await expect(load(probe(`{ contains: x, notContains: ${text} }`))).rejects.toThrow(
        "notContains must be a non-empty string"
      );
      await expect(load(probe(`{ contains: ${text}, notContains: x }`))).rejects.toThrow(
        "contains must be a non-empty string"
      );
      await expect(load(fileCheck(text))).rejects.toThrow(
        "contains must be a non-empty string"
      );
    }

    const { declaration } = await load(probe('{ contains: x, notContains: "500" }'));
    expect(declaration.activationProbes[0]?.runtime).toMatchObject({
      contains: "x",
      notContains: "500",
    });
  });

  it("fails closed when staging a corrupt workspace lock", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: evaluation-root
claude: true
codex: false
cursor: false
`,
      ".skillset/skills/demo/SKILL.md": SOURCE,
      ".skillset/tests.yaml": `
demo:
  checks:
    projection: true
`,
    });
    await writeFile(join(root, "skillset.lock"), "{ not valid json", "utf8");
    const stagingRoot = await createTestFixtureRoot(
      "skillset-test-evaluation-corrupt-"
    );
    const workspacePath = join(stagingRoot, "workspace");
    await mkdir(workspacePath, { recursive: true });

    const { declaration, graph } = await loadSkillsetTestDeclaration(
      root,
      "demo"
    );
    await expect(
      stageSkillsetTestWorkspace(root, graph, declaration, workspacePath)
    ).rejects.toThrow(
      "workspace lock skillset.lock cannot guard generated state because it is not valid JSON"
    );
  });

  it("remains independent from the CLI app implementation", async () => {
    const sources = await Promise.all([
      readFile(new URL("../test-declaration.ts", import.meta.url), "utf-8"),
      readFile(new URL("../test-evaluation.ts", import.meta.url), "utf-8"),
    ]);
    for (const source of sources) {
      expect(source).not.toContain("apps/skillset");
      expect(source).not.toContain('from "./try"');
      expect(source).not.toContain("node:child_process");
    }
  });
});

async function expectCursorPluginLicense(
  sourceLicense: "MIT" | "none",
  expectedLicense: "MIT" | undefined
): Promise<void> {
  const { checks, manifest } = await evaluatePluginManifest(
    "cursor",
    `
skillset:
  name: tools
  license: ${sourceLicense}
`
  );

  expect(checks).toContainEqual({
    kind: "pluginManifests",
    ok: true,
  });
  if (expectedLicense === undefined) {
    expect(manifest).not.toHaveProperty("license");
  } else {
    expect(manifest.license).toBe(expectedLicense);
  }
}

async function evaluatePluginManifest(
  target: "codex" | "cursor",
  pluginConfig: string
): Promise<{
  checks: readonly { kind: string; ok: boolean }[];
  manifest: {
    author?: { email?: string; name?: string };
    extensions?: {
      "com.openai"?: {
        interface?: { category?: string; displayName?: string };
      };
    };
    interface?: { category?: string; displayName?: string };
    license?: string;
  };
}> {
  const root = await fixture({
    "skillset.yaml": `
skillset:
  name: license-evaluation-root
compile:
  targets: [${target}]
`,
    ".skillset/plugins/tools/skillset.yaml": pluginConfig,
    ".skillset/plugins/tools/skills/demo/SKILL.md": SOURCE,
    ".skillset/tests.yaml": `
plugin-license:
  select:
    plugins: [tools]
  checks:
    pluginManifests: true
`,
  });
  const stagingRoot = await createTestFixtureRoot("skillset-test-evaluation-license-");
  const workspacePath = join(stagingRoot, "workspace");
  await mkdir(workspacePath, { recursive: true });

  const { declaration, graph } = await loadSkillsetTestDeclaration(
    root,
    "plugin-license"
  );
  await stageSkillsetTestWorkspace(root, graph, declaration, workspacePath);
  const evaluation = await evaluateSkillsetTestWorkspace(
    workspacePath,
    graph,
    declaration,
    {
      buildMode: "all",
      sourceDir: graph.sourceDir,
      targetFilter: declaration.targets,
    }
  );
  const manifest = JSON.parse(
    await readFile(
      join(
        workspacePath,
        target === "codex"
          ? "plugins/tools/plugin.json"
          : `plugins/tools/.${target}-plugin/plugin.json`
      ),
      "utf8"
    )
  ) as {
    author?: { email?: string; name?: string };
    extensions?: {
      "com.openai"?: {
        interface?: { category?: string; displayName?: string };
      };
    };
    interface?: { category?: string; displayName?: string };
    license?: string;
  };

  return { checks: evaluation.checks, manifest };
}

async function fixture(
  files: Readonly<Record<string, string>>
): Promise<string> {
  const root = await createTestFixtureRoot("skillset-test-evaluation-fixture-");
  for (const [path, content] of Object.entries(files)) {
    await Bun.write(join(root, path), `${content.trim()}\n`);
  }
  return root;
}
