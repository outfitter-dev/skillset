import { describe, expect, it } from "bun:test";
import { normalizeSkillsetFixtureFiles } from "../../../../scripts/test-helpers/skillset-config";
import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { appendFile, chmod, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  buildSkillsetResult,
  diffSkillsetResult,
  getSkillsetFeature,
  inspectOutputBackups,
  restoreOutputBackup,
} from "@skillset/core";
import { explainPath } from "@skillset/core/internal/authoring";
import { buildSkillsetResultWithAuthority } from "../build";
import { assertCasePortableRenderedPaths } from "../render";

const DEMO_FIXTURE: Record<string, string> = {
  "skillset.yaml": `
skillset:
  name: core-build-root
claude: true
codex: false
cursor: false
`,
  ".skillset/skills/demo/SKILL.md": `
---
name: demo
description: Demo skill.
---

Body.
`,
};

describe("buildSkillsetResult", () => {
  it("composes the project SessionStart entry with a committed Claude settings island", async () => {
    const foreign = `{
  "hooks": {
    "SessionStart": [{ "matcher": "startup", "hooks": [{ "type": "command", "command": "foreign" }] }],
    "PostToolUse": [{ "hooks": [{ "type": "command", "command": "keep" }] }]
  },
  "foreign": { "format": "keep" }
}\n`;
    const root = await fixture({
      ...DEMO_FIXTURE,
      "skillset.yaml": `${DEMO_FIXTURE["skillset.yaml"]}\ncompile:\n  session_start_hook: on\n`,
      ".skillset/_claude/settings.json": foreign,
    });
    const result = await buildSkillsetResult(root);
    expect(result.ok).toBe(true);
    const settings = await readFile(join(root, ".claude/settings.json"), "utf8");
    expect(settings).toContain('"command": "foreign"');
    expect(settings).toContain('"command": "keep"');
    expect(settings).toContain("npx skillset hooks run session-start");
    expect((settings.match(/npx skillset hooks run session-start/g) ?? [])).toHaveLength(1);
    const foreignEdit = settings.replace('"format": "keep"', '"format": "changed outside Skillset"');
    expect(foreignEdit).not.toBe(settings);
    await writeFile(join(root, ".claude/settings.json"), foreignEdit);
    const diff = await diffSkillsetResult(root);
    expect(diff.data.changed).not.toContain(".claude/settings.json");
    expect((await buildSkillsetResult(root)).ok).toBe(true);
    expect(await readFile(join(root, ".claude/settings.json"), "utf8")).toBe(foreignEdit);
    const ownedEdit = foreignEdit.replace("startup|resume|clear|compact", "startup");
    await writeFile(join(root, ".claude/settings.json"), ownedEdit);
    await expect(diffSkillsetResult(root)).rejects.toThrow("divergent SessionStart command entry");
  });

  it("propagates later authored settings island changes through composition", async () => {
    const sourcePath = ".skillset/_claude/settings.json";
    const root = await fixture({
      ...DEMO_FIXTURE,
      "skillset.yaml": `${DEMO_FIXTURE["skillset.yaml"]}\ncompile:\n  session_start_hook: on\n`,
      [sourcePath]: '{"foreign":{"version":"before"}}',
    });
    expect((await buildSkillsetResult(root)).ok).toBe(true);
    await writeFile(join(root, sourcePath), '{"foreign":{"version":"after"}}\n');
    const diff = await diffSkillsetResult(root);
    expect(diff.data.changed).toContain(".claude/settings.json");
    expect((await buildSkillsetResult(root)).ok).toBe(true);
    const settings = await readFile(join(root, ".claude/settings.json"), "utf8");
    expect(JSON.parse(settings).foreign.version).toBe("after");
    expect(settings).toContain("npx skillset hooks run session-start");
  });

  it("fails closed when authored and foreign settings change together", async () => {
    const sourcePath = ".skillset/_claude/settings.json";
    const root = await fixture({
      ...DEMO_FIXTURE,
      "skillset.yaml": `${DEMO_FIXTURE["skillset.yaml"]}\ncompile:\n  session_start_hook: on\n`,
      [sourcePath]: '{"foreign":{"version":"before"}}',
    });
    expect((await buildSkillsetResult(root)).ok).toBe(true);
    const outputPath = join(root, ".claude/settings.json");
    const liveEdit = (await readFile(outputPath, "utf8")).replace("before", "local-change");
    await writeFile(outputPath, liveEdit);
    await writeFile(join(root, sourcePath), '{"foreign":{"version":"authored-change"}}\n');
    await expect(buildSkillsetResult(root)).rejects.toThrow("simultaneous authored island and foreign settings edits");
    expect(await readFile(outputPath, "utf8")).toBe(liveEdit);
  });

  it("returns settings island ownership after the project hook is turned off", async () => {
    const config = `${DEMO_FIXTURE["skillset.yaml"]}\ncompile:\n  session_start_hook: on\n`;
    const root = await fixture({
      ...DEMO_FIXTURE,
      "skillset.yaml": config,
      ".skillset/_claude/settings.json": '{"foreign":"keep"}',
    });
    expect((await buildSkillsetResult(root)).ok).toBe(true);
    const settingsPath = join(root, ".claude/settings.json");
    await writeFile(join(root, "skillset.yaml"), config.replace("session_start_hook: on", "session_start_hook: off"));
    expect((await buildSkillsetResult(root)).ok).toBe(true);
    const settings = await readFile(settingsPath, "utf8");
    expect(settings).toContain('"foreign":"keep"');
    expect(settings).not.toContain("npx skillset hooks run session-start");
    const lock = JSON.parse(await readFile(join(root, "skillset.lock"), "utf8")) as {
      items: Array<{ kind: string; outputPath: string }>;
    };
    expect(lock.items).not.toContainEqual(expect.objectContaining({ kind: "settings-entry", outputPath: ".claude/settings.json" }));
    expect(lock.items).toContainEqual(expect.objectContaining({ kind: "island", outputPath: ".claude/settings.json" }));
    const diff = await diffSkillsetResult(root);
    expect(diff.data.changed).not.toContain(".claude/settings.json");
    expect(diff.data.changed).not.toContain("skillset.lock");
  });

  it("hands an edited settings island back without losing foreign settings", async () => {
    const config = `${DEMO_FIXTURE["skillset.yaml"]}\ncompile:\n  session_start_hook: on\n`;
    const root = await fixture({
      ...DEMO_FIXTURE,
      "skillset.yaml": config,
      ".skillset/_claude/settings.json": '{"foreign":"authored"}',
    });
    expect((await buildSkillsetResult(root)).ok).toBe(true);
    const settingsPath = join(root, ".claude/settings.json");
    const local = (await readFile(settingsPath, "utf8")).replace('"authored"', '"local"');
    await writeFile(settingsPath, local);
    await writeFile(join(root, "skillset.yaml"), config.replace("session_start_hook: on", "session_start_hook: off"));
    expect((await buildSkillsetResult(root)).ok).toBe(true);
    const output = await readFile(settingsPath, "utf8");
    expect(output).toContain('"foreign":"local"');
    expect(output).not.toContain("npx skillset hooks run session-start");
    const lock = JSON.parse(await readFile(join(root, "skillset.lock"), "utf8")) as {
      items: Array<{ kind: string; outputPath: string }>;
    };
    expect(lock.items).not.toContainEqual(expect.objectContaining({ kind: "settings-entry", outputPath: ".claude/settings.json" }));
    expect(lock.items).toContainEqual(expect.objectContaining({ kind: "island", outputPath: ".claude/settings.json" }));
    const diff = await diffSkillsetResult(root);
    expect(diff.data.changed).not.toContain(".claude/settings.json");
    expect(diff.data.changed).not.toContain("skillset.lock");
  });

  it("hands the island back when the owned command is already gone but foreign settings changed", async () => {
    const config = `${DEMO_FIXTURE["skillset.yaml"]}\ncompile:\n  session_start_hook: on\n`;
    const root = await fixture({
      ...DEMO_FIXTURE,
      "skillset.yaml": config,
      ".skillset/_claude/settings.json": '{"foreign":"authored"}',
    });
    expect((await buildSkillsetResult(root)).ok).toBe(true);
    const settingsPath = join(root, ".claude/settings.json");
    const local = '{"foreign":"local"}';
    await writeFile(settingsPath, local);
    await writeFile(join(root, "skillset.yaml"), config.replace("session_start_hook: on", "session_start_hook: off"));
    expect((await buildSkillsetResult(root)).ok).toBe(true);
    expect(await readFile(settingsPath, "utf8")).toBe(local);
    const diff = await diffSkillsetResult(root);
    expect(diff.data.changed).not.toContain(".claude/settings.json");
    expect(diff.data.changed).not.toContain("skillset.lock");
  });

  it("does not discard accepted foreign settings when the authored island later changes", async () => {
    const config = `${DEMO_FIXTURE["skillset.yaml"]}\ncompile:\n  session_start_hook: on\n`;
    const sourcePath = ".skillset/_claude/settings.json";
    const root = await fixture({
      ...DEMO_FIXTURE,
      "skillset.yaml": config,
      [sourcePath]: '{"foreign":"authored"}',
    });
    expect((await buildSkillsetResult(root)).ok).toBe(true);
    const settingsPath = join(root, ".claude/settings.json");
    await writeFile(settingsPath, (await readFile(settingsPath, "utf8")).replace('"authored"', '"local"'));
    await writeFile(join(root, "skillset.yaml"), config.replace("session_start_hook: on", "session_start_hook: off"));
    expect((await buildSkillsetResult(root)).ok).toBe(true);
    const handback = await readFile(settingsPath, "utf8");
    await writeFile(join(root, sourcePath), '{"foreign":"new source"}\n');
    await expect(buildSkillsetResult(root)).rejects.toThrow("authored settings island changed alongside its live output");
    expect(await readFile(settingsPath, "utf8")).toBe(handback);
  });

  for (const nextMode of ["off", "on"] as const) {
    it(`applies a source-only island update after clean handback with the hook ${nextMode}`, async () => {
      const config = `${DEMO_FIXTURE["skillset.yaml"]}\ncompile:\n  session_start_hook: on\n`;
      const sourcePath = ".skillset/_claude/settings.json";
      const root = await fixture({
        ...DEMO_FIXTURE,
        "skillset.yaml": config,
        [sourcePath]: '{"foreign":"before"}',
      });
      expect((await buildSkillsetResult(root)).ok).toBe(true);
      await writeFile(join(root, "skillset.yaml"), config.replace("session_start_hook: on", "session_start_hook: off"));
      expect((await buildSkillsetResult(root)).ok).toBe(true);
      await writeFile(join(root, sourcePath), '{"foreign":"after"}\n');
      if (nextMode === "on") await writeFile(join(root, "skillset.yaml"), config);
      expect((await buildSkillsetResult(root)).ok).toBe(true);
      const settings = await readFile(join(root, ".claude/settings.json"), "utf8");
      expect(settings).toContain('"foreign":"after"');
      expect(settings.includes("npx skillset hooks run session-start")).toBe(nextMode === "on");
      expect((await diffSkillsetResult(root)).data.changed).toEqual([]);
    });
  }

  it("does not erase a byte-only local edit when the authored island changes after handback", async () => {
    const config = `${DEMO_FIXTURE["skillset.yaml"]}\ncompile:\n  session_start_hook: on\n`;
    const sourcePath = ".skillset/_claude/settings.json";
    const root = await fixture({
      ...DEMO_FIXTURE,
      "skillset.yaml": config,
      [sourcePath]: '{"foreign":"before"}',
    });
    expect((await buildSkillsetResult(root)).ok).toBe(true);
    await writeFile(join(root, "skillset.yaml"), config.replace("session_start_hook: on", "session_start_hook: off"));
    expect((await buildSkillsetResult(root)).ok).toBe(true);
    const settingsPath = join(root, ".claude/settings.json");
    const local = '{\n  "foreign": "before"\n}\n';
    await writeFile(settingsPath, local);
    await writeFile(join(root, sourcePath), '{"foreign":"after"}\n');
    await expect(buildSkillsetResult(root)).rejects.toThrow("authored settings island changed alongside its live output");
    expect(await readFile(settingsPath, "utf8")).toBe(local);
  });

  it("enables the hook with a clean source-only update to an off settings island", async () => {
    const config = `${DEMO_FIXTURE["skillset.yaml"]}\ncompile:\n  session_start_hook: off\n`;
    const sourcePath = ".skillset/_claude/settings.json";
    const root = await fixture({
      ...DEMO_FIXTURE,
      "skillset.yaml": config,
      [sourcePath]: '{"foreign":"before"}',
    });
    expect((await buildSkillsetResult(root)).ok).toBe(true);
    await writeFile(join(root, sourcePath), '{"foreign":"after"}\n');
    await writeFile(join(root, "skillset.yaml"), config.replace("session_start_hook: off", "session_start_hook: on"));
    expect((await buildSkillsetResult(root)).ok).toBe(true);
    const settings = await readFile(join(root, ".claude/settings.json"), "utf8");
    expect(settings).toContain('"foreign":"after"');
    expect(settings).toContain("npx skillset hooks run session-start");
    expect((await diffSkillsetResult(root)).data.changed).toEqual([]);
  });

  it("refuses an authored settings island over an unmanaged live settings file", async () => {
    const root = await fixture({
      ...DEMO_FIXTURE,
      "skillset.yaml": `${DEMO_FIXTURE["skillset.yaml"]}\ncompile:\n  session_start_hook: on\n`,
      ".skillset/_claude/settings.json": '{"foreign":"authored"}',
      ".claude/settings.json": '{"foreign":"unmanaged"}',
    });
    await expect(buildSkillsetResult(root)).rejects.toThrow("authored settings island conflicts with an unmanaged live file");
    expect(await readFile(join(root, ".claude/settings.json"), "utf8")).toBe('{"foreign":"unmanaged"}\n');
  });

  it("blocks a foreign settings edit that races partial rendering", async () => {
    const settings = {
      hooks: {
        SessionStart: [{ hooks: [{ type: "command", command: "foreign" }] }],
      },
      foreign: "before",
    };
    const root = await fixture({
      ...DEMO_FIXTURE,
      "skillset.yaml": `
skillset:
  name: core-build-root
claude: true
codex: false
cursor: false
compile:
  session_start_hook: on
`,
      ".claude/settings.json": `${JSON.stringify(settings, null, 2)}\n`,
    });
    const settingsPath = join(root, ".claude/settings.json");
    const raced = { ...settings, foreign: "after" };
    const result = await buildSkillsetResultWithAuthority(
      root,
      {},
      {},
      [],
      {
        afterRender: async () => {
          await writeFile(settingsPath, `${JSON.stringify(raced, null, 2)}\n`);
        },
      }
    );
    expect(result.ok).toBe(false);
    expect(result.outputState.state).toBe("blocked");
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "output-write-preimage-invalidated",
        outputPath: ".claude/settings.json",
        severity: "error",
      })
    );
    expect(await readFile(settingsPath, "utf8")).toBe(`${JSON.stringify(raced, null, 2)}\n`);
  });

  it("checks exact source authority even when the selected output is already current", async () => {
    const root = await fixture(DEMO_FIXTURE);
    expect((await buildSkillsetResult(root)).ok).toBe(true);
    const sourcePath = join(root, ".skillset/skills/demo/SKILL.md");
    const outputPath = join(root, ".claude/skills/demo/SKILL.md");
    const source = await readFile(sourcePath, "utf8");
    const output = await readFile(outputPath, "utf8");
    const concurrentSource = source.replace("Body.", "Concurrent body.");

    await expect(buildSkillsetResultWithAuthority(
      root,
      {},
      {
        reconciliation: {
          generated: { content: output, path: outputPath },
          sources: [{ content: source, path: sourcePath }],
        },
      },
      undefined,
      { afterRender: () => writeFile(sourcePath, concurrentSource, "utf8") }
    )).rejects.toThrow("read-only input changed since planning");
    expect(await readFile(sourcePath, "utf8")).toBe(concurrentSource);
    expect(await readFile(outputPath, "utf8")).toBe(output);
  });

  it("retains private mode while adding and removing the owned settings entry", async () => {
    if (process.platform === "win32") return;
    const config = `${DEMO_FIXTURE["skillset.yaml"]}\ncompile:\n  session_start_hook: on\n`;
    const root = await fixture({
      ...DEMO_FIXTURE,
      "skillset.yaml": config,
      ".claude/settings.json": '{"foreign":"keep"}\n',
    });
    const settingsPath = join(root, ".claude/settings.json");
    await chmod(settingsPath, 0o600);
    expect((await buildSkillsetResult(root)).ok).toBe(true);
    expect((await stat(settingsPath)).mode & 0o777).toBe(0o600);
    expect(await readFile(settingsPath, "utf8")).toContain('"foreign":"keep"');
    const lock = JSON.parse(await readFile(join(root, "skillset.lock"), "utf8")) as {
      items: Array<{ kind: string; fileModes: Record<string, string> }>;
    };
    expect(lock.items.find((item) => item.kind === "settings-entry")?.fileModes[".claude/settings.json"]).toBe("0600");
    expect((await diffSkillsetResult(root)).data.changed).not.toContain(".claude/settings.json");
    await writeFile(join(root, "skillset.yaml"), config.replace("session_start_hook: on", "session_start_hook: off"));
    expect((await buildSkillsetResult(root)).ok).toBe(true);
    expect((await stat(settingsPath)).mode & 0o777).toBe(0o600);
    expect(await readFile(settingsPath, "utf8")).toContain('"foreign":"keep"');
    expect(await Bun.file(join(root, "skillset.lock")).exists()).toBe(false);
    const offDiff = await diffSkillsetResult(root);
    expect(offDiff.data.changed).not.toContain(".claude/settings.json");
    expect(offDiff.data.changed).not.toContain("skillset.lock");
  });

  it("preserves an absent output target occupied after final approval", async () => {
    const root = await fixture(DEMO_FIXTURE);
    const occupiedPath = join(root, ".claude/skills/demo/SKILL.md");

    await expect(buildSkillsetResult(root, {}, {
      transactionOptions: {
        testHooks: {
          beforeInitialInspection: async () => {
            await mkdir(join(root, ".claude/skills/demo"), {
              recursive: true,
            });
            await Bun.write(occupiedPath, "unmanaged late occupant\n");
          },
        },
      },
    })).rejects.toThrow(
      "write target appeared after final approval: " +
        ".claude/skills/demo/SKILL.md"
    );

    expect(await readFile(occupiedPath, "utf-8")).toBe(
      "unmanaged late occupant\n"
    );
    expect(await Bun.file(
      join(root, ".claude/skills/skillset.lock")
    ).exists()).toBe(false);
    expect((await readdir(root)).filter((entry) =>
      entry.startsWith(".skillset-workspace-transaction-")
    )).toEqual([]);
  });

  it("rolls back writes, modes, and stale deletions after a late transaction failure", async () => {
    if (process.platform === "win32") return;
    const root = await fixture({
      ...DEMO_FIXTURE,
      ".skillset/shared/scripts/run.sh": "#!/bin/sh\necho before\n",
      ".skillset/skills/demo/SKILL.md": `
---
name: demo
description: Demo skill.
resources:
  scripts:
    - shared:scripts/run.sh
---

Before.
`,
      ".skillset/skills/stale/SKILL.md": `
---
name: stale
description: Stale skill.
---

Stale.
`,
    });
    const sourceScript = join(root, ".skillset/shared/scripts/run.sh");
    const demoOutput = join(root, ".claude/skills/demo/SKILL.md");
    const scriptOutput = join(root, ".claude/skills/demo/scripts/run.sh");
    const staleOutput = join(root, ".claude/skills/stale/SKILL.md");
    await chmod(sourceScript, 0o755);
    await buildSkillsetResult(root);
    const before = {
      demo: await readFile(demoOutput),
      script: await readFile(scriptOutput),
      scriptMode: (await stat(scriptOutput)).mode & 0o777,
      stale: await readFile(staleOutput),
    };

    await Bun.write(
      join(root, ".skillset/skills/demo/SKILL.md"),
      `
---
name: demo
description: Demo skill.
resources:
  scripts:
    - shared:scripts/run.sh
---

After.
`
    );
    await chmod(sourceScript, 0o644);
    await rm(join(root, ".skillset/skills/stale/SKILL.md"));

    await expect(buildSkillsetResult(root, {}, {
      transactionOptions: {
        testHooks: {
          beforeApply: (operation) => {
            if (operation.kind === "delete") {
              throw new Error("injected failure before stale deletion commit");
            }
          },
        },
      },
    })).rejects.toThrow("injected failure before stale deletion commit");

    expect(await readFile(demoOutput)).toEqual(before.demo);
    expect(await readFile(scriptOutput)).toEqual(before.script);
    expect((await stat(scriptOutput)).mode & 0o777).toBe(before.scriptMode);
    expect(await readFile(staleOutput)).toEqual(before.stale);
    expect((await readdir(root)).filter((entry) =>
      entry.startsWith(".skillset-workspace-transaction-")
    )).toEqual([]);
  });

  it("applies case-only resource destination renames transactionally", async () => {
    if (process.platform === "win32") return;
    const root = await fixture({
      ...DEMO_FIXTURE,
      ".skillset/shared/references/guide.md": "Original guide.\n",
      ".skillset/skills/demo/SKILL.md": `
---
name: demo
description: Demo skill.
resources:
  references:
    - from: shared:references/guide.md
      to: references/Guide.md
---

Body.
`,
    });
    const sourcePath = join(root, ".skillset/skills/demo/SKILL.md");
    const sourceResourcePath = join(
      root,
      ".skillset/shared/references/guide.md"
    );
    const resourceDirectory = join(root, ".claude/skills/demo/references");
    const originalOutputPath = join(resourceDirectory, "Guide.md");
    await chmod(sourceResourcePath, 0o644);
    await buildSkillsetResult(root);
    expect(await readdir(resourceDirectory)).toEqual(["Guide.md"]);
    expect((await stat(originalOutputPath)).mode & 0o777).toBe(0o644);

    await Bun.write(
      sourcePath,
      (await readFile(sourcePath, "utf8")).replace(
        "to: references/Guide.md",
        "to: references/guide.md"
      )
    );
    await Bun.write(sourceResourcePath, "Updated guide.\n");
    await chmod(sourceResourcePath, 0o755);

    await expect(buildSkillsetResult(root, {}, {
      transactionOptions: {
        testHooks: {
          beforeApply: (operation) => {
            if (
              operation.kind === "write" &&
              operation.path === ".claude/skills/skillset.lock"
            ) {
              throw new Error(
                "injected failure after case-only replacement write"
              );
            }
          },
        },
      },
    })).rejects.toThrow(
      "injected failure after case-only replacement write"
    );
    expect(await readdir(resourceDirectory)).toEqual(["Guide.md"]);
    expect(await readFile(originalOutputPath, "utf8")).toBe(
      "Original guide.\n"
    );
    expect((await stat(originalOutputPath)).mode & 0o777).toBe(0o644);

    const result = await buildSkillsetResult(root);

    expect(await readdir(resourceDirectory)).toEqual(["guide.md"]);
    expect(
      await readFile(join(resourceDirectory, "guide.md"), "utf8")
    ).toBe("Updated guide.\n");
    expect(
      (await stat(join(resourceDirectory, "guide.md"))).mode & 0o777
    ).toBe(0o755);
    expect(result.diagnostics).not.toContainEqual(expect.objectContaining({
      code: "unmanaged-output-collision",
    }));
    expect(result.writes.deletedPaths).toContain(
      ".claude/skills/demo/references/Guide.md"
    );
    expect(result.writes.writtenPaths).toContain(
      ".claude/skills/demo/references/guide.md"
    );
    expect((await readdir(root)).filter((entry) =>
      entry.startsWith(".skillset-workspace-transaction-")
    )).toEqual([]);
  });

  it("writes a case-only renamed destination when the managed source is missing", async () => {
    const root = await fixture({
      ...DEMO_FIXTURE,
      ".skillset/shared/references/guide.md": "Guide.\n",
      ".skillset/skills/demo/SKILL.md": `
---
name: demo
description: Demo skill.
resources:
  references:
    - from: shared:references/guide.md
      to: references/Guide.md
---

Body.
`,
    });
    const sourcePath = join(root, ".skillset/skills/demo/SKILL.md");
    const resourceDirectory = join(root, ".claude/skills/demo/references");
    const originalOutputPath = join(resourceDirectory, "Guide.md");
    const renamedOutputPath = join(resourceDirectory, "guide.md");
    await buildSkillsetResult(root);
    await rm(originalOutputPath);
    await Bun.write(
      sourcePath,
      (await readFile(sourcePath, "utf8")).replace(
        "to: references/Guide.md",
        "to: references/guide.md"
      )
    );

    const result = await buildSkillsetResult(root);

    expect(await readFile(renamedOutputPath, "utf8")).toBe("Guide.\n");
    expect(result.writes.writtenPaths).toContain(
      ".claude/skills/demo/references/guide.md"
    );
    expect(result.writes.deletedPaths).not.toContain(
      ".claude/skills/demo/references/Guide.md"
    );
    expect((await readdir(root)).filter((entry) =>
      entry.startsWith(".skillset-workspace-transaction-")
    )).toEqual([]);
  });

  it("rejects case-only ambiguous destinations before writing output", async () => {
    const root = await fixture({
      ...DEMO_FIXTURE,
      ".skillset/shared/references/guide-a.md": "First guide.\n",
      ".skillset/shared/references/guide-b.md": "Second guide.\n",
      ".skillset/skills/demo/SKILL.md": `
---
name: demo
description: Demo skill.
resources:
  references:
    - from: shared:references/guide-a.md
      to: references/Guide.md
    - from: shared:references/guide-b.md
      to: references/guide.md
---

Body.
`,
    });

    await expect(buildSkillsetResult(root)).rejects.toThrow(
      "skillset: generated output destinations use case-conflicting paths and are not portable: " +
        ".agents/skills/demo/references/Guide.md and " +
        ".agents/skills/demo/references/guide.md " +
        "(prefixes .agents/skills/demo/references/Guide.md and " +
        ".agents/skills/demo/references/guide.md); rename one source destination"
    );

    expect(await Bun.file(join(root, ".claude")).exists()).toBe(false);
    expect((await readdir(root)).filter((entry) =>
      entry.startsWith(".skillset-workspace-transaction-")
    )).toEqual([]);
  });

  it("rejects case-only ambiguous directory components before writing output", async () => {
    const root = await fixture({
      ...DEMO_FIXTURE,
      ".skillset/shared/references/guide-a.md": "First guide.\n",
      ".skillset/shared/references/guide-b.md": "Second guide.\n",
      ".skillset/skills/demo/SKILL.md": `
---
name: demo
description: Demo skill.
resources:
  references:
    - from: shared:references/guide-a.md
      to: references/Guide/a.md
    - from: shared:references/guide-b.md
      to: references/guide/b.md
---

Body.
`,
    });

    await expect(buildSkillsetResult(root)).rejects.toThrow(
      "skillset: generated output destinations use case-conflicting paths and are not portable: " +
        ".agents/skills/demo/references/Guide/a.md and " +
        ".agents/skills/demo/references/guide/b.md " +
        "(prefixes .agents/skills/demo/references/Guide and " +
        ".agents/skills/demo/references/guide); rename one source destination"
    );

    expect(await Bun.file(join(root, ".claude")).exists()).toBe(false);
    expect((await readdir(root)).filter((entry) =>
      entry.startsWith(".skillset-workspace-transaction-")
    )).toEqual([]);
  });

  it("detects case-only ambiguous Windows-style directory components", () => {
    expect(() => assertCasePortableRenderedPaths([
      ".claude\\skills\\demo\\references\\Guide\\a.md",
      ".claude\\skills\\demo\\references\\guide\\b.md",
    ])).toThrow(
      "skillset: generated output destinations use case-conflicting paths and are not portable: " +
        ".claude/skills/demo/references/Guide/a.md and " +
        ".claude/skills/demo/references/guide/b.md " +
        "(prefixes .claude/skills/demo/references/Guide and " +
        ".claude/skills/demo/references/guide); rename one source destination"
    );
  });

  it("applies managed file and directory output transitions transactionally", async () => {
    if (process.platform === "win32") return;
    const root = await fixture({
      ...DEMO_FIXTURE,
      ".skillset/shared/references/guide.md": "Original guide.\n",
      ".skillset/skills/demo/SKILL.md": `
---
name: demo
description: Demo skill.
resources:
  references:
    - from: shared:references/guide.md
      to: references/guide
---

Body.
`,
    });
    const sourcePath = join(root, ".skillset/skills/demo/SKILL.md");
    const sourceResourcePath = join(
      root,
      ".skillset/shared/references/guide.md"
    );
    const outputPath = join(
      root,
      ".claude/skills/demo/references/guide"
    );
    await chmod(sourceResourcePath, 0o644);
    await buildSkillsetResult(root);
    expect(await readFile(outputPath, "utf8")).toBe("Original guide.\n");
    expect((await stat(outputPath)).mode & 0o777).toBe(0o644);

    await Bun.write(
      sourcePath,
      (await readFile(sourcePath, "utf8")).replace(
        "to: references/guide",
        "to: references/guide/page.md"
      )
    );
    await Bun.write(sourceResourcePath, "Nested guide.\n");
    await chmod(sourceResourcePath, 0o755);

    await expect(buildSkillsetResult(root, {}, {
      transactionOptions: {
        testHooks: {
          beforeApply: (operation) => {
            if (
              operation.kind === "write" &&
              operation.path === ".claude/skills/skillset.lock"
            ) {
              throw new Error("injected failure after file-to-directory write");
            }
          },
        },
      },
    })).rejects.toThrow("injected failure after file-to-directory write");
    expect(await readFile(outputPath, "utf8")).toBe("Original guide.\n");
    expect((await stat(outputPath)).mode & 0o777).toBe(0o644);

    const nested = await buildSkillsetResult(root);
    const nestedOutputPath = join(outputPath, "page.md");
    expect(await readFile(nestedOutputPath, "utf8")).toBe("Nested guide.\n");
    expect((await stat(nestedOutputPath)).mode & 0o777).toBe(0o755);
    expect(nested.writes.deletedPaths).toContain(
      ".claude/skills/demo/references/guide"
    );
    expect(nested.writes.writtenPaths).toContain(
      ".claude/skills/demo/references/guide/page.md"
    );

    await Bun.write(
      sourcePath,
      (await readFile(sourcePath, "utf8")).replace(
        "to: references/guide/page.md",
        "to: references/guide"
      )
    );
    await Bun.write(sourceResourcePath, "Flat guide.\n");
    await chmod(sourceResourcePath, 0o644);

    await expect(buildSkillsetResult(root, {}, {
      transactionOptions: {
        testHooks: {
          beforeApply: (operation) => {
            if (
              operation.kind === "write" &&
              operation.path === ".claude/skills/skillset.lock"
            ) {
              throw new Error("injected failure after directory-to-file write");
            }
          },
        },
      },
    })).rejects.toThrow("injected failure after directory-to-file write");
    expect(await readFile(nestedOutputPath, "utf8")).toBe("Nested guide.\n");
    expect((await stat(nestedOutputPath)).mode & 0o777).toBe(0o755);

    const flat = await buildSkillsetResult(root);
    expect(await readFile(outputPath, "utf8")).toBe("Flat guide.\n");
    expect((await stat(outputPath)).mode & 0o777).toBe(0o644);
    expect(flat.writes.deletedPaths).toContain(
      ".claude/skills/demo/references/guide/page.md"
    );
    expect(flat.writes.writtenPaths).toContain(
      ".claude/skills/demo/references/guide"
    );
    expect((await readdir(root)).filter((entry) =>
      entry.startsWith(".skillset-workspace-transaction-")
    )).toEqual([]);
  });

  it("refuses to replace a managed output directory containing unmanaged files", async () => {
    const root = await fixture({
      ...DEMO_FIXTURE,
      ".skillset/shared/references/guide.md": "Nested guide.\n",
      ".skillset/skills/demo/SKILL.md": `
---
name: demo
description: Demo skill.
resources:
  references:
    - from: shared:references/guide.md
      to: references/guide/page.md
---

Body.
`,
    });
    const sourcePath = join(root, ".skillset/skills/demo/SKILL.md");
    const outputDirectory = join(
      root,
      ".claude/skills/demo/references/guide"
    );
    await buildSkillsetResult(root);
    await Bun.write(join(outputDirectory, "unmanaged.txt"), "Keep me.\n");
    await Bun.write(
      sourcePath,
      (await readFile(sourcePath, "utf8")).replace(
        "to: references/guide/page.md",
        "to: references/guide"
      )
    );

    const result = await buildSkillsetResult(root);

    expect(result.ok).toBe(false);
    expect(result.outputState.state).toBe("blocked");
    expect(result.diagnostics).toContainEqual(expect.objectContaining({
      code: "unmanaged-output-collision",
      outputPath:
        ".claude/skills/demo/references/guide/unmanaged.txt",
    }));
    expect(await readFile(join(outputDirectory, "page.md"), "utf8")).toBe(
      "Nested guide.\n"
    );
    expect(
      await readFile(join(outputDirectory, "unmanaged.txt"), "utf8")
    ).toBe("Keep me.\n");
  });

  it("blocks a distinct equal unmanaged case-variant resource destination", async () => {
    const root = await fixture({
      ...DEMO_FIXTURE,
      ".skillset/shared/references/guide.md": "Managed guide.\n",
      ".skillset/skills/demo/SKILL.md": `
---
name: demo
description: Demo skill.
resources:
  references:
    - from: shared:references/guide.md
      to: references/Guide.md
---

Body.
`,
    });
    if (!(await supportsDistinctCasePaths(root))) return;

    const sourcePath = join(root, ".skillset/skills/demo/SKILL.md");
    const resourceDirectory = join(root, ".claude/skills/demo/references");
    await buildSkillsetResult(root);
    const managedPath = join(resourceDirectory, "Guide.md");
    const unmanagedPath = join(resourceDirectory, "guide.md");
    const managedMode = (await stat(managedPath)).mode & 0o777;
    await Bun.write(
      sourcePath,
      (await readFile(sourcePath, "utf8")).replace(
        "to: references/Guide.md",
        "to: references/guide.md"
      )
    );
    await Bun.write(unmanagedPath, "Managed guide.\n");
    await chmod(unmanagedPath, managedMode);
    expect(await readFile(unmanagedPath, "utf8")).toBe(
      await readFile(managedPath, "utf8")
    );
    expect((await stat(unmanagedPath)).mode & 0o777).toBe(managedMode);

    const result = await buildSkillsetResult(root);

    expect(result.ok).toBe(false);
    expect(result.outputState.state).toBe("blocked");
    expect(result.diagnostics).toContainEqual(expect.objectContaining({
      code: "unmanaged-output-collision",
      outputPath: ".claude/skills/demo/references/guide.md",
    }));
    expect(result.writes).toEqual({
      deletedPaths: [],
      mode: "read",
      paths: [],
      writtenPaths: [],
    });
    expect((await readdir(resourceDirectory)).toSorted()).toEqual([
      "Guide.md",
      "guide.md",
    ]);
    expect(
      await readFile(managedPath, "utf8")
    ).toBe("Managed guide.\n");
    expect(
      await readFile(unmanagedPath, "utf8")
    ).toBe("Managed guide.\n");
    expect((await stat(managedPath)).mode & 0o777).toBe(managedMode);
    expect((await stat(unmanagedPath)).mode & 0o777).toBe(managedMode);
  });

  it("reports actual writes and deletions instead of planned managed paths", async () => {
    const root = await fixture({
      ...DEMO_FIXTURE,
      ".skillset/skills/stale/SKILL.md": `
---
name: stale
description: Stale skill.
---

Stale.
`,
    });
    const expectedOutput = ".claude/skills/demo/SKILL.md";
    const staleOutput = ".claude/skills/stale/SKILL.md";

    const first = await buildSkillsetResult(root);

    expect(first.writes.writtenPaths).toContain(expectedOutput);
    expect(first.writes.deletedPaths).toEqual([]);
    expect(first.writes.paths).toEqual(first.writes.writtenPaths);

    const second = await buildSkillsetResult(root);

    expect(second.writes).toEqual({
      deletedPaths: [],
      mode: "write",
      paths: [],
      writtenPaths: [],
    });

    await rm(join(root, ".skillset/skills/stale/SKILL.md"));
    const third = await buildSkillsetResult(root);

    expect(third.writes.writtenPaths).toEqual([
      ".agents/skills/skillset.lock",
      ".claude/skills/skillset.lock",
    ]);
    const staleAgentOutput = ".agents/skills/stale/SKILL.md";
    expect(third.writes.deletedPaths).toEqual([staleAgentOutput, staleOutput]);
    expect(third.writes.paths).toEqual([
      ".agents/skills/skillset.lock",
      staleAgentOutput,
      ".claude/skills/skillset.lock",
      staleOutput,
    ]);
  });

  it("backs up managed target edits and restores the original safely", async () => {
    const { root, result } = await managedEditedBackup("# Hand Authored Skill\n");
    const backupRunId = result.writes.backupRunId;

    expect(backupRunId).toBeString();
    expect(result.diagnostics).toContainEqual(expect.objectContaining({
      code: "managed-output-edited",
      featureId: "output-safety",
      outputPath: ".claude/skills/demo/SKILL.md",
      severity: "warning",
    }));
    expectKnownDiagnosticFeatureIds(result.diagnostics);
    expect(result.writes.backupManifestPath).toBe(`.skillset/snapshots/${backupRunId}/manifest.json`);
    expect(result.writes.backupRecords).toContainEqual(expect.objectContaining({
      action: "overwrite",
      backupPath: "files/.claude/skills/demo/SKILL.md",
      reason: "managed-target-edit",
      targetPath: ".claude/skills/demo/SKILL.md",
    }));
    const manifest = JSON.parse(await readFile(join(root, `.skillset/snapshots/${backupRunId}/manifest.json`), "utf8")) as {
      readonly schemaVersion?: number;
      readonly storage?: { readonly commit?: string; readonly gitDir?: string; readonly kind?: string };
    };
    expect(manifest.schemaVersion).toBe(2);
    expect(manifest.storage).toEqual(expect.objectContaining({
      commit: expect.stringMatching(/^[a-f0-9]{40,64}$/),
      gitDir: `.skillset/snapshots/${backupRunId}/git`,
      kind: "git",
    }));
    expect(await Bun.file(join(root, `.skillset/snapshots/${backupRunId}/git/config`)).exists()).toBe(true);
    expect(await Bun.file(join(root, `.skillset/snapshots/${backupRunId}/files/.claude/skills/demo/SKILL.md`)).exists()).toBe(false);
    expect(await readFile(join(root, ".claude/skills/demo/SKILL.md"), "utf8")).toContain("Body.");

    const preview = await restoreOutputBackup(root, backupRunId ?? "");
    expect(preview.write).toBe(false);
    expect(preview.restoredPaths).toEqual([".claude/skills/demo/SKILL.md"]);

    const restored = await restoreOutputBackup(root, backupRunId ?? "", { write: true });
    expect(restored.write).toBe(true);
    expect(await readFile(join(root, ".claude/skills/demo/SKILL.md"), "utf8")).toContain("# Hand Authored Skill");
  });

  it("lists no backups without creating the missing snapshot root", async () => {
    const root = await fixture(DEMO_FIXTURE);

    expect(await inspectOutputBackups(root)).toEqual({ runs: [] });
    expect(await Bun.file(join(root, ".skillset/snapshots")).exists()).toBe(false);
  });

  it("lists valid backups and records in deterministic order", async () => {
    const { root, result: first } = await managedEditedBackup("# First target edit\n");
    await Bun.write(join(root, ".claude/skills/demo/SKILL.md"), "# Second target edit\n");
    const second = await buildSkillsetResult(root);

    const inspection = await inspectOutputBackups(root);
    const expectedRunIds = [first.writes.backupRunId, second.writes.backupRunId]
      .filter((runId): runId is string => runId !== undefined)
      .toSorted();

    expect(inspection.runs.map((run) => run.runId)).toEqual(expectedRunIds);
    expect(inspection.runs).toEqual(expect.arrayContaining(expectedRunIds.map((runId) => expect.objectContaining({
      manifestPath: `.skillset/snapshots/${runId}/manifest.json`,
      records: [expect.objectContaining({
        action: "overwrite",
        state: "restorable-now",
        targetPath: ".claude/skills/demo/SKILL.md",
      })],
      state: "restorable-now",
    }))));
    const selected = inspection.runs.find((run) => run.state === "restorable-now");
    expect(selected).toBeDefined();
    await expect(restoreOutputBackup(root, selected?.runId ?? "")).resolves.toMatchObject({
      runId: selected?.runId,
      write: false,
    });
  });

  it("blocks overwrite and delete backups whose targets have reappeared or changed", async () => {
    const { root: overwriteRoot, result: overwrite } = await managedEditedBackup("# Target edit\n");
    await Bun.write(join(overwriteRoot, ".claude/skills/demo/SKILL.md"), "# Changed after backup\n");

    const overwriteInspection = await inspectOutputBackups(overwriteRoot);
    expect(overwriteInspection.runs).toContainEqual(expect.objectContaining({
      runId: overwrite.writes.backupRunId,
      records: [expect.objectContaining({
        state: "blocked-by-current-target",
        targetPath: ".claude/skills/demo/SKILL.md",
      })],
      state: "blocked-by-current-target",
    }));

    const deleteRoot = await fixture({
      ...DEMO_FIXTURE,
      ".skillset/skills/stale/SKILL.md": "---\nname: stale\ndescription: Stale skill.\n---\n\nStale.\n",
    });
    await buildSkillsetResult(deleteRoot);
    await Bun.write(join(deleteRoot, ".claude/skills/stale/SKILL.md"), "hand edit\n");
    await rm(join(deleteRoot, ".skillset/skills/stale/SKILL.md"));
    const deletion = await buildSkillsetResult(deleteRoot);
    await Bun.write(join(deleteRoot, ".claude/skills/stale/SKILL.md"), "reappeared\n");

    const deleteInspection = await inspectOutputBackups(deleteRoot);
    expect(deleteInspection.runs).toContainEqual(expect.objectContaining({
      runId: deletion.writes.backupRunId,
      records: [expect.objectContaining({
        action: "delete",
        state: "blocked-by-current-target",
        targetPath: ".claude/skills/stale/SKILL.md",
      })],
      state: "blocked-by-current-target",
    }));
  });

  it("isolates corrupt sibling backups and reports malformed manifests, missing stores, and invalid payload hashes", async () => {
    const { root, result: valid } = await managedEditedBackup("# Target edit\n");
    const validRunId = valid.writes.backupRunId ?? "";
    await mkdir(join(root, ".skillset/snapshots/badbeef1"), { recursive: true });
    await Bun.write(join(root, ".skillset/snapshots/badbeef1/manifest.json"), "{}\n");

    const malformedInspection = await inspectOutputBackups(root);
    expect(malformedInspection.runs).toContainEqual(expect.objectContaining({
      runId: validRunId,
      state: "restorable-now",
    }));
    expect(malformedInspection.runs).toContainEqual(expect.objectContaining({
      runId: "badbeef1",
      records: [],
      state: "corrupt-or-unavailable",
    }));

    const validManifestPath = join(root, `.skillset/snapshots/${validRunId}/manifest.json`);
    const validManifest = JSON.parse(await readFile(validManifestPath, "utf8")) as { records: unknown[] };
    validManifest.records.push({});
    await Bun.write(validManifestPath, `${JSON.stringify(validManifest)}\n`);
    const malformedSiblingInspection = await inspectOutputBackups(root);
    expect(malformedSiblingInspection.runs).toContainEqual(expect.objectContaining({
      runId: validRunId,
      records: expect.arrayContaining([
        expect.objectContaining({ state: "restorable-now", targetPath: ".claude/skills/demo/SKILL.md" }),
        expect.objectContaining({ state: "corrupt-or-unavailable" }),
      ]),
      state: "corrupt-or-unavailable",
    }));

    await rm(join(root, `.skillset/snapshots/${validRunId}/git`), { force: true, recursive: true });
    const missingStoreInspection = await inspectOutputBackups(root);
    expect(missingStoreInspection.runs).toContainEqual(expect.objectContaining({
      runId: validRunId,
      detail: expect.stringContaining("backup git store is missing"),
      records: expect.arrayContaining([expect.objectContaining({
        action: "overwrite",
        state: "corrupt-or-unavailable",
        targetPath: ".claude/skills/demo/SKILL.md",
      })]),
      state: "corrupt-or-unavailable",
    }));

    const { root: emptyRoot, result: emptyBackup } = await managedEditedBackup("# Target edit\n");
    const emptyRunId = emptyBackup.writes.backupRunId ?? "";
    const emptyManifestPath = join(emptyRoot, `.skillset/snapshots/${emptyRunId}/manifest.json`);
    const emptyManifest = JSON.parse(await readFile(emptyManifestPath, "utf8")) as {
      generatedBy: string;
      records: unknown[];
    };
    emptyManifest.generatedBy = "foreign@1.0.0";
    await Bun.write(emptyManifestPath, `${JSON.stringify(emptyManifest)}\n`);
    const foreignInspection = await inspectOutputBackups(emptyRoot);
    expect(foreignInspection.runs).toContainEqual(expect.objectContaining({
      detail: expect.stringContaining("invalid generatedBy binding"),
      records: [],
      runId: emptyRunId,
      state: "corrupt-or-unavailable",
    }));

    emptyManifest.generatedBy = "skillset@0.1.0";
    emptyManifest.records = [];
    await Bun.write(emptyManifestPath, `${JSON.stringify(emptyManifest)}\n`);

    const emptyInspection = await inspectOutputBackups(emptyRoot);
    expect(emptyInspection.runs).toContainEqual(expect.objectContaining({
      detail: expect.stringContaining("has no records"),
      records: [],
      runId: emptyRunId,
      state: "corrupt-or-unavailable",
    }));

    const { root: hashRoot, result: hashBackup } = await managedEditedBackup("# Target edit\n");
    const hashRunId = hashBackup.writes.backupRunId ?? "";
    const manifestPath = join(hashRoot, `.skillset/snapshots/${hashRunId}/manifest.json`);
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as { records: Array<{ originalHash: string }> };
    manifest.records[0]!.originalHash = `sha256:${"0".repeat(64)}`;
    await Bun.write(manifestPath, `${JSON.stringify(manifest)}\n`);

    const hashInspection = await inspectOutputBackups(hashRoot);
    expect(hashInspection.runs).toContainEqual(expect.objectContaining({
      runId: hashRunId,
      records: [expect.objectContaining({
        detail: expect.stringContaining("backup payload hash changed"),
        state: "corrupt-or-unavailable",
      })],
      state: "corrupt-or-unavailable",
    }));
  });

  it("reads only snapshot stores that hold what Skillset writes", async () => {
    const changes: ReadonlyArray<readonly [name: string, change: (gitDir: string) => Promise<unknown>]> = [
      ["remote.origin.url", (gitDir) => appendFile(join(gitDir, "config"), '[remote "origin"]\n\turl = ./elsewhere\n')],
      ["include.path", (gitDir) => appendFile(join(gitDir, "config"), "[include]\n\tpath = elsewhere\n")],
      ["extensions.refstorage", (gitDir) => appendFile(join(gitDir, "config"), "[extensions]\n\trefStorage = files://elsewhere\n")],
      ["config", (gitDir) => rm(join(gitDir, "config"))],
      ["commondir", (gitDir) => Bun.write(join(gitDir, "commondir"), ".\n")],
      ["objects/info/alternates", (gitDir) => Bun.write(join(gitDir, "objects/info/alternates"), "../elsewhere\n")],
    ];
    for (const [name, change] of changes) {
      const { root, result } = await managedEditedBackup("# Target edit\n");
      const runId = result.writes.backupRunId ?? "";
      await change(join(root, `.skillset/snapshots/${runId}/git`));

      const inspection = await inspectOutputBackups(root);
      expect(inspection.runs).toEqual([expect.objectContaining({
        detail: expect.stringContaining(name),
        runId,
        state: "corrupt-or-unavailable",
      })]);
      await expect(restoreOutputBackup(root, runId, { write: true })).rejects.toThrow(name);
    }
  });

  it("keeps a snapshot restorable when the user's Git template and defaults add settings", async () => {
    const template = await fixture({ config: '[remote "origin"]\n\turl = ./elsewhere\n' });
    const previous = process.env.GIT_TEMPLATE_DIR;
    process.env.GIT_TEMPLATE_DIR = template;
    try {
      const { root, result } = await managedEditedBackup("# Target edit\n");
      const gitDir = join(root, `.skillset/snapshots/${result.writes.backupRunId}/git`);
      // Git writes these two itself when core.sharedRepository is set.
      await appendFile(join(gitDir, "config"), "[core]\n\tsharedRepository = 1\n[receive]\n\tdenyNonFastforwards = true\n");
      expect((await inspectOutputBackups(root)).runs).toEqual([expect.objectContaining({ state: "restorable-now" })]);
    } finally {
      if (previous === undefined) delete process.env.GIT_TEMPLATE_DIR;
      else process.env.GIT_TEMPLATE_DIR = previous;
    }
  });

  it("restores a snapshot made while the user's Git config sets init defaults", async () => {
    const settings: Record<string, string> = {
      GIT_CONFIG_COUNT: "3",
      GIT_CONFIG_KEY_0: "init.defaultSubmodulePathConfig",
      GIT_CONFIG_VALUE_0: "true",
      GIT_CONFIG_KEY_1: "init.defaultRefFormat",
      GIT_CONFIG_VALUE_1: "reftable",
      GIT_CONFIG_KEY_2: "init.defaultObjectFormat",
      GIT_CONFIG_VALUE_2: "sha256",
    };
    const previous = Object.fromEntries(Object.keys(settings).map((key) => [key, process.env[key]]));
    Object.assign(process.env, settings);
    try {
      const { root, result } = await managedEditedBackup("# Target edit\n");
      const runId = result.writes.backupRunId ?? "";
      expect((await inspectOutputBackups(root)).runs).toEqual([expect.objectContaining({ runId, state: "restorable-now" })]);
      await restoreOutputBackup(root, runId, { write: true });
      expect(await readFile(join(root, ".claude/skills/demo/SKILL.md"), "utf8")).toBe("# Target edit\n");
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("reports unmanaged collisions before writing backups", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: unmanaged-preview-root
claude: true
codex: false
cursor: false
`,
      ".skillset/RULES.md": `
# Generated Instructions
`,
      ".claude/CLAUDE.md": `
# Hand Authored Instructions
`,
    });

    const preview = await diffSkillsetResult(root);

    expect(preview.diagnostics).toContainEqual(expect.objectContaining({
      code: "unmanaged-output-collision",
      featureId: "output-safety",
      message: expect.stringContaining("requires an explicit recovery decision"),
      outputPath: ".claude/CLAUDE.md",
      severity: "warning",
    }));
    expectKnownDiagnosticFeatureIds(preview.diagnostics);
    expect(await Bun.file(join(root, ".skillset/snapshots")).exists()).toBe(false);
    expect(await readFile(join(root, ".claude/CLAUDE.md"), "utf8")).toContain("# Hand Authored Instructions");
  });

  it("backs up target-side edits before replacing managed output", async () => {
    const root = await fixture(DEMO_FIXTURE);
    const outputPath = ".claude/skills/demo/SKILL.md";

    await buildSkillsetResult(root);
    await Bun.write(join(root, outputPath), "hand edit\n");

    const preview = await diffSkillsetResult(root);
    expect(preview.diagnostics).toContainEqual(expect.objectContaining({
      code: "managed-output-edited",
      message: expect.stringContaining("will be backed up before overwrite"),
      outputPath,
    }));
    const result = await buildSkillsetResult(root);
    const backupRunId = result.writes.backupRunId;

    expect(backupRunId).toBeString();
    expect(result.diagnostics).toContainEqual(expect.objectContaining({
      code: "managed-output-edited",
      featureId: "output-safety",
      outputPath,
      severity: "warning",
    }));
    expect(result.writes.backupRecords).toContainEqual(expect.objectContaining({
      action: "overwrite",
      backupPath: `files/${outputPath}`,
      reason: "managed-target-edit",
      sourcePath: ".skillset/skills/demo/SKILL.md",
      targetPath: outputPath,
    }));

    const manifest = JSON.parse(await readFile(join(root, `.skillset/snapshots/${backupRunId}/manifest.json`), "utf8")) as {
      readonly records: readonly unknown[];
    };
    expect(manifest.records).toContainEqual(expect.objectContaining({
      backupPath: `files/${outputPath}`,
      sourcePath: ".skillset/skills/demo/SKILL.md",
      targetPath: outputPath,
    }));
    expect(await inspectOutputBackups(root)).toEqual(expect.objectContaining({
      runs: expect.arrayContaining([expect.objectContaining({
        records: expect.arrayContaining([expect.objectContaining({
          state: "restorable-now",
          targetPath: outputPath,
        })]),
        runId: backupRunId,
        state: "restorable-now",
      })]),
    }));
    await expect(restoreOutputBackup(root, backupRunId ?? "")).resolves.toMatchObject({
      restoredPaths: [outputPath],
      write: false,
    });

    await restoreOutputBackup(root, backupRunId ?? "", { write: true });
    expect(await readFile(join(root, outputPath), "utf8")).toBe("hand edit\n");
  });

  it("rejects platform-specific and escaping backup manifest record paths", async () => {
    const root = await fixture(DEMO_FIXTURE);
    const outputPath = ".claude/skills/demo/SKILL.md";

    await buildSkillsetResult(root);
    await Bun.write(join(root, outputPath), "hand edit\n");
    const backup = await buildSkillsetResult(root);
    const backupRunId = backup.writes.backupRunId ?? "";
    const manifestPath = join(root, `.skillset/snapshots/${backupRunId}/manifest.json`);
    const original = JSON.parse(await readFile(manifestPath, "utf8")) as {
      records: Array<{ backupPath: string; sourcePath?: string; targetPath: string }>;
    };
    const unsafePaths = ["C:/escape", "//server/share", "nested\\file.md", "nested/../file.md"];

    for (const unsafePath of unsafePaths) {
      const manifest = structuredClone(original);
      manifest.records[0]!.backupPath = `files/${unsafePath}`;
      manifest.records[0]!.targetPath = unsafePath;
      await Bun.write(manifestPath, `${JSON.stringify(manifest)}\n`);
      const inspection = await inspectOutputBackups(root);
      expect(inspection.runs).toContainEqual(expect.objectContaining({
        runId: backupRunId,
        state: "corrupt-or-unavailable",
      }));
    }

    for (const unsafePath of unsafePaths) {
      const manifest = structuredClone(original);
      manifest.records[0]!.sourcePath = unsafePath;
      await Bun.write(manifestPath, `${JSON.stringify(manifest)}\n`);
      const inspection = await inspectOutputBackups(root);
      expect(inspection.runs).toContainEqual(expect.objectContaining({
        runId: backupRunId,
        state: "corrupt-or-unavailable",
      }));
    }
  });

  it("backs up edited multi-file outputs even when a sibling output is missing", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: multi-file-root
claude: true
codex: false
`,
      ".skillset/shared/references/common.md": `
# Common Reference
`,
      ".skillset/skills/resourceful/SKILL.md": `
---
name: resourceful
description: Resourceful skill.
resources:
  references:
    - shared:references/common.md
---

Read [common](shared:references/common.md).
`,
    });
    const outputPath = ".claude/skills/resourceful/SKILL.md";
    const siblingPath = ".claude/skills/resourceful/references/common.md";

    await buildSkillsetResult(root);
    await Bun.write(join(root, outputPath), "hand edit\n");
    await rm(join(root, siblingPath));

    const result = await buildSkillsetResult(root);
    const backupRunId = result.writes.backupRunId;

    expect(backupRunId).toBeString();
    expect(result.diagnostics).toContainEqual(expect.objectContaining({
      code: "managed-output-edited",
      outputPath,
      severity: "warning",
    }));
    expect(result.writes.backupRecords).toContainEqual(expect.objectContaining({
      action: "overwrite",
      reason: "managed-target-edit",
      targetPath: outputPath,
    }));

    await restoreOutputBackup(root, backupRunId ?? "", { write: true });
    expect(await readFile(join(root, outputPath), "utf8")).toBe("hand edit\n");
  });

  it("leaves unrelated unmanaged files inside output roots alone", async () => {
    const root = await fixture({
      ...DEMO_FIXTURE,
      "skillset.yaml": `
skillset:
  name: core-build-root
compile:
  build: all
claude: true
codex: false
`,
    });
    const unmanagedPath = ".claude/skills/notes.txt";
    await Bun.write(join(root, unmanagedPath), "keep me\n");

    await buildSkillsetResult(root);

    expect(await readFile(join(root, unmanagedPath), "utf8")).toBe("keep me\n");
  });

  it("validates skill, agent, and rule frontmatter with the shared schemas", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: shared-frontmatter-root
claude: true
codex: true
`,
      ".skillset/subagents/reviewer.md": `
---
name: reviewer
description: Reviews project changes.
skills:
  - demo
codex:
  model: gpt-5-codex
claude:
  model: sonnet
---

Review the change.
`,
      ".skillset/rules/root.md": `
---
name: root
dialect: claude
claude:
  paths:
    - src/**
---

# Project Instructions
`,
      ".skillset/skills/demo/SKILL.md": `
---
name: demo
description: Demo skill.
dependencies:
  plugins:
    - plugin:base
metadata:
  skillset.schema: "1"
  version: 1.0.0
supports:
  packages: []
codex:
  model: gpt-5-codex
---

Body.
`,
    });

    const result = await buildSkillsetResult(root);

    expect(result.diagnostics).toEqual([]);
    expect(result.writes.writtenPaths).toEqual(expect.arrayContaining([
      ".agents/skills/demo/SKILL.md",
      ".claude/agents/reviewer.md",
      ".claude/rules/root.md",
      ".codex/agents/reviewer.toml",
      "AGENTS.md",
    ]));
  });

  it("renders and records target-scoped provider-native project-agent skills", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: provider-native-agent-skill-root
claude: true
codex: true
cursor: true
`,
      ".skillset/subagents/clark.md": `
---
name: clark
description: Architectural conscience.
claude:
  model: fable
  skills:
    - be-clark
    - native: trails
codex:
  skills:
    - be-clark
    - native: trails
cursor:
  skills:
    - be-clark
    - native: trails
---

Review the architecture.
`,
      ".skillset/skills/be-clark/SKILL.md": `
---
name: be-clark
description: Clark identity.
---

Apply Clark's identity.
`,
    });

    await buildSkillsetResult(root);

    const outputPaths = [
      ".claude/agents/clark.md",
      ".codex/agents/clark.toml",
      ".cursor/agents/clark.md",
    ] as const;
    const [claudeOutput, codexOutput, cursorOutput] = await Promise.all(
      outputPaths.map((outputPath) =>
        readFile(join(root, outputPath), "utf8")
      )
    );
    expect(claudeOutput).toContain("model: fable");
    expect(claudeOutput).toContain("skills:\n  - be-clark\n  - trails");
    expect(codexOutput).toContain("- be-clark\\n- trails");
    expect(cursorOutput).toContain("skills:\n  - be-clark\n  - trails");

    const lock = JSON.parse(
      await readFile(join(root, "skillset.lock"), "utf8")
    ) as {
      readonly items: readonly {
        readonly outputPath: string;
        readonly skillReferences?: readonly unknown[];
      }[];
    };
    const expectedReferences = [
      {
        authored: "be-clark",
        ownership: "managed",
        rendered: "be-clark",
      },
      {
        authored: "trails",
        ownership: "provider-native",
        rendered: "trails",
      },
    ];
    for (const outputPath of outputPaths) {
      expect(
        lock.items.find((item) => item.outputPath === outputPath)
          ?.skillReferences
      ).toEqual(expectedReferences);
    }

    const outputPath = outputPaths[0];
    await Bun.write(join(root, outputPath), `${claudeOutput}\n# drift\n`);
    const drift = await diffSkillsetResult(root);
    expect(drift.data.changed).toContain(outputPath);
  });

  it("resolves marked path references for bundles and source-backed project surfaces", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: path-reference-root
claude: true
codex: true
cursor: true
`,
      ".skillset/shared/references/shared.md": "Shared guide.",
      ".skillset/skills/guide/SKILL.md": `
---
name: guide
description: Guide skill.
resources:
  references:
    - from: shared:references/shared.md
      to: references/shared-guide.md
---

Read @{{shared:references/local.md}} and @{{shared:references/shared.md}}.
`,
      ".skillset/shared/references/local.md": "Local guide.",
      ".skillset/skills/guide/agents/openai.yaml": `
interface:
  display_name: Guide
  short_description: Read @{{shared:references/shared.md}}.
`,
      ".skillset/rules/root.md": `
Read @{{shared:references/rule.md}}.
`,
      ".skillset/shared/references/rule.md": "Rule guide.",
      ".skillset/subagents/reviewer.md": `
---
name: reviewer
description: Reviews project changes.
initialPrompt: Start with @{{shared:references/agent.md}}.
---

Read @{{shared:references/agent.md}}.
`,
      ".skillset/shared/references/agent.md": "Agent guide.",
    });

    await buildSkillsetResult(root);

    expect(
      await readFile(join(root, ".claude/skills/guide/SKILL.md"), "utf8")
    ).toContain("Read @references/local.md and @references/shared-guide.md.");
    expect(
      await readFile(
        join(root, ".agents/skills/guide/agents/openai.yaml"),
        "utf8"
      )
    ).toContain("Read @references/shared-guide.md.");
    expect(
      await readFile(join(root, ".claude/rules/root.md"), "utf8")
    ).toContain("@../../.skillset/shared/references/rule.md");
    expect(await readFile(join(root, "AGENTS.md"), "utf8")).toContain(
      "@.skillset/shared/references/rule.md"
    );
    expect(
      await readFile(join(root, ".cursor/rules/root.mdc"), "utf8")
    ).toContain("@../../.skillset/shared/references/rule.md");
    for (const path of [
      ".claude/agents/reviewer.md",
      ".codex/agents/reviewer.toml",
      ".cursor/agents/reviewer.md",
    ]) {
      const generated = await readFile(join(root, path), "utf8");
      expect(generated).toContain(
        "@../../.skillset/shared/references/agent.md"
      );
      expect(generated).not.toContain("@{{shared:references/agent.md}}");
    }
  });

  it("rejects missing and undeclared marked path references before writing", async () => {
    const missing = await fixture({
      ...DEMO_FIXTURE,
      ".skillset/skills/demo/SKILL.md": `
---
name: demo
description: Demo skill.
---

Read @{{shared:references/missing.md}}.
`,
    });
    await expect(buildSkillsetResult(missing)).rejects.toThrow(
      "workspace path reference shared:references/missing.md"
    );

    const undeclared = await fixture({
      ...DEMO_FIXTURE,
      ".skillset/shared/docs/guide.md": "Guide.",
      ".skillset/shared/references/guide.md": "Guide.",
      ".skillset/skills/demo/SKILL.md": `
---
name: demo
description: Demo skill.
---

Read @{{shared:docs/guide.md}}.
`,
    });
    await expect(buildSkillsetResult(undeclared)).rejects.toThrow(
      "must begin with one of references, scripts, assets, templates"
    );
  });

  it("copies implied resources through provider and project skill projections", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: implied-resources
claude: true
codex: true
cursor: true
`,
      ".skillset/shared/assets/logo.svg": "<svg>logo</svg>\n",
      ".skillset/shared/references/guide.md": "# Guide\n",
      ".skillset/shared/references/ignored.md": "Ignored\n",
      ".skillset/shared/references/remap.md": "Remapped\n",
      ".skillset/shared/scripts/run.sh": "#!/bin/sh\necho run\n",
      ".skillset/shared/templates/ignored.txt": "Ignored template\n",
      ".skillset/shared/templates/report.txt": "Report\n",
      ".skillset/skills/linked/SKILL.md": `
---
name: linked
description: Links and copies resources.
resources:
  references:
    - from: shared:references/remap.md
      to: docs/remapped.md
---

Read @{{shared:references/guide.md}} twice @{{shared:references/guide.md}}.
Run @{{shared:scripts/run.sh}}.
View @{{shared:assets/logo.svg}}.
Use @{{shared:templates/report.txt}}.
Remapped @{{shared:references/remap.md}}.
Mention \`@{{shared:references/ignored.md}}\` literally.

\`\`\`md
@{{shared:templates/ignored.txt}}
\`\`\`
`,
    });
    await chmod(join(root, ".skillset/shared/scripts/run.sh"), 0o755);

    await buildSkillsetResult(root);

    const projectionRoots = [
      ".agents/skills/linked",
      ".claude/skills/linked",
      ".cursor/skills/linked",
    ];
    for (const projectionRoot of projectionRoots) {
      const markdown = await readFile(
        join(root, projectionRoot, "SKILL.md"),
        "utf8"
      );
      expect(markdown).toContain("@references/guide.md");
      expect(markdown).toContain("@scripts/run.sh");
      expect(markdown).toContain("@assets/logo.svg");
      expect(markdown).toContain("@templates/report.txt");
      expect(markdown).toContain("@docs/remapped.md");
      for (const relativePath of [
        "references/guide.md",
        "scripts/run.sh",
        "assets/logo.svg",
        "templates/report.txt",
        "docs/remapped.md",
      ]) {
        expect(await Bun.file(join(root, projectionRoot, relativePath)).exists()).toBe(true);
      }
      expect(
        await Bun.file(join(root, projectionRoot, "references/ignored.md")).exists()
      ).toBe(false);
      expect(
        await Bun.file(join(root, projectionRoot, "templates/ignored.txt")).exists()
      ).toBe(false);
      expect((await stat(join(root, projectionRoot, "scripts/run.sh"))).mode & 0o111).not.toBe(0);
    }
    for (const relativePath of [
      "references/guide.md",
      "scripts/run.sh",
      "assets/logo.svg",
      "templates/report.txt",
      "docs/remapped.md",
    ]) {
      expect(
        await readFile(join(root, ".cursor/skills/linked", relativePath))
      ).toEqual(
        await readFile(join(root, ".claude/skills/linked", relativePath))
      );
    }

    const claudeLock = JSON.parse(
      await readFile(join(root, ".claude/skills/skillset.lock"), "utf8")
    ) as { items: Array<{ files: string[]; name: string; sourceHash: string }> };
    const linkedItem = claudeLock.items.find((item) => item.name === "linked");
    expect(linkedItem?.files).toContain("linked/references/guide.md");
    expect(linkedItem?.files).toContain("linked/docs/remapped.md");
    expect(linkedItem?.sourceHash).toStartWith("sha256:");

    const explained = await explainPath(
      root,
      ".claude/skills/linked/references/guide.md"
    );
    expect(explained.kind).toBe("generated");
    expect(explained.entries[0]?.files).toContain(
      ".claude/skills/linked/references/guide.md"
    );

    const repeated = await buildSkillsetResult(root);
    expect(repeated.writes.writtenPaths).toEqual([]);
    expect(repeated.writes.deletedPaths).toEqual([]);
  });

  it("rejects invalid workspace config metadata through the shared schema", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: invalid-workspace-metadata
  origin:
    repo: outfitter-dev/skillset
claude: true
`,
      ".skillset/skills/demo/SKILL.md": `
---
name: demo
description: Demo skill.
---

Body.
`,
    });

    await expect(buildSkillsetResult(root)).rejects.toThrow("skillset.yaml.skillset.origin.path must be a non-empty string");
  });

  it("rejects invalid plugin config metadata through the shared schema", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: invalid-plugin-metadata-root
claude: true
`,
      ".skillset/plugins/demo/skillset.yaml": `
skillset:
  name: demo
  preprocess: sometimes
`,
      ".skillset/plugins/demo/skills/demo/SKILL.md": `
---
name: demo
description: Demo skill.
---

Body.
`,
    });

    await expect(buildSkillsetResult(root)).rejects.toThrow(".skillset/plugins/demo/skillset.yaml.skillset.preprocess must be a boolean");
  });

  it("rejects invalid skill frontmatter through the shared schema", async () => {
    const root = await fixture({
      ...DEMO_FIXTURE,
      ".skillset/skills/demo/SKILL.md": `
---
name: demo
description: Demo skill.
metadata: generated-by-hand
---

Body.
`,
    });

    await expect(buildSkillsetResult(root)).rejects.toThrow("frontmatter failed schema validation");
    await expect(buildSkillsetResult(root)).rejects.toThrow("metadata must be an object");
  });

  it("rejects invalid agent frontmatter through the shared schema", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: invalid-agent-frontmatter
claude: true
`,
      ".skillset/subagents/reviewer.md": `
---
name: reviewer
description: Reviews project changes.
skills: demo
---

Review the change.
`,
    });

    await expect(buildSkillsetResult(root)).rejects.toThrow("frontmatter failed schema validation");
    await expect(buildSkillsetResult(root)).rejects.toThrow("skills must be a string array");
  });

  it("rejects invalid rule frontmatter through the shared schema", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: invalid-rule-frontmatter
codex: true
`,
      ".skillset/rules/root.md": `
---
paths:
  - 1
---

# Project Instructions
`,
    });

    await expect(buildSkillsetResult(root)).rejects.toThrow("frontmatter failed schema validation");
    await expect(buildSkillsetResult(root)).rejects.toThrow("paths entries must be strings");
  });
});

async function fixture(files: Record<string, string>): Promise<string> {
  const root = await createTestFixtureRoot("skillset-core-build-");
  for (const [path, content] of Object.entries(normalizeSkillsetFixtureFiles(files))) {
    await Bun.write(join(root, path), `${content.trim()}\n`);
  }
  return root;
}

async function supportsDistinctCasePaths(root: string): Promise<boolean> {
  const probeDirectory = join(root, ".skillset-case-probe");
  await mkdir(probeDirectory);
  try {
    await Bun.write(join(probeDirectory, "Probe"), "upper\n");
    await Bun.write(join(probeDirectory, "probe"), "lower\n");
    const entries = await readdir(probeDirectory);
    return entries.includes("Probe") && entries.includes("probe");
  } finally {
    await rm(probeDirectory, { force: true, recursive: true });
  }
}

async function managedEditedBackup(content: string): Promise<{
  readonly result: Awaited<ReturnType<typeof buildSkillsetResult>>;
  readonly root: string;
}> {
  const root = await fixture(DEMO_FIXTURE);
  await buildSkillsetResult(root);
  await Bun.write(join(root, ".claude/skills/demo/SKILL.md"), content);
  return { result: await buildSkillsetResult(root), root };
}

function expectKnownDiagnosticFeatureIds(
  diagnostics: readonly { readonly featureId?: string }[]
): void {
  for (const diagnostic of diagnostics) {
    if (diagnostic.featureId !== undefined) {
      expect(getSkillsetFeature(diagnostic.featureId)?.id).toBe(diagnostic.featureId);
    }
  }
}
