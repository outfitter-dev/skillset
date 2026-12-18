import { expect, test } from "bun:test";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

// SET-470: the public plugin's ownership table, its skills and their trigger
// evals stay in step. Model routing itself is judged from the evals by a
// trigger run; these checks keep the table and case set honest.

const ROOT = join(import.meta.dir, "..", "..");
const PLUGIN = join(ROOT, ".skillset/plugins/skillset");
const TABLE = join(PLUGIN, "shared/references/public-handoffs.md");
const ROUTER = "skillset";
const SPECIALISTS = ["skillset-init", "skillset-maintain"] as const;

interface EvalCase {
  readonly expectations?: readonly string[];
  readonly expected_output: string;
  readonly id: number;
  readonly prompt: string;
}

async function pluginSkills(): Promise<string[]> {
  const entries = await readdir(join(PLUGIN, "skills"), { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
}

async function tableOwners(): Promise<{ readonly named: Set<string>; readonly unbuilt: string[] }> {
  const table = await readFile(TABLE, "utf8");
  const named = new Set<string>();
  const unbuilt: string[] = [];
  for (const line of table.split("\n")) {
    const cells = line.split("|").map((cell) => cell.trim());
    const owner = cells[2];
    if (cells.length < 4 || owner === undefined || owner === "Owner" || /^-+$/u.test(owner)) continue;
    const skill = /^`([a-z-]+)`/u.exec(owner)?.[1];
    if (skill !== undefined) named.add(skill);
    else if (/^No .* specialist yet$/u.test(owner)) unbuilt.push(owner);
  }
  return { named, unbuilt };
}

async function evals(skill: string): Promise<readonly EvalCase[]> {
  const file = JSON.parse(await readFile(join(PLUGIN, "skills", skill, "evals/evals.json"), "utf8")) as {
    readonly evals: readonly EvalCase[];
    readonly skill_name: string;
  };
  expect(file.skill_name).toBe(skill);
  return file.evals;
}

test("the handoff table names every public skill and no skill that does not exist", async () => {
  const skills = await pluginSkills();
  const { named, unbuilt } = await tableOwners();
  expect([...named].sort()).toEqual(skills);
  // Unbuilt flows route to guidance rather than an invented specialist.
  expect(unbuilt.length).toBeGreaterThan(0);
  for (const row of unbuilt) {
    expect(skills.some((skill) => row.includes(skill))).toBe(false);
  }
});

test("the router and specialists link the shared handoff table", async () => {
  for (const skill of [ROUTER, ...SPECIALISTS]) {
    const body = await readFile(join(PLUGIN, "skills", skill, "SKILL.md"), "utf8");
    expect(body).toContain("plugin:references/public-handoffs.md");
    expect(body).toContain("](references/public-handoffs.md)");
  }
});

test("specialists name each other and the router as handoff targets", async () => {
  for (const skill of SPECIALISTS) {
    const body = await readFile(join(PLUGIN, "skills", skill, "SKILL.md"), "utf8");
    expect(body).toContain(`\`${ROUTER}\` router`);
    for (const other of SPECIALISTS) {
      if (other !== skill) expect(body).toContain(`\`${other}\``);
    }
  }
});

test("the router and both specialists carry positive, handoff and negative trigger cases", async () => {
  for (const skill of [ROUTER, ...SPECIALISTS]) {
    const cases = await evals(skill);
    expect(new Set(cases.map((entry) => entry.id)).size).toBe(cases.length);
    const outcomes = cases.map((entry) => `${entry.expected_output} ${(entry.expectations ?? []).join(" ")}`);
    // Every case forbids side effects: trigger runs must stay read-only.
    for (const outcome of outcomes) {
      expect(outcome).toContain("Do not mutate a workspace, install software, or run a provider.");
    }
    if (skill === ROUTER) {
      const targets = [...SPECIALISTS, "skillset-provider-capabilities"] as const;
      const isNegative = (entry: EvalCase) => {
        const expectations = (entry.expectations ?? []).join(" ");
        return (
          /\bnot a skillset request\b/iu.test(entry.expected_output) &&
          /\bdo not route to\b/iu.test(expectations) &&
          targets.every((target) => expectations.includes(target))
        );
      };
      const routesTo = (entry: EvalCase, target: string) =>
        !isNegative(entry) &&
        new RegExp(`(?<!\\bdo not\\s)\\b(?:route|hand)\\b[^.]*\\bto\\s+${target}\\b`, "iu").test(
          entry.expected_output,
        );

      for (const target of targets) {
        expect(cases.some((entry) => routesTo(entry, target))).toBe(true);
      }
      expect(cases.some((entry) => isNegative(entry))).toBe(true);
      expect(
        cases.some((entry) => !isNegative(entry) && !targets.some((target) => routesTo(entry, target))),
      ).toBe(true);
    } else {
      // At least one case the specialist owns, one it hands to a sibling, and
      // one outside both specialists.
      const sibling = SPECIALISTS.filter((other) => other !== skill);
      const handsOff = (outcome: string) =>
        sibling.some((other) => outcome.includes(other)) || /router|no \w+ specialist exists/iu.test(outcome);
      expect(outcomes.some((outcome) => !handsOff(outcome))).toBe(true);
      expect(outcomes.some((outcome) => sibling.some((other) => outcome.includes(other)))).toBe(true);
      expect(outcomes.some((outcome) => /router|no \w+ specialist exists/iu.test(outcome))).toBe(true);
    }
  }
});
