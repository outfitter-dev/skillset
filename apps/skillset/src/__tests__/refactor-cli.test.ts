/* eslint-disable unicorn/import-style -- Named path helpers keep fixture paths compact. */

import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { buildSkillset } from "@skillset/core";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { parseRefactorCommandRequest } from "../refactor-args";
import { applyArgv, runRefactorCommand } from "../refactor-cli";

const SKILLS = ".skillset/skills";
const FROM = `${SKILLS}/true-wheel`;
const TO = `${SKILLS}/tune-gears/references/true-wheel.md`;
const SECRET = "Quarter turns, opposite pairs.";

async function workshop(wheelFrontmatter = "", more: Readonly<Record<string, string>> = {}): Promise<string> {
  const root = await createTestFixtureRoot("skillset-refactor-cli-");
  const files = {
    [`${FROM}/SKILL.md`]: `---\nname: true-wheel\ndescription: True a wobbling wheel.\n${wheelFrontmatter}---\n\n# True a wheel\n\n${SECRET}\n`,
    [`${SKILLS}/tune-gears/SKILL.md`]: "---\nname: tune-gears\ndescription: Index the rear derailleur.\n---\n\n# Tune gears\n\nTurn the cranks.\n",
    "skillset.yaml": "skillset:\n  name: workshop\ncompile:\n  targets: [claude]\n",
    ...more,
  };
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  await buildSkillset(root);
  return root;
}

/** A workshop with a playbook that an extract can take. */
async function withPlaybook(): Promise<{ readonly playbook: string; readonly root: string }> {
  const root = await workshop();
  const playbook = `${SKILLS}/tune-gears/references/cable-pull.md`;
  await mkdir(dirname(join(root, playbook)), { recursive: true });
  await writeFile(join(root, playbook), "# Cable pull\n\nPull.\n");
  await buildSkillset(root);
  return { playbook, root };
}

const request = (rootPath: string) => ({ from: FROM, jsonOutput: false, operation: "fold", rootPath, to: TO, yes: false }) as const;

async function text(input: Parameters<typeof runRefactorCommand>[0]): Promise<string> {
  let output = "";
  await runRefactorCommand(input, { write: (value) => { output += value; } });
  return output;
}

async function json(input: Parameters<typeof runRefactorCommand>[0]): Promise<string> {
  let output = "";
  const write = spyOn(process.stdout, "write").mockImplementation((value) => {
    output += String(value);
    return true;
  });
  try {
    await runRefactorCommand({ ...input, jsonOutput: true });
  } finally {
    write.mockRestore();
  }
  return output;
}

const digestOf = (output: string): string => /plan: (sha256:[0-9a-f]{64})/u.exec(output)?.[1] ?? "";

