import { describe, expect, test } from "bun:test";

import { parseChangeCommandRequest } from "../change-args";
import {
  parseReconcileCommandRequest,
  parseRestoreCommandRequest,
} from "../recovery-args";
import { parseReleaseCommandRequest } from "../release-args";

const CONTEXT = { cwd: "/workspace/repo" } as const;

describe("SET-303 lifecycle and recovery route parsers", () => {
  test("validates recognized import metadata before ignoring it", () => {
    const cases = [
      {
        run: (flag: string, value: string) =>
          parseChangeCommandRequest(
            [
              "change",
              "add",
              "plugin:demo",
              "--bump",
              "patch",
              flag,
              value,
            ],
            CONTEXT
          ),
      },
      {
        run: (flag: string, value: string) =>
          parseReleaseCommandRequest(["release", "plan", flag, value], CONTEXT),
      },
      {
        run: (flag: string, value: string) =>
          parseRestoreCommandRequest(
            ["restore", "backup-id", flag, value],
            CONTEXT
          ),
      },
    ] as const;

    for (const { run } of cases) {
      expect(() => run("--from", "typo")).toThrow(
        "skillset: expected --from claude, codex, or cursor; also agents or skillset"
      );
      expect(() => run("--kind", "typo")).toThrow(
        "skillset: expected --kind skill, skills, plugin, or plugins"
      );
    }

    expect(
      parseChangeCommandRequest(
        [
          "change",
          "add",
          "plugin:demo",
          "--bump",
          "patch",
          "--from",
          "codex",
          "--kind",
          "skill",
        ],
        CONTEXT
      )
    ).toMatchObject({ changeBump: "patch", changeScopes: ["plugin:demo"] });

    expect(
      parseChangeCommandRequest(
        [
          "change",
          "add",
          "plugin:demo",
          "--bump",
          "patch",
          "--from",
          "cursor",
          "--kind",
          "skill",
        ],
        CONTEXT
      )
    ).toMatchObject({ changeBump: "patch", changeScopes: ["plugin:demo"] });
  });

  test("change owns subcommands, refs, reasons, scopes, and repeat policy", () => {
    expect(
      parseChangeCommandRequest(
        [
          "change",
          "add",
          "--root",
          "nested",
          "skills:first",
          "plugins:second",
          "--group",
          "release",
          "--reason",
          "why",
          "--bump",
          "minor",
          "--json",
        ],
        CONTEXT
      )
    ).toEqual({
      changeAppend: false,
      changeBump: "minor",
      changeGroup: "release",
      changeReason: { kind: "inline", value: "why" },
      changeRef: undefined,
      changeScopes: ["skills:first", "plugins:second"],
      changeSince: undefined,
      changeStaged: false,
      changeSubcommand: "add",
      jsonOutput: true,
      options: {},
      rootPath: "/workspace/repo/nested",
      yes: false,
    });

    expect(
      parseChangeCommandRequest(
        [
          "change",
          "amend",
          "first",
          "--ref=second",
          "--reason-file",
          "note.md",
        ],
        CONTEXT
      )
    ).toMatchObject({
      changeReason: { kind: "file", path: "note.md" },
      changeRef: "second",
      changeSubcommand: "amend",
    });

    expect(
      parseChangeCommandRequest(["change", "refresh", "@abcdef", "--since", "origin/main", "--yes", "--json"], CONTEXT)
    ).toMatchObject({ changeRef: "@abcdef", changeSince: "origin/main", changeSubcommand: "refresh", jsonOutput: true, yes: true });
    for (const option of [["--all"], ["--updated"]]) {
      expect(() => parseChangeCommandRequest(["change", "refresh", ...option], CONTEXT)).toThrow(
        "skillset: change refresh only supports @ref, --ref, --since, --yes, --json, and --root"
      );
    }
    expect(() => parseChangeCommandRequest(["change", "refresh", "--staged"], CONTEXT)).toThrow(
      "skillset: --staged is only supported with change status or change check"
    );
  });

  test("release owns amend input and apply confirmation", () => {
    expect(
      parseReleaseCommandRequest(
        [
          "release",
          "amend",
          "first",
          "--ref",
          "second",
          "--reason=-",
          "--root",
          "nested",
          "--json",
        ],
        CONTEXT
      )
    ).toEqual({
      jsonOutput: true,
      options: {},
      releaseReason: { kind: "stdin" },
      releaseRef: "second",
      releaseSubcommand: "amend",
      releaseUnits: undefined,
      rootPath: "/workspace/repo/nested",
      yes: false,
    });

    expect(
      parseReleaseCommandRequest(
        ["release", "apply", "--yes", "--updated"],
        CONTEXT
      )
    ).toMatchObject({
      options: { buildMode: "updated" },
      releaseSubcommand: "apply",
      yes: true,
    });
  });

  test("SET-929: release plan and apply take source units anywhere among options", () => {
    expect(
      parseReleaseCommandRequest(
        ["release", "apply", "plugin:a,skill:b", "--yes", "rule:c"],
        CONTEXT
      )
    ).toMatchObject({
      releaseUnits: ["plugin:a", "skill:b", "rule:c"],
      yes: true,
    });
    expect(
      parseReleaseCommandRequest(["release", "plan"], CONTEXT).releaseUnits
    ).toBeUndefined();
    expect(() =>
      parseReleaseCommandRequest(["release", "audit", "plugin:a"], CONTEXT)
    ).toThrow("unknown option plugin:a");
  });

  test("recovery routes own required paths, choices, and confirmation", () => {
    expect(
      parseReconcileCommandRequest(["reconcile"], CONTEXT)
    ).toMatchObject({
      managedPath: undefined,
      reconcileChoice: undefined,
      yes: false,
    });
    expect(
      parseReconcileCommandRequest(
        [
          "reconcile",
          "plugins/example/codex",
          "--use",
          "source",
          "--root=nested",
          "--json",
          "--yes",
        ],
        CONTEXT
      )
    ).toEqual({
      jsonOutput: true,
      managedPath: "plugins/example/codex",
      options: {},
      reconcileChoice: "source",
      rootPath: "/workspace/repo/nested",
      yes: true,
    });
    expect(
      parseRestoreCommandRequest(
        ["restore", "backup-id", "--root", "nested", "--json", "--yes"],
        CONTEXT
      )
    ).toEqual({
      backupId: "backup-id",
      jsonOutput: true,
      list: false,
      options: {},
      rootPath: "/workspace/repo/nested",
      yes: true,
    });
    expect(
      parseRestoreCommandRequest(
        ["restore", "--list", "--root", "nested", "--json"],
        CONTEXT
      )
    ).toEqual({
      backupId: undefined,
      jsonOutput: true,
      list: true,
      options: {},
      rootPath: "/workspace/repo/nested",
      yes: false,
    });
  });

  test("preserves lifecycle and recovery validation precedence", () => {
    const cases = [
      {
        run: () => parseChangeCommandRequest(["change", "unknown"], CONTEXT),
        message:
          "skillset: expected change subcommand add, amend, check, history, ignore, list, migrate, reason, refresh, show, split, or status",
      },
      {
        run: () =>
          parseChangeCommandRequest(
            ["change", "add", "--reason", "one", "--reason-file", "two"],
            CONTEXT
          ),
        message: "skillset: pass only one of --reason or --reason-file",
      },
      {
        run: () =>
          parseChangeCommandRequest(
            ["change", "check", "--scope", "skills"],
            CONTEXT
          ),
        message:
          "skillset: unknown option --scope",
      },
      {
        run: () =>
          parseChangeCommandRequest(
            ["change", "add", "--use", "source"],
            CONTEXT
          ),
        message: "skillset: --use is only supported with reconcile",
      },
      {
        run: () => parseChangeCommandRequest(["change", "add"], CONTEXT),
        message: "skillset: change add requires at least one source unit",
      },
      {
        run: () =>
          parseChangeCommandRequest(
            ["change", "add", "plugin:demo"],
            CONTEXT
          ),
        message:
          "skillset: change add requires --bump major, minor, patch, or none",
      },
      {
        run: () =>
          parseChangeCommandRequest(
            ["change", "reason", "--reason", "why"],
            CONTEXT
          ),
        message: "skillset: change reason requires @ref",
      },
      {
        run: () =>
          parseChangeCommandRequest(
            ["change", "amend", "--reason", "why"],
            CONTEXT
          ),
        message: "skillset: change amend requires @ref",
      },
      {
        run: () => parseChangeCommandRequest(["change", "show"], CONTEXT),
        message: "skillset: change show requires @ref",
      },
      {
        run: () =>
          parseReleaseCommandRequest(
            ["release", "plan", "--reason", "why", "--scope", "plugins"],
            CONTEXT
          ),
        message:
          "skillset: change options are only supported with change commands",
      },
      {
        run: () =>
          parseReleaseCommandRequest(
            ["release", "plan", "--ref", "entry", "--yes"],
            CONTEXT
          ),
        message:
          "skillset: change options are only supported with change commands",
      },
      {
        run: () =>
          parseReleaseCommandRequest(
            ["release", "plan", "--since", "origin/main"],
            CONTEXT
          ),
        message:
          "skillset: --since is only supported with check --ci or change commands",
      },
      {
        run: () =>
          parseReleaseCommandRequest(
            ["release", "plan", "--scope", "plugins", "--yes"],
            CONTEXT
          ),
        message: "skillset: --scope is not supported with release commands yet",
      },
      {
        run: () =>
          parseReleaseCommandRequest(
            ["release", "plan", "--use", "source"],
            CONTEXT
          ),
        message: "skillset: --use is only supported with reconcile",
      },
      {
        run: () =>
          parseReleaseCommandRequest(
            ["release", "amend", "--reason", "why"],
            CONTEXT
          ),
        message: "skillset: release amend requires @ref",
      },
      {
        run: () => parseRestoreCommandRequest(["restore"], CONTEXT),
        message: "skillset: expected backup id to restore",
      },
      {
        run: () => parseRestoreCommandRequest(["restore", "backup", "--list"], CONTEXT),
        message: "skillset: restore --list cannot be combined with a backup id",
      },
      {
        run: () => parseRestoreCommandRequest(["restore", "--list", "--yes"], CONTEXT),
        message: "skillset: restore --list cannot be combined with --yes",
      },
      {
        run: () => parseReconcileCommandRequest(["reconcile", "managed", "--list"], CONTEXT),
        message: "skillset: --list is only supported with restore",
      },
      {
        run: () =>
          parseReconcileCommandRequest(
            ["reconcile", "managed", "--ref", "entry"],
            CONTEXT
          ),
        message:
          "skillset: change options are only supported with change commands",
      },
      {
        run: () =>
          parseReconcileCommandRequest(
            ["reconcile", "managed", "--updated", "--since", "origin/main"],
            CONTEXT
          ),
        message:
          "skillset: --since is only supported with check --ci or change commands",
      },
      {
        run: () =>
          parseReconcileCommandRequest(
            ["reconcile", "managed", "--yes"],
            CONTEXT
          ),
        message:
          "skillset: reconcile --yes requires --use source or --use output",
      },
      {
        run: () =>
          parseRestoreCommandRequest(
            ["restore", "backup", "--updated", "--since", "origin/main"],
            CONTEXT
          ),
        message:
          "skillset: --since is only supported with check --ci or change commands",
      },
      {
        run: () =>
          parseRestoreCommandRequest(
            ["restore", "backup", "--use", "source"],
            CONTEXT
          ),
        message: "skillset: --use is only supported with reconcile",
      },
      {
        run: () =>
          parseRestoreCommandRequest(
            ["restore", "backup", "--updated", "--use", "source"],
            CONTEXT
          ),
        message: "skillset: restore only supports --root, --yes, --json, and --list",
      },
      {
        run: () =>
          parseRestoreCommandRequest(
            ["restore", "backup", "--updated", "--scope", "plugins"],
            CONTEXT
          ),
        message: "skillset: restore only supports --root, --yes, --json, and --list",
      },
    ] as const;
    for (const { message, run } of cases) {
      expect(run).toThrow(message);
    }
  });
});


test("release inline reason validation preserves argument-conflict precedence", () => {
  expect(() => parseReleaseCommandRequest(["release", "amend", "--reason", ""], CONTEXT)).toThrow("release amend requires @ref");
  expect(() => parseReleaseCommandRequest(["release", "amend", "@abcdef", "--reason", "", "--reason-file", "reason.txt"], CONTEXT)).toThrow("pass only one of --reason or --reason-file");
});
