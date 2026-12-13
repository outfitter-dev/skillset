/* eslint-disable func-style, no-await-in-loop, no-bitwise, no-use-before-define, sort-keys -- Fixture setup stays adjacent to each rename scenario. */
/* eslint-disable unicorn/import-style, unicorn/no-await-expression-member -- Named path helpers keep fixture assertions compact. */

import { describe, expect, test } from "bun:test";
import {
  access,
  chmod,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { buildSkillset } from "../build";
import { readAppliedChangeRecords } from "../change-history";
import {
  planSourceRename,
  renameSource,
  SourceRenamePlanError,
} from "../source-rename";
import { createShadowWorkspace } from "../source-rename-apply";

const SKILL = `---
name: demo
description: Demo skill.
resources:
  - from: shared:references/old.txt
    to: stable.txt
hooks:
  SessionStart:
    - hook: old-hook
---

Use @{{shared:references/old.txt}} and {{> old}}.
`;

describe("source rename planner", () => {
  test("preserves standalone skill identity across selectors, pending evidence, and release history", async () => {
    const history = `${JSON.stringify({ id: "released-old", reason: "Released old skill", scope: "skill:old" })}\n`;
    const pending =
      "---\nid: aaaaaaaaaaaa\nbump: patch\nscope: skill:old\nevidence:\n  skill:old: sha256:old\n---\n\nRename old.\n";
    const root = await fixture({
      ".skillset/changes/aaaaaaaaaaaa.md": pending,
      ".skillset/changes/history.jsonl": history,
      ".skillset/skills/old/SKILL.md":
        "---\nname: old\ndescription: Old skill.\n---\n\nOld.\n",
      "skillset.yaml":
        "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\ndistributions:\n  docs:\n    from:\n      selector: skill:old\n      target: claude\n    to:\n      kind: local\n      path: dist/old.md\n",
    });
    const request = {
      from: ".skillset/skills/old",
      rootPath: root,
      to: ".skillset/skills/new",
    };

    await buildSkillset(root);
    const plan = await planSourceRename(request);
    expect(plan.operations).toContainEqual({
      event: {
        payload: { from: "skill:old", to: "skill:new" },
        type: "source.moved",
      },
      kind: "append",
      path: ".skillset/changes/events",
    });
    expect(plan.notices).toContain(
      "migrate frontmatter pending change entries with `skillset change migrate --yes` before `skillset change refresh` re-records their evidence"
    );
    await renameSource({ ...request, expectedPlanHash: plan.planHash });

    expect(
      await readFile(join(root, ".skillset/changes/history.jsonl"), "utf-8")
    ).toBe(history);
    expect(
      await readFile(join(root, ".skillset/changes/aaaaaaaaaaaa.md"), "utf-8")
    ).toContain("scope: skill:new");
    expect(
      await readFile(join(root, ".skillset/changes/aaaaaaaaaaaa.md"), "utf-8")
    ).toContain("skill:new: sha256:old");
    const config = await readFile(join(root, "skillset.yaml"), "utf-8");
    expect(config).toContain("selector: skill:new");
    expect((await readAppliedChangeRecords(root))[0]?.scopes).toEqual([
      "skill:new",
    ]);
  });

  test("refuses to reuse a retired name owned by distinct release history", async () => {
    const history = `${JSON.stringify({ id: "released-beta", reason: "Released beta", scope: "skill:beta" })}\n`;
    const root = await fixture({
      ".skillset/changes/history.jsonl": history,
      ".skillset/skills/alpha/SKILL.md":
        "---\nname: alpha\ndescription: Alpha skill.\n---\n\nAlpha.\n",
      "skillset.yaml":
        "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\n",
    });
    const request = {
      from: ".skillset/skills/alpha",
      rootPath: root,
      to: ".skillset/skills/beta",
    };

    await expect(planSourceRename(request)).rejects.toThrow(
      "destination selector skill:beta retains release history for another source identity"
    );
    expect(
      await readFile(join(root, ".skillset/changes/history.jsonl"), "utf-8")
    ).toBe(history);
    expect(
      await readFile(join(root, ".skillset/skills/alpha/SKILL.md"), "utf-8")
    ).toContain("name: alpha");
    await expect(access(join(root, ".skillset/skills/beta"))).rejects.toThrow();
  });

  test("allows an identity to return to one of its own vacated names", async () => {
    const history = `${JSON.stringify({ id: "released-alpha", reason: "Released alpha", scope: "skill:alpha" })}\n`;
    const ledger = [
      {
        createdAt: "2026-12-01T00:00:00.000Z",
        id: "alpha-to-beta",
        payload: { from: "skill:alpha", to: "skill:beta" },
        schemaVersion: 1,
        sourceUnits: [],
        type: "source.moved",
      },
      {
        createdAt: "2026-12-02T00:00:00.000Z",
        id: "beta-to-gamma",
        payload: { from: "skill:beta", to: "skill:gamma" },
        schemaVersion: 1,
        sourceUnits: [],
        type: "source.moved",
      },
    ]
      .map((event) => JSON.stringify(event))
      .join("\n");
    const root = await fixture({
      ".skillset/changes/history.jsonl": history,
      ".skillset/changes/ledger.jsonl": `${ledger}\n`,
      ".skillset/skills/gamma/SKILL.md":
        "---\nname: gamma\ndescription: Gamma skill.\n---\n\nGamma.\n",
      "skillset.yaml":
        "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\n",
    });

    const plan = await planSourceRename({
      from: ".skillset/skills/gamma",
      rootPath: root,
      to: ".skillset/skills/beta",
    });

    expect(plan.operations).toContainEqual({
      event: {
        payload: { from: "skill:gamma", to: "skill:beta" },
        type: "source.moved",
      },
      kind: "append",
      path: ".skillset/changes/events",
    });
  });

  test("refuses a live rename that would detach its recorded draft fork", async () => {
    const ledger = `${JSON.stringify({
      createdAt: "2026-12-01T00:00:00.000Z",
      id: "draft-alpha",
      payload: {
        draft: "plugin.tools.skill:alpha#draft",
        shipped: "plugin.tools.skill:alpha",
        sourceHash: `sha256:${"a".repeat(64)}`,
      },
      schemaVersion: 1,
      sourceUnits: [],
      type: "source.drafted",
    })}\n`;
    const root = await fixture({
      ".skillset/changes/ledger.jsonl": ledger,
      ".skillset/plugins/tools/skills/_drafts/alpha/SKILL.md":
        "---\nname: alpha\ndescription: Alpha draft.\n---\n\nDraft.\n",
      ".skillset/plugins/tools/skills/alpha/SKILL.md":
        "---\nname: alpha\ndescription: Alpha skill.\n---\n\nAlpha.\n",
      ".skillset/plugins/tools/skillset.yaml": "skillset:\n  name: tools\n",
      "skillset.yaml":
        "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\n",
    });

    await expect(
      planSourceRename({
        from: ".skillset/plugins/tools/skills/alpha",
        rootPath: root,
        to: ".skillset/plugins/tools/skills/beta",
      })
    ).rejects.toThrow(
      "paired draft .skillset/plugins/tools/skills/_drafts/alpha must be promoted or discarded before renaming"
    );
    expect(
      await readFile(join(root, ".skillset/changes/ledger.jsonl"), "utf-8")
    ).toBe(ledger);
  });

  test("refuses a live rename before its inherited draft selection can vanish", async () => {
    const root = await fixture({
      ".skillset/plugins/tools/skills/_drafts/old/SKILL.md":
        "---\nname: old\ndescription: Old draft.\n---\n\nDraft.\n",
      ".skillset/plugins/tools/skills/old/SKILL.md":
        "---\nname: old\ndescription: Old skill.\n---\n\nOld.\n",
      ".skillset/plugins/tools/skills/keep/SKILL.md":
        "---\nname: keep\ndescription: Keep skill.\n---\n\nKeep.\n",
      ".skillset/plugins/tools/skillset.yaml": "skillset:\n  name: tools\n",
      "skillset.yaml":
        "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\nplugins:\n  internal_use:\n    skills:\n      tools: [old, keep]\n",
    });
    const request = {
      from: ".skillset/plugins/tools/skills/old",
      rootPath: root,
      to: ".skillset/plugins/tools/skills/new",
    };
    await buildSkillset(root);
    const generatedDraft = join(root, ".claude/skills/draft-old/SKILL.md");
    const generatedBefore = await readFile(generatedDraft, "utf-8");

    await expect(planSourceRename(request)).rejects.toThrow(
      "paired draft .skillset/plugins/tools/skills/_drafts/old must be promoted or discarded before renaming"
    );

    const rootConfig = await readFile(join(root, "skillset.yaml"), "utf-8");
    expect(rootConfig).toContain("tools: [old, keep]");
    expect(
      await readFile(
        join(root, ".skillset/plugins/tools/skills/_drafts/old/SKILL.md"),
        "utf-8"
      )
    ).toContain("name: old");
    expect(await readFile(generatedDraft, "utf-8")).toBe(generatedBefore);
  });

  test.each([
    {
      draft: ".skillset/skills/_drafts/group/old",
      live: ".skillset/skills/group/old",
      scope: "skill:old",
      to: ".skillset/skills/group/new",
    },
    {
      draft: ".skillset/skills/group/_drafts/old",
      live: ".skillset/skills/group/old",
      scope: "skill:old",
      to: ".skillset/skills/group/new",
    },
    {
      draft: ".skillset/plugins/tools/skills/_drafts/group/old",
      live: ".skillset/plugins/tools/skills/group/old",
      scope: "plugin.tools.skill:old",
      to: ".skillset/plugins/tools/skills/group/new",
    },
    {
      draft: ".skillset/plugins/tools/skills/group/_drafts/old",
      live: ".skillset/plugins/tools/skills/group/old",
      scope: "plugin.tools.skill:old",
      to: ".skillset/plugins/tools/skills/group/new",
    },
  ])(
    "refuses a grouped $scope rename with paired draft at $draft",
    async ({ draft, live, scope, to }) => {
      const ledger = `${JSON.stringify({
        createdAt: "2026-12-01T00:00:00.000Z",
        id: "draft-old",
        payload: {
          draft: `${scope}#draft`,
          shipped: scope,
          sourceHash: `sha256:${"a".repeat(64)}`,
        },
        schemaVersion: 1,
        sourceUnits: [],
        type: "source.drafted",
      })}\n`;
      const root = await fixture({
        ".skillset/changes/ledger.jsonl": ledger,
        [`${draft}/SKILL.md`]:
          "---\nname: old\ndescription: Old draft.\n---\n\nDraft.\n",
        [`${live}/SKILL.md`]:
          "---\nname: old\ndescription: Old skill.\n---\n\nOld.\n",
        ...(scope.startsWith("plugin.")
          ? {
              ".skillset/plugins/tools/skillset.yaml":
                "skillset:\n  name: tools\n",
            }
          : {}),
        "skillset.yaml":
          "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\n",
      });

      await expect(
        planSourceRename({ from: live, rootPath: root, to })
      ).rejects.toThrow(
        `paired draft ${draft} must be promoted or discarded before renaming its shipped skill`
      );
      expect(
        await readFile(join(root, ".skillset/changes/ledger.jsonl"), "utf-8")
      ).toBe(ledger);
      expect(await readFile(join(root, live, "SKILL.md"), "utf-8")).toContain(
        "name: old"
      );
      expect(
        await readFile(join(root, draft, "SKILL.md"), "utf-8")
      ).toContain("name: old");
      await expect(access(join(root, to))).rejects.toThrow();
    }
  );

  test.each([
    {
      draft: ".skillset/skills/_drafts/old",
      historyScope: "skill:old",
      shipped: ".skillset/skills/old",
      to: ".skillset/skills/_drafts/new",
    },
    {
      draft: ".skillset/plugins/tools/skills/_drafts/old",
      historyScope: "plugin.tools.skill:old",
      shipped: ".skillset/plugins/tools/skills/old",
      to: ".skillset/plugins/tools/skills/_drafts/new",
    },
  ])(
    "refuses direct $historyScope draft renames before identity history can move",
    async ({ draft, historyScope, shipped, to }) => {
      const history = `${JSON.stringify({
        id: "released-old",
        reason: "Released old skill",
        scope: historyScope,
      })}\n`;
      const root = await fixture({
        ".skillset/changes/history.jsonl": history,
        [`${draft}/SKILL.md`]:
          "---\nname: old\ndescription: Old draft.\n---\n\nDraft.\n",
        [`${shipped}/SKILL.md`]:
          "---\nname: old\ndescription: Old skill.\n---\n\nOld.\n",
        ...(historyScope.startsWith("plugin.")
          ? {
              ".skillset/plugins/tools/skillset.yaml":
                "skillset:\n  name: tools\n",
            }
          : {}),
        "skillset.yaml":
          "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\n",
      });

      await expect(
        planSourceRename({ from: draft, rootPath: root, to })
      ).rejects.toThrow(
        `draft skill ${draft} must be promoted or discarded before it can be renamed`
      );
      expect(
        await readFile(join(root, ".skillset/changes/history.jsonl"), "utf-8")
      ).toBe(history);
      expect(await readFile(join(root, draft, "SKILL.md"), "utf-8")).toContain(
        "name: old"
      );
      expect(
        await readFile(join(root, shipped, "SKILL.md"), "utf-8")
      ).toContain("name: old");
      await expect(access(join(root, to))).rejects.toThrow();
    }
  );

  test.each([
    {
      config:
        "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\n",
      draft: ".skillset/skills/old",
      frontmatter: "status: draft\n",
      pluginConfig: undefined,
      to: ".skillset/skills/new",
    },
    {
      config:
        "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\n",
      draft: ".skillset/plugins/tools/skills/old",
      frontmatter: "status: draft\n",
      pluginConfig: "skillset:\n  name: tools\n",
      to: ".skillset/plugins/tools/skills/new",
    },
    {
      config:
        "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\ndrafts: [skill:old]\n",
      draft: ".skillset/skills/old",
      frontmatter: "",
      pluginConfig: undefined,
      to: ".skillset/skills/new",
    },
    {
      config:
        "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\n",
      draft: ".skillset/plugins/tools/skills/old",
      frontmatter: "",
      pluginConfig: "skillset:\n  name: tools\ndrafts: [skill:old]\n",
      to: ".skillset/plugins/tools/skills/new",
    },
  ])(
    "refuses direct renames of resolved draft $draft",
    async ({ config, draft, frontmatter, pluginConfig, to }) => {
      const root = await fixture({
        [`${draft}/SKILL.md`]:
          `---\nname: old\ndescription: Old draft.\n${frontmatter}---\n\nDraft.\n`,
        ...(pluginConfig === undefined
          ? {}
          : { ".skillset/plugins/tools/skillset.yaml": pluginConfig }),
        "skillset.yaml": config,
      });

      await expect(
        planSourceRename({ from: draft, rootPath: root, to })
      ).rejects.toThrow(
        `draft skill ${draft} must be promoted or discarded before it can be renamed`
      );
      expect(await readFile(join(root, draft, "SKILL.md"), "utf-8")).toContain(
        "name: old"
      );
      await expect(access(join(root, to))).rejects.toThrow();
    }
  );

  test("rolls back the identity event and pending rewrite after a late skill rename failure", async () => {
    const pending = "Rename old.\n\nScope: skill:old\n";
    const root = await fixture({
      ".skillset/changes/aaaaaaaaaaaa.md": pending,
      ".skillset/skills/old/SKILL.md":
        "---\nname: old\ndescription: Old skill.\n---\n\nOld.\n",
      "skillset.yaml":
        "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\n",
    });
    await buildSkillset(root);
    const request = {
      from: ".skillset/skills/old",
      rootPath: root,
      to: ".skillset/skills/new",
    };
    const plan = await planSourceRename(request);
    const eventsPath = join(root, ".skillset/changes/events");
    const eventsBefore = await readdir(eventsPath).catch(() => []);
    let sawPendingEvent = false;
    await expect(
      renameSource({
        ...request,
        expectedPlanHash: plan.planHash,
        transactionOptions: {
          testHooks: {
            beforeApply: async (operation) => {
              if (operation.kind === "delete") {
                const pendingEvents = await readdir(eventsPath).catch(() => []);
                if (pendingEvents.length > 0) {
                  sawPendingEvent = true;
                  throw new Error("injected post-append deletion failure");
                }
              }
            },
          },
        },
      })
    ).rejects.toThrow("injected post-append deletion failure");
    expect(sawPendingEvent).toBe(true);
    expect(
      await readFile(join(root, ".skillset/changes/aaaaaaaaaaaa.md"), "utf-8")
    ).toBe(pending);
    expect(
      await readFile(join(root, ".skillset/skills/old/SKILL.md"), "utf-8")
    ).toContain("name: old");
    await expect(access(join(root, ".skillset/skills/new"))).rejects.toThrow();
    expect(await readdir(eventsPath).catch(() => [])).toEqual(eventsBefore);
  });

  test("checks the caller-owned ledger fence before appending rename identity", async () => {
    const root = await fixture({
      ".skillset/skills/old/SKILL.md":
        "---\nname: old\ndescription: Old skill.\n---\n\nOld.\n",
      "skillset.yaml":
        "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\n",
    });
    await buildSkillset(root);
    const request = {
      from: ".skillset/skills/old",
      rootPath: root,
      to: ".skillset/skills/new",
    };
    const plan = await planSourceRename(request);
    let fenceChecks = 0;
    await expect(
      renameSource({
        ...request,
        assertLedgerOwned: () => {
          fenceChecks += 1;
          return Promise.reject(new Error("lost rename ledger ownership"));
        },
        expectedPlanHash: plan.planHash,
      })
    ).rejects.toThrow("lost rename ledger ownership");
    expect(fenceChecks).toBe(1);
    expect(
      await readFile(join(root, ".skillset/skills/old/SKILL.md"), "utf-8")
    ).toContain("name: old");
    await expect(access(join(root, ".skillset/skills/new"))).rejects.toThrow();
    expect(
      await readdir(join(root, ".skillset/changes/events")).catch(() => [])
    ).toEqual([]);
  });

  test("refuses colliding pending evidence without changing source or history", async () => {
    const pending =
      "---\nid: aaaaaaaaaaaa\nbump: patch\nscope: skill:old\nevidence:\n  skill:old: sha256:old\n  skill:new: sha256:new\n---\n\nCollision.\n";
    const history = `${JSON.stringify({ id: "released-old", reason: "Released old skill", scope: "skill:old" })}\n`;
    const root = await fixture({
      ".skillset/changes/aaaaaaaaaaaa.md": pending,
      ".skillset/changes/history.jsonl": history,
      ".skillset/skills/old/SKILL.md":
        "---\nname: old\ndescription: Old skill.\n---\n\nOld.\n",
      "skillset.yaml":
        "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\n",
    });
    const request = {
      from: ".skillset/skills/old",
      rootPath: root,
      to: ".skillset/skills/new",
    };

    await expect(planSourceRename(request)).rejects.toBeInstanceOf(
      SourceRenamePlanError
    );
    await expect(planSourceRename(request)).rejects.toThrow(
      "evidence would have more than one skill:new key"
    );
    expect(
      await readFile(join(root, ".skillset/changes/aaaaaaaaaaaa.md"), "utf-8")
    ).toBe(pending);
    expect(
      await readFile(join(root, ".skillset/changes/history.jsonl"), "utf-8")
    ).toBe(history);
    expect(
      await readFile(join(root, ".skillset/skills/old/SKILL.md"), "utf-8")
    ).toContain("name: old");
    await expect(access(join(root, ".skillset/skills/new"))).rejects.toThrow();
  });

  test("plans a deterministic, read-only file rename with safe reference updates", async () => {
    const root = await fixture({
      ".skillset/_claude/legacy.md":
        "Provider-native shared:references/old.txt\n",
      ".skillset/hooks/old-hook.json": JSON.stringify({
        events: ["SessionStart"],
        run: { command: "echo ok" },
      }),
      ".skillset/shared/partials/old.md": "Partial\n",
      ".skillset/shared/references/old.txt": "old\n",
      ".skillset/skills/demo/SKILL.md": SKILL,
      "skillset.yaml":
        "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\n",
    });

    const first = await planSourceRename({
      from: ".skillset/shared/references/old.txt",
      rootPath: root,
      to: ".skillset/shared/references/new.txt",
    });
    const second = await planSourceRename({
      from: ".skillset/shared/references/old.txt",
      rootPath: root,
      to: ".skillset/shared/references/new.txt",
    });

    expect(first).toEqual(second);
    expect(first.operations).toContainEqual({
      from: ".skillset/shared/references/old.txt",
      kind: "move",
      to: ".skillset/shared/references/new.txt",
    });
    const skillUpdate = first.operations.find(
      (item) =>
        item.kind === "update" && item.path === ".skillset/skills/demo/SKILL.md"
    );
    expect(skillUpdate).toEqual({
      content: [
        "---",
        "name: demo",
        "description: Demo skill.",
        "resources:",
        "  - from: shared:references/new.txt",
        "    to: stable.txt",
        "hooks:",
        "  SessionStart:",
        "    - hook: old-hook",
        "---",
        "",
        "Use @{{shared:references/new.txt}} and {{> old}}.",
        "",
      ].join("\n"),
      kind: "update",
      path: ".skillset/skills/demo/SKILL.md",
    });
    expect(first.warnings).toContain(
      "preserved generated resource destination in .skillset/skills/demo/SKILL.md"
    );
    expect(
      first.operations.some(
        (item) => item.kind === "update" && item.path.includes("_claude")
      )
    ).toBe(false);
    expect(
      await readFile(join(root, ".skillset/shared/references/old.txt"), "utf-8")
    ).toBe("old\n");
    expect(
      await Bun.file(join(root, ".skillset/shared/references/new.txt")).exists()
    ).toBe(false);
  });

  test("hashes identical source plans identically across workspace paths", async () => {
    const files = {
      ".skillset/shared/references/old.txt": "old\n",
      ".skillset/skills/demo/SKILL.md":
        "---\nname: demo\ndescription: Demo\nresources:\n  - shared:references/old.txt\n---\n\n@{{shared:references/old.txt}}\n",
      "skillset.yaml":
        "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\n",
    };
    const [firstRoot, secondRoot] = await Promise.all([
      fixture(files),
      fixture(files),
    ]);
    const first = await planSourceRename({
      from: ".skillset/shared/references/old.txt",
      rootPath: firstRoot,
      to: ".skillset/shared/references/new.txt",
    });
    const second = await planSourceRename({
      from: ".skillset/shared/references/old.txt",
      rootPath: secondRoot,
      to: ".skillset/shared/references/new.txt",
    });
    expect(first.planHash).toBe(second.planHash);
  });

  test("rewrites named partial references only when the named partial moves", async () => {
    const root = await fixture({
      ".skillset/shared/partials/old.md": "Partial\n",
      ".skillset/skills/demo/SKILL.md":
        "---\nname: demo\ndescription: Demo\n---\n\n{{> old}}\n",
      "skillset.yaml":
        "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\n",
    });
    const plan = await planSourceRename({
      from: ".skillset/shared/partials/old.md",
      rootPath: root,
      to: ".skillset/shared/partials/new.md",
    });
    const update = plan.operations.find(
      (item) => item.kind === "update" && item.path.endsWith("SKILL.md")
    );
    expect(update).toEqual({
      content: "---\nname: demo\ndescription: Demo\n---\n\n{{> new}}\n",
      kind: "update",
      path: ".skillset/skills/demo/SKILL.md",
    });
  });

  test("preserves explicit plugin scope when a plugin named partial moves", async () => {
    const root = await fixture({
      ".skillset/plugins/demo/shared/partials/old.md": "Partial\n",
      ".skillset/plugins/demo/skills/demo/SKILL.md":
        "---\nname: demo\ndescription: Demo\n---\n\n{{> plugin:old}}\n",
      ".skillset/plugins/demo/skillset.yaml": "skillset:\n  name: demo\n",
      "skillset.yaml":
        "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\n",
    });
    const plan = await planSourceRename({
      from: ".skillset/plugins/demo/shared/partials/old.md",
      rootPath: root,
      to: ".skillset/plugins/demo/shared/partials/writing/new.md",
    });
    const update = plan.operations.find(
      (item) => item.kind === "update" && item.path.endsWith("SKILL.md")
    );
    expect(update).toEqual({
      content:
        "---\nname: demo\ndescription: Demo\n---\n\n{{> plugin:writing/new}}\n",
      kind: "update",
      path: ".skillset/plugins/demo/skills/demo/SKILL.md",
    });
  });

  test("rewrites explicit inline shared paths through the current reference grammar", async () => {
    const root = await fixture({
      ".skillset/shared/references/old.md": "Old reference\n",
      ".skillset/skills/demo/SKILL.md":
        "---\nname: demo\ndescription: Demo\n---\n\n{{> shared:references/old.md}}\n",
      "skillset.yaml":
        "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\n",
    });

    const plan = await planSourceRename({
      from: ".skillset/shared/references/old.md",
      rootPath: root,
      to: ".skillset/shared/references/new.md",
    });

    expect(plan.operations).toContainEqual({
      content:
        "---\nname: demo\ndescription: Demo\n---\n\n{{> shared:references/new.md}}\n",
      kind: "update",
      path: ".skillset/skills/demo/SKILL.md",
    });
  });

  test("preserves current references in Markdown code spans and fences", async () => {
    const root = await fixture({
      ".skillset/shared/references/old.md": "Old reference\n",
      ".skillset/skills/demo/SKILL.md": `---
name: demo
description: Demo
---

\`@{{shared:references/old.md}}\`

\`\`\`md
{{> shared:references/old.md}}
@{{shared:references/old.md}}
\`\`\`
`,
      "skillset.yaml":
        "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\n",
    });

    const plan = await planSourceRename({
      from: ".skillset/shared/references/old.md",
      rootPath: root,
      to: ".skillset/shared/references/new.md",
    });

    expect(
      plan.operations.some(
        (operation) =>
          operation.kind === "update" && operation.path.endsWith("SKILL.md")
      )
    ).toBe(false);
  });

  test("preserves references when preprocessing is disabled", async () => {
    const root = await fixture({
      ".skillset/shared/references/old.md": "Old reference\n",
      ".skillset/skills/demo/SKILL.md": `---
name: demo
description: Demo
skillset:
  preprocess: false
---

{{> shared:references/old.md}}
@{{shared:references/old.md}}
`,
      "skillset.yaml":
        "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\n",
    });

    const plan = await planSourceRename({
      from: ".skillset/shared/references/old.md",
      rootPath: root,
      to: ".skillset/shared/references/new.md",
    });

    expect(
      plan.operations.some(
        (operation) =>
          operation.kind === "update" && operation.path.endsWith("SKILL.md")
      )
    ).toBe(false);
  });

  test("renames a file that rewrites its own structured reference", async () => {
    const root = await fixture({
      ".skillset/shared/partials/old.md": "Self: {{> old}}\n",
      ".skillset/skills/demo/SKILL.md":
        "---\nname: demo\ndescription: Demo\n---\n\nDemo\n",
      "skillset.yaml":
        "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\n",
    });
    await buildSkillset(root);
    const preview = await planSourceRename({
      from: ".skillset/shared/partials/old.md",
      rootPath: root,
      to: ".skillset/shared/partials/new.md",
    });
    expect(preview.operations).toContainEqual({
      content: "Self: {{> new}}\n",
      kind: "update",
      path: ".skillset/shared/partials/new.md",
    });

    await renameSource({
      expectedPlanHash: preview.planHash,
      from: ".skillset/shared/partials/old.md",
      rootPath: root,
      to: ".skillset/shared/partials/new.md",
    });
    await expect(
      access(join(root, ".skillset/shared/partials/old.md"))
    ).rejects.toThrow();
    expect(
      await readFile(join(root, ".skillset/shared/partials/new.md"), "utf-8")
    ).toBe("Self: {{> new}}\n");
  });

  test("rewrites skill identity references and eval declarations for a skill-root move", async () => {
    const root = await fixture({
      ".skillset/subagents/reviewer.md":
        "---\ndescription: Reviewer\nskills: [old]\nclaude:\n  skills: [old, { native: old }]\n---\n\nReview\n",
      ".skillset/skills/old/SKILL.md":
        "---\nname: old\ndescription: Old\n---\n\nOld\n",
      ".skillset/skills/old/evals/evals.json": JSON.stringify({
        skill_name: "old",
        evals: [{ expected_output: "ok", files: [], id: 1, prompt: "Run" }],
      }),
      "skillset.yaml":
        "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\n",
    });
    const plan = await planSourceRename({
      from: ".skillset/skills/old",
      rootPath: root,
      to: ".skillset/skills/new",
    });
    expect(plan.kind).toBe("standalone-skill");
    expect(plan.operations).toContainEqual({
      from: ".skillset/skills/old",
      kind: "move",
      to: ".skillset/skills/new",
    });
    expect(
      plan.operations.find(
        (item) =>
          item.kind === "update" && item.path.endsWith("agents/reviewer.md")
      )
    ).toEqual({
      content:
        "---\ndescription: Reviewer\nskills: [new]\nclaude:\n  skills: [new, {native: old}]\n---\n\nReview\n",
      kind: "update",
      path: ".skillset/subagents/reviewer.md",
    });
    expect(
      plan.operations.find(
        (item) =>
          item.kind === "update" && item.path.endsWith("evals/evals.json")
      )
    ).toEqual({
      content: `${JSON.stringify(
        {
          skill_name: "new",
          evals: [{ expected_output: "ok", files: [], id: 1, prompt: "Run" }],
        },
        null,
        2
      )}\n`,
      kind: "update",
      path: ".skillset/skills/new/evals/evals.json",
    });
  });

  test("keeps standalone and plugin skill references isolated by ownership", async () => {
    const root = await fixture({
      ".skillset/subagents/reviewer.md":
        "---\ndescription: Reviewer\nskills: [old, plugin.tools.skill:tools-old]\n---\n\nReview\n",
      ".skillset/plugins/tools/skills/tools-old/SKILL.md":
        "---\nname: tools-old\ndescription: Plugin old\n---\n\nPlugin\n",
      ".skillset/plugins/tools/skillset.yaml": "skillset:\n  name: tools\n",
      ".skillset/skills/old/SKILL.md":
        "---\nname: old\ndescription: Standalone old\n---\n\nStandalone\n",
      "skillset.yaml":
        "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\n",
    });

    const plan = await planSourceRename({
      from: ".skillset/plugins/tools/skills/tools-old",
      rootPath: root,
      to: ".skillset/plugins/tools/skills/new",
    });

    expect(
      plan.operations.some(
        (operation) =>
          operation.kind === "update" &&
          operation.path === ".skillset/skills/old/SKILL.md"
      )
    ).toBe(false);
    expect(
      plan.operations.find(
        (operation) =>
          operation.kind === "update" &&
          operation.path === ".skillset/subagents/reviewer.md"
      )
    ).toEqual({
      content:
        "---\ndescription: Reviewer\nskills: [old, plugin.tools.skill:new]\n---\n\nReview\n",
      kind: "update",
      path: ".skillset/subagents/reviewer.md",
    });
  });

  test("rewrites hook identities and script paths without formatting unrelated hook files", async () => {
    const root = await fixture({
      ".skillset/hooks/old-hook.json": JSON.stringify({
        events: ["SessionStart"],
        run: { command: "echo ok" },
      }),
      ".skillset/hooks/scripted.json": JSON.stringify({
        events: ["Stop"],
        run: { script: "{{scripts.dir}}/old.js" },
      }),
      ".skillset/scripts/old.js": "console.log('old');\n",
      ".skillset/skills/demo/SKILL.md":
        "---\nname: demo\ndescription: Demo\nhooks:\n  SessionStart:\n    - hook: old-hook\n---\n\nDemo\n",
      "skillset.yaml":
        "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\n",
    });

    const hookPlan = await planSourceRename({
      from: ".skillset/hooks/old-hook.json",
      rootPath: root,
      to: ".skillset/hooks/new-hook.json",
    });
    expect(hookPlan.operations).toContainEqual({
      content:
        "---\nname: demo\ndescription: Demo\nhooks:\n  SessionStart:\n    - hook: new-hook\n---\n\nDemo\n",
      kind: "update",
      path: ".skillset/skills/demo/SKILL.md",
    });
    expect(
      hookPlan.operations.some(
        (item) => item.kind === "update" && item.path.endsWith("scripted.json")
      )
    ).toBe(false);

    const scriptPlan = await planSourceRename({
      from: ".skillset/scripts/old.js",
      rootPath: root,
      to: ".skillset/scripts/new.js",
    });
    expect(scriptPlan.operations).toContainEqual({
      content: `${JSON.stringify({ events: ["Stop"], run: { script: "{{scripts.dir}}/new.js" } }, null, 2)}\n`,
      kind: "update",
      path: ".skillset/hooks/scripted.json",
    });
  });

  test("rewrites skill-local eval files and reports unmarked prose without touching it", async () => {
    const root = await fixture({
      ".skillset/skills/demo/SKILL.md":
        "---\nname: demo\ndescription: Demo\n---\n\nMention old.txt in prose.\n",
      ".skillset/skills/demo/evals/evals.json": JSON.stringify({
        skill_name: "demo",
        evals: [
          {
            expected_output: "ok",
            files: ["evals/files/old.txt"],
            id: 1,
            prompt: "Run",
          },
        ],
      }),
      ".skillset/skills/demo/evals/files/old.txt": "old\n",
      "skillset.yaml":
        "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\n",
    });
    const plan = await planSourceRename({
      from: ".skillset/skills/demo/evals/files/old.txt",
      rootPath: root,
      to: ".skillset/skills/demo/evals/files/new.txt",
    });
    expect(plan.operations).toContainEqual({
      content: `${JSON.stringify(
        {
          skill_name: "demo",
          evals: [
            {
              expected_output: "ok",
              files: ["evals/files/new.txt"],
              id: 1,
              prompt: "Run",
            },
          ],
        },
        null,
        2
      )}\n`,
      kind: "update",
      path: ".skillset/skills/demo/evals/evals.json",
    });
    expect(
      plan.operations.some(
        (item) => item.kind === "update" && item.path.endsWith("SKILL.md")
      )
    ).toBe(false);
    expect(plan.warnings).toContain(
      "unmarked source mention may need manual update in .skillset/skills/demo/SKILL.md"
    );
  });

  test("preserves unrelated eval source bytes and key order", async () => {
    const evalSource =
      '{"skill_name":"demo","evals":[{"id":1,"prompt":"Run","expected_output":"ok","files":[]}]}\n';
    const root = await fixture({
      ".skillset/shared/references/old.txt": "old\n",
      ".skillset/skills/demo/SKILL.md":
        "---\nname: demo\ndescription: Demo\n---\n\nDemo\n",
      ".skillset/skills/demo/evals/evals.json": evalSource,
      "skillset.yaml":
        "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\n",
    });

    const plan = await planSourceRename({
      from: ".skillset/shared/references/old.txt",
      rootPath: root,
      to: ".skillset/shared/references/new.txt",
    });
    expect(
      plan.operations.some(
        (operation) =>
          operation.kind === "update" &&
          operation.path.endsWith("evals/evals.json")
      )
    ).toBe(false);
    expect(
      await readFile(
        join(root, ".skillset/skills/demo/evals/evals.json"),
        "utf-8"
      )
    ).toBe(evalSource);
  });

  test("refuses collisions, traversal, and cross-plugin file moves", async () => {
    const root = await fixture({
      ".skillset/plugins/one/shared/a.txt": "a\n",
      ".skillset/plugins/one/skillset.yaml": "skillset:\n  name: one\n",
      ".skillset/plugins/two/skillset.yaml": "skillset:\n  name: two\n",
      ".skillset/shared/references/new.txt": "new\n",
      ".skillset/shared/references/old.txt": "old\n",
      ".skillset/skills/demo/SKILL.md":
        "---\nname: demo\ndescription: Demo\n---\n\nDemo\n",
      ".skillset/skills/demo/evals/files/input.txt": "input\n",
      ".skillset/skills/other/SKILL.md":
        "---\nname: other\ndescription: Other\n---\n\nOther\n",
      "skillset.yaml":
        "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\n",
    });
    await expect(
      planSourceRename({
        from: ".skillset/shared/references/old.txt",
        rootPath: root,
        to: ".skillset/shared/references/new.txt",
      })
    ).rejects.toBeInstanceOf(SourceRenamePlanError);
    await expect(
      planSourceRename({
        from: ".skillset/shared/references/old.txt",
        rootPath: root,
        to: "../outside.txt",
      })
    ).rejects.toBeInstanceOf(SourceRenamePlanError);
    await expect(
      planSourceRename({
        from: ".skillset/plugins/one/shared/a.txt",
        rootPath: root,
        to: ".skillset/plugins/two/shared/a.txt",
      })
    ).rejects.toBeInstanceOf(SourceRenamePlanError);
    await expect(
      planSourceRename({
        from: ".skillset/skills/demo/evals/files/input.txt",
        rootPath: root,
        to: ".skillset/skills/other/evals/files/input.txt",
      })
    ).rejects.toBeInstanceOf(SourceRenamePlanError);
  });

  test("keeps file renames within their authored semantic surface", async () => {
    const root = await fixture({
      ".skillset/_claude/native.md": "Native\n",
      ".skillset/rules/old.md": "Rule\n",
      ".skillset/shared/references/old.txt": "Shared\n",
      "skillset.yaml":
        "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\n",
    });

    await expect(
      planSourceRename({
        from: ".skillset/shared/references/old.txt",
        rootPath: root,
        to: ".skillset/rules/new.txt",
      })
    ).rejects.toThrow("cannot cross authored source surfaces");
    await expect(
      planSourceRename({
        from: ".skillset/_claude/native.md",
        rootPath: root,
        to: ".skillset/_claude/renamed.md",
      })
    ).rejects.toThrow("cannot rename files in preserved _claude source");
  });

  test("atomically renames source and regenerates managed outputs", async () => {
    const root = await fixture({
      ".skillset/shared/references/old.txt": "old\n",
      ".skillset/skills/demo/SKILL.md":
        "---\nname: demo\ndescription: Demo\nresources:\n  references:\n    - shared:references/old.txt\n---\n\n@{{shared:references/old.txt}}\n",
      "skillset.yaml":
        "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\n",
    });
    await chmod(join(root, ".skillset/shared/references/old.txt"), 0o755);
    await buildSkillset(root);
    const preview = await planSourceRename({
      from: ".skillset/shared/references/old.txt",
      rootPath: root,
      to: ".skillset/shared/references/new.txt",
    });
    expect(preview.generatedOperations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "update",
          path: ".claude/skills/demo/SKILL.md",
        }),
      ])
    );
    expect(preview.generatedOperations).toContainEqual(
      expect.objectContaining({
        kind: "create",
        mode: 0o755,
        path: ".claude/skills/demo/references/new.txt",
      })
    );

    const report = await renameSource({
      expectedPlanHash: preview.planHash,
      from: preview.from,
      rootPath: root,
      to: preview.to,
    });

    expect(report.applied).toBe(true);
    expect(
      await readFile(join(root, ".skillset/shared/references/new.txt"), "utf-8")
    ).toBe("old\n");
    await expect(
      access(join(root, ".skillset/shared/references/old.txt"))
    ).rejects.toThrow();
    expect(
      await readFile(join(root, ".claude/skills/demo/SKILL.md"), "utf-8")
    ).toContain("references/new.txt");
    if (process.platform !== "win32") {
      expect(
        (await stat(join(root, ".claude/skills/demo/references/new.txt")))
          .mode & 0o777
      ).toBe(0o755);
    }
  });

  test("rejects stale previews and edited generated output without mutation", async () => {
    const root = await fixture({
      ".skillset/shared/references/old.txt": "old\n",
      ".skillset/skills/demo/SKILL.md":
        "---\nname: demo\ndescription: Demo\n---\n\nDemo\n",
      "skillset.yaml":
        "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\n",
    });
    await buildSkillset(root);
    const request = {
      from: ".skillset/shared/references/old.txt",
      rootPath: root,
      to: ".skillset/shared/references/new.txt",
    };
    const preview = await planSourceRename(request);
    await expect(
      renameSource({ ...request, expectedPlanHash: "stale" })
    ).rejects.toThrow("plan changed since preview");

    await writeFile(
      join(root, ".claude/skills/demo/SKILL.md"),
      "locally edited\n"
    );
    await expect(
      renameSource({ ...request, expectedPlanHash: preview.planHash })
    ).rejects.toThrow("generated output is not current");
    expect(
      await readFile(join(root, ".skillset/shared/references/old.txt"), "utf-8")
    ).toBe("old\n");
    await expect(
      access(join(root, ".skillset/shared/references/new.txt"))
    ).rejects.toThrow();
  });

  test("rolls back source and generated output after a late failure", async () => {
    const root = await fixture({
      ".skillset/subagents/reviewer.md":
        "---\ndescription: Reviewer\nskills: [old]\n---\n\nReview\n",
      ".skillset/skills/old/SKILL.md":
        "---\nname: old\ndescription: Old\n---\n\nOld\n",
      "skillset.yaml":
        "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\n",
    });
    await buildSkillset(root);
    const unmanagedPath = join(root, ".claude/skills/unmanaged.txt");
    await writeFile(unmanagedPath, "keep me\n");
    const generatedBefore = await readFile(
      join(root, ".claude/skills/old/SKILL.md")
    );
    const request = {
      from: ".skillset/skills/old",
      rootPath: root,
      to: ".skillset/skills/new",
    };
    const preview = await planSourceRename(request);

    await expect(
      renameSource({
        ...request,
        expectedPlanHash: preview.planHash,
        transactionOptions: {
          testHooks: {
            beforeApply: (operation) => {
              if (
                operation.kind === "write" &&
                operation.path === ".claude/skills/new/SKILL.md"
              ) {
                throw new Error("injected generated write failure");
              }
            },
          },
        },
      })
    ).rejects.toThrow("injected generated write failure");

    expect(
      await readFile(join(root, ".skillset/skills/old/SKILL.md"), "utf-8")
    ).toContain("name: old");
    await expect(access(join(root, ".skillset/skills/new"))).rejects.toThrow();
    expect(await readFile(join(root, ".claude/skills/old/SKILL.md"))).toEqual(
      generatedBefore
    );
    await expect(access(join(root, ".claude/skills/new"))).rejects.toThrow();
    expect(await readFile(unmanagedPath, "utf-8")).toBe("keep me\n");
  });

  test("preview reports generated moves and refuses unmanaged collisions", async () => {
    const root = await fixture({
      ".skillset/skills/old/SKILL.md":
        "---\nname: old\ndescription: Old\n---\n\nOld\n",
      "skillset.yaml":
        "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\n",
    });
    await buildSkillset(root);
    const request = {
      from: ".skillset/skills/old",
      rootPath: root,
      to: ".skillset/skills/new",
    };
    const preview = await planSourceRename(request);
    expect(preview.generatedOperations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "create",
          path: ".claude/skills/new/SKILL.md",
        }),
        expect.objectContaining({
          kind: "delete",
          path: ".claude/skills/old/SKILL.md",
        }),
      ])
    );

    await mkdir(join(root, ".claude/skills/new"), { recursive: true });
    await writeFile(join(root, ".claude/skills/new/SKILL.md"), "unmanaged\n");
    await expect(planSourceRename(request)).rejects.toThrow(
      "generated destination is unmanaged: .claude/skills/new/SKILL.md"
    );
    await expect(
      renameSource({ ...request, expectedPlanHash: "unreachable" })
    ).rejects.toThrow(
      "generated destination is unmanaged: .claude/skills/new/SKILL.md"
    );
    expect(
      await readFile(join(root, ".skillset/skills/old/SKILL.md"), "utf-8")
    ).toContain("name: old");
    await expect(access(join(root, ".skillset/skills/new"))).rejects.toThrow();
    expect(
      await readFile(join(root, ".claude/skills/new/SKILL.md"), "utf-8")
    ).toBe("unmanaged\n");
    await expect(access(join(root, ".skillset/snapshots"))).rejects.toThrow();
  });

  test("preserves an unmanaged generated destination that appears during final inspection", async () => {
    const root = await fixture({
      ".skillset/skills/old/SKILL.md":
        "---\nname: old\ndescription: Old\n---\n\nOld\n",
      "skillset.yaml":
        "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\n",
    });
    await buildSkillset(root);
    const generatedPath = join(root, ".claude/skills/old/SKILL.md");
    const lockPath = join(root, ".claude/skills/skillset.lock");
    const generatedBefore = await readFile(generatedPath);
    const lockBefore = await readFile(lockPath);
    const request = {
      from: ".skillset/skills/old",
      rootPath: root,
      to: ".skillset/skills/new",
    };
    const preview = await planSourceRename(request);
    const unmanagedPath = join(root, ".claude/skills/new/SKILL.md");

    await expect(
      renameSource({
        ...request,
        expectedPlanHash: preview.planHash,
        transactionOptions: {
          testHooks: {
            beforeInitialInspection: async () => {
              await mkdir(dirname(unmanagedPath), { recursive: true });
              await writeFile(unmanagedPath, "late unmanaged\n");
            },
          },
        },
      })
    ).rejects.toThrow(
      "workspace transaction write target appeared after final approval: .claude/skills/new/SKILL.md"
    );
    expect(await readFile(unmanagedPath, "utf-8")).toBe("late unmanaged\n");
    expect(
      await readFile(join(root, ".skillset/skills/old/SKILL.md"), "utf-8")
    ).toContain("name: old");
    await expect(access(join(root, ".skillset/skills/new"))).rejects.toThrow();
    expect(await readFile(generatedPath)).toEqual(generatedBefore);
    expect(await readFile(lockPath)).toEqual(lockBefore);
    await expect(
      access(join(root, ".skillset/changes/ledger.jsonl"))
    ).rejects.toThrow();
    await expect(access(join(root, ".skillset/snapshots"))).rejects.toThrow();
  });

  test("refuses unmanaged collisions in the shared plugin package output", async () => {
    const root = await fixture({
      ".skillset/plugins/tools/skills/old/SKILL.md":
        "---\nname: old\ndescription: Old\n---\n\nOld\n",
      ".skillset/plugins/tools/skillset.yaml": "skillset:\n  name: tools\n",
      "skillset.yaml":
        "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\n",
    });
    await buildSkillset(root);
    const unmanagedPath = join(root, "plugins/tools/skills/new/SKILL.md");
    await mkdir(dirname(unmanagedPath), { recursive: true });
    await writeFile(unmanagedPath, "unmanaged package skill\n");
    const request = {
      from: ".skillset/plugins/tools/skills/old",
      rootPath: root,
      to: ".skillset/plugins/tools/skills/new",
    };

    await expect(planSourceRename(request)).rejects.toThrow(
      "generated destination is unmanaged: plugins/tools/skills/new/SKILL.md"
    );
    expect(await readFile(unmanagedPath, "utf-8")).toBe(
      "unmanaged package skill\n"
    );
    expect(
      await readFile(
        join(root, ".skillset/plugins/tools/skills/old/SKILL.md"),
        "utf-8"
      )
    ).toContain("name: old");
    await expect(
      access(join(root, ".skillset/plugins/tools/skills/new"))
    ).rejects.toThrow();
    await expect(access(join(root, ".skillset/snapshots"))).rejects.toThrow();
  });

  test("keeps mixed repository-root files while excluding directory output roots", async () => {
    const root = await fixture({
      ".claude/skills/generated/SKILL.md": "generated\n",
      ".skillset/skills/demo/SKILL.md":
        "---\nname: demo\ndescription: Demo\n---\n\nDemo\n",
      "README.md": "authored\n",
      "plugins/generated.txt": "generated\n",
      "skillset.yaml": "skillset:\n  name: rename-fixture\n",
    });
    const shadowRoot = await createShadowWorkspace(root, [
      ".",
      ".claude/skills/",
      "./plugins",
    ]);
    try {
      expect(await readFile(join(shadowRoot, "README.md"), "utf-8")).toBe(
        "authored\n"
      );
      expect(
        await readFile(
          join(shadowRoot, ".skillset/skills/demo/SKILL.md"),
          "utf-8"
        )
      ).toContain("name: demo");
      await expect(
        access(join(shadowRoot, ".claude/skills"))
      ).rejects.toThrow();
      await expect(access(join(shadowRoot, "plugins"))).rejects.toThrow();
    } finally {
      await rm(shadowRoot, { force: true, recursive: true });
    }
  });

  test("leaves the live change-ledger lock out of the shadow workspace", async () => {
    const root = await fixture({
      ".skillset/changes/ledger.jsonl": "",
      ".skillset/changes/ledger.jsonl.lock/owner.json": "{}\n",
      "skillset.yaml": "skillset:\n  name: rename-fixture\n",
    });
    const shadowRoot = await createShadowWorkspace(root, []);
    try {
      expect(
        await readFile(
          join(shadowRoot, ".skillset/changes/ledger.jsonl"),
          "utf-8"
        )
      ).toBe("");
      await expect(
        access(join(shadowRoot, ".skillset/changes/ledger.jsonl.lock"))
      ).rejects.toThrow();
    } finally {
      await rm(shadowRoot, { force: true, recursive: true });
    }
  });

  test("refuses renames whose projected build is blocked, leaving an unmanaged destination intact", async () => {
    const root = await fixture({
      ".claude/skills/demo/SKILL.md": "hand written unmanaged guidance\n",
      ".skillset/shared/references/old.txt": "old\n",
      ".skillset/skills/demo/SKILL.md":
        "---\nname: demo\ndescription: Demo\nresources:\n  - shared:references/old.txt\n---\n\nUse @{{shared:references/old.txt}}\n",
      "skillset.yaml":
        "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\n",
    });
    const destination = join(root, ".claude/skills/demo/SKILL.md");
    const destinationBefore = await readFile(destination);
    const request = {
      from: ".skillset/shared/references/old.txt",
      rootPath: root,
      to: ".skillset/shared/references/new.txt",
    };

    await expect(planSourceRename(request)).rejects.toBeInstanceOf(
      SourceRenamePlanError
    );
    await expect(planSourceRename(request)).rejects.toThrow(
      "projected generated output is blocked"
    );
    await expect(
      renameSource({ ...request, expectedPlanHash: "unused" })
    ).rejects.toThrow("projected generated output is blocked");

    expect(await readFile(destination)).toEqual(destinationBefore);
    expect(
      await readFile(join(root, ".skillset/shared/references/old.txt"), "utf-8")
    ).toBe("old\n");
    await expect(
      access(join(root, ".skillset/shared/references/new.txt"))
    ).rejects.toThrow();
    await expect(access(join(root, ".skillset/snapshots"))).rejects.toThrow();
  });

  test("shadow preview includes repo-relative plugin feature sources", async () => {
    const root = await fixture({
      ".skillset/shared/partials/old.md": "Old\n",
      ".skillset/plugins/tools/skills/demo/SKILL.md":
        "---\nname: demo\ndescription: Demo\n---\n\nDemo\n",
      ".skillset/plugins/tools/skillset.yaml":
        "skillset:\n  name: tools\nmcp:\n  source: repo:integrations/tools-mcp.json\n",
      "integrations/tools-mcp.json": '{"mcpServers":{}}\n',
      "skillset.yaml":
        "skillset:\n  name: rename-fixture\ncompile:\n  targets: [claude]\n",
    });
    await buildSkillset(root);

    const plan = await planSourceRename({
      from: ".skillset/shared/partials/old.md",
      rootPath: root,
      to: ".skillset/shared/partials/new.md",
    });

    expect(plan.operations).toContainEqual({
      from: ".skillset/shared/partials/old.md",
      kind: "move",
      to: ".skillset/shared/partials/new.md",
    });
  });
});

async function fixture(
  files: Readonly<Record<string, string>>
): Promise<string> {
  const root = await createTestFixtureRoot("skillset-source-rename-");
  for (const [path, content] of Object.entries(files)) {
    const target = join(root, path);
    await mkdir(dirname(target), { recursive: true });
    await Bun.write(target, content);
  }
  return root;
}
