/* eslint-disable unicorn/import-style -- Named path helpers keep fixture paths compact. */

import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { buildSkillset } from "@skillset/core";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { runRefactorCommand } from "../refactor-cli";

const SKILLS = ".skillset/skills";
const FROM = `${SKILLS}/true-wheel`;
const TO = `${SKILLS}/tune-gears/references/true-wheel.md`;
const SECRET = "Quarter turns, opposite pairs.";

async function workshop(wheelFrontmatter = ""): Promise<string> {
  const root = await createTestFixtureRoot("skillset-refactor-cli-");
  const files = {
    [`${FROM}/SKILL.md`]: `---\nname: true-wheel\ndescription: True a wobbling wheel.\n${wheelFrontmatter}---\n\n# True a wheel\n\n${SECRET}\n`,
    [`${SKILLS}/tune-gears/SKILL.md`]: "---\nname: tune-gears\ndescription: Index the rear derailleur.\n---\n\n# Tune gears\n\nTurn.\n",
    "skillset.yaml": "skillset:\n  name: workshop\ncompile:\n  targets: [claude]\n",
  };
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  await buildSkillset(root);
  return root;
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

  test("the digest the preview printed writes the plan, and a second run has nothing to do", async () => {
    const root = await workshop();
    const reviewed = digestOf(await text(request(root)));
    const written = await text({ ...request(root), reviewed, yes: true });

    expect(written).toContain(`did move entry: ${FROM}/SKILL.md -> ${TO}`);
    expect(written).toMatch(/skillset: wrote \d+ workspace paths/u);
    expect(await readFile(join(root, TO), "utf8")).toBe(`# True a wheel\n\n${SECRET}\n`);
    await expect(access(join(root, FROM))).rejects.toThrow();
    expect(await text({ ...request(root), reviewed, yes: true })).toContain("skillset: nothing to do; the source is absent and the destination exists");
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
    expect(output.trim().split("\n")).toHaveLength(1);
  });

  test("a refused plan in JSON is not ok and lists each refusal as a diagnostic", async () => {
    const root = await workshop("implicit_invocation: false\n");
    const result: unknown = JSON.parse(await json(request(root)));
    expect(result).toMatchObject({ data: { state: "refused" }, diagnostics: [{ code: "refactor.explicit-only", severity: "error" }], ok: false });
    expect(process.exitCode).toBe(1);
  });
});
