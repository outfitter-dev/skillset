import { describe, expect, test } from "bun:test";

import { gitRepositoryTargetingKeys } from "../../packages/core/src/git-env";
import { isolatedGitEnv } from "../../packages/env/src/git-env";
import { isGitEnvSourcePath, scanGitEnvSource } from "../git-env-guard";

const reportedLines = (lines: string[]) =>
  scanGitEnvSource("scripts/example.ts", lines.join("\n")).map(({ line }) => line);

describe("git env guard", () => {
  test("distinguishes shell commands from executable names and ordinary arguments", () => {
    expect(reportedLines([
      'exec("git status", callback);',
      'childProcess.execSync("  git -C repo status");',
      'const command = `git log ${ref}`;',
      'exec(command, { env: process.env });',
      'execSync("git log", { env: gitSafeEnv() });',
      'exec("git-lfs version", callback);',
      'exec("echo git status");',
      'execFile("git status", []);',
      'execFileSync(`git`, ["status"]);',
      'execSync("git.exe status");',
    ])).toEqual([1, 2, 4, 9, 10]);
  });

  test("follows promisified child process methods and their local aliases", () => {
    expect(reportedLines([
      'import { exec as raw, execFile as rawFile } from "node:child_process";',
      'import { promisify as wrap } from "node:util";',
      'const shell = wrap(raw);',
      'const run = util.promisify(rawFile);',
      'const alias = run;',
      'shell("git status");',
      'alias("git", ["fetch"]);',
      'promisify(child.execFile)("git", ["status"]);',
      'run("git", ["log"], { env: gitReadOnlyEnv() });',
      'function local(run: Function) { run("git"); }',
      'const read = promisify(readFile);',
      'read("git");',
    ])).toEqual([6, 7, 8]);
  });

  test("follows module aliases for promisified Git calls without crossing shadows", () => {
    expect(reportedLines([
      'import * as cp from "node:child_process";',
      'import util, { promisify } from "node:util";',
      'const child = cp;',
      'const run = promisify(child.execFile);',
      'run("git", ["status"]);',
      'run("git", ["log"], { env: gitReadOnlyEnv() });',
      'const tools = util;',
      'const nested = (child as typeof cp);',
      'tools.promisify(nested.exec)("git status");',
      'function f(cp) { const local = cp; promisify(local.execFile)("git", []); }',
      'const self = self;',
      'promisify(self.execFile)("git", []);',
    ])).toEqual([5, 9]);
  });

  test("checks the final environment on Bun shell pipelines", () => {
    expect(reportedLines([
      'import { $ as sh } from "bun";',
      'const env = gitSafeEnv();',
      'await Bun.$`git status`;',
      'await sh`git rev-parse HEAD`.cwd(root).quiet();',
      'await Bun.$`git cat-file blob ${blob}`.cwd(root).env(env).quiet();',
      'await Bun.$`git status`.env(gitSafeEnv()).env(Bun.env);',
      'await sh`git status`.env(testGitEnv());',
      'await Bun.$`echo git status`;',
      'await other`git status`;',
      'await Bun.$`git status`.env({ ...env, ...Bun.env });',
    ])).toEqual([3, 4, 6, 10]);
  });

  test("rejects inherited Bun variables even when copied before a sanitized spread", () => {
    expect(reportedLines([
      'const inherited = Bun.env;',
      'const copy = { ...inherited };',
      'Bun.spawn(["git"], { env: { ...gitSafeEnv(), ...Bun.env } });',
      'execFileSync("git", [], { env: { ...copy, ...gitSafeEnv() } });',
      'execFileSync("git", [], { env: { ...gitSafeEnv(), LANG: Bun.env.LANG } });',
      'execSync("git log", { env: { ...gitSafeEnv(), ["GIT_DIR"]: "wrong" } });',
      'Bun.$`git log`.env({ ...gitSafeEnv(), ["LANG"]: "C" });',
    ])).toEqual([3, 4, 6]);
  });

  test("recognizes shell defaults and nested copies of the ambient environment", () => {
    expect(reportedLines([
      'const shell = Bun.$;',
      'shell.env(Bun.env)`git status`;',
      'Bun.$.env(gitReadOnlyEnv())`git log`;',
      'Bun.$.env(gitSafeEnv())`git status`.env(process.env);',
      'const inherited = useDefault ? Bun.env : {};',
      'execSync("git status", { env: { ...gitSafeEnv(), ...inherited } });',
      'execSync("git status", { env: { ...gitSafeEnv(), ...Bun["env"] } });',
      'execSync("git status", { env: { ...gitSafeEnv(), ...(all && Bun.env) } });',
      'execSync("git status", { env: { ...gitSafeEnv(), ...{ GIT_DIR: "wrong" } } });',
      'const cycle = cycle;',
      'cycle("git");',
      'cycle`git status`;',
      'Bun.$.env(gitSafeEnv()).env()`git status`;',
      'Bun.$.env().env(gitSafeEnv())`git status`;',
      'const localShell = Bun.$.env(gitSafeEnv());',
      'localShell`git status`.env(process.env);',
      'localShell`git status`;',
    ])).toEqual([2, 4, 6, 7, 8, 9, 13, 16]);
  });

  test("rejects destructured ambient variables, mutable aliases and hoisted shadows", () => {
    expect(reportedLines([
      'const { env: inherited } = Bun;',
      'execSync("git status", { env: { ...gitSafeEnv(), ...inherited } });',
      'let env = gitSafeEnv();',
      'env = Bun.env;',
      'Bun.spawn(["git"], { env });',
      'Bun.spawn(["git"], { env: { ...gitSafeEnv(), ...env } });',
      'const trusted = gitSafeEnv();',
      'function f() {',
      '  Bun.spawn(["git"], { env: trusted });',
      '  if (flag) { var trusted = Bun.env; }',
      '}',
      'Bun.spawn(["git"], { env: trusted });',
      'const { env: nodeEnv } = process;',
      'execSync("git log", { env: { ...nodeEnv, ...trusted } });',
      'const { LANG } = process.env;',
      'execSync("git log", { env: { ...trusted, LANG } });',
    ])).toEqual([2, 5, 6, 9, 14]);
  });

  test("distinguishes node launchers from shadowing functions and unrelated methods", () => {
    expect(reportedLines([
      'import * as cp from "node:child_process";',
      'import util from "node:util";',
      'function promisify(fn) { return fn; }',
      'function exec(command) {}',
      'const local = promisify(exec);',
      'local("git status");',
      'const unrelated = { promisify(fn) { return fn; } };',
      'unrelated.promisify(cp.exec)("git status");',
      'util.promisify(exec)("git status");',
      'promisify(cp.exec)("git status");',
      'util.promisify(cp.exec)("git status");',
      'function f(util) { util.promisify(cp.exec)("git status"); }',
      'function g(cp) { util.promisify(cp.exec)("git status"); }',
    ])).toEqual([11]);
  });

  test("SET-632: flags a newly introduced bare git spawn", () => {
    const violations = scanGitEnvSource(
      "packages/core/src/example.ts",
      `
import { execFile } from "node:child_process";
async function outputRootIsIgnored(cwd: string) {
  await execFile("git", ["check-ignore", "-q", "--", "out/"], { cwd });
}
`
    );

    expect(violations).toEqual([
      {
        column: 9,
        file: "packages/core/src/example.ts",
        line: 4,
        owner: "outputRootIsIgnored",
        text: 'execFile("git", ["check-ignore", "-q", "--", "out/"], { cwd })',
      },
    ]);
  });

  test("SET-632: flags inherited-env test inits and accepts sanitized helpers", () => {
    expect(
      scanGitEnvSource(
        "packages/core/src/__tests__/example.test.ts",
        `execFileSync("git", ["init", "-q", root]);`
      )
    ).toHaveLength(1);

    expect(
      scanGitEnvSource(
        "packages/core/src/example.ts",
        `
import { gitSafeEnv } from "./git-env";
await execFile("git", ["status"], { cwd, env: gitSafeEnv() });
Bun.spawn({ cmd: ["git", "status"], env: gitSafeEnv() });
const env = gitSafeEnv();
Bun.spawn(["git", "rev-parse", "HEAD"], { env });
Bun.spawn({ cmd: ["git", "status"], env: testGitEnv() });
`
      )
    ).toEqual([]);
  });

  test("SET-632: resolves local argv aliases and rejects ambient env restored after sanitizing", () => {
    const violations = scanGitEnvSource(
      "packages/core/src/example.ts",
      `
import { gitSafeEnv } from "./git-env";
const command = ["git", "status"] as const;
const inherited = process.env;
Bun.spawn(command, { env: { ...gitSafeEnv(), ...inherited } });
const args = command;
Bun.spawn({ cmd: [...args], env: gitSafeEnv() });
`
    );

    expect(violations).toHaveLength(1);
    expect(violations[0]?.text).toBe(
      "Bun.spawn(command, { env: { ...gitSafeEnv(), ...inherited } })"
    );
  });

  test("SET-632: rejects copied ambient env restored after sanitizing", () => {
    const violations = scanGitEnvSource(
      "packages/core/src/example.ts",
      `
const inherited = { ...process.env };
Bun.spawn(["git", "status"], { env: { ...gitSafeEnv(), ...inherited } });
`
    );

    expect(violations).toHaveLength(1);
  });

  test("SET-632: resolves aliases from their lexical scope", () => {
    const violations = scanGitEnvSource(
      "packages/core/src/example.ts",
      `
const env = process.env;
{
  const env = gitSafeEnv();
  void env;
}
Bun.spawn(["git", "status"], { env });
`
    );

    expect(violations).toHaveLength(1);
  });

  test("SET-632: any intervening binding shadows an outer sanitized alias", () => {
    const shadowingForms = {
      arrowParameter: `const run = (env) => Bun.spawn(["git", "status"], { env });`,
      blockFunction: `{ function env() {} Bun.spawn(["git", "status"], { env }); }`,
      catchBinding: `try {} catch (env) { Bun.spawn(["git", "status"], { env }); }`,
      destructuredParameter: `function run({ env }) { Bun.spawn(["git", "status"], { env }); }`,
      destructuring: `function run(o) { const { env } = o; Bun.spawn(["git", "status"], { env }); }`,
      forIn: `for (const env in envs) Bun.spawn(["git", "status"], { env });`,
      forOf: `for (const env of envs) { Bun.spawn(["git", "status"], { env }); }`,
      functionParameter: `function run(env) { Bun.spawn(["git", "status"], { env }); }`,
      laterDeclaration: `function run() { const go = () => Bun.spawn(["git", "status"], { env }); const env = process.env; go(); }`,
      switchCase: `switch (mode) { case 1: const env = process.env; Bun.spawn(["git", "status"], { env }); }`,
    };

    for (const [form, body] of Object.entries(shadowingForms)) {
      const violations = scanGitEnvSource(
        "packages/core/src/example.ts",
        `const env = gitSafeEnv();\n${body}\n`
      );
      expect({ form, violations: violations.length }).toEqual({ form, violations: 1 });
    }
  });

  test("SET-632: sanitizer mentions outside an environment spread do not satisfy the guard", () => {
    const violations = scanGitEnvSource(
      "packages/core/src/example.ts",
      `
Bun.spawn(["git", "status"], { env: { PATH: gitSafeEnv().PATH } });
Bun.spawn(["git", "status"], { env: { ...gitSafeEnv(), GIT_DIR: ".git" } });
`
    );
    expect(violations).toHaveLength(2);
  });

  test("SET-632: scans production and test TypeScript under apps, packages, and scripts", () => {
    expect(isGitEnvSourcePath("packages/core/src/render-project-hooks.ts")).toBe(true);
    expect(isGitEnvSourcePath("packages/core/src/__tests__/render-project-hooks.test.ts")).toBe(true);
    expect(isGitEnvSourcePath("scripts/test-sandbox.ts")).toBe(true);
    expect(isGitEnvSourcePath("docs/project/tenets.md")).toBe(false);
  });

  test("the standalone env package's isolatedGitEnv strips every key gitSafeEnv strips", () => {
    const targeting = [
      "GIT_ALTERNATE_OBJECT_DIRECTORIES",
      "GIT_COMMON_DIR",
      "GIT_DIR",
      "GIT_GRAFT_FILE",
      "GIT_IMPLICIT_WORK_TREE",
      "GIT_INDEX_FILE",
      "GIT_NAMESPACE",
      "GIT_NO_REPLACE_OBJECTS",
      "GIT_OBJECT_DIRECTORY",
      "GIT_PREFIX",
      "GIT_REPLACE_REF_BASE",
      "GIT_SHALLOW_FILE",
      "GIT_WORK_TREE",
    ];
    const inherited = Object.fromEntries([...targeting, "HOME"].map((key) => [key, "/x"]));
    expect(gitRepositoryTargetingKeys(inherited)).toEqual(targeting);
    expect(gitRepositoryTargetingKeys(isolatedGitEnv(inherited))).toEqual([]);
    expect(isolatedGitEnv(inherited)["HOME"]).toBe("/x");
  });
});
