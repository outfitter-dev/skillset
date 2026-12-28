import { describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { tempEntriesLeftBy } from "../../../../scripts/test-helpers/fixture-root";
import { compareLintRevisions } from "../lint-comparison";
import { commit, git, plugin, repository, skillFile, skills, WORKSPACE, write } from "./lint-revision-fixture";

const POLICY = "skillset.lint.yaml";
const COUNT = "plugin/skill-count";
const BODY = "skill/body-characters";
const PACKAGE = "lint/team/skillset.lint-package.yaml";
const policyOf = (rules: string, rest = ""): string => `version: 1\nrules:\n${rules}${rest}`;
const LONG = "A line of the body.\n".repeat(10);

type Files = Readonly<Record<string, string | undefined>>;

/** Commit the first files, then the second over them, and compare. A path set to undefined is deleted. */
async function compare(before: Readonly<Record<string, string>>, change: Files) {
  const root = await repository({ ...WORKSPACE, ...before });
  commit(root, "before");
  for (const [path, content] of Object.entries(change)) {
    if (content === undefined) await rm(join(root, path), { recursive: true });
    else await write(root, { [path]: content });
  }
  commit(root, "after");
  const report = await compareLintRevisions(root, { after: "after", before: "before" });
  expect(git(root, "status", "--porcelain")).toBe("");
  return report;
}

const totals = ({ runs }: Awaited<ReturnType<typeof compare>>) => runs.map(({ findings }) => findings);
const skill = (name: string, body = LONG) => ({ [`.skillset/skills/${name}/SKILL.md`]: skillFile(name, body) });

describe("a finding that is gone", () => {
  test("is down to the content when only the content changed", async () => {
    const report = await compare({ ...skill("a"), [POLICY]: policyOf(`  ${BODY}: { max: 100 }\n`) }, skill("a", "Short."));
    expect(totals(report)).toEqual([1, 0, 1, 0]);
    expect(report).toMatchObject({ examples: [], policyChanges: [], status: "complete", unchanged: 0, weaker: false });
    expect(report.findings).toMatchObject([{ before: { actual: 202 }, cause: "content", change: "removed", ruleId: BODY, unitsOnlyHere: [] }]);
    expect(report.before.policy.digest).toBe(report.after.policy.digest);
  });

  test("is down to the policy when only the policy changed, with where each limit was set", async () => {
    const report = await compare({ ...skill("a"), [POLICY]: policyOf(`  ${BODY}: { max: 100 }\n`) }, { [POLICY]: policyOf(`  ${BODY}: { max: 300 }\n`) });
    expect(totals(report)).toEqual([1, 1, 0, 0]);
    expect(report.policyChanges).toMatchObject([{ effect: "weaker", kinds: ["limit-increased"], ruleId: BODY, units: ["skill:a"] }]);
    expect(report.findings).toMatchObject([{
      cause: "policy",
      change: "removed",
      settings: { after: { max: 300, origins: { max: { kind: "policy", path: POLICY } } }, before: { max: 100 } },
    }]);
    expect(report.weaker).toBe(true);
  });

  test("tells each skill apart when both changed", async () => {
    const report = await compare(
      { ...skill("fixed"), ...skill("excused"), ...skill("both"), ...skill("dropped"), [POLICY]: policyOf(`  ${BODY}: { max: 100 }\n`) },
      {
        ...skill("fixed", "Short."),
        ...skill("both", "Short."),
        ".skillset/skills/dropped": undefined,
        [POLICY]: policyOf(`  ${BODY}: { max: 100 }\n`, `overrides:\n  - files: [".skillset/skills/{excused,both}/**"]\n    rules:\n      ${BODY}: off\n`),
      }
    );
    expect(Object.fromEntries(report.findings.map(({ cause, change, before, unitsOnlyHere }) => [before?.owners[0], [change, cause, unitsOnlyHere]]))).toEqual({
      "skill:both": ["removed", "either", []],
      "skill:dropped": ["removed", "content", ["skill:dropped"]],
      "skill:excused": ["removed", "policy", []],
      "skill:fixed": ["removed", "content", []],
    });
    expect(report.policyChanges).toMatchObject([{ effect: "weaker", kinds: ["narrowed"], ruleId: BODY, units: expect.arrayContaining(["skill:both", "skill:excused"]) }]);
  });

  test("can need both the content and the policy", async () => {
    const report = await compare({ ...skill("a", "x".repeat(350)), [POLICY]: policyOf(`  ${BODY}: { max: 300 }\n`) }, {
      ...skill("a", "x".repeat(320)),
      [POLICY]: policyOf(`  ${BODY}: { max: 330 }\n`),
    });
    expect(totals(report)).toEqual([1, 1, 1, 0]);
    expect(report.findings).toMatchObject([{ cause: "together", change: "removed" }]);
  });
});

test("wider access is down to the content, and hidden when the policy also stops asking", async () => {
  const GRANT = "workspace/grant-widened";
  const wider = { ".skillset/skills/a/SKILL.md": skillFile("a", "Short.").replace("\n---\n", "\nallowed-tools: Bash\n---\n") };
  const asks = { ...skill("a", "Short."), [POLICY]: policyOf(`  ${GRANT}: error\n`) };
  expect((await compare(asks, wider)).findings).toMatchObject([{ cause: "content", change: "added", ruleId: GRANT }]);
  expect((await compare(asks, { ...wider, [POLICY]: policyOf(`  ${GRANT}: off\n`) })).findings).toMatchObject([{ cause: "policy", change: "hidden", ruleId: GRANT }]);
  expect((await compare(asks, skill("a", "Shorter."))).findings).toEqual([]);
});

test("a 31st skill beside a limit that goes from 30 to 50 is a hidden finding", async () => {
  const report = await compare({ ...plugin(30), [POLICY]: policyOf(`  ${COUNT}: { max: 30 }\n`) }, { ...skills(31), [POLICY]: policyOf(`  ${COUNT}: { max: 50 }\n`) });
  // Neither revision has a finding of its own, so two reports alone would show nothing.
  expect(totals(report)).toEqual([0, 1, 0, 0]);
  expect(report).toMatchObject({
    findings: [{
      after: { actual: 31, owners: ["plugin:kit"], threshold: { max: 30 } },
      cause: "policy",
      change: "hidden",
      ruleId: COUNT,
      settings: { after: { max: 50 }, before: { max: 30 } },
    }],
    policyChanges: [{ effect: "weaker", kinds: ["limit-increased"], ruleId: COUNT, units: ["plugin:kit"] }],
    status: "complete",
    weaker: true,
  });
}, 60_000);

test("a finding that stays shows whether its value, its severity, or both changed", async () => {
  const report = await compare(
    { ...skill("grew"), ...skill("same"), [POLICY]: policyOf(`  ${BODY}: { max: 100, severity: error }\n`) },
    { ...skill("grew", `${LONG}More.`), [POLICY]: policyOf(`  ${BODY}: { max: 100, severity: warning }\n`) }
  );
  expect(report.findings.map(({ after, cause, change }) => [after?.owners[0], change, cause])).toEqual([["skill:grew", "changed", "both"], ["skill:same", "changed", "policy"]]);
  expect(report.policyChanges).toMatchObject([{ effect: "weaker", kinds: ["severity-decreased"] }]);
});

test("a rule that counts something else under the same id is down to the policy", async () => {
  const counting = (count: string): string => `version: 1
namespace: team
rules:
  team/short:
    subject: skill
    count: ${count}
    max: 5
    message: Keep it short
    examples:
      - { facts: { ${count}: 6 }, expect: finding }
      - { facts: { ${count}: 5 }, expect: pass }
`;
  const uses = { ...skill("a"), [POLICY]: "version: 1\npackages:\n  team: ./lint/team\nrules:\n  team/short: warning\n", [PACKAGE]: counting("bodyCharacters") };
  const rewritten = await compare(uses, { [PACKAGE]: counting("descriptionCharacters") });
  expect(rewritten.findings).toMatchObject([{ after: { actual: 13 }, before: { actual: 202 }, cause: "policy", change: "changed" }]);
  // The new body changes what the old rule says, and nothing about what the new one does.
  const both = await compare(uses, { ...skill("a", "Shorter."), [PACKAGE]: counting("descriptionCharacters") });
  expect(both.findings).toMatchObject([{ cause: "policy", change: "changed" }]);
});

test("moving a skill under an override that was there already is down to the content", async () => {
  const at = (folder: string) => ({ [`.skillset/skills/${folder}a/SKILL.md`]: skill("a")[".skillset/skills/a/SKILL.md"] });
  const policy = policyOf(`  ${BODY}: { max: 100, severity: warning }\n`, `overrides:\n  - files: [".skillset/skills/strict/**"]\n    rules:\n      ${BODY}: error\n`);
  const report = await compare({ ...at(""), [POLICY]: policy }, { ".skillset/skills/a/SKILL.md": undefined, ...at("strict/") });
  expect(report.findings).toMatchObject([{ after: { severity: "error" }, before: { severity: "warning" }, cause: "content", change: "changed" }]);
});

test("a condition with a fixed value shows a new value, and not a new line", async () => {
  const rules = (when: string, found: string, passes: string) => `version: 1
namespace: team
rules:
  team/short:
    subject: skill
    when: ${when}
    message: Keep it short
    examples:
      - { ${found}, expect: finding }
      - { ${passes}, expect: pass }
`;
  const uses = "version: 1\npackages:\n  team: ./lint/team\nrules:\n  team/short: warning\n";
  const long = await compare({ ...skill("a", "Body.\n".repeat(6)), [POLICY]: uses, [PACKAGE]: rules("{ fact: bodyLines, phase: source, gt: 5 }", "facts: { bodyLines: 6 }", "facts: { bodyLines: 5 }") }, skill("a", "Body.\n".repeat(10)));
  expect(long).toMatchObject({ findings: [{ cause: "content", change: "changed" }], unchanged: 0 });
  const noted = rules("{ heading: Notes, phase: source }", 'body: "## Notes"', 'body: "## Usage"');
  const moved = await compare({ ...skill("a", "## Notes"), [POLICY]: uses, [PACKAGE]: noted }, skill("a", "More.\n\n## Notes"));
  expect(moved).toMatchObject({ findings: [], unchanged: 1 });
});

test("a finding that reaches another target with the same value has changed", async () => {
  const DISCOVERY = "plugin/discovery-budget";
  const files = { ...plugin(2), [POLICY]: policyOf(`  ${DISCOVERY}: { max: 1 }\n`) };
  const report = await compare({ ...files, "skillset.yaml": "compile:\n  targets: [claude]\n" }, { "skillset.yaml": "compile:\n  targets: [claude, codex]\n" });
  expect(report).toMatchObject({
    findings: [{ after: { targets: ["claude", "codex"] }, before: { targets: ["claude"] }, cause: "content", change: "changed", ruleId: DISCOVERY }],
    unchanged: 0,
  });
  expect(report.findings[0]?.after?.actual).toBe(report.findings[0]?.before?.actual);
});

describe("the policy", () => {
  const team = (name: string, max: number, examples: string): string => `version: 1
namespace: team
rules:
  team/${name}:
    subject: skill
    count: descriptionCharacters
    max: ${max}
    message: Keep the description short
    examples:
${examples}`;
  const example = (length: number, expected: string, name: string) => `      - { name: ${name}, facts: { descriptionCharacters: ${length} }, expect: ${expected} }\n`;
  const counting = (subject: string, name: string, fact: string) => `version: 1
namespace: team
rules:
  team/${name}:
    subject: ${subject}
    count: ${fact}
    max: 100
    message: Keep it short
    examples:
      - { facts: { ${fact}: 500 }, expect: finding }
      - { facts: { ${fact}: 100 }, expect: pass }
`;
  const uses = (name: string) => `version: 1\npackages:\n  team: ./lint/team\nrules:\n  team/${name}: warning\n`;

  test("shows the example that a replacement with as many rules and findings drops", async () => {
    const report = await compare({
      ...skill("a", "Short."),
      [PACKAGE]: team("brief", 100, example(500, "finding", "far-over") + example(101, "finding", "just-over") + example(100, "pass", "at-the-limit")),
      [POLICY]: uses("brief"),
    }, {
      [PACKAGE]: team("concise", 200, example(500, "finding", "far-over") + example(150, "pass", "short")),
      [POLICY]: uses("concise"),
    });
    expect(totals(report)).toEqual([0, 0, 0, 0]);
    expect(report.findings).toEqual([]);
    expect(report.examples).toMatchObject([
      { name: "far-over", reportedBy: ["team/concise"], ruleId: "team/brief", state: "kept" },
      { index: 1, name: "just-over", reportedBy: [], state: "dropped" },
    ]);
    expect(report.policyChanges.map(({ kinds, ruleId }) => [ruleId, kinds])).toEqual([["team/brief", ["removed"]], ["team/concise", ["added"]]]);
    expect(report.weaker).toBe(true);
  });

  test("that turns a rule off everywhere, or tightens one, is told apart", async () => {
    const report = await compare({ ...skill("a"), [POLICY]: policyOf(`  ${BODY}: { max: 500 }\n`) }, { [POLICY]: policyOf(`  ${BODY}: { max: 100 }\n  skill/body-lines: off\n`) });
    expect(report.policyChanges.map(({ effect, kinds, ruleId }) => [ruleId, effect, kinds])).toEqual([
      [BODY, "stronger", ["limit-decreased"]],
      ["skill/body-lines", "weaker", ["turned-off"]],
    ]);
    expect(report.findings).toMatchObject([{ cause: "policy", change: "added" }]);
  });

  test("shows an override for a path that no unit has yet", async () => {
    const report = await compare({ ...skill("a"), [POLICY]: policyOf(`  ${BODY}: { max: 500 }\n`) }, {
      [POLICY]: policyOf(`  ${BODY}: { max: 500 }\n`, `overrides:\n  - files: [".skillset/skills/later/**"]\n    rules:\n      ${BODY}: off\n`),
    });
    expect(report.policyChanges).toMatchObject([{ effect: "unclear", kinds: ["other-paths"], ruleId: BODY, units: [] }]);
  });

  const scoped = (severities: readonly string[]): string => `version: 1\npackages:\n  team: ./lint/team\nrules:\n  team/brief: off\noverrides:\n${
    severities.map((severity) => `  - files: [".skillset/skills/later/**"]\n    rules:\n      team/brief: ${severity}\n`).join("")
  }`;
  const brief = { [PACKAGE]: team("brief", 100, example(500, "finding", "far-over") + example(100, "pass", "at-the-limit")) };

  test("that only cleans up an override another one replaced drops no example", async () => {
    const report = await compare({ ...skill("a", "Short."), ...brief, [POLICY]: scoped(["warning", "off"]) }, { [POLICY]: scoped(["off"]) });
    expect(report).toMatchObject({ examples: [], weaker: false });
  });

  test("can't show an example as dropped or kept when only an override decides", async () => {
    const files = { ...skill("a", "Short."), ...brief };
    const dropped = await compare({ ...files, [POLICY]: scoped(["warning"]) }, { [POLICY]: scoped(["off"]) });
    expect(dropped).toMatchObject({ examples: [{ ruleId: "team/brief", state: "unknown" }], weaker: false });
    expect(dropped.examples[0]?.reason).toContain("override");
    const same = await compare({ ...files, [POLICY]: scoped(["warning"]) }, skill("b"));
    expect(same).toMatchObject({ examples: [{ reportedBy: ["team/brief"], state: "kept" }], weaker: false });
  });

  test("with a rewritten rule isn't weaker for a larger limit alone", async () => {
    const either = team("brief", 200, example(500, "finding", "far-over") + example(100, "pass", "at-the-limit"))
      .replace("count: descriptionCharacters", "when: { any: [{ fact: descriptionCharacters, phase: source, gt: max }, { fact: descriptionCharacters, phase: source, gt: 100 }] }");
    const report = await compare({ ...skill("a", "Short."), ...brief, [POLICY]: uses("brief") }, { [PACKAGE]: either });
    expect(report.policyChanges).toMatchObject([{ effect: "unclear", kinds: ["rewritten", "limit-increased"], ruleId: "team/brief" }]);
    expect(report).toMatchObject({ examples: [{ state: "kept" }], weaker: false });
  });

  test("drops the examples of a rule that judges another kind of unit now", async () => {
    const report = await compare({ ...skill("a", "Short."), [POLICY]: uses("brief"), [PACKAGE]: counting("skill", "brief", "discoveryCharacters") }, { [PACKAGE]: counting("plugin", "brief", "discoveryCharacters") });
    expect(report).toMatchObject({ examples: [{ reportedBy: [], ruleId: "team/brief", state: "dropped" }], weaker: true });
  });

  test("keeps an example that a rule reports now and couldn't judge before", async () => {
    const other = (fact: string) => counting("skill", "other", fact).slice(counting("skill", "other", fact).indexOf("  team/other"));
    const both = "version: 1\npackages:\n  team: ./lint/team\nrules:\n  team/other: warning\n";
    const files = { ...skill("a", "Short."), [POLICY]: `${both}  team/brief: warning\n`, [PACKAGE]: `${counting("skill", "brief", "descriptionCharacters")}${other("bodyCharacters")}` };
    const kept = await compare(files, { [PACKAGE]: counting("skill", "other", "descriptionCharacters"), [POLICY]: both });
    expect(kept.examples).toMatchObject([{ reportedBy: ["team/other"], ruleId: "team/brief", state: "kept" }, { ruleId: "team/other" }]);
    // The same rule that can't judge it either time doesn't hide the drop.
    const dropped = await compare(files, { [PACKAGE]: counting("skill", "other", "bodyCharacters"), [POLICY]: both });
    expect(dropped.examples).toMatchObject([{ ruleId: "team/brief", state: "dropped" }, { ruleId: "team/other", state: "kept" }]);
  });

  test("that can't be resolved leaves its runs unsupported, and claims nothing", async () => {
    const report = await compare({ ...skill("a"), [POLICY]: "version: 1\npackages:\n  acme: { name: \"@acme/lint\", version: 1.0.0 }\nrules: {}\n" }, { [POLICY]: policyOf(`  ${BODY}: { max: 100 }\n`) });
    expect(report.runs.map(({ content, policy, state }) => [content, policy, state])).toEqual([
      ["before", "before", "unsupported"],
      ["after", "before", "unsupported"],
      ["before", "after", "complete"],
      ["after", "after", "complete"],
    ]);
    // Read first, because a matcher in toMatchObject replaces the value that it matches.
    const { reason } = report.before.policy;
    expect(reason).toContain(POLICY);
    expect(reason).not.toContain("skillset-lint-snapshot-");
    expect(report).toMatchObject({ before: { policy: { state: "unsupported" }, state: "loaded" }, findings: [], policyChanges: [], status: "incomplete" });
    expect(report).not.toHaveProperty("weaker");
    expect(report).not.toHaveProperty("unchanged");
  });
});

test("a revision that isn't there, or doesn't load, is incomplete", async () => {
  const root = await repository({ ...WORKSPACE, ...skill("a") });
  commit(root, "first");
  const left = await tempEntriesLeftBy("skillset-lint-snapshot-", async () => {
    const report = await compareLintRevisions(root, { after: "first", before: "never-made" });
    expect(report).toMatchObject({ after: { policy: { state: "default" }, state: "loaded" }, before: { policy: { state: "unavailable" }, state: "missing" }, status: "incomplete" });
  });
  expect(left.leftovers).toEqual([]);
  await write(root, { ".skillset/skills/a/SKILL.md": "---\nname: [\n---\n\nBody.\n" });
  commit(root, "broken");
  const report = await compareLintRevisions(root, { after: "broken", before: "first" });
  expect(report.after).toMatchObject({ reason: expect.stringContaining("SKILL.md"), state: "unusable" });
  expect(report.runs.map(({ state }) => state)).toEqual(["complete", "unsupported", "complete", "unsupported"]);
});

test("the same two commits always give the same report", async () => {
  const root = await repository({ ...WORKSPACE, ...skill("a"), [POLICY]: policyOf(`  ${BODY}: { max: 100 }\n`) });
  commit(root, "one");
  await write(root, skill("b"));
  commit(root, "two");
  const request = { after: "two", before: "one" };
  expect(JSON.stringify(await compareLintRevisions(root, request))).toBe(JSON.stringify(await compareLintRevisions(root, request)));
});
