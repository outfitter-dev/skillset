import { expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { loadState, saveState, stateDir } from "../src/ownership/state";
import { createScratch } from "./support/scratch";
import { describeWithGit, SLOW } from "./support/slow";
import {
  applyValue,
  checkValue,
  checkoutEnv,
  oldHistory,
} from "./support/upgrade";

const links = {
  share: { link: ["node_modules"] },
  targets: ["claude"],
  version: 1,
};
const retired = { targets: ["claude"], version: 1 };

describeWithGit("Climb ownership upgrades", () => {
  for (const linked of [false, true]) {
    test(
      `${linked ? "linked" : "primary"} checkout recovers ownership without writing on preview`,
      () => {
        using fixture = createScratch();
        const root = linked
          ? path.join(fixture.root, "linked")
          : fixture.repo.dir;
        if (linked) {
          fixture.repo.git("worktree", "add", "--detach", root);
        }
        const env = checkoutEnv(root, fixture.env);
        applyValue(root, env, links);
        const history = oldHistory(root, env);
        expect(checkValue(root, env, retired).report.refusals).toEqual([]);
        expect(existsSync(history.current)).toBe(!linked);
        expect(readFileSync(history.previous, "utf-8")).toBe(history.text);
        applyValue(root, env, retired);
        expect(
          JSON.parse(
            readFileSync(path.join(root, ".claude/settings.json"), "utf-8")
          )
        ).toEqual({ worktree: {} });
        expect(existsSync(history.current)).toBe(true);
        if (linked) {
          expect(readFileSync(history.previous, "utf-8")).toBe(history.text);
        }
        expect(applyValue(root, env, retired).written).toEqual([]);
      },
      SLOW
    );

    test(
      `${linked ? "linked" : "primary"} checkout preserves a generated file edited under the old key`,
      () => {
        using fixture = createScratch();
        const root = linked
          ? path.join(fixture.root, "linked")
          : fixture.repo.dir;
        if (linked) {
          fixture.repo.git("worktree", "add", "--detach", root);
        }
        const env = checkoutEnv(root, fixture.env);
        const value = {
          setup: { run: ["echo old"] },
          targets: ["bb"],
          version: 1,
        };
        applyValue(root, env, value);
        const history = oldHistory(root, env);
        const file = path.join(root, ".bb-env-setup.sh");
        const edited = `${readFileSync(file, "utf-8")}\n# authored edit\n`;
        writeFileSync(file, edited);
        const changed = { ...value, setup: { run: ["echo new"] } };
        expect(
          checkValue(root, env, changed).report.refusals.length
        ).toBeGreaterThan(0);
        expect(() => applyValue(root, env, changed)).toThrow();
        expect(readFileSync(file, "utf-8")).toBe(edited);
        expect(readFileSync(history.previous, "utf-8")).toBe(history.text);
        expect(existsSync(history.current)).toBe(!linked);
      },
      SLOW
    );
  }

  test(
    "a sibling cannot recover another worktree's scoped history",
    () => {
      using fixture = createScratch();
      const first = path.join(fixture.root, "first");
      const second = path.join(fixture.root, "second");
      fixture.repo.git("worktree", "add", "--detach", first);
      fixture.repo.git("worktree", "add", "--detach", second);
      const env = checkoutEnv(first, fixture.env);
      applyValue(first, env, links);
      const history = oldHistory(first, env);
      const other = checkoutEnv(second, fixture.env);
      expect(
        loadState(history.currentKey, other, history.previousKey)
      ).toBeNull();
      expect(readFileSync(history.previous, "utf-8")).toBe(history.text);
    },
    SLOW
  );

  test(
    "current and corrupt manifests take precedence over former history",
    () => {
      using fixture = createScratch();
      const root = path.join(fixture.root, "linked");
      fixture.repo.git("worktree", "add", "--detach", root);
      const env = checkoutEnv(root, fixture.env);
      applyValue(root, env, links);
      const history = oldHistory(root, env);
      saveState(history.currentKey, env, {
        emitterFormatVersion: 3,
        files: {},
        inputHash: "current",
      });
      expect(
        loadState(history.currentKey, env, history.previousKey)?.inputHash
      ).toBe("current");
      writeFileSync(history.current, "{bad json");
      expect(
        loadState(history.currentKey, env, history.previousKey)
      ).toBeNull();
    },
    SLOW
  );

  test(
    "unscoped and foreign-generator history provides no migration ownership",
    () => {
      using fixture = createScratch();
      const root = path.join(fixture.root, "linked");
      fixture.repo.git("worktree", "add", "--detach", root);
      const env = checkoutEnv(root, fixture.env);
      applyValue(root, env, links);
      const history = oldHistory(root, env);
      expect(
        loadState(history.currentKey, fixture.env, history.previousKey)
      ).toBeNull();
      writeFileSync(
        history.previous,
        history.text.replace("climb environment v1", "biner 0.1.0")
      );
      expect(
        loadState(history.currentKey, env, history.previousKey)
      ).toBeNull();
      expect(stateDir(history.previousKey, env)).not.toBe(
        stateDir(history.previousKey, fixture.env)
      );
    },
    SLOW
  );
});
