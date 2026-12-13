/** Direct Git commands in child process calls, argv and Bun shell tags. */
import ts from "typescript";

import {
  calleeName,
  findProperty,
  importedName,
  localBinding,
  localInitializer,
  unwrapExpression,
} from "./git-env-bindings";

const SPAWN_CALLEES = new Set([
  "exec",
  "execFile",
  "execFileAsync",
  "execFileSync",
  "execSync",
  "spawn",
  "spawnSync",
]);

interface ShellEnvironment {
  readonly env: ts.Expression | undefined;
}

const isShellGit = (node: ts.Expression): boolean => {
  if (!ts.isTemplateExpression(node) && !ts.isStringLiteralLike(node)) {
    return false;
  }
  const text = ts.isTemplateExpression(node) ? node.head.text : node.text;
  return /^\s*(?:git(?:\.exe)?|"git(?:\.exe)?"|'git(?:\.exe)?')(?=\s|$)/iu.test(
    text
  );
};

const shellDefaults = (
  expr: ts.Expression,
  seen = new Set<ts.Expression>()
): ShellEnvironment | undefined => {
  if (seen.has(expr)) {
    return undefined;
  }
  seen.add(expr);
  const tag = unwrapExpression(expr);
  if (
    ts.isCallExpression(tag) &&
    ts.isPropertyAccessExpression(tag.expression)
  ) {
    const defaults = shellDefaults(tag.expression.expression, seen);
    // Calling $.env() with no argument restores the ambient environment.
    if (defaults && tag.expression.name.text === "env") {
      return { env: tag.arguments[0] };
    }
    return defaults;
  }
  if (ts.isPropertyAccessExpression(tag)) {
    return tag.name.text === "$" &&
      ts.isIdentifier(tag.expression) &&
      tag.expression.text === "Bun"
      ? { env: undefined }
      : undefined;
  }
  if (!ts.isIdentifier(tag)) {
    return undefined;
  }
  const binding = localBinding(tag);
  if (binding && !ts.isImportSpecifier(binding)) {
    return shellDefaults(binding, seen);
  }
  return importedName(tag, "bun") === "$" ? { env: undefined } : undefined;
};

/** The command's last .env(...) overrides any shell default set on its tag. */
export const gitShell = (
  node: ts.TaggedTemplateExpression
): ShellEnvironment | undefined => {
  if (!isShellGit(node.template)) {
    return undefined;
  }
  const defaults = shellDefaults(node.tag);
  if (!defaults) {
    return undefined;
  }
  let { env } = defaults;
  let receiver: ts.Expression = node;
  while (
    ts.isPropertyAccessExpression(receiver.parent) &&
    ts.isCallExpression(receiver.parent.parent) &&
    receiver.parent.parent.expression === receiver.parent
  ) {
    const method = receiver.parent;
    const call = receiver.parent.parent;
    if (method.name.text === "env") {
      [env] = call.arguments;
    }
    receiver = call;
  }
  return { env };
};

const launcher = (
  expr: ts.Expression,
  seen = new Set<ts.Expression>()
): string | undefined => {
  if (seen.has(expr)) {
    return undefined;
  }
  seen.add(expr);
  const node = unwrapExpression(expr);
  if (ts.isPropertyAccessExpression(node)) {
    return node.name.text;
  }
  if (ts.isIdentifier(node)) {
    const binding = localBinding(node);
    if (binding && !ts.isImportSpecifier(binding)) {
      return launcher(binding, seen);
    }
    return importedName(node, "child_process") ?? node.text;
  }
  if (!ts.isCallExpression(node)) {
    return undefined;
  }
  const method = node.expression;
  const [wrapped] = node.arguments;
  if (wrapped === undefined) {
    return undefined;
  }
  if (
    (ts.isIdentifier(method) &&
      (method.text === "promisify" ||
        importedName(method, "util") === "promisify")) ||
    (ts.isPropertyAccessExpression(method) && method.name.text === "promisify")
  ) {
    return launcher(wrapped, seen);
  }
  return undefined;
};

const isGitString = (node: ts.Expression): boolean =>
  ts.isStringLiteralLike(node) && /^git(?:\.exe)?$/iu.test(node.text);

const expressionStartsWithGit = (
  node: ts.Expression,
  shell = false,
  seen: ReadonlySet<ts.Node> = new Set()
): boolean => {
  const expression = unwrapExpression(node);
  if (seen.has(expression)) {
    return false;
  }
  const nextSeen = new Set(seen).add(expression);
  if (shell && isShellGit(expression)) {
    return true;
  }
  if (isGitString(expression)) {
    return true;
  }
  if (ts.isArrayLiteralExpression(expression)) {
    const [first] = expression.elements;
    if (first === undefined) {
      return false;
    }
    return expressionStartsWithGit(
      ts.isSpreadElement(first) ? first.expression : first,
      false,
      nextSeen
    );
  }
  if (ts.isObjectLiteralExpression(expression)) {
    const cmd =
      findProperty(expression, "cmd") ?? findProperty(expression, "command");
    if (!cmd) {
      return false;
    }
    if (ts.isPropertyAssignment(cmd)) {
      return expressionStartsWithGit(cmd.initializer, false, nextSeen);
    }
    return (
      ts.isShorthandPropertyAssignment(cmd) &&
      expressionStartsWithGit(cmd.name, false, nextSeen)
    );
  }
  if (ts.isIdentifier(expression)) {
    const initializer = localInitializer(expression);
    return (
      initializer !== undefined &&
      expressionStartsWithGit(initializer, shell, nextSeen)
    );
  }
  return false;
};

export const isGitSpawn = (node: ts.CallExpression): boolean => {
  const [first] = node.arguments;
  if (first === undefined) {
    return false;
  }
  const name = calleeName(node);
  // Avoid tracing unrelated calls through every lexical scope. Shell commands
  // may have a subcommand in the first string, argv APIs need the executable.
  if (name !== undefined && SPAWN_CALLEES.has(name)) {
    return expressionStartsWithGit(
      first,
      name === "exec" || name === "execSync"
    );
  }
  if (ts.isPropertyAccessExpression(node.expression)) {
    return false;
  }
  if (!expressionStartsWithGit(first, true)) {
    return false;
  }
  const resolved = launcher(node.expression);
  if (resolved === undefined || !SPAWN_CALLEES.has(resolved)) {
    return false;
  }
  return expressionStartsWithGit(
    first,
    resolved === "exec" || resolved === "execSync"
  );
};

export const optionsObject = (
  node: ts.CallExpression
): ts.ObjectLiteralExpression | undefined => {
  const [first] = node.arguments;
  if (
    first !== undefined &&
    ts.isObjectLiteralExpression(first) &&
    expressionStartsWithGit(first)
  ) {
    return first;
  }
  for (let index = node.arguments.length - 1; index >= 0; index -= 1) {
    const argument = node.arguments[index];
    if (argument !== undefined && ts.isObjectLiteralExpression(argument)) {
      return argument;
    }
  }
  return undefined;
};
