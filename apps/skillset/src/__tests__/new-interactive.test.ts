import { describe, expect, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import { buildSkillsetResult } from "@skillset/core";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { createInteractiveSession } from "../interactive-session";
import {
  listNewSourceContainers,
  NEW_SOURCE_KINDS,
  parseSkillPresets,
  SKILL_PRESETS,
} from "../new-source";
import { PromptCancelledError, ScriptedPromptAdapter } from "../prompt-adapter";
import { initSkillset } from "../setup";
import { runNewCommand, type NewCommandRequest } from "../source-cli";
import { skillsetCliArgv } from "../../../../scripts/test-helpers/skillset-cli";

const ttyInput = (): PassThrough & { isTTY: true } =>
  Object.assign(new PassThrough(), { isTTY: true as const });
const ttyOutput = (): PassThrough & { isTTY: true } =>
  Object.assign(new PassThrough(), { isTTY: true as const });

function scriptedSession(
  answers: ConstructorParameters<typeof ScriptedPromptAdapter>[0]
) {
  const adapter = new ScriptedPromptAdapter(answers);
  const output = ttyOutput();
  const session = createInteractiveSession({
    adapter,
    env: { CI: "false" },
    input: ttyInput(),
    output,
  });
  if (session === undefined) throw new Error("expected interactive session");
  return { adapter, output, session };
}

async function workspace(): Promise<string> {
  const root = await createTestFixtureRoot("skillset-new-interactive-");
  await initSkillset({ cwd: root, rootPath: root, write: true });
  return root;
}

const unfinishedAgents = [
  {
    id: "missing-description",
    content: "---\nname: missing-description\n---\n\nReview the notes.\n",
    diagnostic:
      "frontmatter failed schema validation: agent description is required",
  },
  {
    id: "missing-body",
    content: "---\nname: missing-body\ndescription: Review the notes.\n---\n\n",
    diagnostic: "project agent requires a Markdown body",
  },
];

async function writeAgent(root: string, id: string, content: string) {
  const directory = join(root, ".skillset/subagents");
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, `${id}.md`), content);
}

function request(
  rootPath: string,
  overrides: Partial<NewCommandRequest> = {}
): NewCommandRequest {
  return {
    jsonOutput: false,
    newContainer: undefined,
    newId: undefined,
    newKind: undefined,
    newName: undefined,
    newPresets: undefined,
    newScope: undefined,
    options: {},
    positionalName: undefined,
    rootPath,
    yes: false,
    ...overrides,
  };
}

