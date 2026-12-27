import { describe, expect, it } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";

import {
  verifySkillset,
  buildSkillsetResult,
  verifySkillsetResult,
  diffSkillsetResult,
} from "@skillset/core";

import { normalizeSkillsetFixtureFiles } from "../../../../scripts/test-helpers/skillset-config";
import { runQuietCoreProcess } from "./quiet-core-process";

const DEMO_FIXTURE: Record<string, string> = {
  "skillset.yaml": `
skillset:
  name: core-consumer-root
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
};

const SECOND_SKILL = `
---
name: keeper
description: Keeper skill.
---

Keep the source graph valid.
`;

describe("@skillset/core consumer API", () => {
  it("supports a quiet preview-build-verify loop through public result APIs", async () => {
    const root = await fixture(DEMO_FIXTURE);
    const expectedOutput = ".claude/skills/demo/SKILL.md";
    const child = await runQuietCoreProcess("consumer", root);
    const evidence = child.evidence as {
      readonly build: Awaited<ReturnType<typeof buildSkillsetResult>>;
      readonly clean: Awaited<ReturnType<typeof diffSkillsetResult>>;
      readonly cwdAfter: string;
      readonly cwdBefore: string;
      readonly preview: Awaited<ReturnType<typeof diffSkillsetResult>>;
      readonly previewOutputExists: boolean;
      readonly processExitCode: number | null;
      readonly verified: Awaited<ReturnType<typeof verifySkillsetResult>>;
    };
    const { build, clean, preview, verified } = evidence;

    expect(child).toMatchObject({ exitCode: 0, stderr: "", stdout: "" });
    expect(preview.operation).toBe("diff");
    expect(preview.writes).toEqual({
      deletedPaths: [],
      mode: "read",
      paths: [],
      writtenPaths: [],
    });
    expect(preview.diagnostics).toEqual([]);
    expect(preview.data.added).toContain(expectedOutput);
    expect(evidence.previewOutputExists).toBe(false);

    expect(build.operation).toBe("build");
    expect(build.writes.mode).toBe("write");
    expect(build.writes.paths).toContain(expectedOutput);
    expect(build.diagnostics).toEqual([]);
    expect(await Bun.file(join(root, expectedOutput)).exists()).toBe(true);

    expect(verified.operation).toBe("verify");
    expect(verified.ok).toBe(true);
    expect(verified.writes).toEqual({
      deletedPaths: [],
      mode: "read",
      paths: [],
      writtenPaths: [],
    });
    expect(verified.data.checkedFiles).toBe(build.data.length);
    expect(verified.data.failures).toEqual([]);
    expect(verified.diagnostics).toEqual([]);

    expect(clean.data).toEqual({
      added: [],
      changed: [],
      missing: [],
      removed: [],
    });
    expect(evidence.cwdAfter).toBe(evidence.cwdBefore);
    expect(evidence.processExitCode).toBeNull();
  });

  it("returns structured verify drift while preserving the throwing convenience helper", async () => {
    const root = await fixture(DEMO_FIXTURE);
    const expectedOutput = ".claude/skills/demo/SKILL.md";
    await buildSkillsetResult(root);
    await Bun.write(join(root, expectedOutput), "stale\n");

    const result = await verifySkillsetResult(root);

    expect(result.ok).toBe(false);
    expect(result.operation).toBe("verify");
    expect(result.writes.mode).toBe("read");
    expect(result.data.checkedFiles).toBeGreaterThan(0);
    expect(result.data.failures).toHaveLength(1);
    expect(result.data.failures[0]).toContain(expectedOutput);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "generated-output-changed",
        outputPath: expectedOutput,
        severity: "error",
      })
    );
    await expect(verifySkillset(root)).rejects.toThrow(
      "skillset: generated output is not current"
    );
  });

  it("classifies missing generated output before a first build", async () => {
    const root = await fixture(DEMO_FIXTURE);
    const expectedOutput = ".claude/skills/demo/SKILL.md";

    const result = await verifySkillsetResult(root);

    expect(result.ok).toBe(false);
    expect(result.data.failures).toContain(
      `missing generated file: ${expectedOutput}`
    );
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "generated-output-missing",
        outputPath: expectedOutput,
        severity: "error",
      })
    );
  });

  it("renders inherited, overridden, local, and opted-out license outputs", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: license-root
  license: MIT
claude: true
codex: true
`,
      ".skillset/skills/inherited/SKILL.md": `
---
name: inherited
description: Inherits the workspace license.
---

Inherited body.
`,
      ".skillset/skills/local/LICENSE.txt": "Local license text.\n",
      ".skillset/skills/local/SKILL.md": `
---
name: local
description: Uses a local license file.
---

Local body.
`,
      ".skillset/skills/none/SKILL.md": `
---
name: none
description: Opts out of generated license output.
skillset:
  license: none
---

None body.
`,
      ".skillset/plugins/demo/skillset.yaml": `
skillset:
  name: demo
`,
      ".skillset/plugins/demo/skills/override/SKILL.md": `
---
name: override
description: Overrides the plugin license.
skillset:
  license: Apache-2.0
---

Override body.
`,
      ".skillset/plugins/optout/skillset.yaml": `
skillset:
  name: optout
  license: none
`,
    });

    await buildSkillsetResult(root);

    await expect(
      Bun.file(join(root, ".claude/skills/inherited/LICENSE.txt")).text()
    ).resolves.toContain("SPDX-License-Identifier: MIT");
    await expect(
      Bun.file(join(root, ".agents/skills/inherited/LICENSE.txt")).text()
    ).resolves.toContain("MIT License");
    await expect(
      Bun.file(join(root, ".claude/skills/local/LICENSE.txt")).text()
    ).resolves.toBe("Local license text.\n");
    expect(
      await Bun.file(join(root, ".claude/skills/none/LICENSE.txt")).exists()
    ).toBe(false);
    await expect(
      Bun.file(join(root, "plugins/demo/LICENSE.txt")).text()
    ).resolves.toContain("SPDX-License-Identifier: MIT");
    await expect(
      Bun.file(
        join(root, "plugins/demo/skills/override/LICENSE.txt")
      ).text()
    ).resolves.toContain("SPDX-License-Identifier: Apache-2.0");
    const inheritedManifest = JSON.parse(
      await Bun.file(
        join(root, "plugins/demo/.claude-plugin/plugin.json")
      ).text()
    ) as Record<string, unknown>;
    const optoutManifest = JSON.parse(
      await Bun.file(
        join(root, "plugins/optout/.claude-plugin/plugin.json")
      ).text()
    ) as Record<string, unknown>;
    expect(inheritedManifest.license).toBe("MIT");
    expect(optoutManifest).not.toHaveProperty("license");

    const verify = await verifySkillsetResult(root);
    expect(verify.ok).toBe(true);

    await rm(join(root, "plugins/demo/LICENSE.txt"));
    const stale = await verifySkillsetResult(root);
    expect(stale.ok).toBe(false);
    expect(stale.data.failures).toContain(
      "missing managed generated file: plugins/demo/LICENSE.txt"
    );
  });

  it("keeps a same-scope notice beside an explicit license id", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: license-notice-root
claude: true
codex: false
`,
      ".skillset/plugins/noticed/skillset.yaml": `
skillset:
  name: noticed
  license: Apache-2.0
`,
      ".skillset/plugins/noticed/LICENSE.txt": "Authored Apache notice.\n",
      ".skillset/plugins/noticed/skills/inherits/SKILL.md": `
---
name: inherits
description: Inherits the plugin license.
---

Body.
`,
    });

    expect((await buildSkillsetResult(root)).ok).toBe(true);
    await expect(
      Bun.file(join(root, "plugins/noticed/LICENSE.txt")).text()
    ).resolves.toBe("Authored Apache notice.\n");
    const manifest = JSON.parse(
      await Bun.file(
        join(root, "plugins/noticed/.claude-plugin/plugin.json")
      ).text()
    ) as Record<string, unknown>;
    expect(manifest.license).toBe("Apache-2.0");
  });

  it("rejects local license files when the same scope opts out", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: license-conflict-root
claude: true
codex: false
`,
      ".skillset/skills/conflict/LICENSE.txt": "Local license text.\n",
      ".skillset/skills/conflict/SKILL.md": `
---
name: conflict
description: Conflicting license source.
skillset:
  license: none
---

Conflict body.
`,
    });

    await expect(buildSkillsetResult(root)).rejects.toThrow(
      "sets skillset.license to none but also has .skillset/skills/conflict/LICENSE.txt"
    );
  });

  it("classifies deleted managed generated output", async () => {
    const root = await fixture(DEMO_FIXTURE);
    const expectedOutput = ".claude/skills/demo/SKILL.md";
    await buildSkillsetResult(root);
    await rm(join(root, expectedOutput));

    const result = await verifySkillsetResult(root);

    expect(result.ok).toBe(false);
    expect(result.data.failures).toEqual([
      `missing managed generated file: ${expectedOutput}`,
    ]);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "generated-output-missing-managed",
        outputPath: expectedOutput,
        severity: "error",
      })
    );
  });

  it("classifies stale generated output for removed source units", async () => {
    const root = await fixture({
      ...DEMO_FIXTURE,
      ".skillset/skills/keeper/SKILL.md": SECOND_SKILL,
    });
    const expectedOutput = ".claude/skills/demo/SKILL.md";
    await buildSkillsetResult(root);
    await rm(join(root, ".skillset/skills/demo"), { recursive: true });

    const result = await verifySkillsetResult(root);

    expect(result.ok).toBe(false);
    expect(result.data.failures).toContain(
      `stale generated file: ${expectedOutput}`
    );
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "generated-output-removed",
        outputPath: expectedOutput,
        severity: "error",
      })
    );
  });

  it("still rejects invalid source config as an exceptional error", async () => {
    const root = await fixture({
      "skillset.yaml": `
skillset:
  name: invalid-core-check-root
compile:
  targets:
    - nope
`,
    });

    await expect(verifySkillsetResult(root)).rejects.toThrow(
      "unsupported target"
    );
  });
});

async function fixture(files: Record<string, string>): Promise<string> {
  const root = await createTestFixtureRoot("skillset-core-consumer-");
  for (const [path, content] of Object.entries(
    normalizeSkillsetFixtureFiles(files)
  )) {
    await Bun.write(join(root, path), `${content.trim()}\n`);
  }
  return root;
}
