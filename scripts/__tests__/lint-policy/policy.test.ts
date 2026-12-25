import { expect, test } from "bun:test";
import { existsSync, renameSync, writeFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import { parseLintPolicy, policyRules } from "@skillset/schema";
import type { CountRule, LintPolicy, PolicyRule } from "@skillset/schema";

import { createTestFixtureRoot } from "../../test-helpers/fixture-root";
import { policy, source } from "./skillset.lint";

const parsed = parseLintPolicy(policy, policyRules);

const extended = {
  ...policyRules,
  "acme/files": { fact: "fileCount", subject: "skill" },
} as const satisfies Record<string, PolicyRule>;

const custom = {
  ...policy,
  rules: { ...policy.rules, "acme/files": { max: 1 } },
} satisfies LintPolicy<typeof extended>;

// Checked by tsc, including the inferred extension key and options.
const negatives = [
  // @ts-expect-error a preset is extended, not a key of its own
  { ...policy, preset: "strict" } satisfies LintPolicy,
  // @ts-expect-error absent from the base registry
  { ...policy, rules: { "acme/files": { max: 1 } } } satisfies LintPolicy,
  // @ts-expect-error composed keys must still be exact
  { ...custom, rules: { "acme/typo": { max: 1 } } } satisfies LintPolicy<
    typeof extended
  >,
  // @ts-expect-error composed thresholds are numeric
  { ...custom, rules: { "acme/files": { max: "1" } } } satisfies LintPolicy<
    typeof extended
  >,
  {
    ...policy,
    // @ts-expect-error this rule has no limit to set
    rules: { "eval/skill-coverage": { max: 1 } },
  } satisfies LintPolicy,
  // @ts-expect-error a severity outside the three
  { ...policy, rules: { "skill/body-lines": "warn" } } satisfies LintPolicy,
  // @ts-expect-error plugin capability is unavailable on a skill
  { fact: "skillCount", subject: "skill" } satisfies CountRule,
];

test("what the types reject, the parser rejects", () => {
  expect(parseLintPolicy(custom, extended).rules).toMatchObject({
    "acme/files": { max: 1 },
  });
  for (const [index, registry, message] of [
    [0, policyRules, "preset"],
    [1, policyRules, "acme/files"],
    [2, extended, "acme/typo"],
    [3, extended, "integer"],
    [4, policyRules, "max"],
    [5, policyRules, "warning"],
  ] as const) {
    expect(() => parseLintPolicy(negatives[index], registry)).toThrow(message);
  }
});

const repo = path.resolve(import.meta.dir, "../../..");
test("the exact static input typechecks against the workspace schema", async () => {
  const root = await createTestFixtureRoot("skillset-typed-policy-");
  await writeFile(path.join(root, "skillset.lint.ts"), source);
  await writeFile(
    path.join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        module: "preserve",
        noEmit: true,
        paths: {
          "@skillset/schema": [path.join(repo, "packages/schema/src/index.ts")],
        },
        strict: true,
        target: "ES2023",
        types: [],
      },
      files: ["skillset.lint.ts"],
    })
  );
  const result = Bun.spawnSync(
    [
      process.execPath,
      path.join(repo, "node_modules/typescript/bin/tsc"),
      "--project",
      root,
    ],
    { cwd: root }
  );
  expect(
    result.exitCode,
    result.stdout.toString() + result.stderr.toString()
  ).toBe(0);
}, 30_000);

const compiler = path.join(import.meta.dir, "compile-trusted.ts");

const addPair = async (root: string, index: number) => {
  const plugins = path.join(root, ".skillset/plugins");
  await Bun.write(
    path.join(plugins, `p-${index}/skillset.yaml`),
    `skillset:\n  name: p-${index}\n`
  );
  await Bun.write(
    path.join(plugins, `p-1/skills/s-${index}/SKILL.md`),
    `---\nname: s-${index}\ndescription: Demonstrate budget checks.\n---\nBody.\n`
  );
};

