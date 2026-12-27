/* eslint-disable unicorn/import-style -- Named path helpers keep assertions compact. */

import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmod, lstat, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { buildSkillset } from "../build";
import { applySourceRefactor, planSourceRefactor, SourceRefactorPlanError } from "../source-refactor";
import { skillOnlySyntax } from "../source-refactor-entry";
import { EXTRACT, FOLD, SKILLS, WHEEL_BODY, WHEEL_DESCRIPTION, skill, tree, workshop } from "./source-refactor-fixture";

const WHEEL = `${SKILLS}/true-wheel/SKILL.md`;
const SPOKE = `${SKILLS}/true-wheel/references/spoke-tension.md`;
const GEARS = `${SKILLS}/tune-gears/SKILL.md`;
const PLAYBOOK = `${SKILLS}/tune-gears/references/cable-pull.md`;
const cable = { ...EXTRACT, description: "Take up cable slack.", from: PLAYBOOK, to: `${SKILLS}/cable-pull` } as const;
const wheel = (body: string, frontmatter = "") => skill("true-wheel", WHEEL_DESCRIPTION, body, frontmatter);
const bytes = async (root: string, path: string) => [...(await readFile(join(root, path)))];
const mode = async (root: string, path: string) => ((await lstat(join(root, path))).mode & 0o777).toString(8);

/** The request has no plan at all, and the workspace is byte for byte what it was. */
async function unplannable(root: string, request: Parameters<typeof planSourceRefactor>[0], message: string): Promise<void> {
  const before = await tree(root);
  const failure = await planSourceRefactor(request).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(SourceRefactorPlanError);
  expect(String(failure)).toContain(message);
  expect(await tree(root)).toEqual(before);
}

describe("source refactor bytes", () => {
  test("a fold moves the body with the line endings it has, and an extract writes its header in the playbook's", async () => {
    const crlf = wheel(WHEEL_BODY).replaceAll("\n", "\r\n");
    const root = await workshop({ [WHEEL]: crlf });
    const plan = await planSourceRefactor({ ...FOLD, rootPath: root });
    await applySourceRefactor({ ...FOLD, reviewed: plan.digest, rootPath: root });
    const body = `${WHEEL_BODY}\n`.replaceAll("\n", "\r\n");
    expect(await readFile(join(root, FOLD.to), "utf8")).toBe(body);

    const back = await planSourceRefactor({ ...EXTRACT, rootPath: root });
    await applySourceRefactor({ ...EXTRACT, reviewed: back.digest, rootPath: root });
    expect(await readFile(join(root, WHEEL), "utf8")).toBe(crlf);
  });

  test("an entry that starts with a byte order mark has no plan, as a skill or as a playbook that hides frontmatter behind it", async () => {
    const root = await workshop({ [PLAYBOOK]: "\uFEFF---\nallowed_tools: [Bash]\n---\n\n# Cable pull\n" });
    await unplannable(root, { ...cable, rootPath: root }, `${PLAYBOOK} starts with a byte order mark, which keeps the build from reading its frontmatter; remove the mark first`);
    await writeFile(join(root, WHEEL), `\uFEFF${wheel(WHEEL_BODY, "allowed_tools: [Bash]\n")}`);
    await unplannable(root, { ...FOLD, rootPath: root }, `${WHEEL} starts with a byte order mark`);
  });

  test("an entry that is not UTF-8 has no plan, and a companion that is not text moves byte for byte", async () => {
    const root = await workshop();
    const scan = [0, 255, 13, 10, 254, 0];
    await writeFile(join(root, `${SKILLS}/true-wheel/references/scan.bin`), new Uint8Array(scan));
    await buildSkillset(root);
    const plan = await planSourceRefactor({ ...FOLD, rootPath: root });
    await applySourceRefactor({ ...FOLD, reviewed: plan.digest, rootPath: root });
    expect(await bytes(root, `${SKILLS}/tune-gears/references/true-wheel/references/scan.bin`)).toEqual(scan);

    const broken = await workshop();
    await writeFile(join(broken, WHEEL), Buffer.concat([Buffer.from(wheel(WHEEL_BODY)), Buffer.from([0xc3, 0x28])]));
    await unplannable(broken, { ...FOLD, rootPath: broken }, `${WHEEL} is not valid UTF-8, so its text cannot be moved as written; save it as UTF-8 first`);
  });

  test("a playbook that opens with a frontmatter fence is refused, with fields or without; a rule further down is not", async () => {
    const root = await workshop({ [PLAYBOOK]: "---\n---\n\n# Cable pull\n" });
    await unplannable(root, { ...cable, rootPath: root }, "has frontmatter of its own, so it is ambiguous which fields the skill should take");
    const ruled = await workshop({ [PLAYBOOK]: "# Cable pull\n\n---\n\nPull.\n" });
    expect((await planSourceRefactor({ ...cable, rootPath: ruled })).state).toBe("ready");
  });
});

