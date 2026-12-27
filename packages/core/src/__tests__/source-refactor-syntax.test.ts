/* eslint-disable unicorn/import-style -- Named path helpers keep assertions compact. */

import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { applySourceRefactor, planSourceRefactor } from "../source-refactor";
import type { SourceRefactorPlan } from "../source-refactor";
import { skillOnlySyntax } from "../source-refactor-entry";
import { EXTRACT, FOLD, SKILLS, WHEEL_DESCRIPTION, skill, workshop } from "./source-refactor-fixture";

const WHEEL = `${SKILLS}/true-wheel/SKILL.md`;
const SPOKE = `${SKILLS}/true-wheel/references/spoke-tension.md`;
const PLAYBOOK = `${SKILLS}/tune-gears/references/cable-pull.md`;
const cable = { ...EXTRACT, description: "Take up cable slack.", from: PLAYBOOK, to: `${SKILLS}/cable-pull` } as const;
const wheel = (body: string, frontmatter = "") => skill("true-wheel", WHEEL_DESCRIPTION, body, frontmatter);
const fold = async (files: Readonly<Record<string, string>>) => planSourceRefactor({ ...FOLD, rootPath: await workshop(files) });
const extract = async (files: Readonly<Record<string, string>>) => planSourceRefactor({ ...cable, rootPath: await workshop(files) });
const of = (plan: SourceRefactorPlan, code: string) => plan.refusals.filter((refusal) => refusal.code === code).map(({ message }) => message);
const found = (playbook: string) => skillOnlySyntax({ firstLine: 1, playbook }).map(({ line, text }) => `${line}: ${text}`);

describe("source refactor commands only an entry runs", () => {
  test("a fenced block opened with an exclamation mark is refused both ways, with its line", async () => {
    const folded = await fold({ [WHEEL]: wheel("# True a wheel\n\n```!\ngit status\n```\n") });
    expect(of(folded, "skill-syntax")).toEqual([
      `${WHEEL} has \`\`\`! on line 8; Claude fills these in or runs them only in a skill's own SKILL.md, so in a reference file they would stay as written. Reword those steps so they need no placeholder and no command first`,
    ]);
    const extracted = await extract({ [PLAYBOOK]: "# Cable pull\n\n```!\ngit status\n```\n" });
    expect(of(extracted, "skill-syntax")).toEqual([
      `${PLAYBOOK} has \`\`\`! on line 3; in a reference file these are plain text, and Claude would fill them in or run them once the file is a SKILL.md. Reword them first`,
    ]);
  });

  test("a tilde fence, a longer fence, an indented fence and a fence in a list or a quote are all found", () => {
    expect(found("~~~!\nls\n~~~\n")).toEqual(["1: ~~~!"]);
    expect(found("Intro.\n\n`````! bash\nls\n`````\n")).toEqual(["3: `````! bash"]);
    expect(found("   ```!\n   ls\n   ```\n")).toEqual(["1: ```!"]);
    expect(found("- step\n\n  ```!\n  ls\n  ```\n")).toEqual(["3: ```!"]);
    expect(found("> ```!\n> ls\n> ```\n")).toEqual(["1: > ```!"]);
    expect(found("Line one.\r\n\r\n```!\r\nls\r\n```\r\n")).toEqual(["3: ```!"]);
  });

  test("a fence with another info string, and a fence line quoted inside another code block, are not refused", async () => {
    expect(found("```bash\n! ls\n```\n")).toEqual([]);
    expect(found("```\nnot a shell block\n```\n")).toEqual([]);
    expect(found("Write `` ```! `` to open one.\n")).toEqual([]);
    const quoted = "# True a wheel\n\n````markdown\n```!\ngit status\n```\n````\n\n    ~~~!\n    ls\n";
    expect(found(quoted)).toEqual([]);
    const plan = await fold({ [WHEEL]: wheel(quoted) });
    expect(plan.refusals).toEqual([]);
    // The parser reads both as the text of a code block. A person is told, because that is all that is established.
    expect(plan.tasks.filter((task) => task.includes("inside another code block"))).toEqual([
      `${WHEEL} has \`\`\`! on line 9, inside another code block; the Markdown parser reads it as that block's text, so the plan does not refuse it. Check that Claude does not run it today`,
      `${WHEEL} has ~~~! on line 14, inside another code block; the Markdown parser reads it as that block's text, so the plan does not refuse it. Check that Claude does not run it today`,
    ]);
  });

  test("a command written inside a line is refused like one at the start of a line", async () => {
    expect(found("Run !`git log` now.\n!`git status`\n")).toEqual(["1: !`git log`", "2: !`git status`"]);
    expect(found("Wow! `code` and a lone ! and `!` stay.\n")).toEqual([]);
    const plan = await extract({ [PLAYBOOK]: "# Cable pull\n\nRun !`git log` first.\n" });
    expect(of(plan, "skill-syntax")[0]).toContain(`${PLAYBOOK} has !\`git log\` on line 3;`);
    expect(plan.tasks.filter((task) => task.includes("not established"))).toEqual([]);
  });
});