test("native inspection agrees across sources without system runtimes or code execution", async () => {
  const root = await createTestFixtureRoot("skillset-count-policy-");
  const bin = path.join(
    root,
    process.platform === "win32" ? "inspect.exe" : "inspect"
  );
  const empty = path.join(root, "empty");
  await mkdir(empty);
  const build = Bun.spawnSync([
    process.execPath,
    "build",
    "--compile",
    "--no-compile-autoload-dotenv",
    "--no-compile-autoload-bunfig",
    path.join(import.meta.dir, "inspect.ts"),
    "--outfile",
    bin,
  ]);
  expect(build.exitCode, build.stderr.toString()).toBe(0);
  const run = () =>
    Bun.spawnSync([bin, root], { cwd: root, env: { PATH: empty } });
  const compile = (file: string) =>
    Bun.spawnSync([process.execPath, compiler, "--trust-code", file], {
      cwd: root,
    });
  const typed = path.join(root, "producer/skillset.lint.ts");
  await Bun.write(typed, source);
  const compiled = compile(typed);
  expect(compiled.exitCode, compiled.stderr.toString()).toBe(0);
  expect(JSON.parse(compiled.stdout.toString())).toEqual(parsed);
  await writeFile(
    path.join(root, "skillset.yaml"),
    "skillset:\n  name: budget\n"
  );
  await Promise.all(Array.from({ length: 30 }, (_, i) => addPair(root, i + 1)));

  const ts = path.join(root, "skillset.lint.ts");
  const yaml = path.join(root, "skillset.lint.yaml");
  const json = path.join(root, "skillset.lint.json");
  const findings = [
    {
      message: "plugin has 31 skills; the limit is 30",
      path: ".skillset/plugins/p-1/skillset.yaml",
      ruleId: "plugin/skill-count",
      severity: "error",
    },
    {
      message: "workspace has 31 plugins; the limit is 30",
      path: "skillset.yaml",
      ruleId: "workspace/plugin-count",
      severity: "warning",
    },
  ];
  await Bun.write(
    path.join(root, "policies/team.yaml"),
    "version: 1\nrules:\n  workspace/plugin-count: warning\n"
  );
  const verify = (count: 30 | 31) => {
    for (const [file, content] of [
      [ts, source],
      [
        yaml,
        [
          "version: 1",
          "extends: [strict, ./policies/team.yaml]",
          "rules:",
          "  workspace/plugin-count: { max: 30 }",
          "overrides:",
          "  - files: ['.skillset/plugins/**']",
          "    exclude: [.skillset/plugins/./p-3/**]",
          "    rules:",
          "      plugin/skill-count: { max: 30 }",
        ].join("\n"),
      ],
      [json, compiled.stdout.toString()],
    ] as const) {
      writeFileSync(file, content);
      const result = run();
      expect(result.exitCode, result.stderr.toString()).toBe(0);
      const report = JSON.parse(result.stdout.toString());
      expect(report).toMatchObject({
        findings: count === 30 ? [] : findings,
        status: count === 30 ? "passed" : "blocked",
      });
      expect(report.layers).toHaveLength(3);
      expect(report.layers.at(-1)).toEqual(parsed);
      renameSync(file, file + count);
    }
  };
  verify(30);
  await addPair(root, 31);
  verify(31);
  // Decouple the counts so accidentally reading the workspace count twice fails.
  await rename(
    path.join(root, ".skillset/plugins/p-31"),
    path.join(root, "removed-plugin")
  );
  await writeFile(
    yaml,
    "version: 1\nrules: !!omap\n  - plugin/skill-count: { max: 30 }\n"
  );
  const ordered = run();
  await rename(yaml, `${yaml}.ordered`);

  await writeFile(ts, source);
  const preloadMarker = path.join(root, "preloaded");
  const bunfig = path.join(root, "bunfig.toml");
  await writeFile(
    path.join(root, "preload.ts"),
    'await Bun.write("preloaded", "yes");'
  );
  await writeFile(bunfig, 'preload = ["./preload.ts"]');
  expect(JSON.parse(run().stdout.toString()).findings).toEqual([
    findings[0],
  ]);

  await rename(bunfig, `${bunfig}.disabled`);
  expect(existsSync(preloadMarker)).toBe(false);
  expect(ordered.exitCode).not.toBe(0);
  expect(ordered.stderr.toString()).toContain("rules must be a mapping");

  // Ordinary TypeScript formatting falls outside the static JSON subset.
  const formatted = source.replace('"rules":', "rules:");
  await writeFile(ts, formatted);
  expect(run().exitCode).not.toBe(0);
  const formattedResult = compile(ts);
  expect(formattedResult.exitCode, formattedResult.stderr.toString()).toBe(0);
  expect(JSON.parse(formattedResult.stdout.toString())).toEqual(parsed);

  const marker = path.join(root, "executed");
  await writeFile(ts, `await Bun.write("executed", "yes");\n${source}`);
  const rejected = run();
  expect(rejected.exitCode).not.toBe(0);
  expect(rejected.stderr.toString()).toContain("Unsupported TypeScript");
  const untrusted = Bun.spawnSync([process.execPath, compiler, ts], {
    cwd: root,
  });
  expect(untrusted.exitCode).not.toBe(0);
  expect(untrusted.stderr.toString()).toContain("--trust-code");
  expect(existsSync(marker)).toBe(false);
  const executable = await Bun.file(ts).text();
  await writeFile(ts, source);
  await writeFile(yaml, compiled.stdout);
  const conflict = run();
  expect(conflict.exitCode).not.toBe(0);
  expect(conflict.stderr.toString()).toContain("keep one lint policy");
  await writeFile(ts, executable);
  const trusted = compile(ts);
  expect(trusted.exitCode).toBe(0);
  expect(JSON.parse(trusted.stdout.toString())).toEqual(parsed);
  expect(await Bun.file(marker).text()).toBe("yes");
}, 60_000);
