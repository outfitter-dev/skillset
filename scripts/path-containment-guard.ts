/**
 * Path-containment guard (SET-634).
 *
 * Keep filesystem containment in the reviewed path helpers. A syntax scan
 * tracks local bindings, normalizers and common parent/absolute checks.
 * It deliberately leaves comparisons of logical resource paths alone.
 */

import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";

import { gitSafeEnv } from "../apps/skillset/src/git-env";

export interface PathContainmentViolation {
  readonly file: string;
  readonly label: string;
  readonly line: number;
  readonly text: string;
}

// @skillset/env must remain installable without Core. Only its own path
// boundary gets the same exception as the shared compiler implementation.
const OWNED_HELPERS = new Set([
  "packages/core/src/path.ts",
  "packages/env/src/config/paths.ts",
]);

export function isScannablePathContainmentPath(path: string): boolean {
  if (OWNED_HELPERS.has(path)) return false;
  if (path.includes("/__tests__/")) return false;
  if (path.endsWith(".test.ts")) return false;
  if (!path.endsWith(".ts")) return false;
  return path.startsWith("apps/") || path.startsWith("packages/") || path.startsWith("scripts/");
}

export function scanPathContainmentContent(
  file: string,
  content: string
): readonly PathContainmentViolation[] {
  const violations: PathContainmentViolation[] = [];
  const lines = content.split(/\r?\n/u);
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const report = (node: ts.Node, label: string): void => {
    const start = source.getLineAndCharacterOfPosition(node.getStart(source));
    const text = lines[start.line]?.trim() ?? "";
    if (violations.some((violation) => violation.line === start.line + 1 && violation.label === label)) {
      return;
    }
    violations.push({ file, label, line: start.line + 1, text });
  };

  const visit = (node: ts.Node, outer: Bindings): void => {
    const names = scopeFor(node, outer);
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node)) && ts.isIdentifier(node.name)) {
      names.set(node.name.text, { origin: node.initializer && originOf(node.initializer, names) });
    }
    if (ts.isBinaryExpression(node)) {
      const { left, operatorToken, right } = node;
      if (operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(left)) {
        const binding = names.get(left.text);
        if (binding) binding.origin = originOf(right, names);
      }
      if (isEqualityOperator(operatorToken.kind)) {
        if (
          (isParentLiteral(right) && originOf(left, names) === "relative") ||
          (isParentLiteral(left) && originOf(right, names) === "relative")
        ) {
          report(node, "relative(...) === '..' belongs in path.ts");
        }
      }
    }
    if (ts.isCallExpression(node)) {
      const violation = checkPathCall(node, names);
      if (violation) report(node, violation);
    }
    ts.forEachChild(node, (child) => visit(child, names));
  };
  visit(source, new Map());
  return violations;
}

function unwrapExpression(node: ts.Expression): ts.Expression {
  let current = node;
  while (true) {
    if (
      ts.isAwaitExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isParenthesizedExpression(current)
    ) {
      current = current.expression;
      continue;
    }
    if (
      ts.isCallExpression(current) &&
      ts.isPropertyAccessExpression(current.expression) &&
      (current.expression.name.text === "replaceAll" || current.expression.name.text === "replace")
    ) {
      current = current.expression.expression;
      continue;
    }
    return current;
  }
}

type Origin = "realpath" | "relative" | "resolve";
// A block can assign to an outer binding, but a new declaration shadows it.
type Bindings = Map<string, { origin: Origin | undefined }>;

function scopeFor(node: ts.Node, outer: Bindings): Bindings {
  // A nested function can inspect captures. Its body need not execute here.
  if (ts.isFunctionLike(node)) {
    const local: Bindings = new Map();
    for (const [name, binding] of outer) local.set(name, { ...binding });
    return local;
  }
  return ts.isBlock(node) ? new Map(outer) : outer;
}

function originOf(node: ts.Expression, names: Bindings): Origin | undefined {
  const value = firstSegmentOrSelf(node);
  if (ts.isIdentifier(value)) return names.get(value.text)?.origin;
  if (!ts.isCallExpression(value)) return undefined;
  if (isNamedCall(value, "relative")) return "relative";
  if (isNamedCall(value, "resolve")) return "resolve";
  if (isNamedCall(value, "realpath") || isNamedCall(value, "realpathSync")) return "realpath";
  // Normalizers can take a string in any position alongside options.
  return value.arguments.some((arg) => originOf(arg, names) === "relative") ? "relative" : undefined;
}

function firstSegmentOrSelf(node: ts.Expression): ts.Expression {
  const current = unwrapExpression(node);
  if (!ts.isElementAccessExpression(current) || !ts.isNumericLiteral(current.argumentExpression) ||
    current.argumentExpression.text !== "0") return current;
  const call = current.expression;
  if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression) ||
    call.expression.name.text !== "split" || !isSeparator(call.arguments[0])) return current;
  return call.expression.expression;
}

