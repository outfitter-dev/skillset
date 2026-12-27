import { describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";

import { normalizeSkillsetFixtureFiles } from "../../../../scripts/test-helpers/skillset-config";
import { doctorSkillset } from "../authoring";
import {
  buildSkillset,
  buildSkillsetResult,
  diffSkillsetResult,
  SkillsetBuildBlockedError,
  verifySkillsetResult,
} from "../build";
import { parseGeneratedLock } from "../generated-lock";
import { withLockProvenance } from "../lock-provenance";
import { SkillsetFeatureDiagnosticError } from "../operation-result";
import {
  classifySkillsetOutputFailure,
  classifySkillsetOutputState,
} from "../output-state";
import { defineRenderResult, SkillsetRenderResultError } from "../render-result";
import {
  checkSkillsetSourceReadiness,
  checkSkillsetSourceReadinessWithAuthority,
} from "../source-readiness";
import type { JsonRecord } from "../types";
import { isJsonRecord } from "../yaml";

describe("output-state evidence classifier", () => {
  it("preserves the empty target default of setup-created schema-v1 locks", () => {
    const lock = parseGeneratedLock({
      generatedBy: "skillset@0.1.0",
      items: [],
      outputRoot: ".",
      schemaVersion: 1,
      target: "workspace",
    });

    expect(lock.selectedTargets).toEqual([]);
  });

  it.each([
    {
      expected: "blocked",
      input: {
        blockers: [{ code: "unmanaged-output-collision", path: "AGENTS.md" }],
        hasBaseline: true,
        outputChanges: ["managed.md"],
        sourceChanges: ["new.md"],
      },
    },
    {
      expected: "output-diverged",
      input: {
        hasBaseline: true,
        outputChanges: ["managed.md"],
        sourceChanges: ["new.md"],
      },
    },
    {
      expected: "source-ahead",
      input: { hasBaseline: true, sourceChanges: ["new.md"] },
    },
    {
      expected: "current",
      input: { hasBaseline: true },
    },
    {
      expected: "no-output-baseline",
      input: { hasBaseline: false, sourceChanges: ["new.md"] },
    },
    {
      expected: "no-output-baseline",
      input: { hasBaseline: false },
    },
  ] as const)(
    "classifies $expected with the pinned precedence",
    ({ expected, input }) => {
      expect(classifySkillsetOutputState(input).state).toBe(expected);
    }
  );

  it("returns deterministic, deduplicated evidence", () => {
    expect(
      classifySkillsetOutputState({
        blockers: [
          { code: "z", path: "b" },
          { code: "a", path: "c" },
          { code: "z", path: "b" },
        ],
        hasBaseline: true,
        outputChanges: ["z", "a", "z"],
        sourceChanges: ["b", "a", "b"],
      })
    ).toEqual({
      blockers: [
        { code: "a", path: "c" },
        { code: "z", path: "b" },
      ],
      hasBaseline: true,
      outputChanges: ["a", "z"],
      sourceChanges: ["a", "b"],
      state: "blocked",
    });
  });

  it("preserves exact derivation diagnostic evidence", () => {
    expect(
      classifySkillsetOutputFailure(
        new SkillsetFeatureDiagnosticError({
          code: "invalid-source-field",
          featureId: "skill-frontmatter",
          message: "invalid source field",
          path: ".skillset/skills/demo/SKILL.md",
        }),
        true
      )
    ).toEqual({
      blockers: [{
        code: "invalid-source-field",
        path: ".skillset/skills/demo/SKILL.md",
      }],
      hasBaseline: true,
      outputChanges: [],
      sourceChanges: [],
      state: "blocked",
    });
  });

  it("preserves policy-blocking lossy evidence without blocking softened loss", () => {
    const sourcePath = ".skillset/skills/demo/SKILL.md";
    const result = (policy: "unsupported:error" | "unsupported:warn") =>
      defineRenderResult({
        diagnostics: [{ code: `lossy-${policy.split(":")[1]}` }],
        featureId: "skill-frontmatter",
        policy,
        reason: "the destination relocates source metadata",
        sourcePath,
        sourceUnit: "skill:demo",
        status: "lossy",
        target: "codex",
      });

    expect(
      classifySkillsetOutputFailure(
        new SkillsetRenderResultError("lossy destination", [
          result("unsupported:error"),
          result("unsupported:warn"),
        ]),
        true
      )
    ).toEqual({
      blockers: [{ code: "lossy-error", path: sourcePath }],
      hasBaseline: true,
      outputChanges: [],
      sourceChanges: [],
      state: "blocked",
    });
  });

  it.each(["warn", "skip", "force"] as const)(
    "preserves lossy evidence when the %s policy leaves no usable output",
    (policy) => {
      const diagnosedPath = ".skillset/skills/diagnosed/SKILL.md";
      const barePath = ".skillset/skills/bare/SKILL.md";
      const lossy = (sourceUnit: string, sourcePath: string, diagnosed: boolean) =>
        defineRenderResult({
          ...(diagnosed
            ? { diagnostics: [{ code: "skill-frontmatter-relocated", path: sourcePath }] }
            : {}),
          featureId: "skill-frontmatter",
          policy: `unsupported:${policy}`,
          reason: "the destination relocates source metadata",
          sourcePath,
          sourceUnit,
          status: "lossy",
          target: "codex",
        });

      expect(
        classifySkillsetOutputFailure(
          new SkillsetRenderResultError(
            `skillset: unsupported destination policy ${policy} produced no usable target output`,
            [
              lossy("skill:diagnosed", diagnosedPath, true),
              lossy("skill:bare", barePath, false),
            ],
            "no-usable-output"
          ),
          true
        )
      ).toEqual({
        blockers: [
          { code: "skill-frontmatter-relocated", path: diagnosedPath },
          { code: "unsupported-destination", path: barePath },
        ],
        hasBaseline: true,
        outputChanges: [],
        sourceChanges: [],
        state: "blocked",
      });
    }
  );

  it("shares truthful evidence across build, diff, check, and status", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: output-state-root
claude: true
codex: false
`,
      ".skillset/skills/demo/SKILL.md": `
---
name: demo
description: Demo skill.
---

Body.
`,
    });
    const sourcePath = join(root, ".skillset/skills/demo/SKILL.md");
    const outputPath = join(root, ".claude/skills/demo/SKILL.md");

    const preview = await diffSkillsetResult(root);
    expect(preview.outputState).toMatchObject({
      hasBaseline: false,
      state: "no-output-baseline",
    });
    expect((await buildSkillsetResult(root)).outputState.state).toBe(
      "no-output-baseline"
    );

    expect((await diffSkillsetResult(root)).outputState.state).toBe("current");
    expect((await verifySkillsetResult(root)).outputState.state).toBe(
      "current"
    );
    expect(
      (await checkSkillsetSourceReadiness(root)).data.outputState.state
    ).toBe("current");
    expect((await doctorSkillset(root)).outputState.state).toBe("current");

    await Bun.write(
      sourcePath,
      `${await Bun.file(sourcePath).text()}\nChanged.\n`
    );
    expect((await diffSkillsetResult(root)).outputState).toMatchObject({
      outputChanges: [],
      state: "source-ahead",
    });

    await buildSkillsetResult(root);
    await Bun.write(
      outputPath,
      `${await Bun.file(outputPath).text()}\nEdited.\n`
    );
    expect((await diffSkillsetResult(root)).outputState).toMatchObject({
      outputChanges: [".claude/skills/demo/SKILL.md"],
      state: "output-diverged",
    });

    await buildSkillsetResult(root);
    await rm(outputPath);
    expect((await diffSkillsetResult(root)).outputState).toMatchObject({
      outputChanges: [".claude/skills/demo/SKILL.md"],
      state: "output-diverged",
    });
  });

  it.each([
    ["malformed", "{ not valid json"],
    ["invalid provenance", JSON.stringify({ generatedBy: "other@1.0.0" })],
  ])("reports a %s managed lock as blocked doctor evidence", async (_case, lock) => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: corrupt-lock-root
claude: true
codex: false
`,
      ".skillset/skills/demo/SKILL.md": `
---
name: demo
description: Demo skill.
---

Body.
`,
    });
    await buildSkillsetResult(root);
    await writeFile(join(root, "skillset.lock"), lock, "utf8");

    const report = await doctorSkillset(root);

    expect(report.ok).toBe(false);
    expect(report.buildError).toContain("workspace lock skillset.lock cannot guard generated state");
    expect(report.outputState).toEqual({
      blockers: [{ code: "output-derivation-failed" }],
      hasBaseline: true,
      outputChanges: [],
      sourceChanges: [],
      state: "blocked",
    });
    expect(await readFile(join(root, "skillset.lock"), "utf8")).toBe(lock);
  });

  it("preserves a trustworthy managed baseline when later derivation fails", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: baseline-failure-root
claude: true
codex: false
`,
      ".skillset/skills/demo/SKILL.md": `
---
name: demo
description: Demo skill.
---

Body.
`,
    });
    await buildSkillsetResult(root);
    await writeFile(
      join(root, ".skillset/skills/demo/SKILL.md"),
      `---
name: demo
description: Demo with an undeclared resource link.
---

See the [guide](shared:references/guide.md).
`,
      "utf8"
    );

    const report = await doctorSkillset(root);

    expect(report.ok).toBe(false);
    expect(report.buildError).toContain("undeclared shared resource");
    expect(report.outputState).toMatchObject({
      hasBaseline: true,
      state: "blocked",
    });
  });

  it("preserves an independently readable workspace baseline when graph loading fails", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: graph-failure-baseline-root
claude: false
codex: true
`,
      ".skillset/rules/root.md": "# Project instructions\n",
    });
    await buildSkillsetResult(root);
    await writeFile(
      join(root, ".skillset/rules/root.md"),
      "---\npaths: [\n---\nBroken instructions.\n",
      "utf8"
    );

    const status = await doctorSkillset(root);
    const pluginStatus = await doctorSkillset(root, { scopes: ["plugins"] });
    const projectReadiness = await checkSkillsetSourceReadiness(root, {
      scopes: ["project"],
    });

    expect(status.ok).toBe(false);
    expect(status.buildError).toContain("Flow sequence in block collection");
    expect(status.outputState).toMatchObject({
      hasBaseline: true,
      state: "blocked",
    });
    expect(pluginStatus.buildError).toBe(status.buildError);
    expect(pluginStatus.outputState).toMatchObject({
      hasBaseline: false,
      state: "blocked",
    });
    expect(projectReadiness.data.outputState).toMatchObject({
      hasBaseline: true,
      state: "blocked",
    });
  });

  it("preserves a plugin baseline when graph loading fails", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: plugin-graph-failure-root
claude: true
codex: false
cursor: false
`,
      ".skillset/plugins/tools/skillset.yaml": `
skillset:
  name: tools
`,
      ".skillset/plugins/tools/skills/demo/SKILL.md": `
---
name: demo
description: Demo plugin skill.
---

Body.
`,
    });
    const baseline = await buildSkillsetResult(root, { scopes: ["plugins"] });
    expect(baseline.ok).toBe(true);
    expect(baseline.writes.paths).toContain("plugins/skillset.lock");
    await writeFile(
      join(root, "skillset.yaml"),
      `
skillset:
  name: plugin-graph-failure-root
claude:
  enabled: false
codex: true
cursor: false
`,
      "utf8"
    );
    await writeFile(
      join(root, ".skillset/plugins/tools/skills/demo/SKILL.md"),
      "---\nname: demo\ndescription: [\n---\nBroken plugin skill.\n",
      "utf8"
    );

    const status = await doctorSkillset(root, { scopes: ["plugins"] });
    const codexStatus = await doctorSkillset(root, {
      scopes: ["plugins"],
      targetFilter: ["codex"],
    });
    const readiness = await checkSkillsetSourceReadiness(root, {
      scopes: ["plugins"],
    });

    expect(status.ok).toBe(false);
    expect(status.outputState).toMatchObject({
      hasBaseline: true,
      state: "blocked",
    });
    expect(readiness.data.outputState).toMatchObject({
      hasBaseline: true,
      state: "blocked",
    });
    expect(codexStatus.outputState).toMatchObject({
      hasBaseline: true,
      state: "blocked",
    });
  });

  it("keeps shared plugin and fixed skill fallback baselines across target filters", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: target-filtered-fallback-root
claude: true
codex: true
cursor: false
`,
      ".skillset/skills/standalone/SKILL.md": `
---
name: standalone
description: Standalone skill.
---

Body.
`,
      ".skillset/plugins/tools/skillset.yaml": `
skillset:
  name: tools
`,
      ".skillset/plugins/tools/skills/demo/SKILL.md": `
---
name: demo
description: Demo plugin skill.
---

Body.
`,
    });
    const baseline = await buildSkillsetResult(root, {
      targetFilter: ["claude"],
    });
    expect(baseline.ok).toBe(true);
    expect(baseline.writes.paths).toContain("plugins/skillset.lock");
    expect(baseline.writes.paths).toContain(".claude/skills/skillset.lock");
    expect(baseline.writes.paths).toContain(".agents/skills/skillset.lock");
    const pluginLock = JSON.parse(
      await readFile(join(root, "plugins/skillset.lock"), "utf8")
    ) as {
      readonly items: readonly {
        readonly consumers?: readonly Record<string, string>[];
      }[];
      readonly selectedTargets: readonly string[];
    };
    expect(pluginLock.selectedTargets).toEqual(["claude"]);
    const targetConsumers = pluginLock.items.flatMap(
      (item) => item.consumers ?? []
    ).filter((consumer) => consumer.phase === "delta");
    expect(targetConsumers).toContainEqual({ phase: "delta", target: "claude" });
    expect(targetConsumers).not.toContainEqual({ phase: "delta", target: "codex" });
    await writeFile(
      join(root, ".skillset/plugins/tools/skills/demo/SKILL.md"),
      "---\nname: demo\ndescription: [\n---\nBroken plugin skill.\n",
      "utf8"
    );

    const claudePlugins = await doctorSkillset(root, {
      scopes: ["plugins"],
      targetFilter: ["claude"],
    });
    const codexPlugins = await doctorSkillset(root, {
      scopes: ["plugins"],
      targetFilter: ["codex"],
    });
    const claudeSkills = await doctorSkillset(root, {
      scopes: ["repo"],
      targetFilter: ["claude"],
    });
    const codexSkills = await doctorSkillset(root, {
      scopes: ["repo"],
      targetFilter: ["codex"],
    });

    expect(claudePlugins.outputState.hasBaseline).toBe(true);
    expect(codexPlugins.outputState.hasBaseline).toBe(true);
    expect(claudeSkills.outputState.hasBaseline).toBe(true);
    expect(codexSkills.outputState.hasBaseline).toBe(true);
  });

  it("scopes status and readiness baseline evidence when plugin rendering fails", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: scoped-failure-root
claude: false
codex: true
`,
      ".skillset/rules/root.md": "# Project instructions\n",
    });
    const baseline = await buildSkillsetResult(root, { scopes: ["project"] });
    expect(baseline.ok).toBe(true);
    expect(baseline.writes.paths).toContain("AGENTS.md");
    expect(baseline.writes.paths).toContain("skillset.lock");
    await writeFile(join(root, "AGENTS.md"), "stale project output\n", "utf8");
    await mkdir(join(root, ".skillset/plugins/tools/skills/broken"), {
      recursive: true,
    });
    await writeFile(
      join(root, ".skillset/plugins/tools/skillset.yaml"),
      "skillset:\n  name: tools\n",
      "utf8"
    );
    await writeFile(
      join(root, ".skillset/plugins/tools/skills/broken/SKILL.md"),
      `---
name: broken
description: Broken plugin skill.
---

See the [guide](shared:references/missing.md).
`,
      "utf8"
    );

    const status = await doctorSkillset(root, { scopes: ["plugins"] });
    const readiness = await checkSkillsetSourceReadiness(root, {
      scopes: ["plugins"],
    });

    expect(status.buildError).toContain("undeclared shared resource");
    expect(status.drift).toEqual({
      added: [],
      changed: [],
      missing: [],
      removed: [],
    });
    expect(status.outputState).toMatchObject({
      hasBaseline: false,
      outputChanges: [],
      state: "blocked",
    });
    expect(readiness.data.managedOutputPaths).toEqual([]);
    expect(readiness.data.checks.managedOutputs.checkedFiles).toBe(0);
    expect(readiness.data.outputState).toMatchObject({
      hasBaseline: false,
      outputChanges: [],
      state: "blocked",
    });
  });

  it("classifies an unmanaged collision from explicit safety evidence", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: collision-root
claude: false
codex: true
cursor: false
`,
      ".skillset/rules/app/root.md": "# Generated instructions\n",
      "app/AGENTS.md": "# Unmanaged instructions\n",
    });

    const result = await diffSkillsetResult(root);
    expect(result.outputState).toEqual({
      blockers: [{ code: "unmanaged-output-collision", path: "app/AGENTS.md" }],
      hasBaseline: false,
      outputChanges: [],
      sourceChanges: ["skillset.lock"],
      state: "blocked",
    });

    const before = await Bun.file(join(root, "app/AGENTS.md")).text();
    const applied = await buildSkillsetResult(root);
    expect(applied.ok).toBe(false);
    expect(applied.outputState).toEqual(result.outputState);
    expect(applied.writes.paths).toEqual([]);
    expect(await Bun.file(join(root, "app/AGENTS.md")).text()).toBe(before);
    expect(await Bun.file(join(root, ".skillset/snapshots")).exists()).toBe(false);
  });

  it("re-inspects at the Core write owner when a collision appears after preview", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: late-collision-root
claude: false
codex: true
cursor: false
`,
      ".skillset/rules/app/root.md": "# Generated instructions\n",
    });

    const preview = await diffSkillsetResult(root);
    expect(preview.ok).toBe(true);
    await Bun.write(join(root, "app/AGENTS.md"), "# Appeared after preview\n");

    const applied = await buildSkillsetResult(root);
    expect(applied.ok).toBe(false);
    expect(applied.outputState).toMatchObject({
      blockers: [{ code: "unmanaged-output-collision", path: "app/AGENTS.md" }],
      state: "blocked",
    });
    expect(applied.writes.paths).toEqual([]);
    expect(await Bun.file(join(root, "app/AGENTS.md")).text()).toBe("# Appeared after preview\n");
    expect(await Bun.file(join(root, ".skillset/snapshots")).exists()).toBe(false);
  });

  it("aborts when write-owner safety finds an unmanaged collision after plan inspection", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: write-owner-race-root
claude: false
codex: true
cursor: false
`,
      ".skillset/skills/demo/SKILL.md": `
---
name: demo
description: Demo skill.
---

Body.
`,
    });
    await buildSkillsetResult(root);
    await mkdir(join(root, ".skillset/rules/app"), { recursive: true });
    await writeFile(
      join(root, ".skillset/rules/app/root.md"),
      "# Generated root instructions\n",
      "utf8"
    );
    await mkdir(join(root, ".skillset/rules/docs"), { recursive: true });
    await writeFile(
      join(root, ".skillset/rules/docs/writing.md"),
      "---\npaths:\n  - docs/**/*.md\n---\n\n# Generated docs instructions\n",
      "utf8"
    );
    await mkdir(join(root, "docs"), { recursive: true });
    await mkdir(join(root, "app"));
    await writeFile(join(root, "app/AGENTS.md"), "# Allowed source-driven file\n", "utf8");

    const latePath = join(root, "docs/AGENTS.md");
    const sourceDrivenOutputPaths = new Proxy(["app/AGENTS.md"], {
      get(target, property, receiver) {
        if (property !== "includes") return Reflect.get(target, property, receiver);
        return (path: string) => {
          // The first blocker-policy check occurs after plan preflight and
          // before the write owner re-inspects destinations.
          writeFileSync(latePath, "# Appeared during the build\n");
          return target.includes(path);
        };
      },
    });

    const result = await buildSkillsetResult(root, {}, {
      sourceDrivenOutputPaths,
    });

    expect(result.ok).toBe(false);
    expect(result.outputState).toMatchObject({
      blockers: [{
        code: "unmanaged-output-collision",
        path: "docs/AGENTS.md",
      }],
      state: "blocked",
    });
    expect(result.writes.paths).toEqual([]);
    expect(result.writes.backupRecords).toBeUndefined();
    expect(await Bun.file(join(root, "app/AGENTS.md")).text()).toBe("# Allowed source-driven file\n");
    expect(await Bun.file(latePath).text()).toBe("# Appeared during the build\n");
    expect(await Bun.file(join(root, ".skillset/snapshots")).exists()).toBe(false);
  });

  it("classifies edited lock provenance as output divergence and backs it up", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: edited-lock-root
claude: false
codex: true
`,
      ".skillset/rules/root.md": "# Project instructions\n",
    });
    await buildSkillsetResult(root);
    const lockPath = join(root, "skillset.lock");
    const lock = JSON.parse(await readFile(lockPath, "utf8")) as {
      generatedBy: string;
    };
    lock.generatedBy = "skillset@9.9.9";
    await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`, "utf8");

    const preview = await diffSkillsetResult(root);

    expect(preview.outputState).toMatchObject({
      outputChanges: ["skillset.lock"],
      sourceChanges: [],
      state: "output-diverged",
    });
    expect(preview.diagnostics).toContainEqual(expect.objectContaining({
      code: "managed-output-edited",
      outputPath: "skillset.lock",
    }));
    expect(preview.diagnostics).not.toContainEqual(expect.objectContaining({
      code: "managed-lock-provenance-stale",
      outputPath: "skillset.lock",
    }));

    const applied = await buildSkillsetResult(root);
    expect(applied.ok).toBe(true);
    expect(applied.writes.backupRecords).toContainEqual(expect.objectContaining({
      reason: "managed-target-edit",
      targetPath: "skillset.lock",
    }));
    expect(await Bun.file(lockPath).text()).toContain('"generatedBy": "skillset@0.1.0"');
  });

  it("regenerates edited render results as stale lock evidence", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: edited-render-results-root
claude: false
codex: true
cursor: false
`,
      ".skillset/rules/root.md": "# Project instructions\n",
    });
    await buildSkillsetResult(root);
    const lockPath = join(root, "skillset.lock");
    const built = await readFile(lockPath, "utf8");
    const lock = JSON.parse(built) as Record<string, unknown>;
    expect(lock.renderResults).not.toEqual([]);
    // Render results are diagnostics outside the lock's provenance (ADR-0045).
    lock.renderResults = [];
    await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`, "utf8");

    const preview = await diffSkillsetResult(root);

    expect(preview.outputState).toMatchObject({ state: "source-ahead" });
    expect((await buildSkillsetResult(root)).ok).toBe(true);
    expect(await readFile(lockPath, "utf8")).toBe(built);
  });

  it.each([
    ["target", (lock: Record<string, unknown>) => {
      lock.target = "claude";
    }],
    ["feature metadata", (lock: Record<string, unknown>) => {
      const features = lock.features as Record<string, unknown>;
      features.promptArguments = !features.promptArguments;
    }],
    ["header hash", (lock: Record<string, unknown>) => {
      lock.headerHash = "sha256:invalid";
    }],
    ["item provenance hash", (lock: Record<string, unknown>) => {
      const items = lock.items as Array<Record<string, unknown>>;
      items[0]!.provenanceHash = `sha256:${"0".repeat(64)}`;
    }],
  ] as const)("classifies edited %s as output divergence and backs it up", async (_label, editLock) => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: edited-lock-metadata-root
claude: false
codex: true
cursor: false
`,
      ".skillset/rules/root.md": "# Project instructions\n",
    });
    await buildSkillsetResult(root);
    const lockPath = join(root, "skillset.lock");
    const lock = JSON.parse(await readFile(lockPath, "utf8")) as Record<
      string,
      unknown
    >;
    expect(lock.headerHash).toMatch(/^sha256:[a-f0-9]{64}$/);
    editLock(lock);
    await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`, "utf8");

    const preview = await diffSkillsetResult(root);

    expect(preview.outputState).toMatchObject({
      outputChanges: ["skillset.lock"],
      sourceChanges: [],
      state: "output-diverged",
    });
    expect(preview.diagnostics).toContainEqual(expect.objectContaining({
      code: "managed-lock-provenance-stale",
      outputPath: "skillset.lock",
    }));
    const applied = await buildSkillsetResult(root);
    expect(applied.writes.backupRecords).toContainEqual(expect.objectContaining({
      reason: "managed-target-edit",
      targetPath: "skillset.lock",
    }));
  });

  it.each([
    ["whitespace", (lock: Record<string, unknown>) =>
      `  ${JSON.stringify(lock, null, 2)}\n`],
    ["field order", (lock: Record<string, unknown>) =>
      `${JSON.stringify(Object.fromEntries(Object.entries(lock).reverse()), null, 2)}\n`],
  ] as const)("backs up valid provenance locks with edited raw %s", async (_label, serializeLock) => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: raw-edited-lock-root
claude: false
codex: true
cursor: false
`,
      ".skillset/rules/root.md": "# Project instructions\n",
    });
    await buildSkillsetResult(root);
    const lockPath = join(root, "skillset.lock");
    const lock = JSON.parse(await readFile(lockPath, "utf8")) as Record<
      string,
      unknown
    >;
    await writeFile(lockPath, serializeLock(lock), "utf8");

    const preview = await diffSkillsetResult(root);

    expect(preview.outputState).toMatchObject({
      outputChanges: ["skillset.lock"],
      sourceChanges: [],
      state: "output-diverged",
    });
    expect(preview.diagnostics).toContainEqual(expect.objectContaining({
      code: "managed-lock-provenance-stale",
      outputPath: "skillset.lock",
    }));
    const applied = await buildSkillsetResult(root);
    expect(applied.writes.backupRecords).toContainEqual(expect.objectContaining({
      reason: "managed-target-edit",
      targetPath: "skillset.lock",
    }));
  });

  it("keeps canonical valid provenance locks trusted across source changes", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: canonical-lock-source-change-root
claude: false
codex: true
cursor: false
`,
      ".skillset/rules/root.md": "# Project instructions\n",
    });
    await buildSkillsetResult(root);
    await writeFile(
      join(root, ".skillset/rules/root.md"),
      "# Updated project instructions\n",
      "utf8"
    );

    const preview = await diffSkillsetResult(root);

    expect(preview.outputState).toMatchObject({
      outputChanges: [],
      sourceChanges: ["AGENTS.md", "skillset.lock"],
      state: "source-ahead",
    });
    const applied = await buildSkillsetResult(root);
    expect(applied.writes.backupRunId).toBeUndefined();
  });

  it("does not let source drift excuse raw edits to valid provenance locks", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: mixed-raw-lock-source-change-root
claude: false
codex: true
cursor: false
`,
      ".skillset/rules/root.md": "# Project instructions\n",
    });
    await buildSkillsetResult(root);
    const lockPath = join(root, "skillset.lock");
    await writeFile(lockPath, `  ${await readFile(lockPath, "utf8")}`, "utf8");
    await writeFile(
      join(root, ".skillset/rules/root.md"),
      "# Updated project instructions\n",
      "utf8"
    );

    const preview = await diffSkillsetResult(root);

    expect(preview.outputState).toMatchObject({
      outputChanges: ["skillset.lock"],
      sourceChanges: ["AGENTS.md"],
      state: "output-diverged",
    });
    const applied = await buildSkillsetResult(root);
    expect(applied.writes.backupRecords).toContainEqual(expect.objectContaining({
      reason: "managed-target-edit",
      targetPath: "skillset.lock",
    }));
    expect(applied.writes.writtenPaths).toContain("AGENTS.md");
  });

  it.each([
    ["alone", (_lock: Record<string, unknown>) => {}],
    ["with metadata and item edits", (lock: Record<string, unknown>) => {
      lock.target = "claude";
      const items = lock.items as Array<Record<string, unknown>>;
      items[0]!.sourceHash = `sha256:${"0".repeat(64)}`;
    }],
  ] as const)("repairs a missing v2 provenance hash %s with a backup", async (_label, editLock) => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: legacy-v2-lock-root
claude: false
codex: true
cursor: false
`,
      ".skillset/rules/root.md": "# Project instructions\n",
    });
    await buildSkillsetResult(root);
    const lockPath = join(root, "skillset.lock");
    const lock = JSON.parse(await readFile(lockPath, "utf8")) as Record<
      string,
      unknown
    >;
    // An unhashed lock from before per-entry provenance (schema v4 or older).
    lock.schemaVersion = 4;
    delete lock.headerHash;
    for (const item of lock.items as Array<Record<string, unknown>>) {
      delete item.provenanceHash;
    }
    editLock(lock);
    await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`, "utf8");

    const preview = await diffSkillsetResult(root);

    expect(preview.outputState).toMatchObject({
      outputChanges: ["skillset.lock"],
      sourceChanges: [],
      state: "output-diverged",
    });
    expect(preview.diagnostics).toContainEqual(expect.objectContaining({
      code: "managed-lock-integrity-migration",
      outputPath: "skillset.lock",
    }));
    const applied = await buildSkillsetResult(root);
    expect(applied.writes.backupRecords).toContainEqual(expect.objectContaining({
      reason: "managed-target-edit",
      targetPath: "skillset.lock",
    }));
    expect(JSON.parse(await readFile(lockPath, "utf8")).headerHash).toMatch(
      /^sha256:[a-f0-9]{64}$/
    );
  });

  it("classifies unknown top-level lock fields as output divergence and backs them up", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: unknown-lock-field-root
claude: false
codex: true
`,
      ".skillset/rules/root.md": "# Project instructions\n",
    });
    await buildSkillsetResult(root);
    const lockPath = join(root, "skillset.lock");
    const lock = JSON.parse(await readFile(lockPath, "utf8")) as Record<
      string,
      unknown
    >;
    lock.unknownField = "untrusted";
    await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`, "utf8");

    const preview = await diffSkillsetResult(root);

    expect(preview.outputState).toMatchObject({
      outputChanges: ["skillset.lock"],
      sourceChanges: [],
      state: "output-diverged",
    });
    expect(preview.diagnostics).toContainEqual(expect.objectContaining({
      code: "managed-output-edited",
      outputPath: "skillset.lock",
    }));
    const applied = await buildSkillsetResult(root);
    expect(applied.ok).toBe(true);
    expect(applied.writes.backupRecords).toContainEqual(expect.objectContaining({
      reason: "managed-target-edit",
      targetPath: "skillset.lock",
    }));
    expect(await Bun.file(lockPath).text()).not.toContain("unknownField");
  });

  it("classifies unknown feature fields as output divergence and backs them up", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: unknown-lock-feature-root
claude: false
codex: true
`,
      ".skillset/rules/root.md": "# Project instructions\n",
    });
    await buildSkillsetResult(root);
    const lockPath = join(root, "skillset.lock");
    const lock = JSON.parse(await readFile(lockPath, "utf8")) as {
      features: Record<string, unknown>;
    };
    lock.features.unknownField = true;
    await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`, "utf8");

    const preview = await diffSkillsetResult(root);

    expect(preview.outputState).toMatchObject({
      outputChanges: ["skillset.lock"],
      sourceChanges: [],
      state: "output-diverged",
    });
    const applied = await buildSkillsetResult(root);
    expect(applied.writes.backupRecords).toContainEqual(expect.objectContaining({
      reason: "managed-target-edit",
      targetPath: "skillset.lock",
    }));
  });

  it("does not let source drift excuse unknown item fields", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: unknown-lock-item-root
claude: false
codex: true
cursor: false
`,
      ".skillset/rules/root.md": "# Project instructions\n",
    });
    await buildSkillsetResult(root);
    const lockPath = join(root, "skillset.lock");
    const lock = JSON.parse(await readFile(lockPath, "utf8")) as {
      items: Array<Record<string, unknown>>;
    };
    lock.items[0]!.unknownField = true;
    await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`, "utf8");
    await writeFile(
      join(root, ".skillset/rules/root.md"),
      "# Updated project instructions\n",
      "utf8"
    );

    const preview = await diffSkillsetResult(root);

    expect(preview.outputState).toMatchObject({
      outputChanges: ["AGENTS.md", "skillset.lock"],
      sourceChanges: [],
      state: "output-diverged",
    });
    const applied = await buildSkillsetResult(root);
    expect(applied.writes.backupRecords).toContainEqual(expect.objectContaining({
      reason: "managed-target-edit",
      targetPath: "skillset.lock",
    }));
  });

  it("treats a schema-downgraded workspace lock as rebuild-only", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: schema-downgrade-root
claude: false
codex: true
`,
      ".skillset/rules/root.md": "# Project instructions\n",
    });
    await buildSkillsetResult(root);
    const lockPath = join(root, "skillset.lock");
    const lock = JSON.parse(await readFile(lockPath, "utf8")) as {
      schemaVersion: number;
    };
    lock.schemaVersion = 1;
    await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`, "utf8");

    const downgraded = await readFile(lockPath, "utf8");

    await expect(diffSkillsetResult(root)).rejects.toThrow(
      "uses pre-v4 schema 1; this generated state is rebuild-only"
    );
    await expect(buildSkillsetResult(root)).rejects.toThrow(
      "uses pre-v4 schema 1; this generated state is rebuild-only"
    );
    expect(await readFile(lockPath, "utf8")).toBe(downgraded);
  });

  it.each([
    ["target", (lock: Record<string, unknown>) => {
      lock.target = "claude";
    }],
    ["render results", (lock: Record<string, unknown>) => {
      lock.renderResults = [];
    }],
    ["feature metadata", (lock: Record<string, unknown>) => {
      const features = lock.features as Record<string, unknown>;
      features.promptArguments = !features.promptArguments;
    }],
  ] as const)("does not trust edited schema-v1 %s during rebuild", async (_label, editLock) => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: edited-legacy-lock-root
claude: false
codex: true
cursor: false
`,
      ".skillset/rules/root.md": "# Project instructions\n",
    });
    await buildSkillsetResult(root);
    const lockPath = join(root, "skillset.lock");
    const lock = await downgradeLockToV1(root, "skillset.lock");
    editLock(lock);
    await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`, "utf8");

    const edited = await readFile(lockPath, "utf8");

    await expect(diffSkillsetResult(root)).rejects.toThrow(
      "uses pre-v4 schema 1; this generated state is rebuild-only"
    );
    await expect(buildSkillsetResult(root)).rejects.toThrow(
      "uses pre-v4 schema 1; this generated state is rebuild-only"
    );
    expect(await readFile(lockPath, "utf8")).toBe(edited);
  });

  it.each([
    ["target", (lock: Record<string, unknown>) => {
      lock.target = "claude";
    }],
    ["render results", (lock: Record<string, unknown>) => {
      lock.renderResults = [];
    }],
    ["feature metadata", (lock: Record<string, unknown>) => {
      const features = lock.features as Record<string, unknown>;
      features.promptArguments = !features.promptArguments;
    }],
  ] as const)("does not let source drift authorize edited schema-v1 %s", async (_label, editLock) => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: mixed-edited-legacy-lock-root
claude: false
codex: true
cursor: false
`,
      ".skillset/rules/root.md": "# Project instructions\n",
    });
    await buildSkillsetResult(root);
    const lockPath = join(root, "skillset.lock");
    const lock = await downgradeLockToV1(root, "skillset.lock");
    editLock(lock);
    await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`, "utf8");
    await writeFile(
      join(root, ".skillset/rules/root.md"),
      "# Updated project instructions\n",
      "utf8"
    );
    const edited = await readFile(lockPath, "utf8");
    const generated = await readFile(join(root, "AGENTS.md"), "utf8");

    await expect(diffSkillsetResult(root)).rejects.toThrow(
      "uses pre-v4 schema 1; this generated state is rebuild-only"
    );
    await expect(buildSkillsetResult(root)).rejects.toThrow(
      "uses pre-v4 schema 1; this generated state is rebuild-only"
    );
    expect(await readFile(lockPath, "utf8")).toBe(edited);
    expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe(generated);
  });

  it("blocks source changes behind a schema-v1 rebuild boundary", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: legacy-source-change-root
claude: false
codex: true
cursor: false
`,
      ".skillset/rules/root.md": "# Project instructions\n",
    });
    await buildSkillsetResult(root);
    await downgradeLockToV1(root, "skillset.lock");
    await writeFile(
      join(root, ".skillset/rules/root.md"),
      "# Updated project instructions\n",
      "utf8"
    );
    const generated = await readFile(join(root, "AGENTS.md"), "utf8");

    await expect(diffSkillsetResult(root)).rejects.toThrow(
      "uses pre-v4 schema 1; this generated state is rebuild-only"
    );
    await expect(buildSkillsetResult(root)).rejects.toThrow(
      "uses pre-v4 schema 1; this generated state is rebuild-only"
    );
    expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe(generated);
  });

  it("does not trust edited item provenance when tracked payloads are unchanged", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: edited-lock-item-root
claude: false
codex: true
`,
      ".skillset/rules/root.md": "# Project instructions\n",
    });
    await buildSkillsetResult(root);
    const lockPath = join(root, "skillset.lock");
    const lock = JSON.parse(await readFile(lockPath, "utf8")) as {
      items: Array<{ sourceHash: string }>;
    };
    lock.items[0]!.sourceHash = `sha256:${"0".repeat(64)}`;
    await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`, "utf8");

    const preview = await diffSkillsetResult(root);

    expect(preview.outputState).toMatchObject({
      outputChanges: ["skillset.lock"],
      sourceChanges: [],
      state: "output-diverged",
    });
    expect(preview.diagnostics).toContainEqual(expect.objectContaining({
      code: "managed-output-edited",
      outputPath: "skillset.lock",
    }));
    expect(preview.diagnostics).toContainEqual(expect.objectContaining({
      code: "managed-lock-provenance-stale",
      outputPath: "skillset.lock",
    }));

    const applied = await buildSkillsetResult(root);
    expect(applied.ok).toBe(true);
    expect(applied.writes.backupRecords).toContainEqual(expect.objectContaining({
      reason: "managed-target-edit",
      targetPath: "skillset.lock",
    }));
  });

  it("does not let another item's source drift excuse edited lock provenance", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: edited-multi-item-lock-root
claude: false
codex: true
cursor: false
`,
      ".skillset/rules/docs/docs.md": `
---
paths:
  - "**/*.md"
---

# Docs instructions
`,
      ".skillset/rules/src/typescript.md": `
---
paths:
  - "**/*.ts"
---

# TypeScript instructions
`,
      "docs/guide.md": "# Guide\n",
      "src/index.ts": "export const value = 1;\n",
    });
    await buildSkillsetResult(root);
    const lockPath = join(root, "skillset.lock");
    const lock = JSON.parse(await readFile(lockPath, "utf8")) as {
      items: Array<{ outputPath: string; sourceHash: string }>;
    };
    const docsItem = lock.items.find((item) => item.outputPath === "docs/AGENTS.md");
    if (docsItem === undefined) throw new Error("missing docs lock item");
    docsItem.sourceHash = `sha256:${"0".repeat(64)}`;
    await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`, "utf8");
    await writeFile(join(root, "docs/AGENTS.md"), "# Edited docs output\n", "utf8");
    await writeFile(
      join(root, ".skillset/rules/src/typescript.md"),
      `${await readFile(join(root, ".skillset/rules/src/typescript.md"), "utf8")}\nUpdated source.\n`,
      "utf8"
    );

    const preview = await diffSkillsetResult(root);

    expect(preview.outputState).toMatchObject({
      outputChanges: ["docs/AGENTS.md", "skillset.lock", "src/AGENTS.md"],
      sourceChanges: [],
      state: "output-diverged",
    });
    expect(preview.diagnostics).toContainEqual(expect.objectContaining({
      code: "managed-output-edited",
      outputPath: "skillset.lock",
    }));
  });

  it("keeps a legitimate config-only lock refresh source-ahead", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: lock-only-source-root
compile:
  build: updated
claude: false
codex: true
`,
      ".skillset/rules/root.md": "# Project instructions\n",
    });
    await buildSkillsetResult(root);
    const configPath = join(root, "skillset.yaml");
    await writeFile(
      configPath,
      (await readFile(configPath, "utf8")).replace("build: updated", "build: all"),
      "utf8"
    );

    const preview = await diffSkillsetResult(root);

    expect(preview.data.changed).toContain("skillset.lock");
    expect(preview.outputState).toMatchObject({
      outputChanges: [],
      state: "source-ahead",
    });
    expect(preview.diagnostics).not.toContainEqual(expect.objectContaining({
      code: "managed-output-edited",
      outputPath: "skillset.lock",
    }));

    const applied = await buildSkillsetResult(root);
    expect(applied.ok).toBe(true);
    expect(applied.writes.backupRecords).toBeUndefined();
    expect(await Bun.file(join(root, ".skillset/snapshots")).exists()).toBe(false);
  });

  it.each([
    ["claude", ".claude-plugin/marketplace.json"],
    ["cursor", ".cursor-plugin/marketplace.json"],
  ] as const)("blocks a first-build handwritten %s marketplace index", async (target, path) => {
    const root = await marketplaceFixture(target, { [path]: "handwritten index\n" });

    const result = await buildSkillsetResult(root);
    expect(result.ok).toBe(false);
    expect(result.outputState).toMatchObject({
      blockers: [{ code: "unmanaged-output-collision", path }],
      state: "blocked",
    });
    expect(result.writes.paths).toEqual([]);
    expect(await Bun.file(join(root, path)).text()).toBe("handwritten index\n");
    expect(await Bun.file(join(root, ".skillset/snapshots")).exists()).toBe(false);
    await expect(buildSkillset(root)).rejects.toBeInstanceOf(SkillsetBuildBlockedError);
    expect((await verifySkillsetResult(root)).ok).toBe(false);
  });

  it("hashes marketplace release facts without change event times", async () => {
    const root = await marketplaceFixture("claude");
    const statePath = join(root, ".skillset/changes/state.json");
    const writeState = async (version: string, updatedAt: string): Promise<void> => {
      await mkdir(join(root, ".skillset/changes"), { recursive: true });
      await writeFile(statePath, `${JSON.stringify({
        schemaVersion: 2,
        scopes: { "plugin:local--tools": { updatedAt, version } },
        sourceMoveCursor: null,
      })}\n`);
    };
    const marketplaceSourceHash = async (): Promise<unknown> => {
      expect((await buildSkillsetResult(root)).ok).toBe(true);
      const lock: unknown = JSON.parse(await readFile(join(root, "skillset.lock"), "utf8"));
      const items = isJsonRecord(lock) && Array.isArray(lock.items) ? lock.items : [];
      const item = items.find((entry) => isJsonRecord(entry) && entry.name === "claude-marketplace");
      return isJsonRecord(item) ? item.sourceHash : undefined;
    };

    await writeState("1.2.0", "2026-12-01T00:00:00.000Z");
    const first = await marketplaceSourceHash();
    await writeState("1.2.0", "2026-12-27T10:00:00.000Z");
    const retimed = await marketplaceSourceHash();
    await writeState("1.3.0", "2026-12-27T10:00:00.000Z");
    const bumped = await marketplaceSourceHash();

    expect(first).toEqual(expect.stringMatching(/^sha256:/u));
    expect(retimed).toBe(first);
    expect(bumped).not.toBe(first);
  });

  it("retains established-workspace source-driven marketplace refreshes", async () => {
    const root = await marketplaceFixture("cursor");
    expect((await buildSkillsetResult(root)).ok).toBe(true);
    await dropCatalogLockItems(root);
    await Bun.write(
      join(root, ".skillset/plugins/local--tools/skillset.yaml"),
      "skillset:\n  name: local--tools\n  description: Updated plugin.\n"
    );

    const rebuilt = await buildSkillsetResult(root, {}, {
      sourceDrivenOutputPaths: [".cursor-plugin/marketplace.json"],
    });
    expect(rebuilt.ok).toBe(true);
    expect(rebuilt.outputState.state).toBe("source-ahead");
    expect(await Bun.file(join(root, ".cursor-plugin/marketplace.json")).text()).toContain("Updated plugin.");
  });

  it("backs up final source-driven marketplace collision bytes", async () => {
    const root = await marketplaceFixture("cursor");
    expect((await buildSkillsetResult(root)).ok).toBe(true);
    await dropCatalogLockItems(root);
    await Bun.write(
      join(root, ".skillset/plugins/local--tools/skillset.yaml"),
      "skillset:\n  name: local--tools\n  description: Updated plugin.\n"
    );
    const relativeMarketplacePath = ".cursor-plugin/marketplace.json";
    const marketplacePath = join(root, relativeMarketplacePath);
    const finalCollision = "late source-driven marketplace collision\n";

    const rebuilt = await checkSkillsetSourceReadinessWithAuthority(
      root,
      {
        sourceDrivenOutputPaths: [relativeMarketplacePath],
        write: "outputs",
      },
      [],
      {
        beforeFinalWriteInspection: () => {
          writeFileSync(marketplacePath, finalCollision, "utf8");
        },
      }
    );

    expect(rebuilt.ok).toBe(true);
    expect(rebuilt.writes.backupRecords).toContainEqual(
      expect.objectContaining({
        originalHash: `sha256:${createHash("sha256").update(finalCollision).digest("hex")}`,
        reason: "unmanaged-collision",
        targetPath: relativeMarketplacePath,
      })
    );
    expect(await Bun.file(marketplacePath).text()).toContain("Updated plugin.");
  });

  it("refuses a source-driven collision changed after backup persistence", async () => {
    const root = await marketplaceFixture("cursor");
    expect((await buildSkillsetResult(root)).ok).toBe(true);
    await dropCatalogLockItems(root);
    await Bun.write(
      join(root, ".skillset/plugins/local--tools/skillset.yaml"),
      "skillset:\n  name: local--tools\n  description: Updated plugin.\n"
    );
    const relativeMarketplacePath = ".cursor-plugin/marketplace.json";
    const marketplacePath = join(root, relativeMarketplacePath);
    await Bun.write(marketplacePath, "collision captured by backup\n");
    const postBackupCollision = "collision written after backup persistence\n";

    const rebuilt = await checkSkillsetSourceReadinessWithAuthority(
      root,
      {
        sourceDrivenOutputPaths: [relativeMarketplacePath],
        write: "outputs",
      },
      [],
      {
        afterBackupPersistence: () => {
          writeFileSync(marketplacePath, postBackupCollision, "utf8");
        },
      }
    );

    expect(rebuilt.ok).toBe(false);
    expect(rebuilt.data.writePerformed).toBe(false);
    expect(rebuilt.data.outputState).toMatchObject({
      blockers: [{
        code: "output-write-preimage-invalidated",
        path: relativeMarketplacePath,
      }],
      state: "blocked",
    });
    expect(rebuilt.data.outputDiagnostics).toContainEqual(
      expect.objectContaining({
        code: "output-write-preimage-invalidated",
        outputPath: relativeMarketplacePath,
        severity: "error",
      })
    );
    expect(rebuilt.writes).toEqual({
      deletedPaths: [],
      mode: "read",
      paths: [],
      writtenPaths: [],
    });
    expect(await Bun.file(marketplacePath).text()).toBe(postBackupCollision);
    expect(await Bun.file(join(root, ".skillset/snapshots")).exists()).toBe(false);
  });

  it("blocks a destination-only marketplace edit in an established workspace", async () => {
    const root = await marketplaceFixture("cursor");
    expect((await buildSkillsetResult(root)).ok).toBe(true);
    await dropCatalogLockItems(root);
    const marketplacePath = join(root, ".cursor-plugin/marketplace.json");
    const handwritten = `${await Bun.file(marketplacePath).text()}\nhandwritten destination edit\n`;
    await Bun.write(marketplacePath, handwritten);

    const rebuilt = await buildSkillsetResult(root);
    expect(rebuilt.ok).toBe(false);
    expect(rebuilt.outputState).toMatchObject({
      blockers: [{
        code: "unmanaged-output-collision",
        path: ".cursor-plugin/marketplace.json",
      }],
      state: "blocked",
    });
    expect(rebuilt.writes.paths).toEqual([]);
    expect(await Bun.file(marketplacePath).text()).toBe(handwritten);
    expect(await Bun.file(join(root, ".skillset/snapshots")).exists()).toBe(false);
  });

  it("does not mark a scoped graph stale for excluded source changes", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: scoped-output-state
compile:
  unsupportedDestination: warn
claude: true
codex: false
cursor: false
`,
      ".skillset/skills/repo-skill/SKILL.md": `
---
name: repo-skill
description: Repo skill.
---

Repo body.
`,
      ".skillset/plugins/demo--plugin/skillset.yaml": `
skillset:
  name: demo--plugin
`,
      ".skillset/plugins/demo--plugin/skills/helper/SKILL.md": `
---
name: helper
description: Demo plugin skill.
---

Plugin body.
`,
    });
    await buildSkillsetResult(root);
    const pluginSource = join(
      root,
      ".skillset/plugins/demo--plugin/skills/helper/SKILL.md"
    );
    await Bun.write(
      pluginSource,
      `${await Bun.file(pluginSource).text()}\nPlugin change.\n`
    );

    const repoOnly = await diffSkillsetResult(root, { scopes: ["repo"] });
    expect(repoOnly.outputState.state).toBe("current");
    expect(repoOnly.outputState.sourceChanges).toEqual([]);
    expect(repoOnly.renderResults).toContainEqual(
      expect.objectContaining({
        policy: "scope:excluded",
        sourceUnit: "plugin.demo--plugin.skill:helper",
      })
    );
    expect((await diffSkillsetResult(root)).outputState.state).toBe(
      "source-ahead"
    );
  });
});

