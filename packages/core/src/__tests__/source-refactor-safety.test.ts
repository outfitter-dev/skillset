/* eslint-disable unicorn/import-style -- Named path helpers keep assertions compact. */

import { describe, expect, spyOn, test } from "bun:test";
import childProcess from "node:child_process";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { createTestGitFixtureRoot, runTestGit } from "../../../../scripts/test-helpers/git-remote";
import { buildSkillset, verifySkillsetResult } from "../build";
import { applySourceRefactor, planSourceRefactor } from "../source-refactor";
import { recoverWorkspaceTransactions } from "../workspace-transaction";
import { FOLD, SKILLS, TUBE_SKILL, WORKSHOP, tree, workshop, write } from "./source-refactor-fixture";

const WHEEL = `${SKILLS}/true-wheel/SKILL.md`;

/** The program and its first argument, from either form of a spawn call. */
function commandOf([first]: readonly unknown[]): string {
  const command: unknown = typeof first === "object" && first !== null && "cmd" in first ? first.cmd : first;
  return Array.isArray(command) ? command.slice(0, 2).join(" ") : "unknown";
}

describe("source refactor preview", () => {
  test("works offline: no network request, and the only child process is the build's local git ignore query", async () => {
    const root = await workshop();
    const spawned = spyOn(Bun, "spawn");
    const unused = [
      spyOn(globalThis, "fetch"),
      spyOn(Bun, "spawnSync"),
      spyOn(childProcess, "spawn"),
      spyOn(childProcess, "spawnSync"),
      spyOn(childProcess, "execFile"),
      spyOn(childProcess, "execFileSync"),
      spyOn(childProcess, "exec"),
    ];
    try {
      const plan = await planSourceRefactor({ ...FOLD, rootPath: root });
      expect(plan.state).toBe("ready");
      expect(plan.isolation?.rebuildIdentical).toBe(true);
      for (const spy of unused) expect(spy).toHaveBeenCalledTimes(0);
      // No model and no decision service: what runs is `git check-ignore`, which reads the checkout and nothing else.
      expect([...new Set(spawned.mock.calls.map(commandOf))]).toEqual(["git check-ignore"]);
    } finally {
      for (const spy of [spawned, ...unused]) spy.mockRestore();
    }
  });
});

describe("source refactor in a repository that ignores its skill roots", () => {
  test("the automatic SessionStart hooks stay, and the output is current after the write", async () => {
    const root = await createTestGitFixtureRoot("skillset-source-refactor-hooks-");
    await runTestGit(root, "init", "-q");
    await write(root, { ...WORKSHOP, ".gitignore": ".claude/skills/\n.agents/skills/\n" });
    await buildSkillset(root);
    const settings = join(root, ".claude/settings.json");
    const before = await readFile(settings, "utf8");
    expect(before).toContain("hooks run session-start");
    const plan = await planSourceRefactor({ ...FOLD, rootPath: root });
    expect(plan.refusals).toEqual([]);
    expect(plan.isolation?.rebuildIdentical).toBe(true);
    await applySourceRefactor({ ...FOLD, reviewed: plan.digest, rootPath: root });
    expect(await readFile(settings, "utf8")).toBe(before);
    expect((await verifySkillsetResult(root)).ok).toBe(true);
  });
});

describe("source refactor stale plans", () => {
  test("a digest that was never produced is refused and nothing is written", async () => {
    const root = await workshop();
    const before = await tree(root);
    await expect(applySourceRefactor({ ...FOLD, reviewed: `sha256:${"0".repeat(64)}`, rootPath: root })).rejects.toThrow("plan is stale");
    expect(await tree(root)).toEqual(before);
  });

  test("a source edited between the preview and the write makes the plan stale", async () => {
    const root = await workshop();
    const plan = await planSourceRefactor({ ...FOLD, rootPath: root });
    await appendFile(join(root, WHEEL), "\nCheck the dish last.\n");
    const edited = await tree(root);

    await expect(applySourceRefactor({ ...FOLD, reviewed: plan.digest, rootPath: root })).rejects.toThrow(
      /plan is stale: sha256:[0-9a-f]{64} was reviewed and the workspace now gives sha256:[0-9a-f]{64}; nothing was written/u
    );
    expect(await tree(root)).toEqual(edited);
    // The edit is not built yet, so a fresh plan cannot tell its own effects from the pending rebuild.
    const unbuilt = await planSourceRefactor({ ...FOLD, rootPath: root });
    expect(unbuilt.refusals.map(({ code }) => code)).toEqual(["generated-output"]);
    await expect(applySourceRefactor({ ...FOLD, reviewed: unbuilt.digest, rootPath: root })).rejects.toThrow("plan is refused and nothing was written");
    expect(await tree(root)).toEqual(edited);
    await buildSkillset(root);
    const fresh = await planSourceRefactor({ ...FOLD, rootPath: root });
    expect(fresh.digest).not.toBe(plan.digest);
    await applySourceRefactor({ ...FOLD, reviewed: fresh.digest, rootPath: root });
    expect(await readFile(join(root, FOLD.to), "utf8")).toContain("Check the dish last.");
  });

  test("an edit to a file the plan does not move also makes it stale, because the digest covers the whole compile", async () => {
    const root = await workshop();
    const plan = await planSourceRefactor({ ...FOLD, rootPath: root });
    await appendFile(join(root, `${SKILLS}/tune-gears/SKILL.md`), "\nShift under no load.\n");
    await buildSkillset(root);
    await expect(applySourceRefactor({ ...FOLD, reviewed: plan.digest, rootPath: root })).rejects.toThrow("plan is stale");
  });
});

