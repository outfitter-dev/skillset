/**
 * Git subprocess environment guard (SET-632).
 *
 * Hook-exported `GIT_DIR` (and related repository-targeting variables) override
 * `git -C` and cwd discovery. Direct Git calls through argv, Node shell commands,
 * promisified child processes and Bun shell tags must use the shared sanitized
 * environment (`gitSafeEnv`, `gitReadOnlyEnv`, or the test helper `testGitEnv`).
 * Command wrappers must sanitize at their spawn site; this syntax guard does not
 * attempt interprocedural data flow through wrapper parameters.
 */

import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";

import {
  gitRepositoryTargetingKeys,
  gitSafeEnv,
} from "../apps/skillset/src/git-env";
import {
  calleeName,
  findProperty,
  localInitializer,
  staticPropertyName,
  unwrapExpression,
} from "./git-env-bindings";
import { gitShell, isGitSpawn, optionsObject } from "./git-env-commands";

export interface GitEnvViolation {
  readonly column: number;
  readonly file: string;
  readonly line: number;
  readonly owner: string;
  readonly text: string;
}

// `isolatedGitEnv` is the standalone `@skillset/env` package's own copy, which
// cannot import `@skillset/core`; a test holds it to a superset of `gitSafeEnv`.
const SANITIZER_NAMES = new Set(["gitReadOnlyEnv", "gitSafeEnv", "isolatedGitEnv", "testGitEnv"]);

export function isGitEnvSourcePath(path: string): boolean {
  return /^(?:apps|packages|scripts)\//u.test(path) && path.endsWith(".ts");
}

