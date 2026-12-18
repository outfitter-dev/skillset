import { describe, expect, test } from "bun:test";
import { chmod, mkdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { normalizeSkillsetFixtureFiles } from "../../../../scripts/test-helpers/skillset-config";

import {
  resolveAdaptiveHookAttachments,
  resolveAdaptiveHookAttachmentsForTarget,
  resolveEffectiveAdaptiveHookDefinition,
  type SourceAdaptiveHook,
  type SourceHookAttachment,
} from "@skillset/core";
import {
  adaptiveHookIntentIsRenderable,
  classifyAdaptiveHookIntent,
} from "../adaptive-hook-classifier";
import { buildHooksLegend } from "../hooks-legend";
import { renderBuildGraph } from "../render";
import { loadBuildGraph } from "../resolver";
import { targetNames } from "../targets";
import type { JsonRecord, JsonValue } from "../types";
import { parseMarkdown } from "../yaml";
import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { skillsetCliArgv } from "../../../../scripts/test-helpers/skillset-cli";

describe("adaptive hook attachment resolution", () => {
  test("renders the hooks legend's UserPromptSubmit event and plugin path on every target", async () => {
    const id = "UserPromptSubmit";
    const graph = await loadBuildGraph(await fixture({
      "skillset.yaml": `
skillset:
  name: hooks-legend-parity
claude: true
codex: true
cursor: true
`,
      ".skillset/plugins/demo/skillset.yaml": `
skillset:
  name: demo
hooks:
  UserPromptSubmit:
    - prompt-check
`,
      ".skillset/plugins/demo/hooks/prompt-check.json": JSON.stringify({
        events: [id],
        run: { command: "echo ok" },
      }),
    }));
    const rendered = await renderBuildGraph(graph);
    const legend = buildHooksLegend();
    for (const target of targetNames()) {
      const event = legend.events[id]?.providers[target].nativeName;
      expect(event).toBeDefined();
      const path = legend.providers[target].placement.skillsetWrites.plugin;
      expect(Object.keys(renderedJson(rendered, `plugins/demo/${path}`).hooks as JsonRecord)).toEqual([event!]);
    }
  });

  test("resolves immutable target definitions before expanding attachments", () => {
    const definition: SourceAdaptiveHook = {
      events: ["SessionStart"],
      frontmatter: {
        claude: {
          context: null,
          events: ["PreToolUse"],
          match: null,
          run: { command: "echo claude" },
        },
        context: { strategy: "toolkit" },
        events: ["SessionStart"],
        match: "base-match",
        run: { command: "echo base", env: { BASE: "1" } },
      },
      name: "session",
      scriptReferences: [],
      scope: { kind: "root" },
      sourcePath: "hooks/session.json",
    };
    const attachment = { hook: "session", scope: { kind: "plugin", pluginId: "demo" }, sourcePath: "plugins/demo/skillset.yaml" } satisfies SourceHookAttachment;

    const effective = resolveEffectiveAdaptiveHookDefinition(definition, "claude");
    expect(effective).toEqual({
      events: ["PreToolUse"],
      run: { command: "echo claude" },
      target: "claude",
    });
    expect(Object.isFrozen(effective)).toBe(true);
    expect(Object.isFrozen(effective.events)).toBe(true);
    expect(Object.isFrozen(effective.run)).toBe(true);
    expect(resolveAdaptiveHookAttachmentsForTarget([definition], [attachment], "claude").resolved).toEqual([
      expect.objectContaining({ event: "PreToolUse", target: "claude" }),
    ]);
    expect(resolveAdaptiveHookAttachmentsForTarget([definition], [attachment], "codex").resolved).toEqual([
      expect.objectContaining({ event: "SessionStart", target: "codex" }),
    ]);
  });

  test("deep-clones and freezes effective structured values", () => {
    const definition: SourceAdaptiveHook = {
      events: ["Stop"],
      frontmatter: {
        context: { env: ["provider"], strategy: "inline" },
        events: ["Stop"],
        match: { tool: ["Bash"] },
        run: { args: ["--base"], command: "echo base", env: { BASE: "1" } },
      },
      name: "deep",
      scriptReferences: [],
      scope: { kind: "root" },
      sourcePath: "hooks/deep.json",
    };
    const effective = resolveEffectiveAdaptiveHookDefinition(definition, "codex");
    const sourceMatch = definition.frontmatter.match as JsonRecord;
    const sourceContext = definition.frontmatter.context as JsonRecord;
    const sourceRun = definition.frontmatter.run as JsonRecord;

    (sourceMatch.tool as JsonValue[]).push("Write");
    (sourceContext.env as JsonValue[]).push("hook.event");
    (sourceRun.args as JsonValue[]).push("--mutated");

    expect(effective.match).toEqual({ tool: ["Bash"] });
    expect(effective.context).toEqual({ env: ["provider"], strategy: "inline" });
    expect(effective.run).toEqual({ args: ["--base"], command: "echo base", env: { BASE: "1" } });
    expect(Object.isFrozen(effective.match)).toBe(true);
    expect(Object.isFrozen((effective.match as JsonRecord).tool)).toBe(true);
    expect(Object.isFrozen(effective.context)).toBe(true);
    expect(Object.isFrozen((effective.context as JsonRecord).env)).toBe(true);
    expect(Object.isFrozen(effective.run)).toBe(true);
    expect(Object.isFrozen((effective.run.args as JsonValue[]))).toBe(true);
    expect(Object.isFrozen(effective.run.env)).toBe(true);
  });

  test("resolves nearest definitions and expands auto attachments", () => {
    const root = hook("shared", ["SessionStart"], { kind: "root" }, "root/hooks/shared.json");
    const plugin = hook("shared", ["Stop"], { kind: "plugin", pluginId: "demo" }, "plugins/demo/hooks/shared.json");
    const skill = hook("shared", ["PreToolUse"], { kind: "skill", pluginId: "demo", skillId: "writer" }, "plugins/demo/skills/writer/hooks/shared.json");
    const attachments: SourceHookAttachment[] = [
      { event: "PreToolUse", hook: "shared", scope: { kind: "skill", pluginId: "demo", skillId: "writer" }, sourcePath: "plugins/demo/skills/writer/SKILL.md" },
      { hook: "shared", scope: { kind: "plugin", pluginId: "demo" }, sourcePath: "plugins/demo/skillset.yaml" },
      { hook: "shared", scope: { kind: "agent", agentId: "helper" }, sourcePath: "agents/helper.md" },
    ];

    const resolution = resolveAdaptiveHookAttachments([root, plugin, skill], attachments);
    expect(resolution.issues).toEqual([]);
    expect(resolution.resolved.map((item) => `${item.definition.sourcePath}:${item.event}`)).toEqual([
      "root/hooks/shared.json:SessionStart",
      "plugins/demo/skills/writer/hooks/shared.json:PreToolUse",
      "plugins/demo/hooks/shared.json:Stop",
    ]);
  });

  test("reports missing, broadening, ambiguous, and duplicate attachment problems", () => {
    const root = hook("shared", ["SessionStart"], { kind: "root" }, "hooks/shared.json");
    const duplicateRoot = hook("shared", ["Stop"], { kind: "root" }, "hooks/shared-again.json");
    const attachment = { event: "PreToolUse", hook: "shared", scope: { kind: "agent", agentId: "helper" }, sourcePath: "agents/helper.md" } satisfies SourceHookAttachment;
    const missing = { event: "Stop", hook: "missing", scope: { kind: "agent", agentId: "helper" }, sourcePath: "agents/helper.md" } satisfies SourceHookAttachment;

    expect(resolveAdaptiveHookAttachments([root, duplicateRoot], [attachment, missing]).issues.map((issue) => issue.code)).toEqual([
      "adaptive-hook-attachment-ambiguous",
      "adaptive-hook-attachment-missing",
      "adaptive-hook-duplicate-name",
    ]);
    expect(resolveAdaptiveHookAttachments([root], [attachment]).issues).toContainEqual(expect.objectContaining({
      code: "adaptive-hook-attachment-event",
    }));
  });
});

describe("adaptive hook graph loading", () => {
  test("preserves every canonical attachment provider in author order", async () => {
    const providers = [...targetNames()].reverse();
    const graph = await loadBuildGraph(await fixture({
      "skillset.yaml": `
skillset:
  name: adaptive-hook-provider-order
claude: true
codex: true
cursor: true
`,
      ".skillset/plugins/demo/skillset.yaml": `
skillset:
  name: demo
hooks:
  Stop:
    - hook: shell-policy
      providers: [${providers.join(", ")}]
`,
      ".skillset/plugins/demo/hooks/shell-policy.json": JSON.stringify({
        events: ["Stop"],
        run: { command: "echo ok" },
      }),
    }));

    expect(graph.hookAttachments).toContainEqual(expect.objectContaining({
      hook: "shell-policy",
      providers,
    }));
  });

  test("keeps Cursor-only attachments scoped through rendering", async () => {
    const graph = await loadBuildGraph(await fixture({
      "skillset.yaml": `
skillset:
  name: adaptive-hook-cursor-provider
claude: true
codex: true
cursor: true
`,
      ".skillset/plugins/demo/skillset.yaml": `
skillset:
  name: demo
hooks:
  Stop:
    - hook: shell-policy
      providers: [cursor]
`,
      ".skillset/plugins/demo/hooks/shell-policy.json": JSON.stringify({
        events: ["Stop"],
        run: { command: "echo ok" },
      }),
    }));

    expect(graph.hookAttachments).toContainEqual(expect.objectContaining({
      hook: "shell-policy",
      providers: ["cursor"],
    }));
    const resolution = resolveAdaptiveHookAttachments(graph.adaptiveHooks, graph.hookAttachments);
    expect(resolution.issues).toEqual([]);
    const classification = classifyAdaptiveHookIntent(resolution.resolved[0]!, "cursor", "plugin");
    expect(classification).toEqual(expect.objectContaining({
      reason: "Adaptive hook shell-policy is scoped to cursor.",
      status: "provider-scoped-adaptive",
      target: "cursor",
    }));
    expect(adaptiveHookIntentIsRenderable(classification)).toBe(true);
    const hookOutputs = (await renderBuildGraph(graph))
      .map((file) => file.path)
      .filter((path) => path.endsWith("hooks.json"));
    expect(hookOutputs).toEqual(["plugins/demo/.cursor-plugin/hooks.json"]);
  });

  test("rejects invalid plugin attachment providers through schema diagnostics", async () => {
    await expect(loadBuildGraph(await fixture({
      "skillset.yaml": `
skillset:
  name: adaptive-hook-invalid-provider
claude: true
codex: true
cursor: true
`,
      ".skillset/plugins/demo/skillset.yaml": `
skillset:
  name: demo
hooks:
  Stop:
    - hook: shell-policy
      providers: [bad]
`,
      ".skillset/plugins/demo/hooks/shell-policy.json": JSON.stringify({
        events: ["Stop"],
        run: { command: "echo ok" },
      }),
    }))).rejects.toMatchObject({
      code: "plugin-manifest-invalid",
      featureId: "plugin-manifests",
      message: expect.stringContaining("hook attachment providers entries must be claude, codex, or cursor"),
    });
  });

  test("loads root, plugin, and skill-local definitions plus frontmatter attachments", async () => {
    const graph = await loadBuildGraph(await fixture({
      "skillset.yaml": `
skillset:
  name: adaptive-hook-graph
claude: true
codex: false
`,
      ".skillset/hooks/session.json": JSON.stringify({ events: ["SessionStart"], run: { command: "node ./session.js" } }),
      ".skillset/plugins/demo/skillset.yaml": `
skillset:
  name: demo
hooks:
  Stop:
    - shell
`,
      ".skillset/plugins/demo/hooks/shell.json": JSON.stringify({ events: ["Stop"], run: { command: "node ./shell.js" } }),
      ".skillset/plugins/demo/skills/writer/SKILL.md": `
---
name: writer
description: Demo writer.
hooks:
  PreToolUse:
    - local-shell
  Stop:
    - shell
  auto:
    - session
---

Body.
`,
      ".skillset/plugins/demo/skills/writer/hooks/local-shell.json": JSON.stringify({ events: ["PreToolUse"], run: { command: "node ./local.js" } }),
    }));

    expect(graph.adaptiveHooks.map((hook) => hook.name)).toEqual(["session", "shell", "local-shell"]);
    expect(graph.hookAttachments.map((attachment) => `${attachment.event ?? "auto"}:${attachment.hook}`)).toEqual([
      "Stop:shell",
      "PreToolUse:local-shell",
      "Stop:shell",
      "auto:session",
    ]);
  });

  test("loads project-agent local hook definitions from a sibling hook directory", async () => {
    const graph = await loadBuildGraph(await fixture({
      "skillset.yaml": `
skillset:
  name: adaptive-agent-hooks
claude: true
codex: false
`,
      ".skillset/subagents/helper.md": `
---
description: Demo helper.
hooks:
  SessionStart:
    - helper-session
---

Body.
`,
      ".skillset/subagents/helper/hooks/helper-session.json": JSON.stringify({ events: ["SessionStart"], run: { command: "node ./session.js" } }),
    }));

    expect(graph.adaptiveHooks.map((hook) => `${hook.scope.kind}:${hook.name}`)).toEqual(["agent:helper-session"]);
    expect(graph.hookAttachments.map((attachment) => `${attachment.scope.kind}:${attachment.event}:${attachment.hook}`)).toEqual(["agent:SessionStart:helper-session"]);
  });

  test("rejects unresolved hook attachments while loading the graph", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: adaptive-hook-missing
claude: true
codex: false
`,
      ".skillset/skills/demo/SKILL.md": `
---
name: demo
description: Demo skill.
hooks:
  PreToolUse:
    - missing
---

Body.
`,
    });

    await expect(loadBuildGraph(root)).rejects.toThrow("adaptive hook attachment references missing hook missing");
  });

  test("accepts explicit override-only attachment events for their eligible target", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: adaptive-hook-effective-event
claude: false
codex: false
cursor: true
`,
      ".skillset/plugins/demo/skillset.yaml": `
skillset:
  name: demo
hooks:
  workspaceOpen:
    - hook: session
      providers: [cursor]
`,
      ".skillset/plugins/demo/hooks/session.json": JSON.stringify({
        cursor: { events: ["workspaceOpen"] },
        events: ["SessionStart"],
        providers: ["cursor"],
        run: { command: "echo session" },
      }),
    });

    const graph = await loadBuildGraph(root);
    expect(resolveAdaptiveHookAttachmentsForTarget(graph.adaptiveHooks, graph.hookAttachments, "cursor").resolved).toEqual([
      expect.objectContaining({ event: "workspaceOpen", target: "cursor" }),
    ]);
  });

  test("ignores disabled target overrides while validating attachment events", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: adaptive-hook-disabled-override
claude: true
codex: false
cursor: true
`,
      ".skillset/plugins/demo/skillset.yaml": `
skillset:
  name: demo
cursor: false
hooks:
  SessionStart:
    - session
`,
      ".skillset/plugins/demo/hooks/session.json": JSON.stringify({
        cursor: { events: ["workspaceOpen"] },
        events: ["SessionStart"],
        run: { command: "echo session" },
      }),
    });

    await expect(loadBuildGraph(root)).resolves.toEqual(expect.objectContaining({
      hookAttachments: [expect.objectContaining({ event: "SessionStart", hook: "session" })],
    }));
  });

  test("rejects attachment events absent from the eligible effective definition", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: adaptive-hook-effective-event-rejection
claude: false
codex: false
cursor: true
`,
      ".skillset/plugins/demo/skillset.yaml": `
skillset:
  name: demo
hooks:
  SessionStart:
    - hook: session
      providers: [cursor]
`,
      ".skillset/plugins/demo/hooks/session.json": JSON.stringify({
        cursor: { events: ["workspaceOpen"] },
        events: ["SessionStart"],
        providers: ["cursor"],
        run: { command: "echo session" },
      }),
    });

    await expect(loadBuildGraph(root)).rejects.toThrow("uses event SessionStart, but the hook declares workspaceOpen");
  });

  test("resolves hook-local and shared script references", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: adaptive-hook-scripts
claude: true
codex: false
`,
      ".skillset/hooks/session.json": JSON.stringify({ events: ["SessionStart"], run: { script: "{{scripts.dir}}/session.js" } }),
      ".skillset/scripts/session.js": "process.exit(0);\n",
      ".skillset/plugins/demo/skillset.yaml": `
skillset:
  name: demo
`,
      ".skillset/plugins/demo/hooks/shell/hook.json": JSON.stringify({ events: ["PreToolUse"], run: { script: "./check.js" } }),
      ".skillset/plugins/demo/hooks/shell/check.js": "process.exit(0);\n",
    });
    const graph = await loadBuildGraph(root);

    expect(graph.adaptiveHooks.flatMap((hook) =>
      hook.scriptReferences.map((reference) => `${hook.name}:${reference.kind}:${reference.runtimePath}:${relative(root, reference.sourcePath)}`)
    )).toEqual([
      "session:scripts-dir:{{scripts.dir}}/session.js:.skillset/scripts/session.js",
      "shell:hook-local:./check.js:.skillset/plugins/demo/hooks/shell/check.js",
    ]);
  });

  test("discovers and validates scripts from effective provider runs", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: adaptive-hook-provider-script
claude: true
codex: false
cursor: false
`,
      ".skillset/hooks/session/hook.json": JSON.stringify({
        claude: { run: { script: "./claude.js" } },
        events: ["SessionStart"],
        run: { script: "./base.js" },
      }),
      ".skillset/hooks/session/claude.js": "process.exit(0);\n",
      ".skillset/skills/demo/SKILL.md": `
---
name: demo
description: Demo skill.
---

Body.
`,
    });
    const graph = await loadBuildGraph(root);

    expect(graph.adaptiveHooks[0]?.scriptReferences.map((reference) => reference.reference)).toEqual(["./claude.js"]);
  });

  test("rejects missing hook script references", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: adaptive-hook-missing-script
claude: true
codex: false
`,
      ".skillset/plugins/demo/skillset.yaml": `
skillset:
  name: demo
`,
      ".skillset/plugins/demo/hooks/shell/hook.json": JSON.stringify({ events: ["PreToolUse"], run: { script: "./missing.js" } }),
    });

    await expect(loadBuildGraph(root)).rejects.toThrow("adaptive hook run.script ./missing.js does not resolve to an existing source file");
  });

  test("rejects hook-local script references from flat hook units", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: adaptive-hook-flat-script
claude: true
codex: false
`,
      ".skillset/plugins/demo/skillset.yaml": `
skillset:
  name: demo
`,
      ".skillset/plugins/demo/hooks/shell.json": JSON.stringify({ events: ["PreToolUse"], run: { script: "./check.js" } }),
      ".skillset/plugins/demo/hooks/check.js": "process.exit(0);\n",
    });

    await expect(loadBuildGraph(root)).rejects.toThrow("hook-local scripts require a directory hook unit");
  });

  test("omits adaptive plugin hooks with render fields that are not supported yet", async () => {
    const graph = await loadBuildGraph(await fixture({
      "skillset.yaml": `
skillset:
  name: adaptive-hook-unsupported-render-fields
claude: true
codex: false
`,
      ".skillset/plugins/demo/skillset.yaml": `
skillset:
  name: demo
hooks:
  Stop:
    - shell-policy
`,
      ".skillset/plugins/demo/hooks/shell-policy.json": JSON.stringify({
        claude: { run: { args: ["--check"], command: "echo ok" } },
        events: ["Stop"],
        run: { command: "echo ok" },
      }),
    }));

    const rendered = await renderBuildGraph(graph);
    expect(rendered.map((file) => file.path)).toContain("plugins/demo/.cursor-plugin/hooks.json");
  });

  test("renders definition hook status when an attachment does not override it", async () => {
    const graph = await loadBuildGraph(await fixture({
      "skillset.yaml": `
skillset:
  name: adaptive-hook-definition-status
claude: true
codex: false
cursor: false
`,
      ".skillset/plugins/demo/skillset.yaml": `
skillset:
  name: demo
hooks:
  PreToolUse:
    - hook: shell-policy
`,
      ".skillset/plugins/demo/hooks/shell-policy.json": JSON.stringify({
        events: ["PreToolUse"],
        run: { command: "echo ok" },
        status: "Checking the definition",
      }),
    }));

    const rendered = await renderBuildGraph(graph);
    expect(renderedJson(rendered, "plugins/demo/hooks/hooks.json")).toEqual({
      hooks: {
        PreToolUse: [{
          hooks: [{ command: "echo ok", statusMessage: "Checking the definition", type: "command" }],
        }],
      },
    });
  });

  test("renders a live closed-value regex matcher unchanged for a plugin", async () => {
    const graph = await loadBuildGraph(await fixture({
      ".skillset/plugins/demo/hooks/session-end.json": JSON.stringify({
        events: ["SessionEnd"],
        run: { command: "echo end" },
      }),
      ".skillset/plugins/demo/skillset.yaml": `
skillset:
  name: demo
hooks:
  SessionEnd:
    - hook: session-end
      match: ^other$
`,
      "skillset.yaml": `
skillset:
  name: adaptive-hook-live-closed-matcher
claude: false
codex: true
cursor: false
`,
    }));

    expect(renderedJson(await renderBuildGraph(graph), "plugins/demo/hooks/hooks.json")).toEqual({
      hooks: {
        SessionEnd: [{
          hooks: [{ command: "echo end", type: "command" }],
          matcher: "^other$",
        }],
      },
    });
  });

  test("renders current Claude closed-value matchers unchanged for a plugin", async () => {
    const graph = await loadBuildGraph(await fixture({
      ".skillset/plugins/demo/hooks/session-start.json": JSON.stringify({
        events: ["SessionStart"],
        run: { command: "echo start" },
      }),
      ".skillset/plugins/demo/hooks/stop-failure.json": JSON.stringify({
        events: ["StopFailure"],
        run: { command: "echo failure" },
      }),
      ".skillset/plugins/demo/skillset.yaml": `
skillset:
  name: demo
hooks:
  SessionStart:
    - hook: session-start
      match: fork
  StopFailure:
    - hook: stop-failure
      match: rate-limit|rate
`,
      "skillset.yaml": `
skillset:
  name: adaptive-hook-current-claude-matchers
claude: true
codex: false
cursor: false
`,
    }));

    expect(renderedJson(await renderBuildGraph(graph), "plugins/demo/hooks/hooks.json")).toEqual({
      hooks: {
        SessionStart: [{
          hooks: [{ command: "echo start", type: "command" }],
          matcher: "fork",
        }],
        StopFailure: [{
          hooks: [{ command: "echo failure", type: "command" }],
          matcher: "rate-limit|rate",
        }],
      },
    });
  });

  test("renders new Claude plugin events and rejects unsupported native handlers", async () => {
    const config = "compile:\n  targets: [claude]";
    const events = ["DirectoryAdded", "Interrupt", "PreModelSwitch", "PostModelSwitch", "PreSkillShellCommand"];
    const graph = await loadBuildGraph(await fixture({
      ".skillset/plugins/demo/hooks/observe.json": JSON.stringify({ events, run: { command: "echo observed" } }),
      ".skillset/plugins/demo/skillset.yaml": "skillset:\n  name: demo\nhooks:\n  auto: [observe]",
      "skillset.yaml": config,
    }));
    const rendered = renderedJson(await renderBuildGraph(graph), "plugins/demo/hooks/hooks.json");
    expect(Object.keys(rendered.hooks as JsonRecord).toSorted()).toEqual(events.toSorted());

    const native = await loadBuildGraph(await fixture({
      ".skillset/plugins/demo/hooks/hooks.json": JSON.stringify({
        hooks: { PreSkillShellCommand: [{ hooks: [{ prompt: "Check.", type: "prompt" }] }] },
      }),
      ".skillset/plugins/demo/skillset.yaml": "skillset:\n  name: demo",
      "skillset.yaml": config,
    }));
    await expect(renderBuildGraph(native)).rejects.toThrow("only runs type: command, type: http, type: mcp_tool");
  });

  test("shared native hooks cannot silently drop a provider's Interrupt filter", async () => {
    const render = async (targets: string[], matcher?: string, config = "") => {
      const group = {
        hooks: [{ command: "echo interrupt", type: "command" }],
        ...(matcher === undefined ? {} : { matcher }),
      };
      const source = { hooks: { Interrupt: [group] } };
      const graph = await loadBuildGraph(await fixture({
        ".skillset/plugins/demo/hooks/hooks.json": JSON.stringify(source),
        ".skillset/plugins/demo/skillset.yaml": "skillset:\n  name: demo",
        "skillset.yaml": `compile:\n  targets: [${targets.join(", ")}]\n${config}`,
      }));
      const rendered = await renderBuildGraph(graph);
      expect(renderedJson(rendered, "plugins/demo/hooks/hooks.json")).toEqual(source);
    };
    await render(["claude"], "system");
    await render(["codex"], "system");
    await render(["claude", "codex"]);
    await render(["claude", "codex"], "*");
    await render(["claude", "codex"], "session|system|user");
    await render(["claude", "codex"], "system", "codex:\n  plugins: false");
    for (const matcher of ["system", "s[ey]stem"]) {
      await expect(render(["claude", "codex"], matcher)).rejects.toThrow(
        "Codex ignores the Interrupt matcher"
      );
    }
  });

  test("preserves a dead matcher in provider-native passthrough", async () => {
    const source = {
      hooks: {
        SessionEnd: [{
          hooks: [{ command: "echo native", type: "command" }],
          matcher: "logout",
        }],
      },
    };
    const graph = await loadBuildGraph(await fixture({
      ".skillset/plugins/demo/hooks/hooks.json": JSON.stringify(source),
      ".skillset/plugins/demo/skillset.yaml": `
skillset:
  name: demo
`,
      "skillset.yaml": `
skillset:
  name: native-hook-dead-matcher
claude: false
codex: true
cursor: false
`,
    }));

    expect(renderedJson(await renderBuildGraph(graph), "plugins/demo/hooks/hooks.json")).toEqual(source);
  });

  test("preserves fractional Claude native hook timeouts and keeps Codex integer-only", async () => {
    const source = {
      hooks: {
        PreToolUse: [{
          hooks: [{ command: "echo native", timeout: 0.5, type: "command" }],
        }],
      },
    };
    const render = async (target: "claude" | "codex") => {
      const graph = await loadBuildGraph(await fixture({
        ".skillset/plugins/demo/hooks/hooks.json": JSON.stringify(source),
        ".skillset/plugins/demo/skillset.yaml": "skillset:\n  name: demo",
        "skillset.yaml": `compile:\n  targets: [${target}]`,
      }));
      return renderBuildGraph(graph);
    };

    expect(renderedJson(await render("claude"), "plugins/demo/hooks/hooks.json")).toEqual(source);
    await expect(render("codex")).rejects.toThrow(/positive integer timeout/iu);
  });

  test("rejects plugin adaptive hook run.env keys that cannot render as shell assignments", async () => {
    const graph = await loadBuildGraph(await fixture({
      "skillset.yaml": `
skillset:
  name: adaptive-hook-env-key
claude: true
codex: false
`,
      ".skillset/plugins/demo/skillset.yaml": `
skillset:
  name: demo
hooks:
  Stop:
    - shell-policy
`,
      ".skillset/plugins/demo/hooks/shell-policy.json": JSON.stringify({
        events: ["Stop"],
        run: { command: "echo ok", env: { "BAD-NAME": "1" } },
      }),
    }));

    await expect(renderBuildGraph(graph)).rejects.toThrow("run.env key BAD-NAME is not a valid shell environment variable name");
  });

  test("preserves the pinned Cursor native hook fixture and documented flat handler fields", async () => {
    // https://github.com/cursor/plugins/blob/e87eaecc7bd3a06160035b5bc1a76d8cd695273a/ralph-loop/hooks/hooks.json
    const pinnedRalphLoopHooks = {
      version: 1,
      hooks: {
        afterAgentResponse: [{ command: "./hooks/capture-response.sh" }],
        stop: [{ command: "./hooks/stop-hook.sh", loop_limit: null }],
      },
    };
    const graph = await loadBuildGraph(await fixture({
      "skillset.yaml": `
skillset:
  name: cursor-native-hook-input
claude: false
codex: false
cursor: true
`,
      ".skillset/plugins/demo/skillset.yaml": `
skillset:
  name: demo
`,
      ".skillset/plugins/demo/hooks/hooks.json": JSON.stringify({
        ...pinnedRalphLoopHooks,
        hooks: {
          ...pinnedRalphLoopHooks.hooks,
          beforeShellExecution: [{
            command: "./hooks/check-shell.sh",
            failClosed: true,
            matcher: "curl|wget",
            timeout: 10,
          }],
          beforeSubmitPrompt: [{
            model: "fast",
            prompt: "Allow only read-only network inspection: $ARGUMENTS",
            timeout: 10,
            type: "prompt",
          }],
        },
      }),
    }));

    const rendered = renderedJson(
      await renderBuildGraph(graph),
      "plugins/demo/.cursor-plugin/hooks.json"
    );
    expect(rendered).toMatchObject(pinnedRalphLoopHooks);
    expect(rendered).toEqual({
      version: 1,
      hooks: {
        afterAgentResponse: [{ command: "./hooks/capture-response.sh" }],
        beforeShellExecution: [{
          command: "./hooks/check-shell.sh",
          failClosed: true,
          matcher: "curl|wget",
          timeout: 10,
        }],
        beforeSubmitPrompt: [{
          model: "fast",
          prompt: "Allow only read-only network inspection: $ARGUMENTS",
          timeout: 10,
          type: "prompt",
        }],
        stop: [{ command: "./hooks/stop-hook.sh", loop_limit: null }],
      },
    });
  });

  test("rejects malformed flat Cursor handlers instead of bypassing validation", async () => {
    const invalidCases = [
      {
        hooks: { stop: [{ command: "echo bypass", type: "http" }] },
        message: "Cursor only runs type: command, type: prompt hook handlers for this event",
      },
      {
        hooks: { stop: [{ type: "command" }] },
        message: "command handler for stop requires a string command field",
      },
      {
        hooks: { afterAgentResponse: [{ command: "echo ok", loop_limit: null }] },
        message: "documents it only for stop and subagentStop",
      },
      {
        hooks: { workspaceOpen: [{ prompt: "Inspect $ARGUMENTS", type: "prompt" }] },
        message: "Cursor only runs type: command hook handlers for this event",
      },
      {
        hooks: { stop: [{ command: "echo ok", mystery: true }] },
        message: "uses unsupported field mystery on a flat command handler",
      },
    ];

    for (const [index, invalid] of invalidCases.entries()) {
      const graph = await loadBuildGraph(await fixture({
        "skillset.yaml": `
skillset:
  name: cursor-invalid-flat-hook-${index}
claude: false
codex: false
cursor: true
`,
        ".skillset/plugins/demo/skillset.yaml": `
skillset:
  name: demo
`,
        ".skillset/plugins/demo/hooks/hooks.json": JSON.stringify({
          version: 1,
          hooks: invalid.hooks,
        }),
      }));

      await expect(renderBuildGraph(graph)).rejects.toThrow(invalid.message);
    }
  });

  test("renders Claude skill and project-agent adaptive hooks into frontmatter", async () => {
    const graph = await loadBuildGraph(await fixture({
      "skillset.yaml": `
skillset:
  name: adaptive-hook-frontmatter-render
claude: true
codex: false
`,
      ".skillset/skills/writer/SKILL.md": `
---
name: writer
description: Demo writer.
hooks:
  PreToolUse:
    - hook: local-shell
      match: Bash
      status: Checking skill shell
---

Body.
`,
      ".skillset/skills/writer/hooks/local-shell.json": JSON.stringify({
        events: ["PreToolUse"],
        run: { command: "echo skill" },
      }),
      ".skillset/subagents/helper.md": `
---
description: Demo helper.
hooks:
  Stop:
    - hook: local-stop
      status: Checking agent stop
---

Body.
`,
      ".skillset/subagents/helper/hooks/local-stop.json": JSON.stringify({
        events: ["Stop"],
        run: { command: "echo agent" },
      }),
    }));

    const rendered = await renderBuildGraph(graph);
    const skillFrontmatter = renderedMarkdown(rendered, ".claude/skills/writer/SKILL.md").frontmatter;
    const agentFrontmatter = renderedMarkdown(rendered, ".claude/agents/helper.md").frontmatter;

    expect(skillFrontmatter.hooks).toEqual({
      PreToolUse: [{
        hooks: [{ command: "echo skill", statusMessage: "Checking skill shell", type: "command" }],
        matcher: "Bash",
      }],
    });
    expect(agentFrontmatter.hooks).toEqual({
      Stop: [{
        hooks: [{ command: "echo agent", statusMessage: "Checking agent stop", type: "command" }],
      }],
    });
  });

  test("renders target-effective Claude frontmatter hook definitions", async () => {
    const graph = await loadBuildGraph(await fixture({
      "skillset.yaml": `
skillset:
  name: adaptive-hook-frontmatter-effective-render
claude: true
codex: false
cursor: false
`,
      ".skillset/skills/writer/SKILL.md": `
---
name: writer
description: Demo writer.
hooks:
  auto:
    - local-shell
---

Body.
`,
      ".skillset/skills/writer/hooks/local-shell.json": JSON.stringify({
        claude: { context: null, match: null, run: { command: "echo skill override" } },
        context: { env: ["provider"], strategy: "inline" },
        events: ["PreToolUse"],
        match: "Bash",
        run: { command: "echo skill base" },
      }),
      ".skillset/subagents/helper.md": `
---
description: Demo helper.
hooks:
  auto:
    - local-stop
---

Body.
`,
      ".skillset/subagents/helper/hooks/local-stop.json": JSON.stringify({
        claude: { context: null, match: null, run: { command: "echo agent override" } },
        context: { env: ["provider"], strategy: "inline" },
        events: ["Stop"],
        match: "base-match",
        run: { command: "echo agent base" },
      }),
    }));

    const rendered = await renderBuildGraph(graph);
    const skillFrontmatter = renderedMarkdown(rendered, ".claude/skills/writer/SKILL.md").frontmatter;
    const agentFrontmatter = renderedMarkdown(rendered, ".claude/agents/helper.md").frontmatter;

    expect(skillFrontmatter.hooks).toEqual({
      PreToolUse: [{ hooks: [{ command: "echo skill override", type: "command" }] }],
    });
    expect(agentFrontmatter.hooks).toEqual({
      Stop: [{ hooks: [{ command: "echo agent override", type: "command" }] }],
    });
  });

  test("renders inline hook context for Claude frontmatter adaptive hooks", async () => {
    const graph = await loadBuildGraph(await fixture({
      "skillset.yaml": `
skillset:
  name: adaptive-hook-frontmatter-context
claude: true
codex: false
`,
      ".skillset/skills/writer/SKILL.md": `
---
name: writer
description: Demo writer.
hooks:
  Stop:
    - local-stop
---

Body.
`,
      ".skillset/skills/writer/hooks/local-stop.json": JSON.stringify({
        context: {
          env: ["provider", "hook.event"],
          strategy: "inline",
        },
        events: ["Stop"],
        run: { command: "echo skill" },
      }),
    }));

    const rendered = await renderBuildGraph(graph);
    const skillFrontmatter = renderedMarkdown(rendered, ".claude/skills/writer/SKILL.md").frontmatter;

    expect(skillFrontmatter.hooks).toEqual({
      Stop: [{
        hooks: [{
          command: "SKILLSET_PROVIDER=claude SKILLSET_HOOK_EVENT=Stop echo skill",
          type: "command",
        }],
      }],
    });
  });

  test("renders toolkit hook context for Claude frontmatter adaptive hooks", async () => {
    const graph = await loadBuildGraph(await fixture({
      "skillset.yaml": `
skillset:
  name: adaptive-hook-frontmatter-toolkit-context
claude: true
codex: false
`,
      ".skillset/skills/writer/SKILL.md": `
---
name: writer
description: Demo writer.
hooks:
  Stop:
    - local-stop
---

Body.
`,
      ".skillset/skills/writer/hooks/local-stop.json": JSON.stringify({
        context: {
          env: ["provider", "hook.event"],
          strategy: "toolkit",
        },
        events: ["Stop"],
        run: { command: "echo skill" },
      }),
    }));

    const rendered = await renderBuildGraph(graph);
    const skillFrontmatter = renderedMarkdown(rendered, ".claude/skills/writer/SKILL.md").frontmatter;

    expect(skillFrontmatter.hooks).toEqual({
      Stop: [{
        hooks: [{
          command: 'eval "$(SKILLSET_PROVIDER=claude SKILLSET_HOOK_EVENT=Stop skillset hooks context --event Stop --format env --context-fields \'provider,hook.event\')" && echo skill',
          type: "command",
        }],
      }],
    });
  });

  test("omits frontmatter adaptive hook scripts without stable path proof", async () => {
    const graph = await loadBuildGraph(await fixture({
      "skillset.yaml": `
skillset:
  name: adaptive-hook-frontmatter-script
claude: true
codex: false
`,
      ".skillset/skills/writer/SKILL.md": `
---
name: writer
description: Demo writer.
hooks:
  Stop:
    - local-stop
---

Body.
`,
      ".skillset/skills/writer/hooks/local-stop/hook.json": JSON.stringify({
        events: ["Stop"],
        run: { script: "./stop.sh" },
      }),
      ".skillset/skills/writer/hooks/local-stop/stop.sh": "#!/bin/sh\nexit 0\n",
    }));

    const rendered = await renderBuildGraph(graph);
    const skillFrontmatter = renderedMarkdown(rendered, ".claude/skills/writer/SKILL.md").frontmatter;
    expect(skillFrontmatter.hooks).toBeUndefined();
  });

  test("rejects adaptive plugin hook output colliding with native hooks aggregate", async () => {
    await expect(loadBuildGraph(await fixture({
      "skillset.yaml": `
skillset:
  name: adaptive-hook-collision
claude: true
codex: false
`,
      ".skillset/plugins/demo/skillset.yaml": `
skillset:
  name: demo
hooks:
  Stop:
    - shell-policy
`,
      ".skillset/plugins/demo/hooks/hooks.json": JSON.stringify({ hooks: { Stop: [] } }),
      ".skillset/plugins/demo/hooks/shell-policy.json": JSON.stringify({ events: ["Stop"], run: { command: "echo ok" } }),
    }))).rejects.toThrow("native aggregate source and cannot be combined with adaptive hook units");
  });
});

