// Behavioral parity fixtures ported from Biner under its MIT license.
import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import nodePath from "node:path";

import { CLAUDE_SETTINGS_PATH } from "../src/adapters/claude";
import { CODEX_ENV_PATH } from "../src/adapters/codex";
import { capability } from "../src/capabilities";
import { detectHost } from "../src/host";
import { apply, doctor } from "../src/pipeline";
import { SELF_TOML, sandbox } from "./support/pipeline";
import { describeWithGit, SLOW } from "./support/slow";

describeWithGit("doctor", () => {
  test(
    "read-only, works without biner.toml, reports harness",
    () => {
      const box = sandbox();
      try {
        const report = doctor(box.repo, { CLAUDECODE: "1" });
        expect(report.configOk).toBe(false);
        expect(report.host.harness).toBe("claude");
        expect(report.notes.join(",")).toMatch(/biner init/u);
      } finally {
        box.cleanup();
      }
    },
    SLOW
  );
  test(
    "flags Claude teardown and exact Codex Desktop/copy boundaries",
    () => {
      const box = sandbox(true);
      try {
        writeFileSync(
          nodePath.join(box.repo, "biner.toml"),
          `${SELF_TOML}\n[teardown]\nrun = ["rm -rf dist"]\n`
        );
        const report = doctor(box.repo, box.env);
        expect(report.configOk).toBe(true);
        const notes = report.notes.join("\n");
        expect(notes).toMatch(/teardown.*not compiled/u);
        expect(notes).toMatch(/ChatGPT desktop app managed local worktrees only/u);
        expect(notes).toMatch(
          /not the CLI, worktrees created by hand, or cloud environments/u
        );
        expect(notes).toMatch(
          /source symlinks are skipped.*files already in the new checkout are kept.*Ordering.*not documented/iu
        );
        expect(notes).toMatch(/idempotent/u);
      } finally {
        box.cleanup();
      }
    },
    SLOW
  );
  test(
    "reports bb's managed-worktree and teardown boundaries",
    () => {
      const box = sandbox(true);
      try {
        writeFileSync(
          nodePath.join(box.repo, "biner.toml"),
          `version = 1\ntargets = ["bb"]\n[setup]\nrun = ["setup"]\n[teardown]\nrun = ["teardown"]\n`
        );
        const notes = doctor(box.repo, box.env).notes.join("\n");
        expect(notes).toMatch(/bb:.*managed-worktree provisioning/iu);
        expect(notes).toMatch(/POSIX-only.*native Windows refuses/iu);
        expect(notes).toMatch(
          /teardown.*not compiled.*owns worktree cleanup/iu
        );
      } finally {
        box.cleanup();
      }
    },
    SLOW
  );
  test(
    "reports Cursor's narrowed macOS/Linux setup boundary in doctor coverage",
    () => {
      const box = sandbox(true);
      try {
        writeFileSync(
          nodePath.join(box.repo, "biner.toml"),
          `version = 1\ntargets = ["cursor"]\n[setup]\nrun = ["bun install"]\n`
        );
        const report = doctor(box.repo, box.env);
        const setup = report.coverage.find((entry) => entry.intent === "setup");
        const cursor = setup?.consumers.find((c) => c.target === "cursor");
        expect(cursor?.platformBoundary).toBe(
          "Cursor-created local worktrees on macOS and Linux"
        );
        expect(cursor?.caveat).toContain(
          "Windows worktrees receive no compiled setup"
        );
      } finally {
        box.cleanup();
      }
    },
    SLOW
  );
  test(
    "doctor remains stable after attempted capability mutation",
    () => {
      const box = sandbox(true);
      try {
        writeFileSync(
          nodePath.join(box.repo, "biner.toml"),
          `version = 1\ntargets = ["bb"]\n[setup]\nrun = ["setup"]\n`
        );
        const fact = capability("bb", "setup");
        expect(
          Reflect.set(fact, "caveat", { asymmetricMatch: () => true })
        ).toBe(false);
        const first = doctor(box.repo, box.env).notes;
        const second = doctor(box.repo, box.env).notes;
        expect(second).toEqual(first);
        expect(second.join("\n")).toContain(
          "The setup hook is POSIX-only; native Windows refuses."
        );
        expect(second.join("\n")).not.toContain("[object Object]");
      } finally {
        box.cleanup();
      }
    },
    SLOW
  );
  test(
    "reports compilation and write-planning failures without hiding them",
    () => {
      const box = sandbox(true);
      try {
        writeFileSync(
          nodePath.join(box.repo, "biner.toml"),
          `version = 1\ntargets = ["codex"]\n[setup]\nrun = ["bun install"]\n`
        );
        const missingName = doctor(box.repo, box.env);
        expect(missingName.configOk).toBe(true);
        expect(missingName.drift).toBe(null);
        expect(missingName.checkErrors.join("\n")).toMatch(/display name/u);
        writeFileSync(
          nodePath.join(box.repo, "biner.toml"),
          `version = 1\ntargets = ["claude"]\n[setup]\nrun = ["bun install"]\n`
        );
        mkdirSync(nodePath.join(box.repo, ".claude"), { recursive: true });
        writeFileSync(
          nodePath.join(box.repo, CLAUDE_SETTINGS_PATH),
          "not json {"
        );
        const malformedSurface = doctor(box.repo, box.env);
        expect(malformedSurface.configOk).toBe(true);
        expect(malformedSurface.drift).toBe(null);
        expect(malformedSurface.checkErrors.join("\n")).toMatch(
          /not parseable JSON/u
        );
      } finally {
        box.cleanup();
      }
    },
    SLOW
  );
  test(
    "notes app-added [[actions]] on a managed environment (preserved, not dropped)",
    () => {
      const box = sandbox(true);
      try {
        writeFileSync(nodePath.join(box.repo, "biner.toml"), SELF_TOML);
        expect(apply(box.repo, box.env).ok).toBe(true);
        const envPath = nodePath.join(box.repo, CODEX_ENV_PATH);
        writeFileSync(
          envPath,
          `${readFileSync(envPath, "utf-8")}\n[[actions]]\nname = "Run"\nicon = "run"\ncommand = "bun dev"\n`
        );
        const report = doctor(box.repo, box.env);
        // And apply really does carry them through a rewrite.
        expect(report.notes.join("\n")).toMatch(/\[\[actions\]\].*preserves/u);
        writeFileSync(
          nodePath.join(box.repo, "biner.toml"),
          SELF_TOML.replace("bun install", "bun ci")
        );
        expect(apply(box.repo, box.env).ok).toBe(true);
        const after = Bun.TOML.parse(readFileSync(envPath, "utf-8"));
        expect(after).toMatchObject({
          actions: [{ command: "bun dev", icon: "run", name: "Run" }],
        });
        expect(after).toMatchObject({ setup: { script: "bun ci" } });
      } finally {
        box.cleanup();
      }
    },
    SLOW
  );
  test(
    "harness override beats detection; detection never selects targets",
    () => {
      expect(detectHost({ CLAUDECODE: "1" }, "codex").harness).toBe("codex");
      expect(detectHost({ CODEX_WORKTREE_PATH: "/x" }).harness).toBe("codex");
      expect(detectHost({}).harness).toBe("generic");
      expect(detectHost({ CLAUDE_CODE_REMOTE: "1" }).remote).toBe(true);
    },
    SLOW
  );
});
