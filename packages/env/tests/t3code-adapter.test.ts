import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import nodePath from "node:path";

import {
  managedT3ProjectContent,
  T3_MAX_SCRIPTS,
  T3_PROJECT_PATH,
  T3_SCHEMA_URL,
  t3codeAdapter,
} from "../src/adapters/t3code";
import { parseBinerConfig } from "../src/config/schema";
import { compileProjection, planWrites } from "../src/emit/project";
import { EMITTER_FORMAT_VERSION } from "../src/emit/types";
import { detectHost } from "../src/host";
import { classifyWrites, manifestAfterApply } from "../src/ownership/drift";
import { apply, check, doctor } from "../src/pipeline";
import { buildInit } from "../src/pipeline-init-build";
import {
  hasT3ProjectProvenance,
  parseT3ProjectJsonc,
  SETUP_MARKER_PREFIX,
  TEARDOWN_MARKER_PREFIX,
} from "../src/surfaces/native";
import { isolatedSurfaceRegistry, unwrap } from "./support/cursor-adapter";
import { sandbox } from "./support/pipeline";

const planFor = (toml: string) => {
  const config = unwrap(parseBinerConfig(toml));
  return unwrap(
    compileProjection(config, [t3codeAdapter], toml, isolatedSurfaceRegistry)
  );
};

const hasFish =
  spawnSync("fish", ["--version"], { stdio: "ignore" }).status === 0;