function checkPathCall(call: ts.CallExpression, names: Bindings): string | undefined {
  const [argument] = call.arguments;
  if (argument === undefined) return undefined;
  if (isNamedCall(call, "isAbsolute") &&
    (originOf(argument, names) === "relative" || (ts.isIdentifier(argument) && argument.text.startsWith("relative")))) {
    return "isAbsolute(relative) belongs in path.ts";
  }
  if (!ts.isPropertyAccessExpression(call.expression)) return undefined;
  const method = call.expression.name.text;
  if (method !== "startsWith" && method !== "includes") return undefined;
  const origin = originOf(call.expression.expression, names);
  if (origin === "relative" && isParentPrefixLiteral(argument, method)) {
    return `relative(...).${method}('..') belongs in path.ts`;
  }
  if (method === "startsWith" && (origin === "realpath" || origin === "resolve") && isSlashPrefix(argument)) {
    return `${origin} slash-prefix comparison belongs in path.ts`;
  }
  if (method === "startsWith" && isNativeRootPrefix(argument)) {
    return "native separator-prefix comparison belongs in path.ts";
  }
  return undefined;
}

function isEqualityOperator(kind: ts.SyntaxKind): boolean {
  return kind === ts.SyntaxKind.EqualsEqualsEqualsToken || kind === ts.SyntaxKind.ExclamationEqualsEqualsToken;
}

function isParentLiteral(node: ts.Expression): boolean {
  return (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && node.text === "..";
}

function isNamedCall(node: ts.Expression, name: string): boolean {
  if (!ts.isCallExpression(node)) return false;
  const { expression } = node;
  if (ts.isIdentifier(expression)) return expression.text === name;
  return ts.isPropertyAccessExpression(expression) && expression.name.text === name;
}

function isSeparator(node: ts.Expression | undefined): boolean {
  if (!node) return false;
  if (ts.isStringLiteralLike(node)) return node.text === "/" || node.text === "\\";
  return (ts.isIdentifier(node) && node.text === "sep") ||
    (ts.isPropertyAccessExpression(node) && node.name.text === "sep");
}

function isSeparatorSuffix(node: ts.Expression): node is ts.BinaryExpression {
  return ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken && isSeparator(node.right);
}

function isNativeRootPrefix(node: ts.Expression): boolean {
  // A literal slash can describe a logical resource name. Require a native
  // separator and a dynamic root when the receiver's origin is unknown.
  if (isSeparatorSuffix(node)) {
    return !ts.isStringLiteralLike(node.left) && !ts.isStringLiteralLike(node.right);
  }
  if (!ts.isTemplateExpression(node)) return false;
  return node.templateSpans.some(({ expression }, index) =>
    index > 0 && !ts.isStringLiteralLike(expression) && isSeparator(expression)
  );
}

function isParentPrefixLiteral(node: ts.Expression, method: "includes" | "startsWith"): boolean {
  if (ts.isStringLiteralLike(node)) {
    return method === "startsWith" ? node.text.startsWith("..") : /^\.{2}(?:[\\/]|$)/u.test(node.text);
  }
  if (isSeparatorSuffix(node)) return isParentLiteral(node.left);
  return ts.isTemplateExpression(node) && node.head.text === "..";
}

function isSlashPrefix(node: ts.Expression): boolean {
  if (isSeparatorSuffix(node)) return true;
  return ts.isTemplateExpression(node) && node.templateSpans.some(
    (span) => span.literal.text.startsWith("/") || isSeparator(span.expression)
  );
}

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));

async function runText(command: readonly string[]): Promise<string> {
  const subprocess = Bun.spawn([...command], {
    cwd: rootDir,
    env: gitSafeEnv(),
    stderr: "pipe",
    stdout: "pipe",
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    subprocess.exited,
    new Response(subprocess.stdout).text(),
    new Response(subprocess.stderr).text(),
  ]);
  if (exitCode !== 0) throw new Error(`${command.join(" ")} failed: ${stderr.trim()}`);
  return stdout;
}

async function main(): Promise<void> {
  const files = (await runText(["git", "ls-files", "--cached", "--others", "--exclude-standard"]))
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const scannable = files.filter(isScannablePathContainmentPath);
  const violations: PathContainmentViolation[] = [];

  for (const file of scannable) {
    const path = `${rootDir}/${file}`;
    if (!existsSync(path)) continue;
    violations.push(...scanPathContainmentContent(file, await Bun.file(path).text()));
  }

  if (violations.length === 0) {
    console.error(
      `skillset: path containment guard scanned ${scannable.length} source files; OS-path checks stay in path.ts`
    );
    return;
  }

  console.error(`skillset: path containment guard found ${violations.length} inline OS-path check(s):`);
  for (const violation of violations) {
    console.error(`  ${violation.file}:${violation.line}: ${violation.label}`);
    console.error(`    ${violation.text}`);
  }
  console.error("skillset: use isPathInside, resolveInside, or assertRealPathInside from packages/core/src/path.ts.");
  process.exit(1);
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
