import { describe, expect, spyOn, test } from "bun:test";
import { lstat, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { LintDraftMatch, LintDraftReport } from "@skillset/schema";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { lintAdoptionLockPath } from "../lint-adoption-lock";
import { previewLintDraft, type LintDraftRequest, type LintDraftTestHooks } from "../lint-draft";
import { lintWorkspace } from "../lint-operation";
import { loadLintPolicy } from "../lint-policy-files";
import { loadBuildGraph } from "../resolver";
import {
  ALPHA_READERS,
  BETA_READERS,
  describedIn,
  DRAFT,
  DRAFT_PATH,
  PACKAGE_PATH,
  pathOf,
  POLICY,
  POLICY_PATH,
  STRICT_BETA_PACKAGE,
  UNRENDERABLE,
  WORKSPACE,
  WRONG_PACKAGE,
} from "./lint-draft-fixture";

const DESCRIPTION = "skill/description-budget";
const ALL = [DESCRIPTION, "markers/alpha", "markers/beta"];

async function workspace(files: Readonly<Record<string, string | undefined>> = WORKSPACE): Promise<string> {
  const root = await createTestFixtureRoot("lint-draft-");
  await put(root, files);
  return root;
}

async function put(root: string, files: Readonly<Record<string, string | undefined>>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    if (content === undefined) continue;
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
}

/** Every entry under the root with its bytes, to show that nothing was written, moved or left behind. */
async function tree(root: string, at = ""): Promise<Record<string, string>> {
  const entries: Record<string, string> = {};
  for (const entry of (await readdir(join(root, at), { withFileTypes: true })).toSorted((a, b) => a.name < b.name ? -1 : 1)) {
    const path = join(at, entry.name);
    if (entry.isDirectory()) Object.assign(entries, { [`${path}/`]: "" }, await tree(root, path));
    else entries[path] = `${(await lstat(join(root, path))).mtimeMs} ${await readFile(join(root, path), "utf8")}`;
  }
  return entries;
}

const trial = async (root: string, request: Partial<LintDraftRequest> = {}, hooks?: LintDraftTestHooks): Promise<LintDraftReport> =>
  previewLintDraft(await loadBuildGraph(root), { draftPath: DRAFT_PATH, ...request }, hooks);

const adopt = async (root: string, rules: readonly string[], reviewed?: string, hooks?: LintDraftTestHooks) =>
  trial(root, { adopt: { reviewed: reviewed ?? (await trial(root, { rules })).digest }, rules }, hooks);

const sourcesOf = (matches: readonly LintDraftMatch[], ruleId: string): string[] =>
  matches.filter(({ finding }) => finding.ruleId === ruleId).flatMap(({ sources }) => sources).toSorted();

const policy = (root: string) => readFile(join(root, POLICY_PATH), "utf8");

describe("preview of a draft", () => {
  test("a description limit that moves from 500 to 300 shows both sides and what the change adds", async () => {
    const root = await workspace();
    const report = await trial(root, { rules: [DESCRIPTION] });

    expect(report.status).toBe("ready");
    expect(report.comparison.complete).toBe(true);
    expect(sourcesOf(report.baseline.matches, DESCRIPTION)).toEqual([pathOf("plain")]);
    expect(sourcesOf(report.current.matches, DESCRIPTION)).toEqual([pathOf("a1"), pathOf("b1"), pathOf("plain")]);
    expect(sourcesOf(report.comparison.added, DESCRIPTION)).toEqual([pathOf("a1"), pathOf("b1")]);
    expect(report.comparison.removed).toEqual([]);
    expect(report.comparison.affectedSources).toEqual([
      { added: [DESCRIPTION], changed: [], path: pathOf("a1"), removed: [], unit: "skill:a1" },
      { added: [DESCRIPTION], changed: [], path: pathOf("b1"), removed: [], unit: "skill:b1" },
      // It was over the old limit too, and the limit it breaks is another one now.
      { added: [], changed: [DESCRIPTION], path: pathOf("plain"), removed: [], unit: "skill:plain" },
    ]);
    expect(report.draft.rules.find(({ ruleId }) => ruleId === DESCRIPTION)).toMatchObject({ selected: true, set: { max: 300 } });
    expect(report.draft.rules.filter(({ selected }) => selected).map(({ ruleId }) => ruleId)).toEqual([DESCRIPTION]);
    expect(report.policy).toEqual({
      activates: [],
      changes: [{ after: { max: 300 }, kind: "rule", ruleId: DESCRIPTION }],
      exists: true,
      path: POLICY_PATH,
    });
  });

  test("a limit that loosens shows the findings it removes", async () => {
    const root = await workspace({ ...WORKSPACE, [DRAFT_PATH]: "version: 1\nrules:\n  skill/description-budget: { max: 600 }\n" });
    const report = await trial(root);

    expect(report.comparison.added).toEqual([]);
    expect(sourcesOf(report.comparison.removed, DESCRIPTION)).toEqual([pathOf("plain")]);
    expect(report.comparison.affectedSources).toEqual([{ added: [], changed: [], path: pathOf("plain"), removed: [DESCRIPTION], unit: "skill:plain" }]);
  });

  test("each marker rule names exactly the skills that read its partial, with the includes behind each", async () => {
    const root = await workspace();
    const report = await trial(root);

    expect(sourcesOf(report.comparison.added, "markers/alpha")).toEqual(ALPHA_READERS.map(pathOf));
    expect(sourcesOf(report.comparison.added, "markers/beta")).toEqual(BETA_READERS.map(pathOf));
    expect(sourcesOf(report.current.matches, "markers/alpha")).toEqual(ALPHA_READERS.map(pathOf));
    expect(sourcesOf(report.current.matches, "markers/beta")).toEqual(BETA_READERS.map(pathOf));
    expect(sourcesOf(report.baseline.matches, "markers/alpha")).toEqual([]);

    const pathsOf = (name: string) => report.comparison.added.find(({ sources }) => sources.includes(pathOf(name)) && sources.length === 1
      && report.comparison.added.some(({ finding }) => finding.ruleId.startsWith("markers/")))
      && report.comparison.added.filter(({ finding, sources }) => finding.ruleId.startsWith("markers/") && sources.includes(pathOf(name)))
        .flatMap(({ expansionPaths }) => expansionPaths);
    expect(pathsOf("a1")).toEqual([[pathOf("a1"), ".skillset/shared/alpha.md"]]);
    expect(pathsOf("a5")).toEqual([[pathOf("a5"), ".skillset/shared/wrap.md", ".skillset/shared/alpha.md"]]);
    expect(pathsOf("b3")).toEqual([[pathOf("b3"), ".skillset/shared/beta.md"]]);
    // A finding about a description has no include behind it.
    expect(report.comparison.added.filter(({ finding }) => finding.ruleId === DESCRIPTION).flatMap(({ expansionPaths }) => expansionPaths)).toEqual([]);
  });

  test("shows what each example expected and what it got", async () => {
    const root = await workspace();
    const report = await trial(root);

    expect(report.examples).toHaveLength(4);
    expect(report.examples.every(({ actual, expect: expected, problem }) => actual === expected && problem === undefined)).toBe(true);
    expect(report.examples.map(({ ruleId }) => ruleId)).toEqual(["markers/alpha", "markers/alpha", "markers/beta", "markers/beta"]);
    expect(report.blocked).toEqual([]);
  });

  test("writes nothing and calls nothing", async () => {
    const root = await workspace();
    const before = await tree(root);
    const fetched = spyOn(globalThis, "fetch");
    try {
      await trial(root);
      await trial(root, { rules: [DESCRIPTION] });
      expect(fetched).not.toHaveBeenCalled();
    } finally {
      fetched.mockRestore();
    }
    expect(await tree(root)).toEqual(before);
  });

  test("a workspace with no policy file previews the one adoption would create", async () => {
    const root = await workspace({ ...WORKSPACE, [POLICY_PATH]: undefined });
    const report = await trial(root, { rules: [DESCRIPTION] });

    expect(report.policy).toMatchObject({ exists: false, path: POLICY_PATH });
    expect(sourcesOf(report.comparison.added, DESCRIPTION)).toEqual([pathOf("a1"), pathOf("b1")]);
    expect(await readdir(root)).not.toContain(POLICY_PATH);
  });

  test("the digest is the same for the same inputs, in any checkout", async () => {
    const [one, two] = [await workspace(), await workspace()];
    const first = await trial(one);

    expect(first.digest).toMatch(/^sha256:[0-9a-f]{64}$/u);
    expect((await trial(one)).digest).toBe(first.digest);
    expect((await trial(two)).digest).toBe(first.digest);
    expect((await trial(one, { rules: ALL })).digest).toBe(first.digest);
    expect((await trial(one, { rules: [DESCRIPTION] })).digest).not.toBe(first.digest);
  });
});

describe("rules that a new package turns on", () => {
  test("are listed with their setting when nobody selected them, with findings or without", async () => {
    // No skill reads the beta partial, so nothing but the list can say that the rule comes on.
    const root = await workspace({
      ...WORKSPACE,
      ...Object.fromEntries(BETA_READERS.map((name) => [pathOf(name), `---\nname: ${name}\ndescription: Use ${name}.\n---\n\nBody.\n`])),
      [PACKAGE_PATH]: STRICT_BETA_PACKAGE,
    });
    const report = await trial(root, { rules: ["markers/alpha"] });

    expect(report.comparison.added.some(({ finding }) => finding.ruleId === "markers/beta")).toBe(false);
    expect(report.policy.activates).toEqual([{
      ruleId: "markers/beta",
      setting: { origins: { severity: { kind: "package", namespace: "markers", path: "lint/markers" } }, severity: "error" },
    }]);
    await adopt(root, ["markers/alpha"], report.digest);
    // Adoption writes no entry for it, and it is on.
    expect(await policy(root)).not.toContain("markers/beta");
    expect((await trial(root, { rules: ["markers/alpha"] })).policy.activates).toEqual([]);
  });

  test("leave out a rule that is off by default, a selected one, and every rule when no package is declared", async () => {
    const root = await workspace({ ...WORKSPACE, [PACKAGE_PATH]: STRICT_BETA_PACKAGE.replace("severity: error", "severity: off") });
    expect((await trial(root, { rules: ["markers/alpha"] })).policy.activates).toEqual([]);
    expect((await trial(root, { rules: ["markers/beta"] })).policy.activates.map(({ ruleId }) => ruleId)).toEqual(["markers/alpha"]);
    expect((await trial(root)).policy.activates).toEqual([]);
    expect((await trial(root, { rules: [DESCRIPTION] })).policy.activates).toEqual([]);
  });
});

describe("the includes behind a finding", () => {
  const chainsFor = async (body: string, rule = "markers/alpha", files: Readonly<Record<string, string>> = {}) => {
    const root = await workspace({ ...WORKSPACE, ...files, [pathOf("short")]: `---\nname: short\ndescription: Use short.\n---\n\n${body}\n` });
    const report = await trial(root);
    const found = report.current.matches.find(({ finding, sources }) => finding.ruleId === rule && sources.includes(pathOf("short")));
    if (found === undefined) throw new Error(`${rule} reports nothing for the skill`);
    const { expansionPaths, possiblePaths } = found;
    return { expansionPaths, possiblePaths };
  };
  const [ALPHA, BETA, WRAP] = [".skillset/shared/alpha.md", ".skillset/shared/beta.md", ".skillset/shared/wrap.md"];
  const both = "{{> shared:wrap.md}}\n\n{{> shared:beta.md}}";

  test("are only those that have the heading, when a skill has two chains", async () => {
    expect(await chainsFor(both)).toEqual({ expansionPaths: [[pathOf("short"), WRAP, ALPHA]], possiblePaths: undefined });
    expect(await chainsFor(both, "markers/beta")).toEqual({ expansionPaths: [[pathOf("short"), BETA]], possiblePaths: undefined });
  });

  test("are none when the skill writes the heading itself", async () => {
    expect(await chainsFor("## Alpha Marker\n\n{{> shared:beta.md}}")).toEqual({ expansionPaths: [], possiblePaths: undefined });
  });

  test("are only possible when a quote or a variable hides which one it is", async () => {
    // The skill has the heading, and so does a file that it quotes.
    expect(await chainsFor("## Alpha Marker\n\n> {{> shared:alpha.md}}\n\n{{> shared:beta.md}}"))
      .toEqual({ expansionPaths: [], possiblePaths: [[pathOf("short"), ALPHA], [pathOf("short"), BETA]] });
    // The file's own text has a variable where the heading should be.
    const packaged = WORKSPACE[PACKAGE_PATH]?.replaceAll("Alpha Marker", "short") ?? "";
    expect(await chainsFor(both, "markers/alpha", { ".skillset/shared/alpha.md": "## {{this.name}}\n", [PACKAGE_PATH]: packaged }))
      .toEqual({ expansionPaths: [], possiblePaths: [[pathOf("short"), BETA], [pathOf("short"), WRAP, ALPHA]] });
  });

  test("are also possible for the copies of a heading that no file has as written", async () => {
    const packaged = WORKSPACE[PACKAGE_PATH]?.replaceAll("Alpha Marker", "short") ?? "";
    const files = { ".skillset/shared/alpha.md": "## short\n", ".skillset/shared/beta.md": "## {{this.name}}\n", [PACKAGE_PATH]: packaged };
    expect(await chainsFor(both, "markers/alpha", files))
      .toEqual({ expansionPaths: [[pathOf("short"), WRAP, ALPHA]], possiblePaths: [[pathOf("short"), BETA]] });
    // The skill writes one of the two itself.
    expect(await chainsFor("## short\n\n{{> shared:beta.md}}", "markers/alpha", files))
      .toEqual({ expansionPaths: [], possiblePaths: [[pathOf("short"), BETA]] });
  });

  test("are only those that have the heading, when a file that leads to it is included twice", async () => {
    expect(await chainsFor(`{{> shared:wrap.md}}\n\n${both}`)).toEqual({ expansionPaths: [[pathOf("short"), WRAP, ALPHA]], possiblePaths: undefined });
  });

  test("are all of them for the size of the body, and none for a description", async () => {
    const draft = "version: 1\nrules:\n  skill/body-characters: { max: 40 }\n  skill/duplicate-description: warning\n";
    const all = { expansionPaths: [[pathOf("short"), BETA], [pathOf("short"), WRAP, ALPHA]], possiblePaths: undefined };
    expect(await chainsFor(both, "skill/body-characters", { [DRAFT_PATH]: draft })).toEqual(all);
    const same = `---\nname: a1\ndescription: Use short.\n---\n\nBody.\n`;
    expect(await chainsFor(both, "skill/duplicate-description", { [DRAFT_PATH]: draft, [pathOf("a1")]: same }))
      .toEqual({ expansionPaths: [], possiblePaths: undefined });
  });
});

describe("a rule that judges nothing", () => {
  test("says why, and carries its coverage", async () => {
    const root = await workspace({ ...WORKSPACE, [DRAFT_PATH]: "version: 1\nrules:\n  workspace/grant-widened: error\n  plugin/skill-count: { max: 3 }\n  skill/body-lines: off\n  skill/description-budget: { max: 300 }\n" });
    const report = await trial(root);
    const why = Object.fromEntries(report.draft.rules.map(({ notJudged, ruleId }) => [ruleId, notJudged]));

    expect(why["workspace/grant-widened"]).toContain("compares access with an earlier commit");
    expect(why["plugin/skill-count"]).toBe("the workspace has nothing for it to judge");
    expect(why["skill/body-lines"]).toBe("the policy turns the rule off");
    expect(why[DESCRIPTION]).toBeUndefined();
    expect(report.current.coverage.map(({ evaluated, ruleId, state }) => [ruleId, state, evaluated])).toEqual([
      ["plugin/skill-count", "not-applicable", 0],
      ["skill/body-lines", "disabled", undefined],
      [DESCRIPTION, "ran", 11],
      ["workspace/grant-widened", "not-applicable", 0],
    ]);
  });
});

describe("a finding on both sides", () => {
  test("is changed when its severity is, and its source is affected", async () => {
    const root = await workspace({ ...WORKSPACE, [DRAFT_PATH]: "version: 1\nrules:\n  skill/description-budget: error\n" });
    const report = await trial(root);

    expect(report.comparison).toMatchObject({ added: [], removed: [], unchanged: [] });
    expect(report.comparison.changed.map(({ before, finding, sources }) => [sources, before.severity, finding.severity]))
      .toEqual([[[pathOf("plain")], "warning", "error"]]);
    expect(report.comparison.affectedSources).toEqual([{ added: [], changed: [DESCRIPTION], path: pathOf("plain"), removed: [], unit: "skill:plain" }]);
    expect([report.baseline.status, report.current.status]).toEqual(["passed", "blocked"]);
  });

  test("is unchanged when both are the same", async () => {
    const root = await workspace({ ...WORKSPACE, [DRAFT_PATH]: "version: 1\nrules:\n  skill/description-budget: warning\n" });
    const { comparison } = await trial(root);

    expect(comparison).toMatchObject({ added: [], affectedSources: [], changed: [], removed: [] });
    expect(sourcesOf(comparison.unchanged, DESCRIPTION)).toEqual([pathOf("plain")]);
  });
});

describe("a draft that can't be adopted as it is", () => {
  test("a wrong example is shown with what it expected and got, and blocks adoption", async () => {
    const root = await workspace({ ...WORKSPACE, [PACKAGE_PATH]: WRONG_PACKAGE });
    const report = await trial(root);

    expect(report.status).toBe("blocked");
    const wrong = report.examples.filter(({ problem }) => problem !== undefined);
    expect(wrong).toHaveLength(1);
    expect(wrong[0]).toMatchObject({ actual: "finding", expect: "pass", name: "wrong on purpose", ruleId: "markers/beta" });
    expect(report.blocked).toEqual([{ code: "wrong-example", message: wrong[0]?.problem ?? "" }]);
    // The preview still judges, so the person sees what the rule would do.
    expect(sourcesOf(report.comparison.added, "markers/beta")).toEqual(BETA_READERS.map(pathOf));

    const before = await tree(root);
    const adopted = await adopt(root, ["markers/beta"]);
    expect(adopted.adoption).toMatchObject({ state: "refused", written: [] });
    expect(adopted.adoption?.refusals.map(({ code }) => code)).toEqual(["wrong-example"]);
    expect(await tree(root)).toEqual(before);
  });

  test("a wrong example in a package blocks only the rules of that package", async () => {
    const root = await workspace({ ...WORKSPACE, [PACKAGE_PATH]: WRONG_PACKAGE });
    const report = await trial(root, { rules: [DESCRIPTION] });

    expect(report.status).toBe("ready");
    expect((await adopt(root, [DESCRIPTION])).adoption?.state).toBe("adopted");
  });

  test("examples come only from the draft's package when the policy has another with its namespace", async () => {
    const root = await workspace({
      ...WORKSPACE,
      "lint/other/skillset.lint-package.yaml": WORKSPACE[PACKAGE_PATH]?.replaceAll("name: with", "name: other with"),
      [PACKAGE_PATH]: WRONG_PACKAGE,
      [POLICY_PATH]: "version: 1\npackages:\n  markers: ./lint/other\n",
    });
    const report = await trial(root, { rules: [DESCRIPTION] });

    expect(report.examples).toHaveLength(5);
    expect(report.examples.filter(({ name }) => name?.startsWith("other"))).toEqual([]);
    expect(report.examples.filter(({ problem }) => problem !== undefined).map(({ name }) => name)).toEqual(["wrong on purpose"]);
    expect(report.status).toBe("ready");
  });

  test("a policy that isn't UTF-8 is refused, and keeps its bytes", async () => {
    const root = await workspace();
    const bytes = Buffer.concat([Buffer.from("# caf"), Buffer.from([0xe9]), Buffer.from("\nversion: 1\n")]);
    await writeFile(join(root, POLICY_PATH), bytes);

    await expect(trial(root, { rules: [DESCRIPTION] })).rejects.toThrow(`${POLICY_PATH} is not valid UTF-8`);
    expect(await readFile(join(root, POLICY_PATH))).toEqual(bytes);
  });

  test("a blank rules section is refused in the policy's own words", async () => {
    const root = await workspace({ ...WORKSPACE, [POLICY_PATH]: "version: 1\nrules:\n" });
    await expect(trial(root, { rules: [DESCRIPTION] })).rejects.toThrow("rules must be a mapping");
  });

  test("an incomplete baseline is said to be incomplete, and the difference is never called complete", async () => {
    const root = await workspace(UNRENDERABLE);
    const report = await trial(root);

    expect(report.status).toBe("incomplete");
    expect(report.baseline.status).toBe("incomplete");
    expect(report.baseline.incomplete.length).toBeGreaterThan(0);
    expect(report.comparison.complete).toBe(false);
    expect(report.blocked.map(({ code }) => code)).toEqual(["incomplete"]);
    for (const { renderFailure } of [report.baseline, report.current]) {
      expect(renderFailure).toMatchObject({ severity: "error" });
      expect(renderFailure?.message).toContain("missing.md");
    }

    const before = await tree(root);
    const adopted = await adopt(root, [DESCRIPTION]);
    expect(adopted.adoption).toMatchObject({ state: "refused", written: [] });
    expect(await tree(root)).toEqual(before);
  });

  test.each([
    ["a rule the draft does not set", { rules: ["skill/body-lines"] }, "does not set skill/body-lines"],
    ["a draft outside the workspace", { draftPath: "../elsewhere.yaml" }, "outside the workspace"],
    ["a draft that is missing", { draftPath: "drafts/none.yaml" }, "does not exist"],
  ])("refuses %s", async (_name, request, message) => {
    const root = await workspace();
    await expect(trial(root, request)).rejects.toThrow(message);
  });

  test.each([
    ["extends", "version: 1\nextends: [./other.yaml]\nrules:\n  skill/body-lines: off\n"],
    ["overrides", "version: 1\nrules:\n  skill/body-lines: off\noverrides:\n  - files: [a/]\n    rules: { skill/body-lines: off }\n"],
    ["no rule", "version: 1\nrules: {}\n"],
    ["an unknown rule", "version: 1\nrules:\n  markers/gamma: error\n"],
  ])("refuses a draft with %s", async (_name, draft) => {
    const root = await workspace({ ...WORKSPACE, [DRAFT_PATH]: draft });
    await expect(trial(root)).rejects.toThrow(/^skillset: lint draft: drafts\/tighten\.yaml: /u);
  });
});

describe("adoption", () => {
  test("writes only the selected rules and leaves every other byte of the policy alone", async () => {
    const root = await workspace();
    const rules = [DESCRIPTION, "markers/alpha"];
    const preview = await trial(root, { rules });
    const before = await tree(root);
    const adopted = await adopt(root, rules, preview.digest);

    const markers = { namespace: "markers", path: "lint/markers" };
    expect(adopted.adoption).toEqual({
      refusals: [],
      state: "adopted",
      undo: {
        created: false,
        file: POLICY_PATH,
        note: expect.stringContaining("If a rules or packages section is left with no entry, remove its key too or write {} after it, because a policy can't have a blank one."),
        steps: [
          { action: "remove", entry: "packages.markers", origin: { draft: DRAFT_PATH, package: markers }, wrote: "./lint/markers" },
          { action: "remove", entry: "rules.markers/alpha", origin: { draft: DRAFT_PATH, package: markers }, wrote: { severity: "warning" } },
          { action: "remove", entry: `rules.${DESCRIPTION}`, origin: { draft: DRAFT_PATH }, wrote: { max: 300 } },
        ],
      },
      written: [POLICY_PATH],
    });
    expect(adopted.digest).toBe(preview.digest);
    expect(await policy(root)).toBe(`# The team's policy.
version: 1
rules:
  # Evals come later.
  eval/skill-coverage: off   # not yet
  skill/body-lines: { max: 400 }
  markers/alpha: warning
  skill/description-budget: { max: 300 }

overrides:
  - files: [.skillset/skills/plain/]
    rules:
      skill/body-lines: off
packages:
  markers: ./lint/markers
`);
    expect((await policy(root))).not.toContain("markers/beta");
    const after = await tree(root);
    expect(Object.keys(after)).toEqual(Object.keys(before));
    expect(Object.keys(after).filter((path) => after[path] !== before[path])).toEqual([POLICY_PATH]);
  });

  test("a lint run after adoption reports what the preview said it would", async () => {
    const root = await workspace();
    const preview = await trial(root);
    await adopt(root, ALL, preview.digest);

    const graph = await loadBuildGraph(root);
    const resolved = await loadLintPolicy(graph.rootPath);
    const report = await lintWorkspace(graph, resolved === undefined ? {} : { policy: resolved });
    const selected = report.findings.filter(({ ruleId }) => ALL.includes(ruleId));
    expect(selected).toEqual(preview.current.matches.map(({ finding }) => finding));
    expect(report.summary).toEqual(preview.current.summary);
    expect(report.status).toBe(preview.current.status);
  });

  test("a second adoption writes nothing", async () => {
    const root = await workspace();
    const preview = await trial(root, { rules: ALL });
    await adopt(root, ALL, preview.digest);
    const before = await tree(root);

    for (const reviewed of [preview.digest, undefined, "sha256:other"]) {
      const again = await trial(root, { adopt: { reviewed }, rules: ALL });
      expect(again.adoption).toEqual({ refusals: [], state: "unchanged", written: [] });
      expect(again.policy.changes).toEqual([]);
      expect(again.comparison).toMatchObject({ added: [], removed: [] });
    }
    expect(await tree(root)).toEqual(before);
  });

  test.each([
    ["the draft", { [DRAFT_PATH]: DRAFT.replace("max: 300", "max: 250") }],
    ["a skill that a rule judges", { [pathOf("short")]: `---\nname: short\ndescription: ${describedIn(310)}\n---\n\nBody.\n` }],
    ["a skill that no finding names", { [pathOf("short")]: "---\nname: short\ndescription: Use short now.\n---\n\nBody.\n" }],
    ["a shared file", { ".skillset/shared/beta.md": "## Beta Marker\n\nOther text.\n" }],
    ["the policy", { [POLICY_PATH]: POLICY.replace("max: 400", "max: 380") }],
    ["the package", { [PACKAGE_PATH]: WORKSPACE[PACKAGE_PATH]?.replace("carries the beta", "has the beta") }],
  ])("refuses when %s changed after the review", async (_name, change) => {
    const root = await workspace();
    const { digest } = await trial(root, { rules: ALL });
    await put(root, change);
    const before = await tree(root);

    const adopted = await adopt(root, ALL, digest);
    expect(adopted.adoption).toMatchObject({ state: "refused", written: [] });
    expect(adopted.adoption?.refusals.map(({ code }) => code)).toEqual(["stale"]);
    expect(adopted.digest).not.toBe(digest);
    expect(await tree(root)).toEqual(before);
  });

  test("refuses a digest reviewed for a different selection, and a missing digest", async () => {
    const root = await workspace();
    const { digest } = await trial(root);
    const before = await tree(root);

    expect((await adopt(root, [DESCRIPTION], digest)).adoption?.refusals.map(({ code }) => code)).toEqual(["stale"]);
    const unreviewed = await trial(root, { adopt: { reviewed: undefined }, rules: [DESCRIPTION] });
    expect(unreviewed.adoption?.refusals.map(({ code }) => code)).toEqual(["not-reviewed"]);
    await expect(trial(root, { adopt: { reviewed: digest } })).rejects.toThrow("name each one");
    expect(await tree(root)).toEqual(before);
  });

  test("merges with the options a rule already has, and replaces a setting in place", async () => {
    const root = await workspace({
      ...WORKSPACE,
      [POLICY_PATH]: "version: 1\nrules:\n  skill/description-budget: { max: 500, severity: error } # strict\n  skill/body-lines: off\n",
    });
    await adopt(root, [DESCRIPTION]);

    expect(await policy(root)).toBe("version: 1\nrules:\n  skill/description-budget: { severity: error, max: 300 } # strict\n  skill/body-lines: off\n");
  });

  test("says how to undo each entry, and following it by hand puts the policy back", async () => {
    const original = "version: 1\nrules:\n  skill/description-budget: { max: 500 } # ours\n  skill/body-lines: off\n";
    const root = await workspace({ ...WORKSPACE, [POLICY_PATH]: original });
    const adopted = await adopt(root, [DESCRIPTION, "markers/beta"]);
    const undo = adopted.adoption?.undo;

    expect(undo?.steps.map(({ action, entry, restore }) => ({ action, entry, restore }))).toEqual([
      { action: "remove", entry: "packages.markers", restore: undefined },
      { action: "remove", entry: "rules.markers/beta", restore: undefined },
      { action: "restore", entry: `rules.${DESCRIPTION}`, restore: { max: 500 } },
    ]);
    // Do exactly what the steps say, with a text editor's means: drop a line, or put a value back.
    let text = await policy(root);
    expect(text).not.toBe(original);
    text = text.replace(/^packages:\n {2}markers: .*\n/mu, "").replace(/^ {2}markers\/beta: .*\n/mu, "").replace("{ max: 300 }", "{ max: 500 }");
    expect(text).toBe(original);
    // A refusal and a repeat write nothing, so they have nothing to undo.
    expect((await adopt(root, [DESCRIPTION, "markers/beta"])).adoption).toEqual({ refusals: [], state: "unchanged", written: [] });
    expect((await adopt(root, [DESCRIPTION], "sha256:stale")).adoption?.undo).toBeUndefined();
  });

  test("the undo note is right about a section with no entry", async () => {
    const load = async (text: string) => loadLintPolicy(await workspace({ [POLICY_PATH]: text }));
    for (const section of ["rules", "packages"]) {
      expect(await load(`version: 1\n${section}: {}\n`)).toBeDefined();
      await expect(load(`version: 1\n${section}:\n`)).rejects.toThrow(`${section} must be a mapping`);
    }
  });

  test("creates the policy file when the workspace has none", async () => {
    const root = await workspace({ ...WORKSPACE, [POLICY_PATH]: undefined });
    const adopted = await adopt(root, ["markers/beta"]);

    expect(adopted.adoption?.written).toEqual([POLICY_PATH]);
    expect(adopted.adoption?.undo).toMatchObject({ created: true, file: POLICY_PATH, note: `Adoption created ${POLICY_PATH}, so deleting the file reverses all of it.` });
    expect(await policy(root)).toBe("version: 1\npackages:\n  markers: ./lint/markers\nrules:\n  markers/beta: error\n");
  });

  test("edits a JSON policy in place", async () => {
    const json = `{\n  "version": 1,\n  "rules": {\n    "skill/body-lines": { "max": 400 }\n  }\n}\n`;
    const root = await workspace({ ...WORKSPACE, [POLICY_PATH]: undefined, "skillset.lint.json": json });
    const adopted = await adopt(root, [DESCRIPTION]);

    expect(adopted.adoption?.written).toEqual(["skillset.lint.json"]);
    const text = await readFile(join(root, "skillset.lint.json"), "utf8");
    expect(text).toBe(`{\n  "version": 1,\n  "rules": {\n    "skill/body-lines": { "max": 400 },\n    "skill/description-budget": { "max": 300 }\n  }\n}\n`);
    expect(await readdir(root)).not.toContain(POLICY_PATH);
  });

  test.each([
    ["rules written on one line", "version: 1\nrules: { skill/body-lines: off }\n"],
    ["a comment inside the setting it replaces", "version: 1\nrules:\n  skill/description-budget:\n    # agreed in review\n    max: 500\n"],
  ])("refuses a policy with %s instead of rewriting it", async (_name, text) => {
    const root = await workspace({ ...WORKSPACE, [POLICY_PATH]: text });
    const before = await tree(root);

    await expect(trial(root, { rules: [DESCRIPTION] })).rejects.toThrow("can't be edited without rewriting it");
    expect(await tree(root)).toEqual(before);
  });

  test("refuses a namespace that the policy already gives to another package", async () => {
    const root = await workspace({
      ...WORKSPACE,
      "lint/other/skillset.lint-package.yaml": WORKSPACE[PACKAGE_PATH],
      [POLICY_PATH]: "version: 1\npackages:\n  markers: ./lint/other\n",
    });
    const before = await tree(root);

    await expect(trial(root, { rules: ["markers/alpha"] })).rejects.toThrow("markers");
    expect(await tree(root)).toEqual(before);
  });

  test("leaves the policy and no temporary file when the policy changes during the write", async () => {
    const root = await workspace();
    const changed = POLICY.replace("max: 400", "max: 390");
    const { digest } = await trial(root, { rules: [DESCRIPTION] });

    await expect(adopt(root, [DESCRIPTION], digest, { beforeWrite: () => writeFile(join(root, POLICY_PATH), changed) }))
      .rejects.toThrow("changed during the adoption");
    expect(await policy(root)).toBe(changed);
    expect((await readdir(root)).toSorted()).toEqual([".skillset", "drafts", "lint", POLICY_PATH, "skillset.yaml"].toSorted());
  });

  const BASE_PATH = "policies/base.yaml";
  const extending: Readonly<Record<string, string | undefined>> = { ...WORKSPACE, [BASE_PATH]: "version: 1\nrules:\n  skill/body-lines: { max: 300 }\n", [POLICY_PATH]: `extends: [./${BASE_PATH}]\n${POLICY}` };
  const PINNED_PATH = "node_modules/acme-rules/skillset.lint-package.yaml";
  const manifestOf = (version: string) => JSON.stringify({ name: "acme-rules", version });
  const pinned: Readonly<Record<string, string | undefined>> = {
    ...WORKSPACE,
    [DRAFT_PATH]: DRAFT.replace("../lint/markers", "{ name: acme-rules, version: 1.2.0 }"),
    "node_modules/acme-rules/package.json": manifestOf("1.2.0"),
    [PINNED_PATH]: WORKSPACE[PACKAGE_PATH],
  };

  test.each([
    ["a package", WORKSPACE, PACKAGE_PATH, STRICT_BETA_PACKAGE],
    ["a base policy", extending, BASE_PATH, "version: 1\nrules:\n  skill/body-lines: { max: 1, severity: error }\n"],
    ["the draft", WORKSPACE, DRAFT_PATH, DRAFT.replace("markers/alpha: warning", "markers/alpha: error")],
    ["a pinned package", pinned, PINNED_PATH, STRICT_BETA_PACKAGE],
    ["the version of a pinned package", pinned, "node_modules/acme-rules/package.json", manifestOf("1.3.0")],
    ["a second policy file, which was not there,", WORKSPACE, "skillset.lint.json", '{ "version": 1 }\n'],
  ])("refuses, writes nothing and leaves no temporary file when %s changes just before the write", async (_name, files, path, text) => {
    const root = await workspace(files);
    const { digest } = await trial(root, { rules: ["markers/alpha"] });
    let changed: Record<string, string> = {};
    const beforeWrite = async () => {
      await put(root, { [path]: text });
      changed = Object.fromEntries(Object.entries(await tree(root)).filter(([name]) => !name.includes(".tmp-")));
    };

    await expect(adopt(root, ["markers/alpha"], digest, { beforeWrite })).rejects.toThrow("changed during the adoption");
    expect(await policy(root)).toBe(files[POLICY_PATH] ?? "");
    expect(await tree(root)).toEqual(changed);
  });

  test("refuses when the link to a pinned package moves to another directory just before the write", async () => {
    const store = (name: string, text: string | undefined) => ({
      [`node_modules/.store/${name}/package.json`]: manifestOf("1.2.0"),
      [`node_modules/.store/${name}/skillset.lint-package.yaml`]: text,
    });
    const root = await workspace({
      ...WORKSPACE, [DRAFT_PATH]: pinned[DRAFT_PATH], ...store("one", WORKSPACE[PACKAGE_PATH]), ...store("two", STRICT_BETA_PACKAGE),
    });
    const link = join(root, "node_modules/acme-rules");
    await symlink(join(root, "node_modules/.store/one"), link);
    const { digest } = await trial(root, { rules: ["markers/alpha"] });

    await expect(adopt(root, ["markers/alpha"], digest, { beforeWrite: async () => {
      await rm(link);
      await symlink(join(root, "node_modules/.store/two"), link);
    } })).rejects.toThrow("changed during the adoption");
    expect(await policy(root)).toBe(POLICY);
    expect((await readdir(root)).filter((name) => name.includes(".tmp-"))).toEqual([]);
  });

  test("adopts a rule of a pinned package that did not change", async () => {
    const root = await workspace(pinned);
    expect((await adopt(root, ["markers/alpha"])).adoption?.state).toBe("adopted");
    expect(await policy(root)).toContain('  markers: { name: "acme-rules", version: "1.2.0" }\n');
  });

  test("adopts a rule of a package whose namespace every object has as a member", async () => {
    const renamed = (text = "") => text.replaceAll("markers/alpha", "constructor/alpha").replaceAll("markers/beta", "constructor/beta")
      .replace("namespace: markers", "namespace: constructor").replace("  markers:", "  constructor:");
    const root = await workspace({ ...WORKSPACE, [DRAFT_PATH]: renamed(DRAFT), [PACKAGE_PATH]: renamed(WORKSPACE[PACKAGE_PATH]) });
    expect((await adopt(root, ["constructor/alpha"])).adoption?.state).toBe("adopted");
    expect(await policy(root)).toContain("packages:\n  constructor: ./lint/markers\n");
  });

  test("refuses a policy file or a draft that is a link out of the workspace", async () => {
    const root = await workspace({ ...WORKSPACE, [POLICY_PATH]: undefined });
    const outside = await createTestFixtureRoot("lint-draft-outside-");
    await writeFile(join(outside, "policy.yaml"), POLICY);
    await writeFile(join(outside, "draft.yaml"), DRAFT);
    await symlink(join(outside, "policy.yaml"), join(root, POLICY_PATH));

    await expect(trial(root, { rules: [DESCRIPTION] })).rejects.toThrow();
    expect(await readFile(join(outside, "policy.yaml"), "utf8")).toBe(POLICY);

    await rm(join(root, POLICY_PATH));
    await symlink(join(outside, "draft.yaml"), join(root, "drafts/linked.yaml"));
    await expect(trial(root, { draftPath: "drafts/linked.yaml" })).rejects.toThrow();
  });
});

describe("two adoptions at once", () => {
  /** A lock as a process leaves it, last heard from a minute ago. */
  const leaveLock = async (root: string, pid: number): Promise<string> => {
    const lockPath = await lintAdoptionLockPath(root);
    const token = "a".repeat(32);
    const claim = join(lockPath, `claim-${token}`);
    await mkdir(claim, { recursive: true });
    await writeFile(join(claim, "owner.json"), JSON.stringify({ createdAt: Date.now() - 60_000, pid, ticket: 1, token }));
    return lockPath;
  };

  test("the second, in another process, waits for the first and refuses, so no rule is lost", async () => {
    const root = await workspace();
    const signals = await createTestFixtureRoot("lint-draft-signals-");
    const waiting = join(signals, "waiting");
    const { digest } = await trial(root, { rules: ["markers/alpha"] });
    const script = `
      import { previewLintDraft } from "./packages/core/src/lint-draft.ts";
      import { loadBuildGraph } from "./packages/core/src/resolver.ts";
      const { DIGEST, DRAFT, ROOT, RULE, WAITING } = process.env;
      const report = await previewLintDraft(await loadBuildGraph(ROOT), { adopt: { reviewed: DIGEST }, draftPath: DRAFT, rules: [RULE] },
        { lock: { onContention: async () => { await Bun.write(WAITING, ""); } } });
      console.log(report.adoption.state);
    `;
    const reviewed = (await trial(root, { rules: [DESCRIPTION] })).digest;
    let second: Promise<{ readonly exitCode: number; readonly stderr: string; readonly stdout: string }> | undefined;
    const first = await adopt(root, ["markers/alpha"], digest, { afterCheck: async () => {
      const child = Bun.spawn(["bun", "-e", script], {
        cwd: join(import.meta.dir, "../../../.."),
        env: { ...process.env, DIGEST: reviewed, DRAFT: DRAFT_PATH, ROOT: root, RULE: DESCRIPTION, WAITING: waiting },
        stderr: "pipe",
        stdout: "pipe",
      });
      let ended = false;
      second = Promise.all([child.exited, new Response(child.stderr).text(), new Response(child.stdout).text()])
        .then(([exitCode, stderr, stdout]) => ({ exitCode, stderr, stdout }))
        .finally(() => { ended = true; });
      // The first has checked and not written, until the second is waiting for it or has got past it.
      while (!ended && !(await Bun.file(waiting).exists())) await Bun.sleep(5);
    } });
    const result = await second;

    expect(first.adoption?.state).toBe("adopted");
    expect(result?.stdout).toBe("");
    expect(result?.stderr).toContain(`${POLICY_PATH} changed during the adoption; nothing was written`);
    expect(result?.exitCode).not.toBe(0);
    expect(await policy(root)).toContain("  markers/alpha: warning\n");
    expect(await policy(root)).not.toContain(DESCRIPTION);
    expect(await Bun.file(waiting).exists()).toBe(true);
    // A new review adopts the other rule beside the first.
    expect((await adopt(root, [DESCRIPTION])).adoption?.state).toBe("adopted");
    expect(await policy(root)).toContain("  markers/alpha: warning\n");
    expect(await policy(root)).toContain(`  ${DESCRIPTION}: { max: 300 }\n`);
  });

  test("a lock is outside the workspace, the same through a link, and gone after success and failure", async () => {
    const root = await workspace();
    const link = join(await createTestFixtureRoot("lint-draft-link-"), "linked");
    await symlink(root, link);
    const lockPath = await lintAdoptionLockPath(root);
    expect(await lintAdoptionLockPath(link)).toBe(lockPath);

    const names = Object.keys(await tree(root));
    let held = false;
    const beforeWrite = async () => {
      held = (await readdir(lockPath)).length === 1;
      expect(Object.keys(await tree(root)).filter((name) => !name.includes(".tmp-"))).toEqual(names);
      throw new Error("stopped");
    };
    const { digest } = await trial(root, { rules: [DESCRIPTION] });
    await expect(adopt(root, [DESCRIPTION], digest, { beforeWrite })).rejects.toThrow("stopped");
    expect(held).toBe(true);
    expect(await readdir(lockPath).catch(() => "gone")).toBe("gone");
    expect((await adopt(root, [DESCRIPTION], digest)).adoption?.state).toBe("adopted");
    expect(await readdir(lockPath).catch(() => "gone")).toBe("gone");
    expect(Object.keys(await tree(root))).toEqual(names);
  });

  test("takes over a lock that a process left when it was killed", async () => {
    const root = await workspace();
    const child = Bun.spawn(["bun", "-e", "setInterval(() => {}, 1000)"], { stderr: "ignore", stdout: "ignore" });
    child.kill("SIGKILL");
    await child.exited;
    const lockPath = await leaveLock(root, child.pid);

    expect((await adopt(root, [DESCRIPTION])).adoption?.state).toBe("adopted");
    expect(await readdir(lockPath).catch(() => "gone")).toBe("gone");
  });

  test("never takes a lock from a running process, and gives up with the reason", async () => {
    const root = await workspace();
    const lockPath = await leaveLock(root, process.pid);
    const before = await tree(root);
    const { digest } = await trial(root, { rules: [DESCRIPTION] });

    await expect(adopt(root, [DESCRIPTION], digest, { lock: { timeoutMs: 100 } }))
      .rejects.toThrow(`another adoption in this workspace has not finished after 0.1 seconds; nothing was written, so try again when it has, or remove ${lockPath}`);
    expect(await readdir(lockPath)).toEqual([`claim-${"a".repeat(32)}`]);
    expect(await tree(root)).toEqual(before);
  });
});