describe("SET-983 refactor command", () => {
  afterEach(() => {
    process.exitCode = 0;
  });

  test("a preview prints every part of the plan and the command that would write it, and writes nothing", async () => {
    const root = await workshop();
    const output = await text(request(root));

    for (const heading of ["mapping:", "rationale:", "generated output:", "direct entries lost:", "context, in characters as lint facts count them:", "permissions:", "other placements:", "isolated compile:", "tasks for a person:"]) {
      expect(output).toContain(`  ${heading}\n`);
    }
    expect(output).toContain(`would move entry: ${FROM}/SKILL.md -> ${TO}`);
    expect(output).toContain("would remove: .claude/skills/true-wheel/SKILL.md");
    expect(output).toContain("claude: skill:true-wheel can no longer be invoked by name");
    expect(output).toContain("claude: menu 48 -> 26;");
    expect(output).toContain("rebuild identical: yes (this proves reproduction only, not behavior)");
    expect(output).not.toContain("refused:");
    expect(output).toContain(`skillset: preview only; to write this plan run skillset refactor fold ${FROM} ${TO} --reviewed ${digestOf(output)} --yes`);
    expect(await readFile(join(root, FROM, "SKILL.md"), "utf8")).toContain(SECRET);
    await expect(access(join(root, TO))).rejects.toThrow();
    expect(process.exitCode ?? 0).toBe(0);
  });

  test("a preview lists the lint findings the change adds and removes, or why it can't", async () => {
    const root = await workshop();
    const lines = (output: string) => /  lint findings, before and after:\n((?: {4}.*\n)+)/u.exec(output)?.[1];
    expect(lines(await text(request(root)))).toBe("    no finding is added, changed or removed\n");

    await writeFile(join(root, "skillset.lint.yaml"), "version: 1\nrules:\n  skill/description-budget: { max: 10 }\n");
    expect(lines(await text(request(root)))).toBe(`    removed: warning skill/description-budget in ${FROM}/SKILL.md: description is 22 characters; the limit is 10\n`);

    await writeFile(join(root, "skillset.lint.yaml"), "version: 2\n");
    expect(lines(await text(request(root)))).toContain("not compared: lint policy: skillset.lint.yaml");
  });

  test("a finding that spreads to another target is one changed line that names the targets", async () => {
    // Only Codex gets the sidecar, so only its copy is over the limit until the fold adds files to both.
    const root = await workshop("", {
      [`${SKILLS}/tune-gears/SKILL.md`]: "---\nname: tune-gears\ndescription: Index the rear derailleur.\nimplicit_invocation:\n  codex: true\n---\n\n# Tune gears\n\nTurn the cranks.\n",
      "lint/skillset.lint-package.yaml": `version: 1
namespace: shop
rules:
  shop/few-files:
    subject: skill
    when: { fact: fileCount, gt: max }
    max: 1
    message: A skill should ship few files
    examples:
      - { name: at the limit, facts: { fileCount: 1 }, expect: pass }
      - { name: one over, facts: { fileCount: 2 }, expect: finding }
`,
      "skillset.lint.yaml": "version: 1\npackages: { shop: ./lint }\nrules: { shop/few-files: warning }\n",
      "skillset.yaml": "skillset:\n  name: workshop\ncompile:\n  targets: [claude, codex]\n",
    });
    const lines = (await text(request(root))).split("\n").filter((line) => line.includes("shop/few-files"));
    expect(lines.filter((line) => line.includes("tune-gears"))).toEqual([expect.stringMatching(/^ {4}changed: .+ \(claude, codex\); before: .+ \(codex\)$/u)]);
  });

  test("the digest the preview printed writes the plan, and a second run has nothing to do", async () => {
    const root = await workshop();
    const reviewed = digestOf(await text(request(root)));
    const written = await text({ ...request(root), reviewed, yes: true });

    expect(written).toContain(`did move entry: ${FROM}/SKILL.md -> ${TO}`);
    expect(written).toMatch(/skillset: wrote \d+ workspace paths/u);
    expect(await readFile(join(root, TO), "utf8")).toBe(`# True a wheel\n\n${SECRET}\n`);
    await expect(access(join(root, FROM))).rejects.toThrow();
    expect(await text({ ...request(root), reviewed, yes: true })).toContain("skillset: nothing to do; the source is absent or holds no file, and the destination exists");
  });

  test("a digest for another plan is refused and nothing is written", async () => {
    const root = await workshop();
    await expect(text({ ...request(root), reviewed: `sha256:${"1".repeat(64)}`, yes: true })).rejects.toThrow("plan is stale");
    expect(await readFile(join(root, FROM, "SKILL.md"), "utf8")).toContain(SECRET);
    await expect(access(join(root, TO))).rejects.toThrow();
  });

  test("a refused plan prints why, offers no write command and exits 1", async () => {
    const root = await workshop("implicit_invocation: false\n");
    const output = await text(request(root));

    expect(output).toContain("  refused:\n    explicit-only: only a person can invoke skill:true-wheel on claude");
    expect(output).toContain("skillset: this plan cannot be written; clear what it lists under refused and plan again");
    expect(output).not.toContain("--yes");
    expect(process.exitCode).toBe(1);
  });

  test("the JSON result is finite, names the plan and carries no file content", async () => {
    const root = await workshop();
    const output = await json(request(root));
    const result: unknown = JSON.parse(output);

    expect(result).toMatchObject({
      command: "refactor",
      data: {
        plan: {
          collateral: { removed: expect.arrayContaining([".claude/skills/true-wheel/SKILL.md"]) },
          digest: expect.stringMatching(/^sha256:[0-9a-f]{64}$/u),
          isolation: { proves: "reproduction only", rebuildIdentical: true },
          operation: "fold",
          replay: { mapping: { schema: "catalog-route-mapping@1", skills: { "true-wheel": { kind: "merged", reference: "references/true-wheel.md", to: "tune-gears" } } } },
          state: "ready",
        },
        state: "ready",
        writes: [],
      },
      kind: "plan",
      ok: true,
    });
    expect(output).not.toContain(SECRET);
    expect(result).toMatchObject({ data: { plan: { observed: true, readOnlyInputs: [`${SKILLS}/tune-gears/SKILL.md`] } } });
    expect(output).not.toContain("Turn the cranks");
    expect(output.trim().split("\n")).toHaveLength(1);
  });

  test("the write command names the workspace it was given and survives a shell, whatever the description holds", async () => {
    const { playbook, root } = await withPlaybook();
    const description = `It's "quick": $(touch pwned) \`id\` --yes`;
    const extract = { description, from: playbook, jsonOutput: false, operation: "extract", rootGiven: true, rootPath: root, to: `${SKILLS}/cable-pull`, yes: false } as const;
    const output = await text(extract);
    const line = /to write this plan run (.*)\n$/u.exec(output)?.[1] ?? "";
    const argv = applyArgv(extract, digestOf(output));

    expect(line).toContain(` --root ${root} `);
    expect(line).toContain(`'--description=It'"'"'s "quick": $(touch pwned) \`id\` --yes'`);
    // A POSIX shell splits the printed line into exactly the arguments the command needs, and runs nothing in it.
    const split = Bun.spawnSync(["/bin/sh", "-c", `printf '%s\\0' ${line}`], { cwd: root });
    expect(split.stdout.toString().split("\0").slice(0, -1)).toEqual([...argv]);
    await expect(access(join(root, "pwned"))).rejects.toThrow();
    expect(parseRefactorCommandRequest(argv.slice(1), { cwd: "/elsewhere" })).toEqual({ ...extract, reviewed: digestOf(output), yes: true });
    // Without --root the command is for the directory the preview ran in, and says nothing of another.
    expect(await text({ ...extract, rootGiven: false })).not.toContain("--root");
  });

  test("a description that cannot be printed on one line is given as arguments, never as a line to paste", async () => {
    const { playbook, root } = await withPlaybook();
    const output = await text({ description: "Pull \u001B[31mslack", from: playbook, jsonOutput: false, operation: "extract", rootPath: root, to: `${SKILLS}/cable-pull`, yes: false });
    expect(output).toContain("to write this plan run these arguments, written as a JSON array because one of them cannot be printed on a shell line: [\"skillset\",\"refactor\",\"extract\"");
    expect(output).toContain(String.raw`--description=Pull \u001b[31mslack`);
    expect(output).not.toContain("\u001B");
  });

  test("permissions and context print what was observed and no stand-in: no \"none\", and nothing for a change that did not render", async () => {
    const root = await workshop();
    const ready = await text(request(root));
    expect(ready).toContain("  permissions:\n    claude: only a person can invoke it no -> no\n");
    expect(ready).not.toContain("none");

    const agent = join(root, ".skillset/subagents/mechanic.md");
    await mkdir(dirname(agent), { recursive: true });
    await writeFile(agent, "---\nname: mechanic\ndescription: Fix bikes.\nskills: [true-wheel]\n---\n\nFix.\n");
    await buildSkillset(root);
    const refused = await text(request(root));
    expect(refused).toContain("  context and permissions:\n    not observed: the changed source did not render, so no number or grant is reported for it\n");
    expect(refused).not.toContain("  permissions:\n");
    expect(refused).not.toContain("context, in characters");
    expect(refused).toContain("isolated-compile:");
  });

  test("a refused plan in JSON is not ok and lists each refusal as a diagnostic", async () => {
    const root = await workshop("implicit_invocation: false\n");
    const result: unknown = JSON.parse(await json(request(root)));
    expect(result).toMatchObject({ data: { state: "refused" }, diagnostics: [{ code: "refactor.explicit-only", severity: "error" }], ok: false });
    expect(process.exitCode).toBe(1);
  });
});
