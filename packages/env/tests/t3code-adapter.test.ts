import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import nodePath from "node:path";

import {
  T3_PROJECT_PATH,
  T3_SCHEMA_URL,
  t3codeAdapter,
} from "../src/adapters/t3code";
import { parseBinerConfig } from "../src/config/schema";
import { compileProjection, planWrites } from "../src/emit/project";
import { EMITTER_FORMAT_VERSION } from "../src/emit/types";
import { detectHost } from "../src/host";
import { classifyWrites } from "../src/ownership/drift";
import { apply, check, doctor } from "../src/pipeline";
import { buildInit } from "../src/pipeline-init-build";
import { isolatedSurfaceRegistry, unwrap } from "./support/cursor-adapter";
import { sandbox } from "./support/pipeline";

const planFor = (toml: string) => {
  const config = unwrap(parseBinerConfig(toml));
  return unwrap(
    compileProjection(config, [t3codeAdapter], toml, isolatedSurfaceRegistry)
  );
};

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
              command: `: biner-setup fmt-v${EMITTER_FORMAT_VERSION}; ./scripts/bootstrap.sh`,
              icon: "configure",
              name: "Setup Worktree",
              runOnWorktreeCreate: true,
            },
            {
              command: `: biner-teardown fmt-v${EMITTER_FORMAT_VERSION}; ./scripts/bootstrap.sh teardown`,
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
      `case "$(uname -s)" in Darwin) {\n:\nmac\n} ;; Linux) {\n:\nlinux\n} ;; *) {\n:\ndefault\n} ;; esac`
    );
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
    expect(parsed.scripts[0]?.command).toContain("new-setup");
    expect(parsed.scripts[1]).toMatchObject({
      command: "bun run dev",
      name: "Dev",
    });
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
