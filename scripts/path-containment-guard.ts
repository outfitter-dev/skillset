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
    if (ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node)) {
      visitFor(node, names, visit);
      return;
    }
    const branches = conditionalBranches(node);
    if (branches) {
      const [condition, first, second] = branches;
      visit(condition, names);
      const taken = copyBindings(names);
      const other = second ? copyBindings(names) : names;
      visit(first, taken);
      if (second) visit(second, other);
      // Without an else, the incoming binding survives the skipped branch.
      joinBindings(names, taken, other);
      return;
    }
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node)) && ts.isIdentifier(node.name)) {
      const origins = node.initializer ? originsOf(node.initializer, names) : [];
      const binding = isVarList(node.parent) && names.get(node.name.text);
      if (!binding) {
        names.set(node.name.text, { origins });
      } else if (node.initializer || ts.isForOfStatement(node.parent.parent) || ts.isForInStatement(node.parent.parent)) {
        // A bare `var x` redeclaration leaves x alone. An iterator assigns it.
        binding.origins = origins;
      }
    }
    if (ts.isBinaryExpression(node)) {
      const { left, operatorToken, right } = node;
      if (operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(left)) {
        const binding = names.get(left.text);
        if (binding) binding.origins = originsOf(right, names);
      }
      if (isEqualityOperator(operatorToken.kind)) {
        if (
          (originsOf(right, names).includes("parent") && originsOf(left, names).includes("relative")) ||
          (originsOf(left, names).includes("parent") && originsOf(right, names).includes("relative"))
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

type Origin = "realpath" | "relative" | "resolve"
  | "parent" | "parent-prefix" | "dotted" | "native-prefix" | "slash-prefix";
type Origins = readonly Origin[];
// A block can assign to an outer binding, but a new declaration shadows it.
type Bindings = Map<string, { origins: Origins }>;

function union(a: Origins = [], b: Origins = []): Origins {
  if (a === b || b.length === 0) return a;
  if (a.length === 0) return b;
  return [...new Set([...a, ...b])];
}

function joinBindings(names: Bindings, taken: Bindings, other = names): void {
  for (const [name, binding] of names) {
    binding.origins = union(taken.get(name)?.origins, other.get(name)?.origins);
  }
}

function visitFor(
  node: ts.ForStatement | ts.ForOfStatement | ts.ForInStatement,
  names: Bindings,
  visit: (node: ts.Node, names: Bindings) => void
): void {
  // Initializers and iterable expressions run even if there are no iterations.
  const loop = new Map(names);
  if (ts.isForStatement(node)) {
    if (node.initializer) visit(node.initializer, loop);
    if (node.condition) visit(node.condition, loop);
  } else {
    visit(node.expression, loop);
  }
  const taken = copyBindings(loop);
  const local = new Map(taken);
  if (!ts.isForStatement(node)) {
    // A loop declaration shadows the outer name. An existing iterator is assigned.
    const binding = ts.isIdentifier(node.initializer) && local.get(node.initializer.text);
    if (binding) binding.origins = [];
    else visit(node.initializer, local);
  }
  visit(node.statement, local);
  if (ts.isForStatement(node) && node.incrementor) visit(node.incrementor, local);
  joinBindings(loop, taken);
}

function conditionalBranches(
  node: ts.Node
): [condition: ts.Node, first: ts.Node, second?: ts.Node | undefined] | undefined {
  if (ts.isIfStatement(node)) {
    return [node.expression, node.thenStatement, node.elseStatement];
  }
  if (ts.isWhileStatement(node)) return [node.expression, node.statement];
  if (ts.isConditionalExpression(node)) return [node.condition, node.whenTrue, node.whenFalse];
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken ||
      op === ts.SyntaxKind.QuestionQuestionToken) return [node.left, node.right];
  }
  return undefined;
}

function copyBindings(outer: Bindings): Bindings {
  const local: Bindings = new Map();
  for (const [name, binding] of outer) local.set(name, { ...binding });
  return local;
}

function isVarList(node: ts.Node): node is ts.VariableDeclarationList {
  return ts.isVariableDeclarationList(node) && (node.flags & ts.NodeFlags.BlockScoped) === 0;
}

function startsVarScope(node: ts.Node): boolean {
  return ts.isSourceFile(node) || ts.isFunctionLike(node) ||
    ts.isModuleBlock(node) || ts.isClassStaticBlockDeclaration(node);
}

function scopeFor(node: ts.Node, outer: Bindings): Bindings {
  if (!startsVarScope(node)) {
    // Catch parameters live outside the body block. Switch cases share one scope.
    return ts.isBlock(node) || ts.isCatchClause(node) || ts.isCaseBlock(node)
      ? new Map(outer)
      : outer;
  }
  // Hoist the binding, not its initializer. Blocks share it and conditional
  // branches can join its origins even when the declaration is inside a loop.
  const names = copyBindings(outer);
  const collect = (child: ts.Node): void => {
    if (startsVarScope(child)) return;
    if (isVarList(child)) {
      for (const declaration of child.declarations) {
        if (ts.isIdentifier(declaration.name)) names.set(declaration.name.text, { origins: [] });
      }
    }
    ts.forEachChild(child, collect);
  };
  ts.forEachChild(node, collect);
  return names;
}

function originsOf(node: ts.Expression, names: Bindings): Origins {
  const value = firstSegmentOrSelf(node);
  if (ts.isIdentifier(value)) return names.get(value.text)?.origins ?? [];
  if (ts.isConditionalExpression(value)) {
    return union(originsOf(value.whenTrue, names), originsOf(value.whenFalse, names));
  }
  if (!ts.isCallExpression(value)) return prefixesOf(value, names);
  if (isNamedCall(value, "relative")) return ["relative"];
  if (isNamedCall(value, "resolve")) return ["resolve"];
  if (isNamedCall(value, "realpath") || isNamedCall(value, "realpathSync")) return ["realpath"];
  // Normalizers can take a string in any position alongside options.
  return value.arguments.some((arg) => originsOf(arg, names).includes("relative")) ? ["relative"] : [];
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
    (originsOf(argument, names).includes("relative") || (ts.isIdentifier(argument) && argument.text.startsWith("relative")))) {
    return "isAbsolute(relative) belongs in path.ts";
  }
  if (!ts.isPropertyAccessExpression(call.expression)) return undefined;
  const method = call.expression.name.text;
  if (method !== "startsWith" && method !== "includes") return undefined;
  const origins = originsOf(call.expression.expression, names);
  const prefixes = originsOf(argument, names);
  if (origins.includes("relative") &&
    (prefixes.includes("parent") || prefixes.includes("parent-prefix") || (method === "startsWith" && prefixes.includes("dotted")))) {
    return `relative(...).${method}('..') belongs in path.ts`;
  }
  if (method !== "startsWith") return undefined;
  const origin = origins.find(value => value === "realpath" || value === "resolve");
  if (origin && (prefixes.includes("native-prefix") || prefixes.includes("slash-prefix"))) {
    return `${origin} slash-prefix comparison belongs in path.ts`;
  }
  if (prefixes.includes("native-prefix")) {
    return "native separator-prefix comparison belongs in path.ts";
  }
  return undefined;
}