describe("source refactor declared arguments", () => {
  const body = "# True a wheel\n\nTrue $wheel to $tolerance. Leave $wheels, $HOME and my$wheel alone.";

  test("a name the entry declares in arguments is refused, as a list or as one string", async () => {
    const message = `${WHEEL} has $wheel on line 9, $tolerance on line 9; Claude fills these in or runs them only in a skill's own SKILL.md`;
    expect(of(await fold({ [WHEEL]: wheel(body, "arguments: [wheel, tolerance]\n") }), "skill-syntax")[0]).toContain(message);
    expect(of(await fold({ [WHEEL]: wheel(body, "arguments: wheel tolerance\n") }), "skill-syntax")[0]).toContain(message);
  });

  test("the same text with no declaration is plain text and folds", async () => {
    expect((await fold({ [WHEEL]: wheel(body) })).refusals).toEqual([]);
  });

  test("a positional argument past the first is listed as a task both ways, because it may be an amount of money", async () => {
    const folded = await fold({ [WHEEL]: wheel("# True a wheel\n\nPass $2 on, charge $15 and keep 2$ and a$3.") });
    expect(folded.refusals).toEqual([]);
    expect(folded.tasks.filter((task) => task.includes("amount of money"))).toEqual([
      `${WHEEL} has $2 on line 8, which is a positional argument or an amount of money; check that the step reads the same in a reference file, where Claude fills nothing in`,
      `${WHEEL} has $15 on line 8, which is a positional argument or an amount of money; check that the step reads the same in a reference file, where Claude fills nothing in`,
    ]);
    const extracted = await extract({ [PLAYBOOK]: "# Cable pull\n\nA cable costs $4.\n" });
    expect(extracted.refusals).toEqual([]);
    expect(extracted.tasks).toContain(
      `${PLAYBOOK} has $4 on line 3, which is a positional argument or an amount of money; check that the step reads the same in a SKILL.md, where Claude fills in a positional argument`
    );
  });
});

