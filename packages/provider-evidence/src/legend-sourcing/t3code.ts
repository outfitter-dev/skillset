import ts from "typescript";

import { commandNames } from "./commands";
import { exported, parseSource } from "./declarations";
import { constraints, objectSchema, record, stringEnum } from "./schema";
import { sortFacts } from "./snapshot";
import type { SourcedFact } from "./snapshot";

interface T3Sources {
  readonly project: unknown;
  readonly scripts: string;
  readonly help: string;
}

// The release builder has a base environment, a conditional worktree
// assignment, an optional override and the final return. Require that whole
// structure so another branch, write or return cannot silently escape a diff.
const conditional = (statement: ts.Statement, field: string) => {
  if (
    !ts.isIfStatement(statement) ||
    statement.elseStatement ||
    statement.expression.getText() !== `input.${field}` ||
    !ts.isBlock(statement.thenStatement)
  ) {
    throw new Error(`T3 Code: unexpected guard for ${field}`);
  }
  return statement.thenStatement.statements;
};

const checkOverrides = (statement: ts.Statement) => {
  const branch = conditional(statement, "extraEnv");
  const [result] = branch;
  if (
    branch.length !== 1 ||
    !result ||
    !ts.isReturnStatement(result) ||
    !result.expression ||
    !ts.isObjectLiteralExpression(result.expression)
  ) {
    throw new Error("T3 Code: expected the extraEnv override return");
  }
  const spreads = result.expression.properties.map((node) =>
    ts.isSpreadAssignment(node) ? node.expression.getText() : undefined
  );
  if (
    spreads.length !== 2 ||
    spreads[0] !== "env" ||
    spreads[1] !== "input.extraEnv"
  ) {
    throw new Error("T3 Code: unexpected extraEnv precedence");
  }
};

const runtimeEnv = (file: ts.SourceFile) => {
  const builders = file.statements
    .filter(ts.isFunctionDeclaration)
    .filter(
      (node) => exported(node) && node.name?.text === "projectScriptRuntimeEnv"
    );
  const statements = builders[0]?.body?.statements;
  if (builders.length !== 1 || !statements || statements.length !== 4) {
    throw new Error("T3 Code: missing or changed projectScriptRuntimeEnv");
  }
  const [init, worktree, overrides, result] = statements;
  if (
    !init ||
    !worktree ||
    !overrides ||
    !result ||
    !ts.isVariableStatement(init) ||
    !ts.isReturnStatement(result) ||
    result.expression?.getText() !== "env"
  ) {
    throw new Error("T3 Code: unexpected projectScriptRuntimeEnv statements");
  }
  const [env] = init.declarationList.declarations;
  if (
    init.declarationList.declarations.length !== 1 ||
    env?.name.getText() !== "env" ||
    !env.initializer ||
    !ts.isObjectLiteralExpression(env.initializer)
  ) {
    throw new Error("T3 Code: invalid environment initializer");
  }
  checkOverrides(overrides);
  return {
    base: env.initializer.properties,
    worktree: conditional(worktree, "worktreePath"),
  };
};

const variable = (key: string, expression: ts.Expression): SourcedFact => {
  const value = expression.getText();
  if (
    !/^T3CODE_[A-Z0-9_]+$/u.test(key) ||
    !/^input(?:\.[a-zA-Z_]\w*)+$/u.test(value)
  ) {
    throw new Error(`T3 Code: unsupported assignment to ${key}`);
  }
  return { key, source: "project-scripts-source", subject: "env", value };
};

const environmentFacts = (scripts: string) => {
  const { base, worktree } = runtimeEnv(
    parseSource("projectScripts.ts", scripts)
  );
  const root = base.map((property) => {
    if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name)) {
      throw new Error("T3 Code: unsupported env property");
    }
    return variable(property.name.text, property.initializer);
  });
  const scoped = worktree.map((statement) => {
    if (
      !ts.isExpressionStatement(statement) ||
      !ts.isBinaryExpression(statement.expression)
    ) {
      throw new Error("T3 Code: unsupported worktree environment statement");
    }
    const { left, operatorToken, right } = statement.expression;
    if (
      operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      !ts.isPropertyAccessExpression(left) ||
      left.expression.getText() !== "env"
    ) {
      throw new Error("T3 Code: unsupported worktree environment assignment");
    }
    return variable(left.name.text, right);
  });
  if (
    !root.some((f) => f.key === "T3CODE_PROJECT_ROOT") ||
    !scoped.some((f) => f.key === "T3CODE_WORKTREE_PATH")
  ) {
    throw new Error(
      "T3 Code: missing project root or conditional worktree environment"
    );
  }
  return [...root, ...scoped];
};

const closedObject = (
  value: unknown,
  label: string,
  expected: readonly string[]
) => {
  if (record(value, label).additionalProperties !== false) {
    throw new Error(`T3 Code: expected closed ${label}`);
  }
  return objectSchema(value, label, expected);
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
  const { properties, fields } = closedObject(root, "t3.json", [
    "defaultThreadEnvMode",
    "iconPath",
    "ignoreRepositories",
    "worktreeSubmodules",
    "worktreeLayout",
    "worktreeSparsePatternsPath",
    "scripts",
  ]);
  const layout = closedObject(properties.worktreeLayout, "worktreeLayout", [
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
  const items = closedObject(array.items, "project script", [
    "name",
    "command",
    "icon",
    "runOnWorktreeCreate",
    "async",
    "runOnSettle",
    "stopOnSettle",
    "previewUrl",
    "autoOpenPreview",
  ]);
  for (const [schema, keys, type] of [
    [layout, ["create", "remove"], "string"],
    [items, ["name", "command", "previewUrl"], "string"],
    [
      items,
      [
        "runOnWorktreeCreate",
        "async",
        "runOnSettle",
        "stopOnSettle",
        "autoOpenPreview",
      ],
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
    ...fields
      .filter(
        ({ name }) =>
          ![
            "defaultThreadEnvMode",
            "worktreeSubmodules",
            "worktreeLayout",
            "scripts",
          ].includes(name)
      )
      .map(({ name }): SourcedFact => ({
        key: name,
        source,
        subject:
          name === "worktreeSparsePatternsPath" ? "worktrees" : "settings",
        value: constraints(properties[name], {}, name),
      })),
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
      value: layout.fields.map((field) => ({
        ...field,
        schema: constraints(
          layout.properties[field.name],
          {},
          `worktreeLayout.${field.name}`
        ),
      })),
    },
    {
      key: "scripts",
      source,
      subject: "worktrees",
      value: items.fields.map((field) => ({
        ...field,
        schema: constraints(items.properties[field.name], {}, field.name),
      })),
    },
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