function isEqualityOperator(kind: ts.SyntaxKind): boolean {
  return kind === ts.SyntaxKind.EqualsEqualsEqualsToken || kind === ts.SyntaxKind.ExclamationEqualsEqualsToken;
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

// Record the prefix when it is constructed, so changing a later alias
// cannot change the meaning of earlier comparisons.
function prefixesOf(node: ts.Expression, names: Bindings): Origins {
  if (ts.isStringLiteralLike(node)) {
    if (node.text === "..") return ["parent"];
    if (/^\.\.[\\/]/u.test(node.text)) return ["parent-prefix"];
    if (node.text.startsWith("..")) return ["dotted"];
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const origins = originsOf(node.left, names);
    const prefixes = origins.filter((value) =>
      value === "parent-prefix" || value === "native-prefix" || value === "slash-prefix"
    );
    if (origins.includes("parent")) {
      return union(prefixes, [isSeparator(node.right) ? "parent-prefix" : "dotted"]);
    }
    if (prefixes.length > 0 || !isSeparator(node.right)) return prefixes;
    // Literal separators also appear in logical resource names. Require
    // a resolved receiver unless both the root and separator are dynamic.
    return [ts.isStringLiteralLike(node.left) || ts.isStringLiteralLike(node.right)
      ? "slash-prefix" : "native-prefix"];
  }
  if (ts.isTemplateExpression(node)) {
    if (node.head.text === "..") return ["parent-prefix"];
    for (const [index, { expression, literal }] of node.templateSpans.entries()) {
      if (index > 0 && !ts.isStringLiteralLike(expression) && isSeparator(expression)) return ["native-prefix"];
      if (literal.text.startsWith("/") || isSeparator(expression)) return ["slash-prefix"];
    }
  }
  return [];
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
