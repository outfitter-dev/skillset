import ts from "typescript";

import { commandNames } from "./commands";
import { exported, parseSource } from "./declarations";
import { objectSchema, record, stringEnum } from "./schema";
import { sortFacts } from "./snapshot";
import type { SourcedFact } from "./snapshot";

interface T3Sources {
  readonly project: unknown;
  readonly scripts: string;
  readonly help: string;
}

// Only the exported project script builder injects these variables.
// Reading a mention in a comment, a type, or the worktreeLayout docs
// would conflate separate T3 and T3CODE environments.
const environmentBuilder = (file: ts.SourceFile) => {
  const functions = file.statements
    .filter(ts.isFunctionDeclaration)
    .filter(
      (node) => exported(node) && node.name?.text === "projectScriptRuntimeEnv"
    );
  const body = functions[0]?.body;
  if (functions.length !== 1 || !body) {
    throw new Error("T3 Code: missing projectScriptRuntimeEnv");
  }
  const last = body.statements.at(-1);
  if (
    !last ||
    !ts.isReturnStatement(last) ||
    !last.expression ||
    !ts.isIdentifier(last.expression) ||
    last.expression.text !== "env"
  ) {
    throw new Error("T3 Code: expected projectScriptRuntimeEnv to return env");
  }
  return body;
};

const envInitializer = (node: ts.VariableDeclaration) =>
  ts.isIdentifier(node.name) &&
  node.name.text === "env" &&
  node.initializer &&
  ts.isObjectLiteralExpression(node.initializer)
    ? node.initializer.properties
    : [];

const environmentFacts = (scripts: string): SourcedFact[] => {
  const file = parseSource("projectScripts.ts", scripts);
  const body = environmentBuilder(file);
  const facts: SourcedFact[] = [];
  const add = (key: string, value: ts.Expression) => {
    if (
      !/^T3CODE_[A-Z0-9_]+$/u.test(key) ||
      !ts.isPropertyAccessExpression(value) ||
      !value.getText(file).startsWith("input.")
    ) {
      throw new Error(`T3 Code: unsupported assignment to ${key}`);
    }
    facts.push({
      key,
      source: "project-scripts-source",
      subject: "env",
      value: value.getText(file),
    });
  };
  for (const statement of body.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const node of statement.declarationList.declarations) {
        for (const property of envInitializer(node)) {
          if (
            !ts.isPropertyAssignment(property) ||
            !ts.isIdentifier(property.name)
          ) {
            throw new Error("T3 Code: unsupported env initializer");
          }
          add(property.name.text, property.initializer);
        }
      }
    }
    if (
      ts.isIfStatement(statement) &&
      statement.expression.getText(file) === "input.worktreePath" &&
      ts.isBlock(statement.thenStatement)
    ) {
      for (const child of statement.thenStatement.statements) {
        if (
          !ts.isExpressionStatement(child) ||
          !ts.isBinaryExpression(child.expression)
        ) {
          continue;
        }
        const { left, operatorToken, right } = child.expression;
        if (
          operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ts.isPropertyAccessExpression(left) &&
          left.expression.getText(file) === "env"
        ) {
          add(left.name.text, right);
        }
      }
    }
  }
  for (const name of ["T3CODE_PROJECT_ROOT", "T3CODE_WORKTREE_PATH"]) {
    if (!facts.some((f) => f.key === name)) {
      throw new Error(`T3 Code: missing ${name} in projectScriptRuntimeEnv`);
    }
  }
  return facts;
};

export const extractT3CodeFacts = ({
  project,
  scripts,
  help,
}: T3Sources): SourcedFact[] => {
  const root = record(project, "t3.json");
  if (root.$id !== "https://t3.codes/schema/t3.json") {
    throw new Error("T3 Code: wrong project schema");
  }
  const { properties, fields } = objectSchema(root, "t3.json", [
    "defaultThreadEnvMode",
    "worktreeSubmodules",
    "worktreeLayout",
    "scripts",
  ]);
  const layout = objectSchema(properties.worktreeLayout, "worktreeLayout", [
    "create",
    "remove",
  ]);
  const array = record(properties.scripts, "scripts");
  if (
    array.type !== "array" ||
    typeof array.maxItems !== "number" ||
    !Number.isSafeInteger(array.maxItems) ||
    array.maxItems < 1
  ) {
    throw new Error("T3 Code: invalid scripts array or maximum");
  }
  const items = objectSchema(array.items, "project script", [
    "name",
    "command",
    "icon",
    "runOnWorktreeCreate",
    "async",
    "runOnSettle",
    "stopOnSettle",
  ]);
  for (const [schema, keys, type] of [
    [layout, ["create", "remove"], "string"],
    [items, ["name", "command"], "string"],
    [
      items,
      ["runOnWorktreeCreate", "async", "runOnSettle", "stopOnSettle"],
      "boolean",
    ],
  ] as const) {
    for (const key of keys) {
      if (record(schema.properties[key], key).type !== type) {
        throw new Error(`T3 Code: expected ${key} to be ${type}`);
      }
    }
  }
  const source = "t3-json-schema";
  return sortFacts([
    { key: "properties", source, subject: "settings", value: fields },
    {
      key: "defaultThreadEnvMode",
      source,
      subject: "settings",
      value: stringEnum(
        properties.defaultThreadEnvMode,
        "defaultThreadEnvMode"
      ),
    },
    {
      key: "worktreeSubmodules",
      source,
      subject: "worktrees",
      value: stringEnum(properties.worktreeSubmodules, "worktreeSubmodules"),
    },
    {
      key: "worktreeLayout",
      source,
      subject: "worktrees",
      value: layout.fields,
    },
    { key: "scripts", source, subject: "worktrees", value: items.fields },
    {
      key: "scripts.icon",
      source,
      subject: "worktrees",
      value: stringEnum(items.properties.icon, "icon"),
    },
    {
      key: "scripts.maxItems",
      source,
      subject: "worktrees",
      value: array.maxItems,
    },
    {
      key: "commands",
      source: "cli-help",
      subject: "cli",
      value: commandNames(help, "SUBCOMMANDS"),
    },
    ...environmentFacts(scripts),
  ]);
};