export function scanGitEnvSource(file: string, content: string): readonly GitEnvViolation[] {
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const violations: GitEnvViolation[] = [];

  const visit = (node: ts.Node): void => {
    if (isUnsanitizedGitInvocation(node)) {
      const start = source.getLineAndCharacterOfPosition(node.getStart(source));
      violations.push({
        column: start.character + 1,
        file,
        line: start.line + 1,
        owner: ownerOf(node, source),
        text: normalizedText(node, source),
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return violations;
}

function isUnsanitizedGitInvocation(node: ts.Node): boolean {
  if (ts.isTaggedTemplateExpression(node)) {
    const shell = gitShell(node);
    return shell !== undefined && (shell.env === undefined || !expressionIsSanitized(shell.env));
  }
  return ts.isCallExpression(node) && isGitSpawn(node) && !envIsSanitized(node);
}

function envIsSanitized(node: ts.CallExpression): boolean {
  const options = optionsObject(node);
  if (options === undefined) return false;
  const envProp = findProperty(options, "env");
  if (envProp === undefined) return false;
  if (ts.isShorthandPropertyAssignment(envProp)) {
    return identifierIsSanitized(envProp.name);
  }
  if (ts.isPropertyAssignment(envProp)) {
    return expressionIsSanitized(envProp.initializer);
  }
  return false;
}

function expressionIsSanitized(
  node: ts.Expression,
  seen: ReadonlySet<ts.Node> = new Set()
): boolean {
  const expression = unwrapExpression(node);
  if (seen.has(expression)) return false;
  const nextSeen = new Set(seen).add(expression);
  if (ts.isCallExpression(expression)) {
    return sanitizerCallName(expression) !== undefined;
  }
  if (ts.isIdentifier(expression)) {
    const initializer = localInitializer(expression);
    return initializer !== undefined && expressionIsSanitized(initializer, nextSeen);
  }
  if (ts.isObjectLiteralExpression(expression)) {
    let includesSanitizedEnv = false;
    for (const property of expression.properties) {
      if (ts.isSpreadAssignment(property)) {
        if (expressionIsAmbientEnv(property.expression, nextSeen)) return false;
        includesSanitizedEnv ||= expressionIsSanitized(property.expression, nextSeen);
        continue;
      }
      if (restoresGitVariable(property)) return false;
    }
    return includesSanitizedEnv;
  }
  if (ts.isConditionalExpression(expression)) {
    return (
      expressionIsSanitized(expression.whenTrue, nextSeen) &&
      expressionIsSanitized(expression.whenFalse, nextSeen)
    );
  }
  return false;
}

function sanitizerCallName(node: ts.CallExpression): string | undefined {
  const name = calleeName(node);
  return name !== undefined && SANITIZER_NAMES.has(name) ? name : undefined;
}

function identifierIsSanitized(id: ts.Identifier): boolean {
  const initializer = localInitializer(id);
  return initializer !== undefined && expressionIsSanitized(initializer);
}

function restoresGitVariable(property: ts.ObjectLiteralElementLike): boolean {
  const name = staticPropertyName(property);
  return name !== undefined && gitRepositoryTargetingKeys({ [name]: "guard-probe" }).length > 0;
}

function expressionIsAmbientEnv(
  node: ts.Expression,
  seen: ReadonlySet<ts.Node> = new Set()
): boolean {
  const expression = unwrapExpression(node);
  if (seen.has(expression)) return false;
  const nextSeen = new Set(seen).add(expression);
  if (
    (ts.isPropertyAccessExpression(expression) && expression.name.text === "env") ||
    (ts.isElementAccessExpression(expression) &&
      ts.isStringLiteralLike(expression.argumentExpression) && expression.argumentExpression.text === "env")
  ) {
    return ts.isIdentifier(expression.expression) &&
      (expression.expression.text === "process" || expression.expression.text === "Bun");
  }
  if (ts.isConditionalExpression(expression)) {
    return expressionIsAmbientEnv(expression.whenTrue, nextSeen) ||
      expressionIsAmbientEnv(expression.whenFalse, nextSeen);
  }
  if (ts.isBinaryExpression(expression)) {
    switch (expression.operatorToken.kind) {
      case ts.SyntaxKind.AmpersandAmpersandToken:
        return expressionIsAmbientEnv(expression.right, nextSeen);
      case ts.SyntaxKind.BarBarToken:
      case ts.SyntaxKind.QuestionQuestionToken:
        return expressionIsAmbientEnv(expression.left, nextSeen) ||
          expressionIsAmbientEnv(expression.right, nextSeen);
    }
  }
  if (ts.isIdentifier(expression)) {
    const initializer = localInitializer(expression);
    return initializer !== undefined && expressionIsAmbientEnv(initializer, nextSeen);
  }
  if (ts.isObjectLiteralExpression(expression)) {
    return expression.properties.some(
      (property) => ts.isSpreadAssignment(property)
        ? expressionIsAmbientEnv(property.expression, nextSeen)
        : restoresGitVariable(property)
    );
  }
  return false;
}

function ownerOf(node: ts.Node, source: ts.SourceFile): string {
  let variableOwner: string | undefined;
  for (let current: ts.Node | undefined = node; current !== undefined; current = current.parent) {
    if (ts.isFunctionDeclaration(current) && current.name !== undefined) return current.name.text;
    if (ts.isMethodDeclaration(current) && ts.isIdentifier(current.name)) return current.name.text;
    if (ts.isVariableDeclaration(current) && ts.isIdentifier(current.name)) {
      variableOwner ??= current.name.text;
    }
  }
  return variableOwner ?? "<module>";
}

function normalizedText(node: ts.Node, source: ts.SourceFile): string {
  return node.getText(source).replace(/\s+/gu, " ").trim();
}

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));

async function gitFiles(): Promise<readonly string[]> {
  const proc = Bun.spawn(["git", "ls-files", "--cached", "--others", "--exclude-standard"], {
    cwd: rootDir,
    env: gitSafeEnv(),
    stderr: "pipe",
    stdout: "pipe",
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  if (exitCode !== 0) throw new Error(`git ls-files failed: ${stderr.trim()}`);
  return stdout.split("\n").filter(Boolean);
}

async function main(): Promise<void> {
  const files = (await gitFiles()).filter((file) => isGitEnvSourcePath(file) && existsSync(`${rootDir}/${file}`));
  const violations: GitEnvViolation[] = [];
  for (const file of files) {
    violations.push(...scanGitEnvSource(file, await Bun.file(`${rootDir}/${file}`).text()));
  }

  if (violations.length === 0) {
    console.error(
      `skillset: git env guard scanned ${files.length} files; no unsanitized git spawns found`
    );
    return;
  }

  console.error(`skillset: git env guard found ${violations.length} unsanitized git spawn(s):`);
  for (const violation of violations) {
    console.error(`  ${violation.file}:${violation.line}:${violation.column} ${violation.owner}`);
    console.error(`    ${violation.text}`);
  }
  console.error(
    "skillset: pass env: gitSafeEnv() (or gitReadOnlyEnv() / testGitEnv()) to every git spawn."
  );
  process.exit(1);
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