describe("source refactor inputs the digest covers", () => {
  test("frontmatter comments a fold drops are listed, and a number sign inside a value is not one", async () => {
    const plan = await planSourceRefactor({ ...FOLD, rootPath: await workshop({ [WHEEL]: wheel(WHEEL_BODY, "# torque stays under 5 Nm\nargument_hint: 'wheel #2' # front or rear\n") }) });
    expect(plan.tasks).toContain(`2 comment(s) in the frontmatter of ${WHEEL} are dropped with it: "# torque stays under 5 Nm", "# front or rear"`);
  });

  test("the mode of a moved file and a comment in the folded skill's frontmatter change the digest, though neither changes what is built", async () => {
    const root = await workshop();
    const first = await planSourceRefactor({ ...FOLD, rootPath: root });
    expect(first.inputs.map(({ mode: bits, path }) => [path, bits])).toEqual([[WHEEL, "644"], [SPOKE, "644"], [GEARS, "644"]]);
    expect(first.inputs[0]?.sha256).toBe(createHash("sha256").update(await readFile(join(root, WHEEL))).digest("hex"));

    await chmod(join(root, SPOKE), 0o600);
    const narrowed = await planSourceRefactor({ ...FOLD, rootPath: root });
    expect(narrowed.refusals).toEqual([]);
    expect(narrowed.generatedOperations).toEqual(first.generatedOperations);
    expect(narrowed.inputs.find(({ path }) => path === SPOKE)?.mode).toBe("600");
    expect(narrowed.digest).not.toBe(first.digest);

    const commented = await planSourceRefactor({ ...FOLD, rootPath: await workshop({ [WHEEL]: wheel(WHEEL_BODY, "# torque stays under 5 Nm\n") }) });
    expect(commented.generatedOperations).toEqual(first.generatedOperations);
    expect(commented.inputs[0]?.sha256).not.toBe(first.inputs[0]?.sha256);
    expect(commented.digest).not.toBe(first.digest);
  });

  test("an executable entry stays executable, and a mode the rewrite cannot keep is a named task", async () => {
    const root = await workshop();
    await chmod(join(root, WHEEL), 0o755);
    await buildSkillset(root);
    const plan = await planSourceRefactor({ ...FOLD, rootPath: root });
    expect(plan.tasks.filter((task) => task.includes("has mode"))).toEqual([]);
    await applySourceRefactor({ ...FOLD, reviewed: plan.digest, rootPath: root });
    expect(await mode(root, FOLD.to)).toBe("755");
    expect(await mode(root, ".claude/skills/tune-gears/references/true-wheel.md")).toBe("755");

    const held = await workshop();
    await chmod(join(held, WHEEL), 0o600);
    await chmod(join(held, SPOKE), 0o600);
    const narrowed = await planSourceRefactor({ ...FOLD, rootPath: held });
    expect(narrowed.tasks.filter((task) => task.includes("has mode"))).toEqual([`${WHEEL} has mode 600; the plan rewrites the file and writes it with mode 644`]);
    await applySourceRefactor({ ...FOLD, reviewed: narrowed.digest, rootPath: held });
    expect(await mode(held, FOLD.to)).toBe("644");
    // A companion is moved, not rewritten, so its mode is whatever it was.
    expect(await mode(held, `${SKILLS}/tune-gears/references/true-wheel/references/spoke-tension.md`)).toBe("600");
  });
});

describe("source refactor placeholders only an entry fills in", () => {
  const steps = "# True a wheel\n\nTrue wheel $ARGUMENTS, or just $1.\n\n!`git status`\n\nRun !`git log` from ${CLAUDE_SKILL_DIR}.";

  test("a fold refuses a body with argument, command or directory placeholders, and names each with its line", async () => {
    const plan = await planSourceRefactor({ ...FOLD, rootPath: await workshop({ [WHEEL]: wheel(steps) }) });
    expect(plan.refusals.map(({ code }) => code)).toEqual(["skill-syntax"]);
    expect(plan.refusals[0]?.message).toBe(
      `${WHEEL} has $ARGUMENTS on line 8, $1 on line 8, !\`git status\` on line 10, \${CLAUDE_SKILL_DIR} on line 12; Claude fills these in only in a skill's own SKILL.md, so in a reference file they would stay as written. Reword those steps so they need no placeholder first`
    );
    // Not at the start of a line, so the recognizer does not classify it: a person is told, and nothing is assumed.
    expect(plan.tasks).toContain(
      `${WHEEL} has !\`git log\` on line 12, inside a line; it is not established whether Claude runs a command written there, so check that the step reads the same in a reference file`
    );
  });

  test("an extract refuses a playbook with the same text, because a SKILL.md would start to fill it in", async () => {
    const plan = await planSourceRefactor({ ...cable, rootPath: await workshop({ [PLAYBOOK]: "# Cable pull\n\nPull cable $ARGUMENTS.\n" }) });
    expect(plan.refusals.map(({ code }) => code)).toEqual(["skill-syntax"]);
    expect(plan.refusals[0]?.message).toContain(`${PLAYBOOK} has $ARGUMENTS on line 3; in a reference file these are plain text`);
  });

  test("text that only looks similar is not matched", () => {
    const body = "Ask @alice. Keep `.claude/settings.json`, $HOME and ${TORQUE} as they are. Use `@media print` and @scope/pkg. It costs 5 USD!";
    expect(skillOnlySyntax({ firstLine: 1, playbook: body })).toEqual([]);
  });
});
