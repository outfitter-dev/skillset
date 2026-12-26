import { describe, expect, test } from "bun:test";
import { mkdir, readdir, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { comparePolicies, rulesFor, settingFor, summarizePolicy } from "@skillset/lint";
import type { LintUnitSource } from "@skillset/schema";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { InputValidationError } from "../input-validation-error";
import { loadLintPolicy, policyFiles } from "../lint-policy-files";

const SHORT = "acme/short";
const RULE = {
  count: "bodyCharacters",
  examples: [{ expect: "pass", facts: { bodyCharacters: 10 } }, { expect: "finding", facts: { bodyCharacters: 11 } }],
  max: 10,
  message: "Too long",
  subject: "skill",
};
const PRESETS = {
  "acme/base": { rules: { [SHORT]: { max: 5 }, "skill/body-lines": { max: 40 } } },
  "acme/left": { extends: ["acme/base"], rules: { [SHORT]: { max: 6 } } },
  "acme/right": { extends: ["strict", "acme/base"], rules: { [SHORT]: "error" } },
};
const manifest = (extra: object = {}) => JSON.stringify({ namespace: "acme", presets: PRESETS, rules: { [SHORT]: RULE }, version: 1, ...extra });
const MANIFEST = "skillset.lint-package.json";
const local = (directory = "lint/acme", text = manifest()) => ({ [`${directory}/${MANIFEST}`]: text });
const installed = (version = "1.2.0", directory = "node_modules/acme-rules", text = manifest()) => ({
  [`${directory}/${MANIFEST}`]: text,
  [`${directory}/package.json`]: JSON.stringify({ main: "index.js", name: "acme-rules", version }),
});
const policy = (packages: object, rest: object = {}) => JSON.stringify({ packages, version: 1, ...rest });
const LOCAL = { acme: "./lint/acme" };
const PINNED = { acme: { name: "acme-rules", version: "1.2.0" } };
const BOTH = { extends: ["acme/left", "acme/right"] };
const SKILL: LintUnitSource = { draft: false, id: "skill:a", kind: "skill", path: "skills/a/SKILL.md" };

async function workspace(files: Record<string, string>): Promise<string> {
  const root = await createTestFixtureRoot("lint-package-");
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}

const load = async (files: Record<string, string>) => (await loadLintPolicy(await workspace(files))) ?? [];
const failure = (loading: Promise<unknown>) => loading.then(() => undefined, (error: unknown) => error);

describe("lint packages", () => {
  test("a directory and a pinned package resolve alike, and say where they came from", async () => {
    const fromDirectory = await load({ ...local(), "skillset.lint.yaml": policy(LOCAL, BOTH) });
    const fromModules = await load({ ...installed(), "skillset.lint.yaml": policy(PINNED, BOTH) });
    const identity = { name: "acme-rules", namespace: "acme", path: "node_modules/acme-rules", version: "1.2.0" };
    expect(fromModules.map(({ origin }) => origin)).toEqual([
      { ...identity, kind: "package", preset: "acme/base" },
      { ...identity, kind: "package", preset: "acme/left" },
      { kind: "preset", name: "strict" },
      { ...identity, kind: "package", preset: "acme/right" },
      { kind: "policy", path: "skillset.lint.yaml" },
    ]);
    expect(fromDirectory.map(({ origin }): unknown => origin)).toEqual(fromModules.map(({ origin }) =>
      origin.kind === "package" ? { kind: "package", namespace: "acme", path: "lint/acme", preset: origin.preset } : origin
    ));
    const settings = (resolved: typeof fromModules) =>
      resolved.map(({ packages = [], policy: { overrides, rules } }) => ({ manifests: packages.map((source) => source.manifest), overrides, rules }));
    expect(settings(fromDirectory).slice(0, -1)).toEqual(settings(fromModules).slice(0, -1));
    expect(summarizePolicy(fromModules, []).packages).toEqual([{ ...identity, rules: [SHORT] }]);
    // Only what Git tracks can be compared with a baseline.
    expect(policyFiles(fromDirectory)).toEqual(["skillset.lint.yaml", "skillset.lint.json", `lint/acme/${MANIFEST}`, "lint/acme/skillset.lint-package.yaml"]);
    expect(policyFiles(fromModules)).toEqual(["skillset.lint.yaml", "skillset.lint.json"]);
  });

  test("each option says who set it: the package, a preset, the policy, or an override", async () => {
    const source = { kind: "package", namespace: "acme", path: "lint/acme" } as const;
    const own = { kind: "policy", path: "skillset.lint.yaml" } as const;
    const unset = await load({ ...local(), "skillset.lint.yaml": policy(LOCAL) });
    expect(settingFor(unset, SHORT)).toEqual({ max: 10, origins: { max: source, severity: source }, severity: "warning" });
    expect(rulesFor(unset, SKILL).map(({ ruleId }) => ruleId)).toContain(SHORT);
    expect(rulesFor(unset, { ...SKILL, kind: "plugin" }).map(({ ruleId }) => ruleId)).not.toContain(SHORT);

    // The shared preset applies once, first, so the left preset's limit outlives it.
    const shared = await load({ ...local(), "skillset.lint.yaml": policy(LOCAL, BOTH) });
    expect(settingFor(shared, SHORT)).toEqual({
      max: 6,
      origins: { max: { ...source, preset: "acme/left" }, severity: { ...source, preset: "acme/right" } },
      severity: "error",
    });
    expect(settingFor(shared, "skill/body-lines")).toMatchObject({ max: 40, origins: { max: { ...source, preset: "acme/base" }, severity: { kind: "preset", name: "strict" } } });

    const set = await load({
      ...local(),
      "skillset.lint.yaml": policy(LOCAL, { ...BOTH, overrides: [{ files: ["skills/a/"], rules: { [SHORT]: { max: 99 } } }], rules: { [SHORT]: "off" } }),
    });
    expect(settingFor(set, SHORT, SKILL.path)).toEqual({ max: 99, origins: { max: { ...own, override: 0 }, severity: own }, severity: "off" });
  });

  test("a file that is extended can declare the package too, and the workspace's own policy can then leave it out", async () => {
    const resolved = await load({
      ...local(),
      "policies/team.yaml": policy({ acme: "../lint/acme" }, { rules: { [SHORT]: "error" } }),
      "skillset.lint.yaml": policy(LOCAL, { extends: ["./policies/team.yaml"] }),
    });
    expect(settingFor(resolved, SHORT).severity).toBe("error");
    const [team, root] = resolved;
    expect(team?.packages?.[0]).toBe(root?.packages?.[0] as never);
    const inherited = await load({
      ...local(),
      "policies/team.yaml": policy({ acme: "../lint/acme" }, { extends: ["acme/left"] }),
      "skillset.lint.yaml": `version: 1\nextends: [./policies/team.yaml]\n`,
    });
    expect(settingFor(inherited, SHORT).max).toBe(6);
  });

  test("a new, removed or redefined rule is a change, and a rule that only moved is not", async () => {
    const none = await load({ "skillset.lint.yaml": "version: 1\n" });
    const before = await load({ ...local(), "skillset.lint.yaml": policy(LOCAL) });
    const lines = await load({ ...local("lint/acme", manifest({ rules: { [SHORT]: { ...RULE, count: "bodyLines", examples: [{ expect: "pass", facts: { bodyLines: 1 } }, { expect: "finding", facts: { bodyLines: 11 } }] } } })), "skillset.lint.yaml": policy(LOCAL) });
    const pinned = await load({ ...installed(), "skillset.lint.yaml": policy(PINNED) });
    const setting = settingFor(before, SHORT);
    expect(comparePolicies(none, before, [SKILL])).toEqual([{ after: setting, ruleId: SHORT, units: ["skill:a"] }]);
    expect(comparePolicies(before, none, [SKILL])).toEqual([{ before: setting, ruleId: SHORT, units: ["skill:a"] }]);
    expect(comparePolicies(before, lines, [SKILL])).toMatchObject([{ after: { max: 10 }, before: { max: 10 }, judges: { after: "bodyLines", before: "bodyCharacters" }, ruleId: SHORT }]);
    expect(comparePolicies(before, pinned, [SKILL])).toEqual([]);

    const plugin: LintUnitSource = { draft: false, id: "plugin:p", kind: "plugin", path: "plugins/p/skillset.yaml" };
    const moved = await load({ ...local("lint/acme", manifest({ rules: { [SHORT]: { ...RULE, count: "skillCount", examples: [{ expect: "pass", facts: { skillCount: 1 } }, { expect: "finding", facts: { skillCount: 11 } }], subject: "plugin" } } })), "skillset.lint.yaml": policy(LOCAL) });
    expect(comparePolicies(before, moved, [SKILL, plugin])).toEqual([
      { before: setting, ruleId: SHORT, units: ["skill:a"] },
      { after: setting, ruleId: SHORT, units: ["plugin:p"] },
    ]);
  });

  test("a rule with a condition is judged by its examples when the package is read, with real Markdown", async () => {
    const usage = (examples: object[], when: object = { not: { heading: "Usage", level: 2, phase: "source" } }) =>
      ({ ...local("lint/acme", manifest({ presets: {}, rules: { "acme/usage": { examples, message: "Say how to use it", subject: "skill", when } } })), "skillset.lint.yaml": policy(LOCAL) });
    const fenced = { body: "# Title\n\n```md\n## Usage\n```\n", expect: "finding", name: "only in a fence" };
    const real = { body: "# Title\n\n## Usage\n\nRun it.\n", expect: "pass", name: "a real heading" };
    const loaded = await load(usage([fenced, real]));
    expect(settingFor(loaded, "acme/usage")).toMatchObject({ severity: "warning" });
    expect(settingFor(loaded, "acme/usage")).not.toHaveProperty("max");

    // The fenced line is code, so an example that calls it a heading is wrong, and the package is refused.
    const error = await failure(load(usage([{ ...fenced, expect: "pass" }, real])));
    expect(error).toBeInstanceOf(InputValidationError);
    expect(String(error)).toContain('rules.acme/usage.examples[0] expects a pass, but not heading "Usage" at level 2 (source) is true');
    expect(String(await failure(load(usage([fenced, real], { script: "return true" }))))).toContain("when must have exactly one of all, any, not, fact, property, heading");
    expect(String(await failure(load(usage([fenced, real], { fact: "tokens", gt: 1 }))))).toContain('names "tokens", which a skill does not have');
  });

  test("a changed condition is a change to what the rule judges", async () => {
    const rule = (when: object) => ({
      examples: [{ expect: "pass", facts: { bodyCharacters: 10, bodyLines: 1 } }, { expect: "finding", facts: { bodyCharacters: 11, bodyLines: 11 } }],
      max: 10,
      message: "Too long",
      subject: "skill",
      when,
    });
    const files = (when: object) => ({ ...local("lint/acme", manifest({ presets: {}, rules: { [SHORT]: rule(when) } })), "skillset.lint.yaml": policy(LOCAL) });
    const characters = await load(files({ fact: "bodyCharacters", gt: "max", phase: "rendered" }));
    const lines = await load(files({ fact: "bodyLines", gt: "max", phase: "rendered" }));
    const counted = await load({ ...local("lint/acme", manifest({ presets: {} })), "skillset.lint.yaml": policy(LOCAL) });
    expect(comparePolicies(characters, characters, [SKILL])).toEqual([]);
    expect(comparePolicies(characters, lines, [SKILL])).toMatchObject([{
      judges: { after: "bodyLines (rendered) > max", before: "bodyCharacters (rendered) > max" },
      ruleId: SHORT,
      units: ["skill:a"],
    }]);
    // Two ways to write one condition are no change.
    const one = { fact: "bodyCharacters", gt: "max", phase: "rendered" };
    expect(comparePolicies(await load(files({ all: [one] })), await load(files({ any: [one] })), [SKILL])).toEqual([]);
    expect(comparePolicies(counted, characters, [SKILL])).toMatchObject([{ judges: { after: "bodyCharacters (rendered) > max", before: "bodyCharacters" } }]);
  });

  test("a directory is the same package with or without a slash at its end", async () => {
    const files = { ...local(), "p/team.yaml": policy({ acme: "../lint/acme/" }), "skillset.lint.yaml": policy(LOCAL, { extends: ["./p/team.yaml"] }) };
    expect(summarizePolicy(await load(files), []).packages).toMatchObject([{ path: "lint/acme" }]);
  });

  test("a package.json with a byte order mark and a repeated key is read as package managers read it", async () => {
    const files = { ...installed(), "node_modules/acme-rules/package.json": '\uFEFF{"name":"acme-rules","version":"0.0.1","version":"1.2.0"}', "skillset.lint.yaml": policy(PINNED) };
    expect(summarizePolicy(await load(files), []).packages).toMatchObject([{ version: "1.2.0" }]);
  });

  test.each([
    ["a rule of a package that is not declared", { ...local(), "skillset.lint.yaml": policy({}, { rules: { [SHORT]: "off" } }) }, `skillset.lint.yaml: rules names "acme/short", which a policy cannot set; expected eval/skill-coverage`],
    ["a rule the package does not have", { ...local(), "skillset.lint.yaml": policy(LOCAL, { rules: { "acme/typo": "off" } }) }, `rules names "acme/typo", which a policy cannot set; expected acme/short, eval/skill-coverage`],
    ["a limit that is not a number", { ...local(), "skillset.lint.yaml": policy(LOCAL, { rules: { [SHORT]: { max: "9" } } }) }, "rules.acme/short.max must be a nonnegative integer"],
    ["a preset the package does not have", { ...local(), "skillset.lint.yaml": policy(LOCAL, { extends: ["acme/typo"] }) }, "skillset.lint.yaml extends acme/typo, which package acme does not have; expected acme/base, acme/left, acme/right"],
    ["a preset of a package that is not declared", { ...local(), "skillset.lint.yaml": policy({}, { extends: ["acme/base"] }) }, "skillset.lint.yaml extends acme/base, but declares no package acme; list it under packages"],
    ["a preset of a package only another file declares", { ...local(), "p/team.yaml": "version: 1\nextends: [acme/base]\n", "skillset.lint.yaml": policy(LOCAL, { extends: ["./p/team.yaml"] }) }, "p/team.yaml extends acme/base, but declares no package acme"],
    ["a directory without a manifest", { "lint/acme/index.js": "", "skillset.lint.yaml": policy(LOCAL) }, `packages.acme is lint/acme, which has no ${MANIFEST} or skillset.lint-package.yaml`],
    ["two manifests", { ...local(), "lint/acme/skillset.lint-package.yaml": "version: 1\nnamespace: acme\n", "skillset.lint.yaml": policy(LOCAL) }, "keep one manifest"],
    ["a directory outside the workspace", { "skillset.lint.yaml": policy({ acme: "../acme" }) }, "packages.acme is ../acme, which is outside the workspace"],
    ["another namespace than the manifest's", { ...local(), "skillset.lint.yaml": policy({ other: "./lint/acme" }) }, `lint/acme/${MANIFEST}: its namespace is acme, so declare it as packages.acme`],
    ["an incompatible manifest", { ...local("lint/acme", manifest({ version: 2 })), "skillset.lint.yaml": policy(LOCAL) }, `skillset.lint.yaml: lint/acme/${MANIFEST}: the package has version 2, and this Skillset reads version 1`],
    ["a wrong example", { ...local("lint/acme", manifest({ rules: { [SHORT]: { ...RULE, max: 11 } } })), "skillset.lint.yaml": policy(LOCAL) }, "rules.acme/short.examples[1] expects a finding, but bodyCharacters 11 is within the limit of 11"],
    ["a preset that names a missing one, though no policy uses it", { ...local("lint/acme", manifest({ presets: { "acme/base": { extends: ["acme/gone"] } } })), "skillset.lint.yaml": policy(LOCAL) }, "presets.acme/base: extends acme/gone; a preset can extend only lean, portable, strict"],
    ["a preset that names an unknown built-in", { ...local("lint/acme", manifest({ presets: { "acme/base": { extends: ["recommended"] } } })), "skillset.lint.yaml": policy(LOCAL) }, "presets.acme/base: extends recommended; a preset can extend only lean, portable, strict"],
    ["presets in a cycle", { ...local("lint/acme", manifest({ presets: { "acme/a": { extends: ["acme/b"] }, "acme/b": { extends: ["acme/a"] } } })), "skillset.lint.yaml": policy(LOCAL) }, "package acme at lint/acme: acme/a extends acme/b extends acme/a, which is a cycle"],
    ["two packages under one namespace", { ...local(), ...local("lint/other"), "p/team.yaml": policy({ acme: "../lint/other" }), "skillset.lint.yaml": policy(LOCAL, { extends: ["./p/team.yaml"] }) }, "p/team.yaml: declares lint/other as acme, and skillset.lint.yaml declares lint/acme; one namespace is one package"],
    ["a package that is not installed", { "skillset.lint.yaml": policy(PINNED) }, "acme-rules is not at node_modules/acme-rules; install it with your package manager, because Skillset installs nothing"],
    ["another version than the pin", { ...installed("1.3.0"), "skillset.lint.yaml": policy(PINNED) }, "packages.acme pins acme-rules 1.2.0, but node_modules/acme-rules holds acme-rules 1.3.0; install 1.2.0, or change the pin"],
    ["a package without a package.json", { [`node_modules/acme-rules/${MANIFEST}`]: manifest(), "skillset.lint.yaml": policy(PINNED) }, "node_modules/acme-rules/package.json does not exist"],
    ["a package.json that is not JSON", { ...installed(), "node_modules/acme-rules/package.json": "{", "skillset.lint.yaml": policy(PINNED) }, "node_modules/acme-rules/package.json: invalid JSON"],
    ["a package.json without a version", { ...installed(), "node_modules/acme-rules/package.json": JSON.stringify({ name: "acme-rules" }), "skillset.lint.yaml": policy(PINNED) }, "node_modules/acme-rules/package.json must have a name and a version"],
    ["an installed package without a manifest", { "node_modules/acme-rules/package.json": JSON.stringify({ name: "acme-rules", version: "1.2.0" }), "skillset.lint.yaml": policy(PINNED) }, "packages.acme is node_modules/acme-rules, which has no"],
  ])("%s is an error", async (_name, files, message) => {
    const error = await failure(load(files));
    expect(error).toBeInstanceOf(InputValidationError);
    expect(String(error)).toContain(message);
  });

  test("a store link inside node_modules is followed and shown, and a link that leaves it is refused", async () => {
    const store = "node_modules/.store/acme-rules@1.2.0/node_modules/acme-rules";
    const root = await workspace({ ...installed("1.2.0", store), ...local("packages/acme"), "skillset.lint.yaml": policy(PINNED) });
    await symlink(join(".store/acme-rules@1.2.0/node_modules/acme-rules"), join(root, "node_modules/acme-rules"));
    const resolved = (await loadLintPolicy(root)) ?? [];
    expect(settingFor(resolved, SHORT).origins.max).toMatchObject({ name: "acme-rules", path: store, version: "1.2.0" });

    const linked = await workspace({ ...installed("1.2.0", "packages/acme"), "skillset.lint.yaml": policy(PINNED) });
    await mkdir(join(linked, "node_modules"));
    await symlink("../packages/acme", join(linked, "node_modules/acme-rules"));
    await expect(loadLintPolicy(linked)).rejects.toThrow("node_modules/acme-rules is a link to a directory outside node_modules; if that directory is in the workspace, declare it by its path");

    const moved = await workspace({ ...installed("1.2.0", "elsewhere/acme-rules"), "skillset.lint.yaml": policy(PINNED) });
    await symlink("elsewhere", join(moved, "node_modules"));
    await expect(loadLintPolicy(moved)).rejects.toThrow("node_modules is a symbolic link, so acme-rules can't be read from it");

    const file = await workspace({ "node_modules/acme-rules/package.json": JSON.stringify({ name: "acme-rules", version: "1.2.0" }), "real.json": manifest(), "skillset.lint.yaml": policy(PINNED) });
    await symlink("../../real.json", join(file, `node_modules/acme-rules/${MANIFEST}`));
    await expect(loadLintPolicy(file)).rejects.toThrow(`node_modules/acme-rules/${MANIFEST} is a symbolic link`);

    const directory = await workspace({ ...local("real/acme"), "skillset.lint.yaml": policy(LOCAL) });
    await symlink("../real/acme", join(await mkdir(join(directory, "lint"), { recursive: true }).then(() => directory), "lint/acme"));
    await expect(loadLintPolicy(directory)).rejects.toThrow("lint/acme is a symbolic link");
  });

  test("another reader gives the policy and its directories, and a pinned package is still the installed one", async () => {
    const root = await workspace(installed("1.3.0"));
    const committed: Record<string, string> = { ...local(), "skillset.lint.yaml": policy(LOCAL, BOTH) };
    const read = (file: string) => Promise.resolve(committed[file]);
    expect((await loadLintPolicy(root, read))?.at(-1)?.packages?.[0]?.identity).toEqual({ namespace: "acme", path: "lint/acme" });
    // What the earlier version held cannot be known from the one installed now.
    committed["skillset.lint.yaml"] = policy(PINNED);
    await expect(loadLintPolicy(root, read)).rejects.toThrow("pins acme-rules 1.2.0, but node_modules/acme-rules holds acme-rules 1.3.0");
    committed["skillset.lint.yaml"] = policy({ acme: { name: "acme-rules", version: "1.3.0" } });
    expect((await loadLintPolicy(root, read))?.[0]?.packages?.[0]?.identity.version).toBe("1.3.0");
    expect(await readdir(root)).toEqual(["node_modules"]);
  });
});
