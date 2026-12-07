import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";

import { composePosixCommand } from "../src/adapters/os-command";
import { scratchDir } from "./support/fixture";

const compose = (run: readonly string[]): string => {
  const result = composePosixCommand({ run }, "setup");
  if (!result.ok || result.value === null) {
    throw new Error("expected a setup command");
  }
  return result.value;
};

test.each(["sh", "bash"])(
  "%s preserves set -e inside an earlier setup block",
  (shell) => {
    const directory = scratchDir("climb-shell-failure-");
    try {
      const script = compose([
        "set -e\nfalse\nprintf hidden > masked",
        "printf later > later",
      ]);
      const result = Bun.spawnSync([shell, "-c", script], { cwd: directory });
      expect(result.exitCode).not.toBe(0);
      expect(existsSync(path.join(directory, "masked"))).toBe(false);
      expect(existsSync(path.join(directory, "later"))).toBe(false);
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  }
);

test.each(["sh", "bash"])(
  "%s stops at a failing setup block and preserves its exit status",
  (shell) => {
    const directory = scratchDir("climb-shell-status-");
    try {
      const script = compose(["sh -c 'exit 23'", "printf later > later"]);
      const result = Bun.spawnSync([shell, "-c", script], { cwd: directory });
      expect(result.exitCode).toBe(23);
      expect(existsSync(path.join(directory, "later"))).toBe(false);
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  }
);

test.each(["sh", "bash"])(
  "%s keeps shared variables and cwd between setup blocks",
  (shell) => {
    const directory = scratchDir("climb-shell-state-");
    try {
      const script = compose([
        "selected=ready\nmkdir nested\ncd nested",
        'printf "%s" "$selected" > proof',
      ]);
      const result = Bun.spawnSync([shell, "-c", script], { cwd: directory });
      expect(result.exitCode).toBe(0);
      expect(readFileSync(path.join(directory, "nested/proof"), "utf-8")).toBe(
        "ready"
      );
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  }
);

test.each(["sh", "bash"])(
  "%s composes comment-only and whitespace-only snippets as no-ops",
  (shell) => {
    const script = compose(["# no setup needed", "  ", "printf ready"]);
    const result = Bun.spawnSync([shell, "-c", script]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toBe("ready");
  }
);

test("a single authored setup command keeps its exact script", () => {
  const script = "set -e\nexport chosen=one\ncd /tmp";
  expect(compose([script])).toBe(script);
});