async function fixture(files: Record<string, string>): Promise<string> {
  const root = await createTestFixtureRoot("skillset-output-state-");
  for (const [path, content] of Object.entries(
    normalizeSkillsetFixtureFiles(files)
  )) {
    await Bun.write(join(root, path), `${content.trim()}\n`);
  }
  return root;
}

async function downgradeLockToV1(
  root: string,
  relativeLockPath: string
): Promise<Record<string, unknown>> {
  const lockPath = join(root, relativeLockPath);
  const lock = JSON.parse(await readFile(lockPath, "utf8")) as Record<
    string,
    unknown
  >;
  const outputRoot = lock.outputRoot as string;
  const items = lock.items as Array<Record<string, unknown>>;
  lock.schemaVersion = 1;
  delete lock.headerHash;
  delete lock.provenanceHash;
  for (const item of items) {
    delete item.provenanceHash;
    const hash = createHash("sha256");
    hash.update("skillset-output-v1\0");
    for (const file of item.files as string[]) {
      hash.update(file);
      hash.update("\0");
      hash.update(await readFile(join(root, outputRoot, file)));
      hash.update("\0");
    }
    item.outputHash = `sha256:${hash.digest("hex")}`;
    delete item.fileModes;
  }
  await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`, "utf8");
  return lock;
}

/**
 * Simulates a workspace built before SET-693, when ordinary builds wrote the
 * Claude and Cursor catalogs without recording them in the lock. Those
 * workspaces still reach the legacy unmanaged-catalog safety paths.
 */
async function dropCatalogLockItems(root: string): Promise<void> {
  const lockPath = join(root, "skillset.lock");
  const lock = JSON.parse(await readFile(lockPath, "utf8")) as JsonRecord;
  const items = Array.isArray(lock.items) ? lock.items : [];
  const legacy = {
    ...lock,
    items: items.filter((item) =>
      !(isJsonRecord(item) && (item.name === "claude-marketplace" || item.name === "cursor-marketplace"))
    ),
  };
  await writeFile(lockPath, `${JSON.stringify(withLockProvenance(legacy), null, 2)}\n`);
}

async function marketplaceFixture(
  target: "claude" | "cursor",
  extra: Record<string, string> = {}
): Promise<string> {
  return fixture({
    "skillset.yaml": `
skillset:
  name: marketplace-output-state
compile:
  targets: [${target}]
  unsupportedDestination: warn
marketplaces:
  outfitter:
    targets: [${target}]
    plugins:
      - plugin: local--tools
`,
    ".skillset/plugins/local--tools/skillset.yaml": "skillset:\n  name: local--tools\n",
    ".skillset/plugins/local--tools/skills/demo/SKILL.md": `
---
name: demo
description: Demo skill.
---

Demo body.
`,
    ...extra,
  });
}