function hook(
  name: string,
  events: readonly string[],
  scope: SourceAdaptiveHook["scope"],
  sourcePath: string
): SourceAdaptiveHook {
  return {
    events,
    frontmatter: { events: [...events], run: { command: "node ./hook.js" } },
    name,
    scriptReferences: [],
    scope,
    sourcePath,
  };
}

async function fixture(files: Record<string, string>): Promise<string> {
  const root = await createTestFixtureRoot("skillset-adaptive-hooks-");
  for (const [path, content] of Object.entries(normalizeSkillsetFixtureFiles(files))) {
    await Bun.write(join(root, path), `${content.trim()}\n`);
  }
  return root;
}

function renderedJson(files: readonly { readonly content: Uint8Array; readonly path: string }[], path: string): JsonRecord {
  const file = files.find((candidate) => candidate.path === path);
  expect(file).toBeDefined();
  return JSON.parse(new TextDecoder().decode(file?.content)) as JsonRecord;
}

function renderedMarkdown(files: readonly { readonly content: Uint8Array; readonly path: string }[], path: string) {
  const file = files.find((candidate) => candidate.path === path);
  expect(file).toBeDefined();
  return parseMarkdown(new TextDecoder().decode(file?.content), path);
}

async function runGeneratedHookCommand(
  command: string,
  providerEnv: Record<string, string> = {},
  payload = "payload"
): Promise<{
  readonly exitCode: number;
  readonly stderr: string;
  readonly stdout: string;
}> {
  const root = await createTestFixtureRoot("skillset-generated-hook-");
  const binDir = join(root, "bin");
  await mkdir(binDir);
  const shim = join(binDir, "skillset");
  await Bun.write(
    shim,
    `#!/bin/sh\nexec ${skillsetCliArgv().map(shellQuote).join(" ")} "$@"\n`
  );
  await chmod(shim, 0o755);
  const proc = Bun.spawn({
    cmd: ["/bin/sh", "-c", `printf %s ${shellQuote(payload)} | (${command})`],
    cwd: root,
    env: {
      HOME: process.env.HOME ?? "",
      PATH: `${binDir}:${process.env.PATH ?? ""}`,
      TMPDIR: process.env.TMPDIR ?? "/tmp",
      ...providerEnv,
    },
    stderr: "pipe",
    stdout: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stderr, stdout };
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\"'\"'")}'`;
}
