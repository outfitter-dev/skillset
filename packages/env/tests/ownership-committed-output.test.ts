import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { createScratch } from "./support/scratch";
import { describeWithGit, SLOW } from "./support/slow";
import {
  applyValue,
  checkValue,
  checkoutEnv,
  oldHistory,
} from "./support/upgrade";

const value = (command: string) => ({
  setup: { run: [command] },
  targets: ["bb"],
  version: 1,
});
const output = ".bb-env-setup.sh";

describeWithGit("ownership after committed output regeneration", () => {
  test(
    "a no-write apply refreshes stale local history before the next change",
    () => {
      using fixture = createScratch();
      const root = fixture.repo.dir;
      const env = checkoutEnv(root, fixture.env);
      applyValue(root, env, value("echo A"));
      const history = oldHistory(root, env);
      fixture.repo.git("add", output);
      fixture.repo.git("commit", "-m", "setup A");
      fixture.repo.git("push", "origin", "main");
      const upstream = fixture.gitClone("upstream");
      applyValue(
        upstream.dir,
        checkoutEnv(upstream.dir, fixture.env),
        value("echo B")
      );
      upstream.git("add", output);
      upstream.git("commit", "-m", "setup B");
      upstream.git("push", "origin", "main");
      fixture.repo.git("pull", "--ff-only");
      const file = path.join(root, output);
      const incoming = readFileSync(file, "utf-8");
      expect(readFileSync(history.current, "utf-8")).toBe(history.text);
      expect(() => applyValue(root, env, value("echo C"))).toThrow(
        "differs from the last recorded local apply"
      );
      expect(
        checkValue(root, env, value("echo C")).report.refusals.join("\n")
      ).toContain("apply its matching environment declaration");
      expect(readFileSync(file, "utf-8")).toBe(incoming);
      expect(applyValue(root, env, value("echo B")).written).toEqual([]);
      expect(readFileSync(history.current, "utf-8")).not.toBe(history.text);
      expect(readFileSync(file, "utf-8")).toBe(incoming);
      expect(applyValue(root, env, value("echo C")).written).toEqual([output]);
      expect(readFileSync(file, "utf-8")).toContain("echo C");
    },
    SLOW
  );

  test.each([false, true])(
    "authored edits remain protected when committed: %s",
    (committed) => {
      using fixture = createScratch();
      const root = fixture.repo.dir;
      const env = checkoutEnv(root, fixture.env);
      applyValue(root, env, value("echo A"));
      fixture.repo.git("add", output);
      fixture.repo.git("commit", "-m", "setup A");
      const file = path.join(root, output);
      const edited = `${readFileSync(file, "utf-8")}\n# authored edit\n`;
      writeFileSync(file, edited);
      if (committed) {
        fixture.repo.git("add", output);
        fixture.repo.git("commit", "-m", "authored edit");
        expect(fixture.repo.git("status", "--porcelain")).toBe("");
      }
      expect(() => applyValue(root, env, value("echo A"))).toThrow(
        "differs from the last recorded local apply"
      );
      expect(() => applyValue(root, env, value("echo B"))).toThrow(
        "differs from the last recorded local apply"
      );
      expect(readFileSync(file, "utf-8")).toBe(edited);
    },
    SLOW
  );
});