describe("source refactor unrelated work", () => {
  test("files the plan does not name are byte for byte what they were, edited or not", async () => {
    const root = await workshop();
    const tube = `${TUBE_SKILL}\nCarry a spare.\n`;
    await write(root, {
      ".claude/settings.local.json": '{ "theme": "dark" }\r\n',
      "notes/bench.txt": "torque 5 Nm\r\n",
      [`${SKILLS}/patch-tube/SKILL.md`]: tube,
    });
    await writeFile(join(root, "notes/scan.bin"), new Uint8Array([0, 255, 13, 10, 0]));
    await buildSkillset(root);
    const before = await tree(root);
    const plan = await planSourceRefactor({ ...FOLD, rootPath: root });
    await applySourceRefactor({ ...FOLD, reviewed: plan.digest, rootPath: root });
    const after = await tree(root);
    const named = new Set([...plan.mapping.flatMap(({ from, to }) => [from, to]), ...plan.generatedOperations.map(({ path }) => path)]);
    const others = (files: Readonly<Record<string, string>>) => Object.entries(files).filter(([path]) => !named.has(path)).toSorted();

    expect(others(after)).toEqual(others(before));
    expect(others(before).map(([path]) => path)).toEqual(expect.arrayContaining([".claude/settings.local.json", "notes/bench.txt", "notes/scan.bin", `${SKILLS}/patch-tube/SKILL.md`, ".claude/skills/patch-tube/SKILL.md"]));
    expect(await readFile(join(root, `${SKILLS}/patch-tube/SKILL.md`), "utf8")).toBe(tube);
  });

  test("an unbuilt edit to another skill is refused in the preview, not folded into the plan's generated output", async () => {
    const root = await workshop();
    await appendFile(join(root, `${SKILLS}/patch-tube/SKILL.md`), "\nCarry a spare.\n");
    const before = await tree(root);
    const plan = await planSourceRefactor({ ...FOLD, rootPath: root });

    expect(plan.state).toBe("refused");
    expect(plan.refusals).toHaveLength(1);
    expect(plan.refusals[0]?.code).toBe("generated-output");
    expect(plan.refusals[0]?.message).toContain("stale generated file: .claude/skills/patch-tube/SKILL.md");
    await expect(applySourceRefactor({ ...FOLD, reviewed: plan.digest, rootPath: root })).rejects.toThrow("plan is refused and nothing was written");
    expect(await tree(root)).toEqual(before);
  });
});

describe("source refactor recovery", () => {
  const failing = (root: string, digest: string, undo: boolean) =>
    applySourceRefactor({
      ...FOLD,
      reviewed: digest,
      rootPath: root,
      transactionOptions: {
        testHooks: {
          beforeApply: (operation) => {
            if (operation.kind === "write" && operation.path.startsWith(".claude/")) throw new Error("injected write failure");
          },
          ...(undo ? {} : { beforeRollback: () => { throw new Error("injected undo failure"); } }),
        },
      },
    });

  test("a failure midway rolls every effect back, and the same reviewed plan then writes", async () => {
    const root = await workshop();
    const before = await tree(root);
    const plan = await planSourceRefactor({ ...FOLD, rootPath: root });

    await expect(failing(root, plan.digest, true)).rejects.toThrow("injected write failure");
    expect(await tree(root)).toEqual(before);
    await applySourceRefactor({ ...FOLD, reviewed: plan.digest, rootPath: root });
    expect((await planSourceRefactor({ ...FOLD, rootPath: root })).state).toBe("applied");
  });

  test("a write that dies before it can undo itself is restored from its journal, and the plan is still current", async () => {
    const root = await workshop();
    const before = await tree(root);
    const plan = await planSourceRefactor({ ...FOLD, rootPath: root });

    await expect(failing(root, plan.digest, false)).rejects.toThrow("injected undo failure");
    expect(await tree(root)).not.toEqual(before);
    const recovery = await recoverWorkspaceTransactions(root);
    expect(recovery.rolledBack).toHaveLength(1);
    expect(recovery.unresolved).toEqual([]);
    expect(await tree(root)).toEqual(before);
    expect((await planSourceRefactor({ ...FOLD, rootPath: root })).digest).toBe(plan.digest);
    await applySourceRefactor({ ...FOLD, reviewed: plan.digest, rootPath: root });
    expect(await readFile(join(root, FOLD.to), "utf8")).toContain("# True a wheel");
  });
});