describe("SET-293 derived new-source choices", () => {
  test("kind and preset metadata drive validation and disabled choices", () => {
    expect(NEW_SOURCE_KINDS.map((kind) => [kind.id, kind.enabled])).toEqual([
      ["skill", true],
      ["plugin", true],
      ["agent", true],
      ["rule", true],
      ["hook", true],
    ]);
    expect(NEW_SOURCE_KINDS.map((kind) => kind.description)).toEqual([
      "Skill directory, SKILL.md, and optional supporting files",
      "Plugin container with a manifest and empty skills directory",
      "Markdown file with repository-level agent instructions",
      "Rule file under the canonical rules source directory",
      "Adaptive runtime hook",
    ]);
    expect(SKILL_PRESETS.map((preset) => preset.id)).toEqual([
      "minimal",
      "support",
      "references",
      "assets",
      "scripts",
      "evals",
      "reference-file",
      "examples-file",
    ]);
    expect(parseSkillPresets(["support,evals", "support"])).toEqual([
      "support",
      "evals",
    ]);
    expect(() => parseSkillPresets(["missing"])).toThrow(
      "expected --preset minimal, support, references, assets, scripts, evals, reference-file, or examples-file"
    );
  });

  test("SET-584: plugin is an interactive source kind without placement or preset prompts", async () => {
    const root = await workspace();
    const { adapter, session } = scriptedSession([
      { kind: "select", value: "plugin" },
      { kind: "input", value: "review-tools" },
      { kind: "confirm", value: true },
    ]);

    await runNewCommand(request(root), { interactiveSession: session });

    adapter.assertComplete();
    expect(adapter.prompts.map((prompt) => prompt.kind)).toEqual([
      "select",
      "input",
      "confirm",
    ]);
    const pluginRoot = join(root, ".skillset/plugins/review-tools");
    expect(await Bun.file(join(pluginRoot, "skillset.yaml")).text()).toContain(
      "name: review-tools"
    );
    expect(await Bun.file(join(pluginRoot, "README.md")).text()).toContain(
      "# Review Tools"
    );
    expect(await Bun.file(join(pluginRoot, "skills/.gitkeep")).exists()).toBe(
      true
    );
  });

  test("bare skill previews conditional prompts and defaults to no writes", async () => {
    const root = await workspace();
    const { adapter, output, session } = scriptedSession([
      { kind: "select", value: "skill" },
      { kind: "input", value: "Docs Expert" },
      { kind: "checkbox", value: ["minimal"] },
      { kind: "confirm", value: false },
    ]);

    await runNewCommand(request(root), { interactiveSession: session });

    adapter.assertComplete();
    expect(
      Bun.stripANSI(
        output.read(output.readableLength)?.toString() ?? ""
      )
    ).not.toContain(
      "Create source:"
    );
    expect(adapter.prompts.map((prompt) => prompt.kind)).toEqual([
      "select",
      "input",
      "checkbox",
      "confirm",
    ]);
    const kindPrompt = adapter.prompts[0];
    if (kindPrompt?.kind !== "select") throw new Error("expected kind prompt");
    expect(kindPrompt.prompt.message).toBe("Create a new:");
    expect(kindPrompt.prompt.choices.at(-1)).toEqual(
      expect.objectContaining({
        value: "hook",
      })
    );
    expect(kindPrompt.prompt.choices.at(-1)).not.toHaveProperty("disabled");
    const identityPrompt = adapter.prompts[1];
    if (identityPrompt?.kind !== "input") {
      throw new Error("expected identity prompt");
    }
    expect(identityPrompt.prompt.message).toBe("Name:");
    expect(
      await Bun.file(
        join(root, ".skillset/skills/docs-expert/SKILL.md")
      ).exists()
    ).toBe(false);
  });

  test("confirmed plugin skill forwards preset and placement without building", async () => {
    const root = await workspace();
    await mkdir(join(root, ".skillset/plugins/acme"), { recursive: true });
    await writeFile(
      join(root, ".skillset/plugins/acme/skillset.yaml"),
      "skillset:\n  name: acme\n"
    );
    const { adapter, session } = scriptedSession([
      { kind: "input", value: "Plugin Helper" },
      { kind: "select", value: "acme" },
      { kind: "checkbox", value: ["support", "evals"] },
      { kind: "confirm", value: true },
    ]);

    await runNewCommand(request(root, { newKind: "skill" }), {
      interactiveSession: session,
    });

    adapter.assertComplete();
    const placementPrompt = adapter.prompts[1];
    if (placementPrompt?.kind !== "select") {
      throw new Error("expected placement prompt");
    }
    expect(placementPrompt.prompt.message).toBe("Destination:");
    expect(placementPrompt.prompt.default).toBe("__workspace__");
    const presetPrompt = adapter.prompts[2];
    if (presetPrompt?.kind !== "checkbox") {
      throw new Error("expected preset prompt");
    }
    expect(presetPrompt.prompt.message).toBe("Include starting surfaces:");
    const skillRoot = join(root, ".skillset/plugins/acme/skills/plugin-helper");
    expect(await Bun.file(join(skillRoot, "SKILL.md")).exists()).toBe(true);
    expect(await Bun.file(join(skillRoot, "SKILL.md")).text()).toContain(
      'title: "Plugin Helper"'
    );
    expect(
      await Bun.file(join(skillRoot, "references/.gitkeep")).exists()
    ).toBe(true);
    expect(await Bun.file(join(skillRoot, "evals/evals.json")).exists()).toBe(
      true
    );
    expect(await Bun.file(join(root, ".claude")).exists()).toBe(false);
    expect(await Bun.file(join(root, ".agents")).exists()).toBe(false);
  });

  test("project agent skips skill-only placement and preset questions", async () => {
    const root = await workspace();
    const { adapter, session } = scriptedSession([
      { kind: "select", value: "agent" },
      { kind: "input", value: "Release Reviewer" },
      { kind: "confirm", value: true },
    ]);

    await runNewCommand(request(root), { interactiveSession: session });

    adapter.assertComplete();
    expect(adapter.prompts.map((prompt) => prompt.kind)).toEqual([
      "select",
      "input",
      "confirm",
    ]);
    expect(
      await Bun.file(
        join(root, ".skillset/subagents/release-reviewer.md")
      ).exists()
    ).toBe(true);
  });

  test("instruction uses the shared destination chooser and canonical report", async () => {
    const root = await workspace();
    await mkdir(join(root, ".skillset/plugins/acme"), { recursive: true });
    await writeFile(
      join(root, ".skillset/plugins/acme/skillset.yaml"),
      "skillset:\n  name: acme\n"
    );
    const { adapter, session } = scriptedSession([
      { kind: "select", value: "rule" },
      { kind: "input", value: "Review Guidance" },
      { kind: "select", value: "__workspace__" },
      { kind: "confirm", value: true },
    ]);

    await runNewCommand(request(root), { interactiveSession: session });

    adapter.assertComplete();
    expect(adapter.prompts.map((prompt) => prompt.kind)).toEqual([
      "select",
      "input",
      "select",
      "confirm",
    ]);
    expect(
      await Bun.file(join(root, ".skillset/rules/review-guidance.md")).text()
    ).toBe('---\n---\n');
    expect(await Bun.file(join(root, ".claude")).exists()).toBe(false);
    expect(await Bun.file(join(root, ".agents")).exists()).toBe(false);
  });

  test("explicit instruction identity and plugin placement skip matching prompts", async () => {
    const root = await workspace();
    await mkdir(join(root, ".skillset/plugins/acme"), { recursive: true });
    await writeFile(
      join(root, ".skillset/plugins/acme/skillset.yaml"),
      "skillset:\n  name: acme\n"
    );
    const { adapter, session } = scriptedSession([
      { kind: "confirm", value: false },
    ]);

    await runNewCommand(
      request(root, {
        newContainer: "acme",
        newId: "review-guidance",
        newKind: "rule",
        newName: "Review Guidance",
      }),
      { interactiveSession: session }
    );

    adapter.assertComplete();
    expect(adapter.prompts.map((prompt) => prompt.kind)).toEqual(["confirm"]);
    expect(
      await Bun.file(
        join(root, ".skillset/plugins/acme/rules/review-guidance.md")
      ).exists()
    ).toBe(false);
  });

  test("bare Hook uses searchable registry events and attachment targets before a default-No preview", async () => {
    const root = await workspace();
    await mkdir(join(root, ".skillset/plugins/guard"), { recursive: true });
    await writeFile(
      join(root, ".skillset/plugins/guard/skillset.yaml"),
      "skillset:\n  name: guard\n"
    );
    const { adapter, output, session } = scriptedSession([
      { kind: "select", value: "hook" },
      { kind: "input", value: "Shell Policy" },
      { kind: "search", value: "plugin:guard" },
      { kind: "search-multiselect", value: ["PreToolUse"] },
      { kind: "select", value: "command" },
      { kind: "input", value: "echo checking shell" },
      { kind: "checkbox", value: ["claude", "codex", "cursor"] },
      { kind: "confirm", value: false },
    ]);

    await runNewCommand(request(root), { interactiveSession: session });

    adapter.assertComplete();
    expect(adapter.prompts.map((prompt) => prompt.kind)).toEqual([
      "select",
      "input",
      "search",
      "search-multiselect",
      "select",
      "input",
      "checkbox",
      "confirm",
    ]);
    const eventPrompt = adapter.prompts.find(
      (prompt) => prompt.kind === "search-multiselect"
    );
    if (eventPrompt?.kind !== "search-multiselect") {
      throw new Error("expected searchable event prompt");
    }
    expect(
      eventPrompt.prompt.source("pretool", eventPrompt.prompt.choices)
    ).toEqual([
      expect.objectContaining({
        description: "Compatible providers: claude, codex, cursor",
        value: "PreToolUse",
      }),
    ]);
    expect(
      eventPrompt.prompt.source("permissionrequest", eventPrompt.prompt.choices)
    ).toEqual([
      expect.objectContaining({
        description: "Compatible providers: claude, codex",
        value: "PermissionRequest",
      }),
    ]);
    expect(
      eventPrompt.prompt.source("beforeshell", eventPrompt.prompt.choices)
    ).toEqual([
      expect.objectContaining({
        description: "Compatible providers: cursor",
        value: "BeforeShellExecution",
      }),
    ]);
    const attachmentPrompt = adapter.prompts.find(
      (prompt) => prompt.kind === "search"
    );
    if (attachmentPrompt?.kind !== "search") {
      throw new Error("expected searchable attachment prompt");
    }
    expect(
      attachmentPrompt.prompt.source("guard", {
        signal: new AbortController().signal,
      })
    ).toEqual([
      expect.objectContaining({ value: "plugin:guard" }),
    ]);
    const transcript = Bun.stripANSI(
      output.read(output.readableLength)?.toString() ?? ""
    );
    expect(transcript).toContain("Compatibility");
    expect(transcript).toContain("claude: compatible");
    expect(
      await Bun.file(
        join(root, ".skillset/plugins/guard/hooks/shell-policy.json")
      ).exists()
    ).toBe(false);
  });

  test("guided Hook lists only complete agents alongside plugin and skill targets", async () => {
    const root = await workspace();
    for (const { id, content } of unfinishedAgents) {
      await writeAgent(root, id, content);
    }
    const completeAgent =
      "---\nname: note-reviewer\ndescription: Review the notes.\n---\n\nSummarize the notes.\n";
    await writeAgent(root, "note-reviewer", completeAgent);
    await mkdir(join(root, ".skillset/plugins/journal"), { recursive: true });
    await writeFile(
      join(root, ".skillset/plugins/journal/skillset.yaml"),
      "skillset:\n  name: journal\n"
    );
    for (const directory of [
      ".skillset/skills/writer",
      ".skillset/plugins/journal/skills/writer",
    ]) {
      await mkdir(join(root, directory), { recursive: true });
      await writeFile(
        join(root, directory, "SKILL.md"),
        "---\nname: writer\ndescription: Write notes.\n---\n\nWrite a short entry.\n"
      );
    }
    const { adapter, output, session } = scriptedSession([
      { kind: "select", value: "hook" },
      { kind: "input", value: "Note Policy" },
      { kind: "search", value: "agent:note-reviewer" },
      { kind: "search-multiselect", value: ["PreToolUse"] },
      { kind: "select", value: "command" },
      { kind: "input", value: "echo reviewing notes" },
      { kind: "confirm", value: false },
    ]);

    await runNewCommand(request(root), { interactiveSession: session });

    adapter.assertComplete();
    expect(adapter.prompts.at(-1)).toMatchObject({
      kind: "confirm",
      prompt: { default: false },
    });
    expect(output.read(output.readableLength)?.toString()).toContain(
      "Skillset will:"
    );
    expect(
      await Bun.file(
        join(root, ".skillset/subagents/note-reviewer/hooks/note-policy.json")
      ).exists()
    ).toBe(false);
    expect(
      await readFile(join(root, ".skillset/subagents/note-reviewer.md"), "utf8")
    ).toBe(completeAgent);

    const attachmentPrompt = adapter.prompts.find(
      (prompt) => prompt.kind === "search"
    );
    if (attachmentPrompt?.kind !== "search") {
      throw new Error("expected searchable attachment prompt");
    }
    const choices = attachmentPrompt.prompt.source(undefined, {
      signal: new AbortController().signal,
    });
    expect(choices.map((choice) => choice.value)).toEqual([
      "agent:note-reviewer",
      "plugin.journal.skill:writer",
      "plugin:journal",
      "skill:writer",
    ]);
  });

  test.each(unfinishedAgents)(
    "explicit Hook and build reject an agent with $id",
    async ({ id, content, diagnostic }) => {
      const root = await workspace();
      await writeAgent(root, id, content);
      const error = new Error(
        `skillset: .skillset/subagents/${id}.md ${diagnostic}`
      );
      const hook = {
        hookAttachment: `agent:${id}`,
        hookCommand: "echo reviewing notes",
        newKind: "hook",
        positionalName: "Note Policy",
      } as const;

      await expect(
        runNewCommand(request(root, {
          ...hook,
          hookEvents: ["PreToolUse"],
          yes: true,
        }))
      ).rejects.toThrow(error);

      const { adapter, output, session } = scriptedSession([
        { kind: "search-multiselect", value: ["PreToolUse"] },
      ]);
      await expect(
        runNewCommand(request(root, hook), { interactiveSession: session })
      ).rejects.toThrow(error);
      adapter.assertComplete();
      expect(adapter.prompts.map((prompt) => prompt.kind)).toEqual([
        "search-multiselect",
      ]);
      expect(output.read(output.readableLength)?.toString()).not.toContain(
        "Skillset will:"
      );

      await expect(buildSkillsetResult(root)).rejects.toThrow(error);
    }
  );

  test("guided Hook writes byte-equivalent output to the corresponding explicit request", async () => {
    const interactiveRoot = await workspace();
    const explicitRoot = await workspace();
    for (const root of [interactiveRoot, explicitRoot]) {
      await mkdir(join(root, ".skillset/plugins/guard"), { recursive: true });
      await writeFile(
        join(root, ".skillset/plugins/guard/skillset.yaml"),
        "skillset:\n  name: guard\n"
      );
    }
    const { adapter, session } = scriptedSession([
      { kind: "select", value: "hook" },
      { kind: "input", value: "Shell Policy" },
      { kind: "search", value: "plugin:guard" },
      { kind: "search-multiselect", value: ["PreToolUse"] },
      { kind: "select", value: "command" },
      { kind: "input", value: "echo checking shell" },
      { kind: "checkbox", value: ["claude", "codex", "cursor"] },
      { kind: "confirm", value: true },
    ]);
    await runNewCommand(request(interactiveRoot), {
      interactiveSession: session,
    });
    adapter.assertComplete();

    await runNewCommand(request(explicitRoot, {
      hookAttachment: "plugin:guard",
      hookCommand: "echo checking shell",
      hookEvents: ["PreToolUse"],
      newKind: "hook",
      positionalName: "Shell Policy",
      yes: true,
    }));

    for (const path of [
      ".skillset/plugins/guard/hooks/shell-policy.json",
      ".skillset/plugins/guard/skillset.yaml",
    ]) {
      expect(await readFile(join(interactiveRoot, path), "utf8")).toBe(
        await readFile(join(explicitRoot, path), "utf8")
      );
    }
  });

  test("explicit Hook intent skips matching prompts and skill compatibility shows degradation", async () => {
    const root = await workspace();
    await mkdir(join(root, ".skillset/skills/writer"), { recursive: true });
    await writeFile(
      join(root, ".skillset/skills/writer/SKILL.md"),
      "---\nname: writer\ndescription: Writer.\n---\n\nBody.\n"
    );
    const { adapter, output, session } = scriptedSession([
      { kind: "confirm", value: false },
    ]);
    await runNewCommand(request(root, {
      hookAttachment: "skill:writer",
      hookCommand: "echo check",
      hookEvents: ["PreToolUse"],
      newKind: "hook",
      positionalName: "Skill Policy",
    }), { interactiveSession: session });
    adapter.assertComplete();
    expect(adapter.prompts.map((prompt) => prompt.kind)).toEqual(["confirm"]);
    const transcript = Bun.stripANSI(
      output.read(output.readableLength)?.toString() ?? ""
    );
    expect(transcript).toContain("Codex has no faithful skill-local hook destination");
    expect(transcript).toContain("Cursor has no faithful skill-local hook destination");
  });

  test("bare Hook fails before action prompts when no attachment target exists", async () => {
    const root = await workspace();
    const { adapter, session } = scriptedSession([
      { kind: "select", value: "hook" },
      { kind: "input", value: "Orphan Hook" },
    ]);
    await expect(
      runNewCommand(request(root), { interactiveSession: session })
    ).rejects.toThrow(
      "new hook requires an existing plugin, skill, or project agent attachment target"
    );
    adapter.assertComplete();
    expect(adapter.prompts.map((prompt) => prompt.kind)).toEqual([
      "select",
      "input",
    ]);
    expect(
      await Bun.file(join(root, ".skillset/hooks/orphan-hook.json")).exists()
    ).toBe(false);
  });

  test("partial Hook requests prompt only for missing action and provider intent", async () => {
    const root = await workspace();
    await mkdir(join(root, ".skillset/plugins/guard"), { recursive: true });
    await writeFile(
      join(root, ".skillset/plugins/guard/skillset.yaml"),
      "skillset:\n  name: guard\n"
    );
    const { adapter, session } = scriptedSession([
      { kind: "select", value: "command" },
      { kind: "input", value: "echo check" },
      { kind: "checkbox", value: ["claude", "codex"] },
      { kind: "confirm", value: false },
    ]);
    await runNewCommand(request(root, {
      hookAttachment: "plugin:guard",
      hookEvents: ["PermissionRequest"],
      newKind: "hook",
      positionalName: "Permission Policy",
    }), { interactiveSession: session });
    adapter.assertComplete();
    expect(adapter.prompts.map((prompt) => prompt.kind)).toEqual([
      "select",
      "input",
      "checkbox",
      "confirm",
    ]);
  });

  test("explicit kind, id, name, container, and presets skip matching prompts", async () => {
    const root = await workspace();
    await mkdir(join(root, ".skillset/plugins/acme"), { recursive: true });
    await writeFile(
      join(root, ".skillset/plugins/acme/skillset.yaml"),
      "skillset:\n  name: acme\n"
    );
    const { adapter, session } = scriptedSession([
      { kind: "confirm", value: false },
    ]);

    await runNewCommand(
      request(root, {
        newContainer: "acme",
        newId: "docs",
        newKind: "skill",
        newName: "Docs Expert",
        newPresets: ["minimal"],
      }),
      { interactiveSession: session }
    );

    adapter.assertComplete();
    expect(adapter.prompts.map((prompt) => prompt.kind)).toEqual(["confirm"]);
  });

  test("container discovery shares manifest validation and uses search at scale", async () => {
    const root = await workspace();
    for (let index = 0; index < 8; index += 1) {
      const name = `plugin-${index}`;
      await mkdir(join(root, ".skillset/plugins", name), { recursive: true });
      await writeFile(
        join(root, ".skillset/plugins", name, "skillset.yaml"),
        `skillset:\n  name: ${name}\n`
      );
    }
    expect(await listNewSourceContainers(root)).toHaveLength(8);
    const { adapter, session } = scriptedSession([
      { kind: "input", value: "Search Skill" },
      { kind: "search", value: "plugin-7" },
      { kind: "checkbox", value: ["minimal"] },
      { kind: "confirm", value: false },
    ]);

    await runNewCommand(request(root, { newKind: "skill" }), {
      interactiveSession: session,
    });

    adapter.assertComplete();
    expect(adapter.prompts.map((prompt) => prompt.kind)).toEqual([
      "input",
      "search",
      "checkbox",
      "confirm",
    ]);
  });

  test("workspace placement does not require a valid full build graph", async () => {
    const root = await workspace();
    await mkdir(join(root, ".skillset/plugins/demo"), { recursive: true });
    await writeFile(
      join(root, ".skillset/plugins/demo/skillset.yaml"),
      "skillset:\n  name: demo\n"
    );
    await mkdir(join(root, ".skillset/skills/broken"), { recursive: true });
    await writeFile(
      join(root, ".skillset/skills/broken/SKILL.md"),
      "---\nname: [\n---\n"
    );
    await expect(listNewSourceContainers(root)).rejects.toThrow();
    const { adapter, session } = scriptedSession([
      { kind: "input", value: "Workspace Skill" },
      { kind: "select", value: "__workspace__" },
      { kind: "checkbox", value: ["minimal"] },
      { kind: "confirm", value: false },
    ]);

    const result = await runNewCommand(request(root, { newKind: "skill" }), {
      interactiveSession: session,
    });

    adapter.assertComplete();
    expect(result).toBeUndefined();
    expect(adapter.prompts.map((prompt) => prompt.kind)).toEqual([
      "input",
      "select",
      "checkbox",
      "confirm",
    ]);
  });

  test("container discovery and explicit placement share canonical plugin validation", async () => {
    const legacyRoot = await workspace();
    await mkdir(join(legacyRoot, ".skillset/plugins/legacy"), {
      recursive: true,
    });
    await writeFile(
      join(legacyRoot, ".skillset/plugins/legacy/config.yaml"),
      "skillset:\n  name: legacy\n"
    );

    await expect(listNewSourceContainers(legacyRoot)).rejects.toThrow(
      "uses retired plugin config.yaml"
    );
    await expect(
      runNewCommand(
        request(legacyRoot, {
          newContainer: "legacy",
          newKind: "skill",
          positionalName: "Legacy Skill",
          yes: true,
        })
      )
    ).rejects.toThrow("does not exist or has no skillset.yaml");
    expect(
      await Bun.file(
        join(
          legacyRoot,
          ".skillset/plugins/legacy/skills/legacy-skill/SKILL.md"
        )
      ).exists()
    ).toBe(false);

    const malformedRoot = await workspace();
    await mkdir(join(malformedRoot, ".skillset/plugins/malformed"), {
      recursive: true,
    });
    await writeFile(
      join(malformedRoot, ".skillset/plugins/malformed/skillset.yaml"),
      "skillset: [\n"
    );

    await expect(listNewSourceContainers(malformedRoot)).rejects.toThrow();
    await expect(
      runNewCommand(
        request(malformedRoot, {
          newContainer: "malformed",
          newKind: "skill",
          positionalName: "Malformed Skill",
          yes: true,
        })
      )
    ).rejects.toThrow();
    expect(
      await Bun.file(
        join(
          malformedRoot,
          ".skillset/plugins/malformed/skills/malformed-skill/SKILL.md"
        )
      ).exists()
    ).toBe(false);
  });

  test("uninitialized workspaces fail through the existing plan error before confirmation", async () => {
    const root = await createTestFixtureRoot("skillset-new-uninitialized-");
    const { adapter, session } = scriptedSession([
      { kind: "select", value: "skill" },
      { kind: "input", value: "Fresh Skill" },
    ]);

    await expect(
      runNewCommand(request(root), { interactiveSession: session })
    ).rejects.toThrow(
      "new requires an initialized Skillset workspace; run skillset init --yes"
    );
    adapter.assertComplete();
    expect(adapter.prompts.map((prompt) => prompt.kind)).toEqual([
      "select",
      "input",
    ]);
  });

  test("cancellation stays controlled and leaves the source tree untouched", async () => {
    const root = await workspace();
    const controller = new AbortController();
    controller.abort();
    const session = createInteractiveSession({
      env: { CI: "false" },
      input: ttyInput(),
      output: ttyOutput(),
      signal: controller.signal,
    });
    if (session === undefined) throw new Error("expected interactive session");

    await expect(
      runNewCommand(request(root), { interactiveSession: session })
    ).rejects.toThrow(PromptCancelledError);
    expect(
      await Bun.file(join(root, ".skillset/skills/cancelled/SKILL.md")).exists()
    ).toBe(false);
  });

  test("Hook cancellation leaves definition and attachment sources untouched", async () => {
    const root = await workspace();
    await mkdir(join(root, ".skillset/plugins/guard"), { recursive: true });
    const configPath = join(root, ".skillset/plugins/guard/skillset.yaml");
    await writeFile(configPath, "skillset:\n  name: guard\n");
    const controller = new AbortController();
    controller.abort();
    const session = createInteractiveSession({
      env: { CI: "false" },
      input: ttyInput(),
      output: ttyOutput(),
      signal: controller.signal,
    });
    if (session === undefined) throw new Error("expected interactive session");

    await expect(
      runNewCommand(request(root, {
        newKind: "hook",
        positionalName: "Cancelled Hook",
      }), { interactiveSession: session })
    ).rejects.toThrow(PromptCancelledError);
    expect(
      await Bun.file(
        join(root, ".skillset/plugins/guard/hooks/cancelled-hook.json")
      ).exists()
    ).toBe(false);
    expect(await readFile(configPath, "utf8")).toBe(
      "skillset:\n  name: guard\n"
    );
  });

  test("JSON and yes requests bypass an injected prompt session", async () => {
    const root = await workspace();
    const { adapter, session } = scriptedSession([]);

    await runNewCommand(
      request(root, {
        jsonOutput: true,
        newKind: "skill",
        positionalName: "JSON Preview",
      }),
      { interactiveSession: session }
    );
    await runNewCommand(
      request(root, {
        newKind: "skill",
        positionalName: "Yes Write",
        yes: true,
      }),
      { interactiveSession: session }
    );

    adapter.assertComplete();
    expect(adapter.prompts).toEqual([]);
    expect(
      await Bun.file(
        join(root, ".skillset/skills/json-preview/SKILL.md")
      ).exists()
    ).toBe(false);
    expect(
      await Bun.file(join(root, ".skillset/skills/yes-write/SKILL.md")).exists()
    ).toBe(true);
  });

  test("CI and non-TTY CLI requests retain the non-interactive preview path", async () => {
    const root = await workspace();
    for (const env of [process.env, { ...process.env, CI: "true" }]) {
      const result = await runCli(
        ["new", "skill", "Piped Skill", "--root", root],
        env
      );
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toContain("write confirmation required");
      expect(result.stdout).not.toContain("Create source:");
    }
    expect(
      await Bun.file(
        join(root, ".skillset/skills/piped-skill/SKILL.md")
      ).exists()
    ).toBe(false);
  });
});

async function runCli(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>
): Promise<{ readonly exitCode: number; readonly stderr: string; readonly stdout: string }> {
  const process = Bun.spawn(
    [...skillsetCliArgv(), ...args],
    {
      env,
      stderr: "pipe",
      stdout: "pipe",
    }
  );
  const [exitCode, stdout, stderr] = await Promise.all([
    process.exited,
    new Response(process.stdout).text(),
    new Response(process.stderr).text(),
  ]);
  return { exitCode, stderr, stdout };
}
