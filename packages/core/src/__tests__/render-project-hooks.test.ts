import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";

import { describe, expect, test } from "bun:test";
import { withWorkspaceReadBoundary } from "../workspace-read-boundary";
import { getProviderHookEvidence, getProviderRuntimeHookDestination } from "@skillset/provider-evidence";

import {
  createTestGitFixtureRoot,
  runTestGit,
} from "../../../../scripts/test-helpers/git-remote";
import {
  renderProjectSessionStartHooks,
  projectSessionStartEntry,
  projectSessionStartPath,
  SESSION_START_COMMAND,
} from "../render-project-hooks";

function graph(rootPath: string, mode: "auto" | "on" | "off") {
  return {
    rootPath,
    rootConfigPath: join(rootPath, "skillset.yaml"),
    root: {
      compile: { sessionStartHook: mode },
      outputs: {
        skills: {
          claude: ".claude/skills",
          codex: ".agents/skills",
          cursor: ".cursor/skills",
        },
      },
      targets: {
        claude: { enabled: true, options: {} },
        codex: { enabled: true, options: {} },
        cursor: { enabled: false, options: {} },
      },
    },
  } as never;
}

describe("project SessionStart hook rendering", () => {
  test("uses the shared Claude location for default and relocated SessionStart output", () => {
    const destination = getProviderRuntimeHookDestination("claude");
    expect(destination.status).toBe("verified");
    if (destination.status !== "verified") {
      throw new Error("missing shared Claude hook evidence");
    }
    expect(projectSessionStartPath("claude")).toBe(destination.path.replace("<project>/", ""));
    expect(projectSessionStartPath("claude", "custom/hooks")).toBe("custom/hooks/settings.json");
  });

  test("takes Codex destination and context limit from checked-in provider evidence", () => {
    const destination = getProviderRuntimeHookDestination("codex");
    expect(destination.status).toBe("verified");
    if (destination.status !== "verified") return;
    expect(projectSessionStartPath("codex")).toBe(destination.path.replace("<project>/", ""));
    // Lock output paths are portable; placements must compare equal to them on Windows too.
    expect(projectSessionStartPath("claude", "nested/.claude")).toBe("nested/.claude/settings.json");
    expect(projectSessionStartPath("codex", "nested/.codex")).toBe(`nested/${destination.path.replace("<project>/", "")}`);
    const configuredLimit = getProviderHookEvidence("codex").outputLimits.find((limit) => limit.kind === "configured-example" && limit.field === "additionalContext");
    expect(configuredLimit).toBeDefined();
    const entry = projectSessionStartEntry("codex");
    const handler = (entry.hooks as Array<Record<string, unknown>>)[0];
    expect(handler?.additionalContextLimit).toBe(configuredLimit?.value);
  });
  test("auto follows every enabled skill root, not the hook files", async () => {
    const root = await createTestGitFixtureRoot("skillset-project-hooks-auto-");
    await writeFile(join(root, "skillset.yaml"), "{}\n");
    await runTestGit(root, "init", "-q");
    await writeFile(
      join(root, ".gitignore"),
      ".claude/settings.json\n.codex/hooks.json\n"
    );
    // A hook-exported GIT_DIR pointing at a bare decoy makes an unsanitized
    // check-ignore fail (no work tree), so the ignored-roots case below only
    // passes when the probe strips repository-targeting variables.
    const decoy = await createTestGitFixtureRoot("skillset-project-hooks-decoy-");
    await runTestGit(decoy, "init", "--bare", "-q");
    const previousGitDir = process.env.GIT_DIR;
    process.env.GIT_DIR = decoy;
    try {
      expect(await renderProjectSessionStartHooks(graph(root, "auto"))).toEqual([]);

      await writeFile(
        join(root, ".gitignore"),
        ".claude/skills/\n.agents/skills/\n.cursor/skills/\n"
      );
      expect(await renderProjectSessionStartHooks(graph(root, "auto"))).toHaveLength(2);

      const withCursor = graph(root, "auto") as {
        root: { targets: Record<string, { enabled: boolean; options: object }> };
      };
      withCursor.root.targets.cursor = { enabled: true, options: {} };
      await writeFile(join(root, ".gitignore"), ".claude/skills/\n.agents/skills/\n.claude/settings.json\n.codex/hooks.json\n");
      expect(await renderProjectSessionStartHooks(withCursor as never)).toEqual([]);
    } finally {
      if (previousGitDir === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = previousGitDir;
    }
  });

  test("preserves foreign entries while composing Claude and Codex shapes", async () => {
    const root = await createTestFixtureRoot("skillset-project-hooks-");
    await writeFile(join(root, "skillset.yaml"), "{}\n");
    await mkdir(join(root, ".claude"), { recursive: true });
    await mkdir(join(root, ".codex"), { recursive: true });
    await writeFile(join(root, ".claude/settings.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "foreign" }] }], PostToolUse: [{ hooks: [{ type: "command", command: "keep" }] }] } }, null, 2));
    await writeFile(join(root, ".codex/hooks.json"), JSON.stringify({ hooks: { PostToolUse: [{ hooks: [{ type: "command", command: "keep" }] }] } }, null, 2));
    const rendered = await renderProjectSessionStartHooks(graph(root, "on"));
    expect(rendered).toHaveLength(2);
    const claude = rendered.find((item) => item.target === "claude");
    const codex = rendered.find((item) => item.target === "codex");
    expect(claude?.ownership.keyPath).toBe("hooks.SessionStart[*].hooks[*].command");
    expect(claude?.file.partialOwnership).toBe("settings-entry");
    expect(claude?.file.path).toBe(".claude/settings.json");
    expect(codex?.file.path).toBe(".codex/hooks.json");
    const claudeSettings = JSON.parse(new TextDecoder().decode(claude?.file.content));
    const codexSettings = JSON.parse(new TextDecoder().decode(codex?.file.content));
    expect(claudeSettings.hooks.SessionStart.at(-1)).toEqual(projectSessionStartEntry("claude"));
    expect(codexSettings.hooks.SessionStart.at(-1)).toEqual(projectSessionStartEntry("codex"));
    expect(new TextDecoder().decode(claude?.file.content)).toContain("foreign");
    expect(new TextDecoder().decode(claude?.file.content)).toContain(SESSION_START_COMMAND);
    expect(new TextDecoder().decode(codex?.file.content)).toContain(SESSION_START_COMMAND);
  });

  test("deduplicates an exact owned entry and rejects divergent ownership", async () => {
    const root = await createTestFixtureRoot("skillset-project-hooks-integrity-");
    await writeFile(join(root, "skillset.yaml"), "{}\n");
    await mkdir(join(root, ".claude"), { recursive: true });
    await writeFile(
      join(root, ".claude/settings.json"),
      JSON.stringify({
        hooks: {
          SessionStart: [
            projectSessionStartEntry("claude"),
            projectSessionStartEntry("claude"),
          ],
        },
      })
    );
    const rendered = await renderProjectSessionStartHooks(graph(root, "on"));
    const content = new TextDecoder().decode(rendered.find((item) => item.target === "claude")?.file.content);
    expect([...content.matchAll(new RegExp(SESSION_START_COMMAND, "g"))]).toHaveLength(1);

    await writeFile(
      join(root, ".claude/settings.json"),
      JSON.stringify({
        hooks: {
          SessionStart: [{ ...projectSessionStartEntry("claude"), hooks: [{ type: "command", command: SESSION_START_COMMAND, timeout: 10 }] }],
        },
      })
    );
    await expect(renderProjectSessionStartHooks(graph(root, "on"))).rejects.toThrow(
      "contains a divergent SessionStart command entry"
    );
  });

  test("off removes only the owned command and keeps foreign settings", async () => {
    const root = await createTestFixtureRoot("skillset-project-hooks-off-");
    await writeFile(join(root, "skillset.yaml"), "{}\n");
    await mkdir(join(root, ".claude"), { recursive: true });
    await writeFile(join(root, ".claude/settings.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "foreign" }] }, projectSessionStartEntry("claude")], PostToolUse: [{ hooks: [{ type: "command", command: "keep" }] }] } }, null, 2));
    const input = graph(root, "off") as { root: { targets: Record<string, unknown> } };
    input.root.targets.codex = { enabled: false, options: {} };
    const rendered = await renderProjectSessionStartHooks(input as never);
    expect(rendered).toHaveLength(1);
    const content = new TextDecoder().decode(rendered[0]!.file.content);
    expect(content).toContain("foreign");
    expect(content).toContain("keep");
    expect(content).not.toContain(SESSION_START_COMMAND);
    expect(rendered[0]!.managed).toBe(false);
  });

  test("rejects defined foreign hooks shapes before composing either provider", async () => {
    const cases = [
      [".claude/settings.json", { hooks: { SessionStart: { foreign: "keep" } } }, "hooks.SessionStart"],
      [".codex/hooks.json", { hooks: [{ foreign: "keep-hooks-array" }] }, "hooks"],
    ] as const;
    for (const [relativePath, value, label] of cases) {
      const root = await createTestFixtureRoot("skillset-project-hooks-shape-");
      await writeFile(join(root, "skillset.yaml"), "{}\n");
      await mkdir(join(root, relativePath.split("/")[0]!), { recursive: true });
      await writeFile(join(root, relativePath), JSON.stringify(value, null, 2));
      await expect(renderProjectSessionStartHooks(graph(root, "on"))).rejects.toThrow(
        `${relativePath} has an unsupported ${label} shape`
      );
      expect(JSON.parse(await Bun.file(join(root, relativePath)).text())).toEqual(value);
    }
  });

  test("rejects duplicate settings keys before editing the owned JSON span", async () => {
    const root = await createTestFixtureRoot("skillset-project-hooks-duplicate-");
    await writeFile(join(root, "skillset.yaml"), "{}\n");
    await mkdir(join(root, ".claude"), { recursive: true });
    const settings = '{"hooks":{"SessionStart":[]},"hooks":{"PostToolUse":[]}}';
    await writeFile(join(root, ".claude/settings.json"), settings);
    const input = graph(root, "on") as { root: { targets: Record<string, unknown> } };
    input.root.targets.codex = { enabled: false, options: {} };
    await expect(renderProjectSessionStartHooks(input as never)).rejects.toThrow('duplicate settings object key "hooks"');
    expect(await readFile(join(root, ".claude/settings.json"), "utf8")).toBe(settings);
  });

  test("withholds previous ownership from untrusted provenance without hiding the lock", async () => {
    const root = await createTestGitFixtureRoot("skillset-project-hooks-provenance-");
    await writeFile(join(root, "skillset.yaml"), "{}\n");
    await writeFile(
      join(root, "skillset.lock"),
      JSON.stringify({
        generatedBy: "skillset@0.1.0",
        items: [],
        outputRoot: ".",
        provenanceHash: `sha256:${"a".repeat(64)}`,
        schemaVersion: 4,
        standardProfileEvidence: {},
        selectedStandards: [],
        selectedTargets: [],
        target: "workspace",
      }),
      "utf8"
    );

    await expect(renderProjectSessionStartHooks(graph(root, "on"))).resolves.toHaveLength(2);
  });

  test("fails closed on a corrupt workspace lock during ownership checks", async () => {
    const root = await createTestGitFixtureRoot("skillset-project-hooks-lock-");
    await writeFile(join(root, "skillset.yaml"), "{}\n");
    await writeFile(join(root, "skillset.lock"), "{ not valid json", "utf8");

    await expect(renderProjectSessionStartHooks(graph(root, "on"))).rejects.toThrow(
      "workspace lock skillset.lock cannot guard generated state because it is not valid JSON"
    );
    await expect(renderProjectSessionStartHooks(graph(root, "on"))).rejects.toThrow(
      "Restore it from a clean build (skillset build) or remove it deliberately before rebuilding."
    );
    expect(await readFile(join(root, "skillset.lock"), "utf8")).toBe("{ not valid json");
  });

  test("blocks a former local Claude SessionStart entry before composing the committed destination", async () => {
    const root = await createTestFixtureRoot("skillset-project-hooks-legacy-");
    await writeFile(join(root, "skillset.yaml"), "{}\n");
    await mkdir(join(root, ".claude"), { recursive: true });
    const legacy = JSON.stringify({ hooks: { SessionStart: [projectSessionStartEntry("claude")] }, foreign: "keep" });
    await writeFile(join(root, ".claude/settings.local.json"), legacy);
    const input = graph(root, "on") as { root: { targets: Record<string, unknown> } };
    input.root.targets.codex = { enabled: false, options: {} };
    await expect(renderProjectSessionStartHooks(input as never)).rejects.toThrow("still contains the former SessionStart command");
    expect(await readFile(join(root, ".claude/settings.local.json"), "utf8")).toBe(legacy);
  });
});


test("bounded inspections retain explicit hook choices and empty placements", async () => {
  const root = await createTestFixtureRoot("skillset-bounded-hooks-");
  expect(await withWorkspaceReadBoundary(root, () => renderProjectSessionStartHooks(graph(root, "on")))).toHaveLength(2);
  expect(await withWorkspaceReadBoundary(root, () => renderProjectSessionStartHooks(graph(root, "off")))).toEqual([]);
  const disabled = graph(root, "auto") as { root: { targets: Record<string, { enabled: boolean }> } };
  disabled.root.targets.claude!.enabled = false;
  disabled.root.targets.codex!.enabled = false;
  expect(await withWorkspaceReadBoundary(root, () => renderProjectSessionStartHooks(disabled as never))).toEqual([]);
});