describe("source refactor preprocessing", () => {
  const OFF = "skillset:\n  preprocess: false\n";
  const literal = "# True a wheel\n\nWrite {{> torque}} and {{skillset.source_root}}.\n\nLink @{{shared:references/torque.md}} or {{{this.name}}}.";

  test("a fold of an entry that turns preprocessing off is refused when its body has a token the build would expand", async () => {
    const plan = await fold({ [WHEEL]: wheel(literal, OFF) });
    // The hold names the setting. The comparison of rendered text finds the same change, once for each output.
    const quiet = await fold({ [WHEEL]: wheel("# True a wheel\n\nWrite {{skillset.source_root}} here.", OFF) });
    expect(quiet.refusals.map(({ code }) => code)).toEqual(["preprocessing", "rendered-text", "rendered-text"]);
    expect(of(plan, "preprocessing")[0]).toBe(
      `${WHEEL} sets skillset.preprocess: false, so {{> torque}} on line 10, {{skillset.source_root}} on line 10, a marked link on line 12, {{{this.name}}} on line 12 are literal text today; the fold drops that setting with the frontmatter, and the build would expand them in a reference file. Remove the setting and escape each token with triple braces first`
    );
  });

  test("the same entry with no such token folds, and braces that are not Skillset's are left alone", async () => {
    const plan = await fold({ [WHEEL]: wheel("# True a wheel\n\nKeep {{ torque }} and {{{raw}}} and style={{ color }}.", OFF) });
    expect(plan.refusals).toEqual([]);
  });

  test("a host that turns preprocessing off does not govern its playbook, so an extract renders the same text", async () => {
    const root = await workshop({
      [PLAYBOOK]: "# Cable pull\n\nSource root is {{skillset.source_root}}.\n",
      [`${SKILLS}/tune-gears/SKILL.md`]: skill("tune-gears", "Index the rear derailleur.", "# Tune gears", OFF),
    });
    const rendered = async (path: string) => (await readFile(join(root, path), "utf8")).split("# Cable pull")[1];
    const before = await rendered(".claude/skills/tune-gears/references/cable-pull.md");
    expect(before).toContain("Source root is .skillset.");
    const plan = await planSourceRefactor({ ...cable, rootPath: root });
    expect(plan.refusals).toEqual([]);
    await applySourceRefactor({ ...cable, reviewed: plan.digest, rootPath: root });
    expect(await rendered(".claude/skills/cable-pull/SKILL.md")).toBe(before);
  });
});

describe("source refactor variables that name a place", () => {
  test("a moved document whose text renders as its own location is refused, entry and companion alike", async () => {
    const plan = await fold({
      [SPOKE]: "# Spoke tension\n\nThis is {{ skillset.source_path }} in {{parent.dir}}, named {{parent.name}}.\n",
      [WHEEL]: wheel("# True a wheel\n\nFiles:\n\n{{parent.tree depth:1}}\n\nIn {{skillset.source_dir}} of {{parent.name}}."),
    });
    expect(of(plan, "location-variable")).toEqual([
      `${WHEEL} has {{parent.tree depth:1}}, {{skillset.source_dir}}, {{parent.name}}, which the build fills in from where the file is; at ${FOLD.to} the same text would render differently. Write the value out, or remove the variable first`,
      // The companion stays in a directory named `references`, so its `parent.name` keeps its value.
      `${SPOKE} has {{ skillset.source_path }}, {{parent.dir}}, which the build fills in from where the file is; at ${SKILLS}/tune-gears/references/true-wheel/references/spoke-tension.md the same text would render differently. Write the value out, or remove the variable first`,
    ]);
  });

  test("an extract refuses the same variables, which is the same change the other way", async () => {
    const plan = await extract({ [PLAYBOOK]: "# Cable pull\n\nThis is {{skillset.source_path}}.\n" });
    expect(of(plan, "location-variable")).toEqual([
      `${PLAYBOOK} has {{skillset.source_path}}, which the build fills in from where the file is; at ${SKILLS}/cable-pull/SKILL.md the same text would render differently. Write the value out, or remove the variable first`,
    ]);
  });

  test("an escaped variable, one that names no place, and one in a document that is not preprocessed are not refused", async () => {
    const plan = await fold({
      [SPOKE]: "---\nskillset:\n  preprocess: false\n---\n\n# Spoke tension\n\nLiteral {{parent.dir}}.\n",
      [WHEEL]: wheel("# True a wheel\n\nWrite {{{parent.name}}} for the name. Root: {{skillset.source_root}}."),
    });
    expect(plan.refusals).toEqual([]);
  });
});