describe("t3code adapter — t3.json", () => {
  test("compiles setup and teardown into deterministic t3.json bytes", () => {
    const source = `version = 1
targets = ["t3code"]
[setup]
run = ["./scripts/bootstrap.sh"]
[teardown]
run = ["./scripts/bootstrap.sh teardown"]
`;
    const projection = planFor(source);
    const surface = projection.surfaces.find(
      (candidate) => candidate.path === T3_PROJECT_PATH
    );
    expect(surface?.kind).toBe("file");
    if (surface?.kind !== "file") {
      throw new Error("expected file surface");
    }
    expect(surface.content).toBe(
      `${JSON.stringify(
        {
          $schema: T3_SCHEMA_URL,
          scripts: [
            {
              async: false,
              command: `: biner-setup fmt-v${EMITTER_FORMAT_VERSION}; sh -c './scripts/bootstrap.sh'`,
              icon: "configure",
              name: "Setup Worktree",
              runOnWorktreeCreate: true,
            },
            {
              command: `: biner-teardown fmt-v${EMITTER_FORMAT_VERSION}; sh -c './scripts/bootstrap.sh teardown'`,
              icon: "build",
              name: "Teardown Worktree",
              runOnSettle: true,
            },
          ],
        },
        null,
        2
      )}\n`
    );
  });

  test("compiles macOS and Linux variants through the shared POSIX switch", () => {
    const source = `version = 1
targets = ["t3code"]
[setup]
run = ["default"]
[setup.macos]
run = ["mac"]
[setup.linux]
run = ["linux"]
`;
    const projection = planFor(source);
    const [surface] = projection.surfaces;
    if (surface?.kind !== "file") {
      throw new Error("expected file surface");
    }
    const parsed = JSON.parse(surface.content) as {
      scripts: { command: string }[];
    };
    expect(parsed.scripts).toHaveLength(1);
    expect(parsed.scripts[0]?.command).toContain(
      `sh -c 'case "$(uname -s)" in Darwin) {\n:\nmac\n} ;; Linux) {\n:\nlinux\n} ;; *) {\n:\ndefault\n} ;; esac'`
    );
  });

  test("generated commands execute platform overrides, failure stops, and quotes in sh and fish", () => {
    const osProjection = planFor(`version = 1
targets = ["t3code"]
[setup]
run = ["echo fallback"]
[setup.macos]
run = ["echo ran-macos"]
[setup.linux]
run = ["echo ran-linux"]
`);
    const osSurface = osProjection.surfaces[0];
    if (osSurface?.kind !== "file") {
      throw new Error("expected file surface");
    }
    const osCommand = (
      JSON.parse(osSurface.content) as { scripts: { command: string }[] }
    ).scripts[0]!.command;

    const failProjection = planFor(`version = 1
targets = ["t3code"]
[setup]
run = ["exit 7", "echo should-not-run"]
`);
    const failSurface = failProjection.surfaces[0];
    if (failSurface?.kind !== "file") {
      throw new Error("expected file surface");
    }
    const failCommand = (
      JSON.parse(failSurface.content) as { scripts: { command: string }[] }
    ).scripts[0]!.command;

    const quotedProjection = planFor(`version = 1
targets = ["t3code"]
[setup]
run = ["printf '%s\\\\n' 'quoted \\\\ok'"]
`);
    const quotedSurface = quotedProjection.surfaces[0];
    if (quotedSurface?.kind !== "file") {
      throw new Error("expected file surface");
    }
    const quotedCommand = (
      JSON.parse(quotedSurface.content) as { scripts: { command: string }[] }
    ).scripts[0]!.command;

    const expectedOsOutput =
      process.platform === "darwin"
        ? "ran-macos"
        : process.platform === "linux"
          ? "ran-linux"
          : "fallback";

    const shells = hasFish ? ["sh", "fish"] : ["sh"];
    for (const shell of shells) {
      const osRun = spawnSync(shell, ["-c", osCommand], { encoding: "utf-8" });
      expect(osRun.status).toBe(0);
      expect(osRun.stdout.trim()).toBe(expectedOsOutput);

      const failRun = spawnSync(shell, ["-c", failCommand], {
        encoding: "utf-8",
      });
      expect(failRun.status).toBe(7);
      expect(failRun.stdout).not.toContain("should-not-run");

      const quotedRun = spawnSync(shell, ["-c", quotedCommand], {
        encoding: "utf-8",
      });
      expect(quotedRun.status).toBe(0);
      expect(quotedRun.stdout.trim()).toBe("quoted \\ok");
    }
  });

  test("refuses Windows setup because the composition is POSIX-only", () => {
    const source = `version = 1\ntargets = ["t3code"]\n[setup.windows]\nrun = ["setup.ps1"]\n`;
    const config = unwrap(parseBinerConfig(source));
    const result = compileProjection(
      config,
      [t3codeAdapter],
      source,
      isolatedSurfaceRegistry
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join("\n")).toMatch(
        /t3code setup.*windows.*no verified native representation/u
      );
    }
  });

  test("empty setup and teardown retires the file instead of creating one", () => {
    const projection = planFor(`version = 1\ntargets = ["t3code"]\n`);
    expect(projection.surfaces).toEqual([
      expect.objectContaining({
        kind: "retire-file",
        path: T3_PROJECT_PATH,
      }),
    ]);
  });

  test("unmarked t3.json refuses as foreign content", () => {
    const source = `version = 1\ntargets = ["t3code"]\n[setup]\nrun = ["bun install"]\n`;
    const projection = planFor(source);
    const unmarked = `${JSON.stringify(
      {
        $schema: T3_SCHEMA_URL,
        scripts: [
          {
            command: "bun install",
            name: "Setup",
            runOnWorktreeCreate: true,
          },
        ],
      },
      null,
      2
    )}\n`;
    const writes = unwrap(
      planWrites(projection, (path) =>
        path === T3_PROJECT_PATH ? unmarked : null
      )
    );
    expect(classifyWrites(writes, null).files[0]?.status.kind).toBe(
      "refuse-foreign"
    );
  });

  test("preserves foreign top-level keys and user scripts across managed rewrites", () => {
    const existing = `${JSON.stringify(
      {
        $schema: T3_SCHEMA_URL,
        defaultThreadEnvMode: "worktree",
        iconPath: "assets/icon.png",
        scripts: [
          {
            command: "bun run dev",
            icon: "play",
            name: "Dev",
            stopOnSettle: true,
          },
          {
            async: false,
            command: `: biner-setup fmt-v${EMITTER_FORMAT_VERSION}; old-setup`,
            icon: "configure",
            name: "Setup Worktree",
            runOnWorktreeCreate: true,
          },
        ],
      },
      null,
      2
    )}\n`;
    const projection = planFor(
      `version = 1\ntargets = ["t3code"]\n[setup]\nrun = ["new-setup"]\n`
    );
    const writes = unwrap(
      planWrites(projection, (path) =>
        path === T3_PROJECT_PATH ? existing : null
      )
    );
    expect(classifyWrites(writes, null).files[0]?.status.kind).toBe(
      "update-managed"
    );
    const parsed = JSON.parse(writes[0]?.content ?? "{}") as {
      $schema: string;
      defaultThreadEnvMode: string;
      iconPath: string;
      scripts: { command: string; name: string }[];
    };
    expect(parsed.$schema).toBe(T3_SCHEMA_URL);
    expect(parsed.defaultThreadEnvMode).toBe("worktree");
    expect(parsed.iconPath).toBe("assets/icon.png");
    expect(parsed.scripts).toHaveLength(2);
    expect(
      parsed.scripts.find((s) => s.name === "Setup Worktree")?.command
    ).toContain("new-setup");
    expect(parsed.scripts.find((s) => s.name === "Dev")).toMatchObject({
      command: "bun run dev",
      name: "Dev",
    });
  });

  test("managed lifecycle edits refuse while user scripts and source changes remain safe", () => {
    const source = `version = 1\ntargets = ["t3code"]\n[setup]\nrun = ["setup-a"]\n`;
    const original = planFor(source);
    const first = unwrap(planWrites(original, () => null));
    const emitted = JSON.parse(first[0]?.content ?? "{}") as {
      scripts: Record<string, unknown>[];
      [key: string]: unknown;
    };
    const state = {
      generator: "biner",
      ...manifestAfterApply(
        original.emitterFormatVersion,
        original.inputHash,
        first
      ),
    };
    const foreignEdit = `${JSON.stringify(
      {
        ...emitted,
        scripts: [
          { command: "bun dev", name: "Dev", stopOnSettle: true },
          ...emitted.scripts,
        ],
      },
      null,
      2
    )}\n`;
    const next = planFor(source.replace("setup-a", "setup-b"));
    const safe = unwrap(planWrites(next, () => foreignEdit));
    expect(classifyWrites(safe, state).refusals).toEqual([]);
    expect(safe[0]?.content).toContain("bun dev");

    const managedEdit = foreignEdit.replace("setup-a", "hand-edit");
    const refused = classifyWrites(
      unwrap(planWrites(next, () => managedEdit)),
      state
    );
    expect(refused.files[0]?.status.kind).toBe("refuse-foreign");
    expect(refused.refusals.join("\n")).toMatch(
      /managed part.*edited by hand/u
    );
  });

  test("managed lifecycle snapshots ignore object key order but preserve array order", () => {
    const command = `: biner-setup fmt-v${EMITTER_FORMAT_VERSION}; setup`;
    const first = JSON.stringify({
      scripts: [
        {
          command,
          metadata: {
            labels: ["first", "second"],
            nested: { "\u00e9": 1, "e\u0301": 2 },
          },
          name: "Setup Worktree",
        },
      ],
    });
    const reorderedKeys = JSON.stringify({
      scripts: [
        {
          name: "Setup Worktree",
          metadata: {
            nested: { "e\u0301": 2, "\u00e9": 1 },
            labels: ["first", "second"],
          },
          command,
        },
      ],
    });
    const reorderedArray = reorderedKeys.replace(
      '["first","second"]',
      '["second","first"]'
    );

    expect(unwrap(managedT3ProjectContent(first))).toBe(
      unwrap(managedT3ProjectContent(reorderedKeys))
    );
    expect(unwrap(managedT3ProjectContent(first))).not.toBe(
      unwrap(managedT3ProjectContent(reorderedArray))
    );

    const source = `version = 1\ntargets = ["t3code"]\n[setup]\nrun = ["setup"]\n`;
    const projection = planFor(source);
    const initial = unwrap(planWrites(projection, () => null));
    const emitted = JSON.parse(initial[0]?.content ?? "{}") as {
      scripts: Record<string, unknown>[];
      [key: string]: unknown;
    };
    const reorderedScript = Object.fromEntries(
      Object.entries(emitted.scripts[0] ?? {}).reverse()
    );
    const reorderedFile = `${JSON.stringify(
      { ...emitted, scripts: [reorderedScript] },
      null,
      2
    )}\n`;
    const state = {
      generator: "biner",
      ...manifestAfterApply(
        projection.emitterFormatVersion,
        projection.inputHash,
        initial
      ),
    };

    const repeated = unwrap(planWrites(projection, () => reorderedFile));
    expect(classifyWrites(repeated, state).refusals).toEqual([]);
  });

  test("treats setup and teardown positions as foreign while protecting their content", () => {
    const source = `version = 1\ntargets = ["t3code"]\n[setup]\nrun = ["setup-a"]\n[teardown]\nrun = ["cleanup"]\n`;
    const both = planFor(source);
    const first = unwrap(planWrites(both, () => null));
    const emitted = JSON.parse(first[0]?.content ?? "{}") as {
      scripts: Record<string, unknown>[];
      [key: string]: unknown;
    };
    const state = {
      generator: "biner",
      ...manifestAfterApply(both.emitterFormatVersion, both.inputHash, first),
    };
    const [setupScript, teardownScript] = emitted.scripts;
    const reordered = `${JSON.stringify(
      {
        ...emitted,
        scripts: [
          teardownScript,
          { command: "bun dev", name: "Dev" },
          setupScript,
        ],
      },
      null,
      2
    )}\n`;
    const unchanged = unwrap(planWrites(both, () => reordered));
    expect(unchanged[0]?.content).toBe(reordered);
    expect(classifyWrites(unchanged, state).refusals).toEqual([]);

    const changed = planFor(source.replace("setup-a", "setup-b"));
    const updated = unwrap(planWrites(changed, () => reordered));
    expect(classifyWrites(updated, state).refusals).toEqual([]);
    const updatedScripts = (
      JSON.parse(updated[0]?.content ?? "{}") as {
        scripts: { command: string; name?: string }[];
      }
    ).scripts;
    expect(updatedScripts[0]?.command).toContain("biner-teardown");
    expect(updatedScripts[1]).toEqual({ command: "bun dev", name: "Dev" });
    expect(updatedScripts[2]?.command).toContain("setup-b");

    const edited = reordered.replace("setup-a", "hand-edit");
    expect(
      classifyWrites(unwrap(planWrites(changed, () => edited)), state).files[0]
        ?.status.kind
    ).toBe("refuse-foreign");
  });

  test.each([
    [
      "one managed ownership marker is",
      (content: string) =>
        content.replace(SETUP_MARKER_PREFIX, ": marker-removed"),
    ],
    [
      "all managed ownership markers are",
      (content: string) =>
        content
          .replace(SETUP_MARKER_PREFIX, ": setup-marker-removed")
          .replace(TEARDOWN_MARKER_PREFIX, ": teardown-marker-removed"),
    ],
  ])(
    "refuses when %s removed from recorded history",
    (_label, stripMarkers) => {
      const source = `version = 1\ntargets = ["t3code"]\n[setup]\nrun = ["setup"]\n[teardown]\nrun = ["cleanup"]\n`;
      const projection = planFor(source);
      const first = unwrap(planWrites(projection, () => null));
      const emitted = first[0]?.content ?? "";
      const state = {
        generator: "biner",
        ...manifestAfterApply(
          projection.emitterFormatVersion,
          projection.inputHash,
          first
        ),
      };
      const writes = unwrap(
        planWrites(projection, () => stripMarkers(emitted))
      );
      const report = classifyWrites(writes, state);
      expect(report.files[0]?.status.kind).toBe("refuse-foreign");
      expect(report.refusals.join("\n")).toMatch(
        /managed part.*last recorded local apply.*restore the generated value/su
      );
      expect(report.refusals.join("\n")).toMatch(
        /\n[+-] .*biner-(?:setup|teardown)/u
      );
    }
  );

  test("preserves coincidental lifecycle-shaped user scripts as foreign", () => {
    const source = `version = 1\ntargets = ["t3code"]\n[setup]\nrun = ["setup-a"]\n[teardown]\nrun = ["cleanup"]\n`;
    const projection = planFor(source);
    const first = unwrap(planWrites(projection, () => null));
    const emitted = JSON.parse(first[0]?.content ?? "{}") as {
      scripts: Record<string, unknown>[];
      [key: string]: unknown;
    };
    const state = {
      generator: "biner",
      ...manifestAfterApply(
        projection.emitterFormatVersion,
        projection.inputHash,
        first
      ),
    };
    const userSetup = {
      async: false,
      command: "bun run user-setup",
      icon: "configure",
      name: "Setup Worktree",
      runOnWorktreeCreate: true,
    };
    const userTeardown = {
      command: "bun run user-cleanup",
      icon: "build",
      name: "Teardown Worktree",
      runOnSettle: true,
    };
    const withForeignScripts = `${JSON.stringify(
      {
        ...emitted,
        scripts: [userSetup, ...emitted.scripts, userTeardown],
      },
      null,
      2
    )}\n`;
    const changed = planFor(source.replace("setup-a", "setup-b"));
    const writes = unwrap(planWrites(changed, () => withForeignScripts));
    expect(classifyWrites(writes, state).refusals).toEqual([]);
    const { scripts } = JSON.parse(writes[0]?.content ?? "{}") as {
      scripts: Record<string, unknown>[];
    };
    expect(scripts).toContainEqual(userSetup);
    expect(scripts).toContainEqual(userTeardown);
    expect(scripts).toHaveLength(4);
  });

  test("recognizes and preserves JSONC comments, trailing commas, and UTF-8 BOM", () => {
    const commented = `\uFEFF{
  "$schema": "${T3_SCHEMA_URL}",
  // keep this maintainer note
  "iconPath": "assets/icon.png",
  "scripts": [
    /* keep user action */
    {
      "name": "Dev",
      "command": "bun run dev",
    },
    {
      "async": false,
      "command": ": biner-setup fmt-v${EMITTER_FORMAT_VERSION}; sh -c 'old-setup'",
      "icon": "configure",
      "name": "Setup Worktree",
      "runOnWorktreeCreate": true,
    },
  ],
}
`;
    expect(hasT3ProjectProvenance(commented)).toBe(true);

    const projection = planFor(
      `version = 1\ntargets = ["t3code"]\n[setup]\nrun = ["new-setup"]\n`
    );
    const writes = unwrap(
      planWrites(projection, (path) =>
        path === T3_PROJECT_PATH ? commented : null
      )
    );
    expect(classifyWrites(writes, null).files[0]?.status.kind).toBe(
      "update-managed"
    );
    const updated = writes[0]?.content ?? "";
    expect(updated.startsWith("\uFEFF")).toBe(true);
    expect(updated).toContain("// keep this maintainer note");
    expect(updated).toContain("/* keep user action */");
    expect(updated).toContain("new-setup");
    const parsed = parseT3ProjectJsonc(updated) as {
      iconPath: string;
      scripts: { command: string; name: string }[];
    };
    expect(parsed.iconPath).toBe("assets/icon.png");
    expect(parsed.scripts).toHaveLength(2);
    expect(parsed.scripts.find((s) => s.name === "Dev")?.command).toBe(
      "bun run dev"
    );
  });

  test("accepts a 50-script merge and refuses a 51-script merge without mutating disk", () => {
    const makeForeignScripts = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        command: `echo user-${index}`,
        name: `User ${index}`,
      }));

    // 48 foreign + setup + teardown = 50 (accepted)
    const sbOk = sandbox(true);
    try {
      const existing50 = `${JSON.stringify(
        {
          $schema: T3_SCHEMA_URL,
          scripts: [
            {
              async: false,
              command: `: biner-setup fmt-v${EMITTER_FORMAT_VERSION}; sh -c 'old'`,
              icon: "configure",
              name: "Setup Worktree",
              runOnWorktreeCreate: true,
            },
            ...makeForeignScripts(T3_MAX_SCRIPTS - 2),
          ],
        },
        null,
        2
      )}\n`;
      writeFileSync(nodePath.join(sbOk.repo, T3_PROJECT_PATH), existing50);
      writeFileSync(
        nodePath.join(sbOk.repo, "biner.toml"),
        `version = 1\ntargets = ["t3code"]\n[setup]\nrun = ["new-setup"]\n[teardown]\nrun = ["new-teardown"]\n`
      );
      const applied = unwrap(apply(sbOk.repo, sbOk.env));
      expect(applied.written).toEqual([T3_PROJECT_PATH]);
      const after = JSON.parse(
        readFileSync(nodePath.join(sbOk.repo, T3_PROJECT_PATH), "utf-8")
      ) as { scripts: unknown[] };
      expect(after.scripts).toHaveLength(T3_MAX_SCRIPTS);
    } finally {
      sbOk.cleanup();
    }

    // 49 foreign + setup + teardown = 51 (refused, existing file untouched)
    const sbOver = sandbox(true);
    try {
      const existing49Foreign = `${JSON.stringify(
        {
          $schema: T3_SCHEMA_URL,
          scripts: [
            {
              async: false,
              command: `: biner-setup fmt-v${EMITTER_FORMAT_VERSION}; sh -c 'old'`,
              icon: "configure",
              name: "Setup Worktree",
              runOnWorktreeCreate: true,
            },
            ...makeForeignScripts(T3_MAX_SCRIPTS - 1),
          ],
        },
        null,
        2
      )}\n`;
      writeFileSync(
        nodePath.join(sbOver.repo, T3_PROJECT_PATH),
        existing49Foreign
      );
      writeFileSync(
        nodePath.join(sbOver.repo, "biner.toml"),
        `version = 1\ntargets = ["t3code"]\n[setup]\nrun = ["new-setup"]\n[teardown]\nrun = ["new-teardown"]\n`
      );
      const refused = apply(sbOver.repo, sbOver.env);
      expect(refused.ok).toBe(false);
      if (!refused.ok) {
        expect(refused.errors.join("\n")).toContain("at most 50 scripts");
      }
      expect(
        readFileSync(nodePath.join(sbOver.repo, T3_PROJECT_PATH), "utf-8")
      ).toBe(existing49Foreign);
    } finally {
      sbOver.cleanup();
    }
  });

  test("pipeline apply, check, doctor, and init refusal work end-to-end", () => {
    const sb = sandbox(true);
    try {
      const toml = `version = 1\ntargets = ["t3code"]\n[setup]\nrun = ["./scripts/bootstrap.sh"]\n[teardown]\nrun = ["./scripts/bootstrap.sh teardown"]\n`;
      writeFileSync(nodePath.join(sb.repo, "biner.toml"), toml);

      const applied = unwrap(apply(sb.repo, sb.env));
      expect(applied.written).toEqual([T3_PROJECT_PATH]);
      const disk = JSON.parse(
        readFileSync(nodePath.join(sb.repo, T3_PROJECT_PATH), "utf-8")
      ) as { $schema: string; scripts: { name: string }[] };
      expect(disk.$schema).toBe(T3_SCHEMA_URL);
      expect(disk.scripts.map((s) => s.name)).toEqual([
        "Setup Worktree",
        "Teardown Worktree",
      ]);

      const checked = unwrap(check(sb.repo, sb.env));
      expect(checked.report.dirty).toBe(false);

      const report = doctor(sb.repo, {
        ...sb.env,
        T3CODE_PROJECT_ROOT: sb.repo,
      });
      expect(report.host.harness).toBe("t3code");
      expect(report.notes.some((n) => n.includes("runOnWorktreeCreate"))).toBe(
        true
      );
      expect(report.notes.some((n) => n.includes("runOnSettle"))).toBe(true);
    } finally {
      sb.cleanup();
    }

    const sbAdopt = sandbox(false);
    try {
      writeFileSync(
        nodePath.join(sbAdopt.repo, T3_PROJECT_PATH),
        `${JSON.stringify({ scripts: [{ command: "echo hi", name: "Hi" }] })}\n`
      );
      const initResult = buildInit(sbAdopt.repo, {
        adopt: true,
        targets: ["t3code"],
      });
      expect(initResult.ok).toBe(false);
      if (!initResult.ok) {
        expect(initResult.errors.join("\n")).toContain(T3_PROJECT_PATH);
      }
    } finally {
      sbAdopt.cleanup();
    }
  });

  test("detectHost recognizes T3 Code markers", () => {
    expect(detectHost({ T3CODE_THREAD_ID: "t-1" }).harness).toBe("t3code");
    expect(detectHost({ T3CODE_PROJECT_ROOT: "/repo" }).harness).toBe("t3code");
    expect(detectHost({ T3CODE_WORKTREE_PATH: "/wt" }).harness).toBe("t3code");
    expect(
      detectHost({ CLAUDECODE: "1", T3CODE_THREAD_ID: "t-1" }).harness
    ).toBe("t3code");
  });

  test("unparseable t3.json is a per-file refusal rather than a compile error", () => {
    const projection = planFor(
      `version = 1\ntargets = ["t3code"]\n[setup]\nrun = ["bun install"]\n`
    );
    const writes = unwrap(
      planWrites(projection, (path) =>
        path === T3_PROJECT_PATH ? "{ not valid json" : null
      )
    );
    expect(classifyWrites(writes, null).files[0]?.status.kind).toBe(
      "refuse-foreign"
    );
  });
});
