import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { cp, mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { loadLintPolicy } from "@skillset/core/internal/lint-policy-files";
import { parseLintPackage, parseLintPolicy, policyRuleOf, policyRules } from "@skillset/schema";

import { createTestFixtureRoot } from "../../test-helpers/fixture-root";
import manifest from "./fixture/skillset.lint-package.json";
import { policy, rejected } from "./typed-policy";

const repo = path.resolve(import.meta.dir, "../../..");
const fixture = path.join(import.meta.dir, "fixture");
const MARKER = "lint-package-code-ran";
const PINNED = { name: "example-lint-rules", version: "1.2.0" };

const skill = (name: string, body: string) => `---\nname: ${name}\ndescription: Use ${name}.\n---\n\n${body}\n`;

/** One plugin with three skills: a short one, one over the preset's limit, and a long one the policy exempts. */
const consumer = async (packages: object | string) => {
  const root = await createTestFixtureRoot("skillset-lint-package-");
  const plugin = path.join(root, ".skillset/plugins/kit");
  await Bun.write(path.join(root, "skillset.yaml"), "skillset:\n  name: consumer\n");
  await Bun.write(path.join(plugin, "skillset.yaml"), "skillset:\n  name: kit\n");
  for (const [name, size] of [["brief", 20], ["notes", 150], ["guide", 900]] as const) {
    await Bun.write(path.join(plugin, `skills/${name}/SKILL.md`), skill(name, "x".repeat(size)));
  }
  await writeFile(path.join(root, "skillset.lint.json"), JSON.stringify({ ...policy, packages: { example: packages } }));
  return root;
};

const listed = async (directory: string) => (await readdir(directory, { recursive: true })).toSorted();

test("what a typed policy rejects for a package, the parser rejects", () => {
  const { rules } = parseLintPackage(manifest);
  const registry = { ...policyRules, ...Object.fromEntries(Object.entries(rules).map(([id, rule]) => [id, policyRuleOf(rule)])) };
  expect(parseLintPolicy(policy, registry).rules as unknown).toEqual({ "example/few-plugins": { severity: "off" }, "skill/body-lines": { max: 60 } });
  for (const [index, message] of [[0, "example/typo"], [1, "integer"], [2, `unknown key "min"`]] as const) {
    expect(() => parseLintPolicy(rejected[index], registry)).toThrow(message);
  }
});

test("a packed package resolves and judges like the directory it was packed from, and none of its code runs", async () => {
  const local = await consumer("./lint/example");
  await cp(fixture, path.join(local, "lint/example"), { recursive: true });

  // Pack with the runtime's own packer, and unpack by hand: no install, no lifecycle script, no network.
  const packed = await consumer(PINNED);
  const staging = await createTestFixtureRoot("skillset-lint-pack-");
  await cp(fixture, path.join(staging, "source"), { recursive: true });
  const pack = Bun.spawnSync([process.execPath, "pm", "pack", "--ignore-scripts", "--quiet", "--destination", staging], { cwd: path.join(staging, "source") });
  expect(pack.exitCode, pack.stderr.toString()).toBe(0);
  const tarball = path.join(staging, `${PINNED.name}-${PINNED.version}.tgz`);
  const installed = path.join(packed, "node_modules", PINNED.name);
  for (const [name, file] of await new Bun.Archive(await Bun.file(tarball).bytes()).files()) {
    await Bun.write(path.join(installed, name.replace(/^package\//u, "")), file);
  }
  expect(await listed(installed)).toEqual(["index.d.ts", "index.js", "package.json", "skillset.lint-package.json"]);

  // The extends that the types reject, the loader rejects too.
  for (const [index, message] of [[3, "extends example/typo, which package example does not have"], [4, `extends "recommended", which is not a preset`]] as const) {
    const broken = await consumer("./lint/example");
    await cp(fixture, path.join(broken, "lint/example"), { recursive: true });
    await writeFile(path.join(broken, "skillset.lint.json"), JSON.stringify(rejected[index]));
    await expect(loadLintPolicy(broken)).rejects.toThrow(message);
  }

  const bin = path.join(staging, process.platform === "win32" ? "inspect.exe" : "inspect");
  const empty = path.join(staging, "empty");
  await mkdir(empty);
  const build = Bun.spawnSync([
    process.execPath, "build", "--compile", "--no-compile-autoload-dotenv", "--no-compile-autoload-bunfig",
    path.join(import.meta.dir, "inspect.ts"), "--outfile", bin,
  ]);
  expect(build.exitCode, build.stderr.toString()).toBe(0);
  const inspect = async (root: string) => {
    const before = await listed(root);
    // No runtime, package manager or compiler is on PATH.
    const result = Bun.spawnSync([bin, root], { cwd: root, env: { PATH: empty } });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    // Nothing was installed, written or run.
    expect(await listed(root)).toEqual(before);
    expect(existsSync(path.join(root, MARKER))).toBe(false);
    return JSON.parse(result.stdout.toString());
  };
  const [fromDirectory, fromPackage] = [await inspect(local), await inspect(packed)];

  expect(fromDirectory.status).toBe("blocked");
  expect(fromDirectory.findings).toMatchObject([
    {
      actual: 3,
      message: "A plugin should do one job: skill count is 3; the limit is 1",
      owners: ["plugin:kit"],
      remediation: "Split the plugin by job.",
      ruleId: "example/few-skills",
      scope: "plugin",
      severity: "warning",
      threshold: { max: 1, unit: "count" },
    },
    {
      // The blank line after the frontmatter and the last newline count.
      message: "A skill body should fit on one screen: body characters is 152; the limit is 120",
      range: { path: ".skillset/plugins/kit/skills/notes/SKILL.md" },
      ruleId: "example/short-body",
      scope: "skill",
      severity: "error",
    },
  ]);
  expect(fromDirectory.coverage).toMatchObject([
    { ruleId: "example/few-plugins", state: "disabled" },
    { evaluated: 1, ruleId: "example/few-skills", state: "ran" },
    { evaluated: 3, ruleId: "example/short-body", state: "ran" },
  ]);

  // One shared preset, once, before the two that extend it.
  const source = { kind: "package", namespace: "example", path: "lint/example" };
  expect(fromDirectory.layers.map((layer: { origin: unknown }) => layer.origin)).toEqual([
    { ...source, preset: "example/base" },
    { ...source, preset: "example/recommended" },
    { kind: "preset", name: "strict" },
    { ...source, preset: "example/strict" },
    { kind: "policy", path: "skillset.lint.json" },
  ]);
  expect(fromDirectory.summary.packages).toEqual([{ namespace: "example", path: "lint/example", rules: Object.keys(manifest.rules) }]);
  expect(fromPackage.summary.packages).toEqual([{ ...PINNED, namespace: "example", path: `node_modules/${PINNED.name}`, rules: Object.keys(manifest.rules) }]);

  // Apart from where the package is, the two agree on every finding, rule, preset and setting.
  const identity = { ...PINNED, namespace: "example", path: `node_modules/${PINNED.name}` };
  const relocated = JSON.parse(
    JSON.stringify(fromDirectory)
      .replaceAll(JSON.stringify(source).slice(0, -1), JSON.stringify({ kind: "package", ...identity }).slice(0, -1))
      .replaceAll(JSON.stringify({ namespace: "example", path: "lint/example" }).slice(0, -1), JSON.stringify(identity).slice(0, -1))
      .replaceAll(JSON.stringify({ example: { path: "./lint/example" } }), JSON.stringify({ example: PINNED }))
  );
  expect(fromPackage).toEqual(relocated);
  expect(fromPackage.findings).toEqual(fromDirectory.findings);
}, 120_000);

test("an importing author gets the package's rule names, options and presets from its manifest", async () => {
  const root = await createTestFixtureRoot("skillset-lint-package-types-");
  await cp(fixture, path.join(root, "node_modules/example-lint-rules"), { recursive: true });
  await writeFile(path.join(root, "policy.ts"), [
    `import type { PresetName, RuleId, RuleSettings } from "example-lint-rules";`,
    `export const rules: RuleSettings = { "example/few-plugins": "off", "example/short-body": { max: 150, severity: "error" } };`,
    `export const presets: PresetName[] = ["example/recommended", "example/strict"];`,
    `export const id: RuleId = "example/few-skills";`,
    `// @ts-expect-error the package has no such rule`,
    `export const unknownRule: RuleSettings = { "example/typo": "off" };`,
    `// @ts-expect-error a limit is a number`,
    `export const wrongOption: RuleSettings = { "example/short-body": { max: "150" } };`,
    `// @ts-expect-error the package has no such preset`,
    `export const unknownPreset: PresetName = "example/typo";`,
  ].join("\n"));
  // The types are the manifest's own, so the compiler must read JSON modules, as "preserve" makes it.
  await writeFile(path.join(root, "tsconfig.json"), JSON.stringify({
    compilerOptions: { module: "preserve", noEmit: true, strict: true, target: "ES2023", types: [] },
    files: ["policy.ts"],
  }));
  const checked = Bun.spawnSync([process.execPath, path.join(repo, "node_modules/typescript/bin/tsc"), "--project", root], { cwd: root });
  expect(checked.exitCode, checked.stdout.toString() + checked.stderr.toString()).toBe(0);
  expect(existsSync(path.join(root, MARKER))).toBe(false);
}, 60_000);
