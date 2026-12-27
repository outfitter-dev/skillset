/* eslint-disable unicorn/import-style -- Named path helpers keep assertions compact. */

import { describe, expect, test } from "bun:test";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { observeWorkspace } from "../lint-facts";
import { loadBuildGraph } from "../resolver";
import { applySourceRefactor, planSourceRefactor } from "../source-refactor";
import { compileInIsolation } from "../source-refactor-isolation";
import { FOLD, GEARS_BODY, GEARS_DESCRIPTION, SKILLS, WHEEL_BODY, skill, tree, workshop } from "./source-refactor-fixture";

const WHEEL = `${SKILLS}/true-wheel/SKILL.md`;
const GEARS = `${SKILLS}/tune-gears/SKILL.md`;
const BUILT_PLAYBOOK = ".claude/skills/tune-gears/references/true-wheel.md";

/** Compile the default fold in a disposable copy, with `afterBuild` run on the copy before it is read back. */
async function isolated(afterBuild?: (shadowRoot: string) => Promise<void>) {
  const root = await workshop();
  const graph = await loadBuildGraph(root);
  const { render } = await observeWorkspace(graph);
  const { operations } = await planSourceRefactor({ ...FOLD, rootPath: root });
  if (render.state !== "observed") throw new Error("the fixture did not render");
  return compileInIsolation(root, graph, render.value, operations, { policy: undefined, state: "loaded" }, afterBuild === undefined ? {} : { afterBuild });
}

describe("source refactor isolated compile", () => {
  test("the final state is read from the files the build wrote, so a file that differs on disk is not reported as reproduced", async () => {
    const clean = await isolated();
    const [, intermediate, final] = clean.isolation?.states ?? [];
    expect(clean.isolation?.rebuildIdentical).toBe(true);
    expect(final?.digest).toBe(intermediate?.digest);

    const tampered = await isolated((shadowRoot) => appendFile(join(shadowRoot, BUILT_PLAYBOOK), "\nAn edit no build made.\n"));
    const [, derived, written] = tampered.isolation?.states ?? [];
    expect(derived?.digest).toBe(intermediate?.digest);
    expect(written?.digest).not.toBe(derived?.digest);
    expect(tampered.isolation?.rebuildIdentical).toBe(false);
  });
});

describe("source refactor write-time checks", () => {
  test("the plan is made again inside the write, so an edit after the first check is refused there and nothing is written", async () => {
    const root = await workshop();
    const plan = await planSourceRefactor({ ...FOLD, rootPath: root });
    // A frontmatter comment on the folded skill changes no generated file, so only the second plan can see it.
    const commented = skill("true-wheel", "True a wobbling wheel.", WHEEL_BODY, "# checked on the stand\n");
    let edited: Readonly<Record<string, string>> = {};
    await expect(applySourceRefactor({
      ...FOLD,
      beforeReplan: async () => {
        await writeFile(join(root, WHEEL), commented);
        edited = await tree(root);
      },
      reviewed: plan.digest,
      rootPath: root,
    })).rejects.toThrow(/plan changed since preview: expected [0-9a-f]{64}, received [0-9a-f]{64}/u);
    expect(await tree(root)).toEqual(edited);
    expect(await readFile(join(root, WHEEL), "utf8")).toBe(commented);
  });

  const racing = (root: string, digest: string, edit: () => Promise<void>) =>
    applySourceRefactor({ ...FOLD, reviewed: digest, rootPath: root, transactionOptions: { testHooks: { beforeInitialInspection: edit } } });

  test("an edit to a moved file after the last plan is not overwritten: the write stops and the edit is kept", async () => {
    const root = await workshop();
    const plan = await planSourceRefactor({ ...FOLD, rootPath: root });
    let edited: Readonly<Record<string, string>> = {};
    await expect(racing(root, plan.digest, async () => {
      await appendFile(join(root, WHEEL), "\nCheck the dish last.\n");
      edited = await tree(root);
    })).rejects.toThrow(`source tree changed since planning: ${WHEEL}`);
    expect(await tree(root)).toEqual(edited);
    expect(await readFile(join(root, WHEEL), "utf8")).toContain("Check the dish last.");
  });

  test("an edit to the destination's SKILL.md after the last plan stops the write and is kept", async () => {
    const root = await workshop();
    const plan = await planSourceRefactor({ ...FOLD, rootPath: root });
    expect(plan.readOnlyInputs.map(({ path }) => path)).toEqual([GEARS]);
    const next = skill("tune-gears", GEARS_DESCRIPTION, `${GEARS_BODY}\n\nShift under no load.`);
    let edited: Readonly<Record<string, string>> = {};
    await expect(racing(root, plan.digest, async () => {
      await writeFile(join(root, GEARS), next);
      edited = await tree(root);
    })).rejects.toThrow(`read-only input changed since planning: ${GEARS}`);
    expect(await tree(root)).toEqual(edited);
    expect(await readFile(join(root, GEARS), "utf8")).toBe(next);
  });
});

describe("source refactor name retirement", () => {
  test("a fold always says the name is given up, whether or not it has release history yet", async () => {
    const plan = await planSourceRefactor({ ...FOLD, rootPath: await workshop() });
    expect(plan.tasks).toContain(
      "the name is given up: recording this fold as a change and releasing that entry gives skill:true-wheel release history, and an extract to a name with release history is refused, so a later extract needs a new name"
    );
  });
});
