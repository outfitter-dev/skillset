import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { init } from "../src/pipeline";
import { buildInit } from "../src/pipeline-init-build";
import { APP_ENV } from "./support/pipeline";
import { createScratch } from "./support/scratch";
import { describeWithGit, SLOW } from "./support/slow";
import {
  applyValue,
  checkValue,
  checkoutEnv,
  oldHistory,
} from "./support/upgrade";

describeWithGit("adoption after Climb ownership migration", () => {
  test(
    "native adoption carries earlier generated file ownership forward",
    () => {
      using fixture = createScratch();
      const root = path.join(fixture.root, "linked");
      fixture.repo.git("worktree", "add", "--detach", root);
      const env = checkoutEnv(root, fixture.env);
      const value = {
        setup: { run: ["echo old"] },
        targets: ["bb"],
        version: 1,
      };
      applyValue(root, env, value);
      const history = oldHistory(root, env);
      const native = path.join(root, ".codex/environments/environment.toml");
      mkdirSync(path.dirname(native), { recursive: true });
      writeFileSync(native, APP_ENV);
      const options = { adopt: true, targets: ["codex"] } satisfies Parameters<
        typeof init
      >[2];
      expect(buildInit(root, options).ok).toBe(true);
      expect(readFileSync(history.previous, "utf-8")).toBe(history.text);
      expect(init(root, env, options).ok).toBe(true);
      const output = path.join(root, ".bb-env-setup.sh");
      const edited = `${readFileSync(output, "utf-8")}\n# authored edit\n`;
      writeFileSync(output, edited);
      const changed = { ...value, setup: { run: ["echo new"] } };
      expect(
        checkValue(root, env, changed).report.refusals.length
      ).toBeGreaterThan(0);
      expect(() => applyValue(root, env, changed)).toThrow();
      expect(readFileSync(output, "utf-8")).toBe(edited);
      expect(readFileSync(history.previous, "utf-8")).toBe(history.text);
    },
    SLOW
  );
});
