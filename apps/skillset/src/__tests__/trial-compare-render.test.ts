import { describe, expect, test } from "bun:test";

import { compareLintRevisions } from "@skillset/core/internal/lint-comparison";

import { commit, plugin, repository, skills, write } from "../../../../packages/core/src/__tests__/lint-revision-fixture";
import { runSkillsetCli } from "./contract-test-helpers";

const policy = (max: number) => ({ "skillset.lint.yaml": `version: 1\nrules:\n  plugin/skill-count: { max: ${max} }\n` });
const flat = (text: string): string => text.replaceAll(/\s+/gu, " ");

describe("trial compare", () => {
  test("shows a finding that a higher limit hides, and the same report as JSON", async () => {
    const root = await repository({ ...plugin(3), ...policy(3) });
    commit(root, "one");
    await write(root, { ...skills(4), ...policy(5) });
    commit(root, "two");
    const { exitCode, stderr, stdout } = await runSkillsetCli("trial", "compare", "--at", "one", "--root", root);
    expect([exitCode, stderr]).toEqual([0, ""]);
    const text = flat(stdout);
    expect(text).toContain("WEAKER plugin/skill-count: limit-increased; warning at 3 to warning at 5, set by a default and skillset.lint.yaml; for plugin:kit");
    expect(text).toContain("HIDDEN plugin/skill-count plugin:kit: plugin has 4 skills; the limit is 3 cause: policy;");
    expect(text).toContain("the later policy is weaker in part; 1 finding changed and 0 did not; this is evidence, not a verdict");

    const json = await runSkillsetCli("trial", "compare", "--at", "one", "--at", "two", "--json", "--root", root);
    expect(json.exitCode).toBe(0);
    expect(JSON.parse(json.stdout)).toMatchObject({ data: JSON.parse(JSON.stringify(await compareLintRevisions(root, { after: "two", before: "one" }))), diagnostics: [] });
  }, 30_000);

  test("claims nothing about findings when a revision is missing", async () => {
    const root = await repository(plugin(1));
    commit(root, "one");
    const { exitCode, stdout } = await runSkillsetCli("trial", "compare", "--at", "gone", "--root", root);
    expect(exitCode).toBe(2);
    expect(flat(stdout)).toContain("incomplete; the policies could not be compared; the findings could not be compared; this is evidence");
  }, 30_000);
});
