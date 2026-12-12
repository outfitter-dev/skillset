/** Published declaration files, never the CLI or SDK runtime. An SDK event
 * is evidence for the callback contract only, not CLI support. */
import ts from "typescript";

import { exported, parseSource } from "./declarations";
import { names } from "./schema";
import { sortFacts } from "./snapshot";
import type { SourcedFact } from "./snapshot";

const sdkSource = "agent-sdk-types";

const alias = (file: ts.SourceFile, name: string) => {
  const matches = file.statements
    .filter(ts.isTypeAliasDeclaration)
    .filter((node) => exported(node) && node.name.text === name);
  const [match] = matches;
  if (matches.length !== 1 || !match) {
    throw new Error(`Claude: expected one exported ${name}`);
  }
  return match.type;
};

const literal = (node: ts.TypeNode): string => {
  if (ts.isLiteralTypeNode(node) && ts.isStringLiteral(node.literal)) {
    return node.literal.text;
  }
  throw new Error("Claude: expected a string literal");
};

const members = (file: ts.SourceFile, name: string) => {
  const type = alias(file, name);
  if (!ts.isUnionTypeNode(type)) {
    throw new Error(`Claude: expected a union for ${name}`);
  }
  return names(
    type.types.map((node) => {
      if (
        !ts.isTypeReferenceNode(node) ||
        !ts.isIdentifier(node.typeName) ||
        node.typeArguments
      ) {
        throw new Error(`Claude: unexpected member of ${name}`);
      }
      return node.typeName.text;
    }),
    name
  );
};

const hookEvents = (file: ts.SourceFile) => {
  const declarations = file.statements
    .filter(ts.isVariableStatement)
    .filter(exported)
    .flatMap((statement) => [...statement.declarationList.declarations])
    .filter(
      (declaration) =>
        ts.isIdentifier(declaration.name) &&
        declaration.name.text === "HOOK_EVENTS"
    );
  const tuple = declarations[0]?.type;
  if (
    declarations.length !== 1 ||
    !tuple ||
    !ts.isTypeOperatorNode(tuple) ||
    tuple.operator !== ts.SyntaxKind.ReadonlyKeyword ||
    !ts.isTupleTypeNode(tuple.type)
  ) {
    throw new Error("Claude: missing HOOK_EVENTS readonly tuple");
  }
  const events = names(tuple.type.elements.map(literal), "HOOK_EVENTS");
  const event = alias(file, "HookEvent");
  if (
    !ts.isUnionTypeNode(event) ||
    JSON.stringify(names(event.types.map(literal), "HookEvent")) !==
      JSON.stringify(events) ||
    JSON.stringify(members(file, "HookInput")) !==
      JSON.stringify(events.map((name) => `${name}HookInput`).toSorted())
  ) {
    throw new Error(
      "Claude: HOOK_EVENTS disagrees with HookEvent or HookInput"
    );
  }
  return events;
};

// Nested tool inputs include documentation. A prose edit must not look like
// a change to the input type, and printed types must be stable across hosts.
const printer = ts.createPrinter({
  newLine: ts.NewLineKind.LineFeed,
  removeComments: true,
});

type LocalTypeDeclaration =
  | ts.ClassDeclaration
  | ts.EnumDeclaration
  | ts.InterfaceDeclaration
  | ts.ModuleDeclaration
  | ts.TypeAliasDeclaration;

const TYPE_SCRIPT_GLOBALS = new Set([
  "Array",
  "AsyncGenerator",
  "Awaited",
  "Error",
  "Exclude",
  "Extract",
  "Map",
  "NonNullable",
  "Omit",
  "Parameters",
  "Partial",
  "Pick",
  "Promise",
  "Readonly",
  "ReadonlyArray",
  "Record",
  "Required",
  "ReturnType",
  "Set",
  "Uint8Array",
  "URL",
]);

const importedTypes = (file: ts.SourceFile) => {
  const imports = new Set<string>();
  for (const statement of file.statements) {
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause;
      if (!clause) {
        continue;
      }
      if (clause.name) {
        imports.add(clause.name.text);
      }
      const bindings = clause.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) {
        imports.add(bindings.name.text);
      } else if (bindings) {
        for (const element of bindings.elements) {
          imports.add(element.name.text);
        }
      }
    } else if (ts.isImportEqualsDeclaration(statement)) {
      imports.add(statement.name.text);
    }
  }
  return imports;
};

const declarationName = (node: LocalTypeDeclaration) =>
  node.name && ts.isIdentifier(node.name) ? node.name.text : undefined;

const entityRoot = (name: ts.EntityName): string =>
  ts.isIdentifier(name) ? name.text : entityRoot(name.left);

const localDeclarations = (file: ts.SourceFile) => {
  const declarations = new Map<string, LocalTypeDeclaration[]>();
  for (const statement of file.statements) {
    if (
      !(
        ts.isClassDeclaration(statement) ||
        ts.isEnumDeclaration(statement) ||
        ts.isInterfaceDeclaration(statement) ||
        ts.isModuleDeclaration(statement) ||
        ts.isTypeAliasDeclaration(statement)
      )
    ) {
      continue;
    }
    const name = declarationName(statement);
    if (!name) {
      continue;
    }
    const existing = declarations.get(name) ?? [];
    existing.push(statement);
    declarations.set(name, existing);
  }
  return declarations;
};

const referencedType = (file: ts.SourceFile, node: ts.Node) => {
  if (ts.isTypeReferenceNode(node)) {
    return {
      arguments: node.typeArguments ?? [],
      name: entityRoot(node.typeName),
    };
  }
  if (ts.isExpressionWithTypeArguments(node)) {
    const [name] = node.expression.getText(file).split(".", 1);
    return { arguments: node.typeArguments ?? [], name };
  }
};

const bindTypeParameters = (node: ts.Node, bound: ReadonlySet<string>) => {
  const nested = new Set(bound);
  if ("typeParameters" in node && Array.isArray(node.typeParameters)) {
    for (const parameter of node.typeParameters as ts.NodeArray<ts.TypeParameterDeclaration>) {
      nested.add(parameter.name.text);
    }
  }
  return nested;
};

/** Preserve local declarations that give sourced field types their meaning. */
const reachableDeclarationFacts = (
  file: ts.SourceFile,
  roots: readonly ts.TypeNode[],
  source: string,
  subject: string
): SourcedFact[] => {
  const declarations = localDeclarations(file);
  const external = importedTypes(file);
  const reached = new Set<string>();
  const pending = roots.map((node) => ({
    bound: new Set<string>(),
    node: node as ts.Node,
  }));
  while (pending.length) {
    const current = pending.pop();
    if (!current) {
      continue;
    }
    const { bound, node } = current;
    const reference = referencedType(file, node);
    if (reference) {
      for (const argument of reference.arguments) {
        pending.push({ bound, node: argument });
      }
    }
    if (
      reference?.name &&
      !bound.has(reference.name) &&
      !external.has(reference.name) &&
      !TYPE_SCRIPT_GLOBALS.has(reference.name)
    ) {
      const found = declarations.get(reference.name);
      if (!found) {
        throw new Error(`Claude: missing local declaration ${reference.name}`);
      }
      if (!reached.has(reference.name)) {
        reached.add(reference.name);
        for (const declaration of found) {
          pending.push({ bound, node: declaration });
        }
      }
    }
    if (reference) {
      continue;
    }
    const nestedBound = bindTypeParameters(node, bound);
    ts.forEachChild(node, (child) => {
      pending.push({ bound: nestedBound, node: child });
    });
  }
  return [...reached].toSorted().map((name) => ({
    key: `declaration.${name}`,
    source,
    subject,
    value: (declarations.get(name) ?? []).map((declaration) =>
      printer.printNode(ts.EmitHint.Unspecified, declaration, file)
    ),
  }));
};

const fields = (
  file: ts.SourceFile,
  shape: ts.InterfaceDeclaration | ts.TypeLiteralNode
) =>
  shape.members.map((member) => {
    if (
      ts.isPropertySignature(member) &&
      member.type &&
      (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name))
    ) {
      return {
        name: member.name.text,
        optional: !!member.questionToken,
        type: printer.printNode(ts.EmitHint.Unspecified, member.type, file),
      };
    }
    // Open-ended inputs such as McpInput have only an index signature.
    if (ts.isIndexSignatureDeclaration(member) && member.type) {
      const parameters = member.parameters.map((p) =>
        printer.printNode(ts.EmitHint.Unspecified, p, file)
      );
      return {
        name: `[${parameters.join(", ")}]`,
        optional: false,
        type: printer.printNode(ts.EmitHint.Unspecified, member.type, file),
      };
    }
    throw new Error("Claude: unsupported input field");
  });

const fieldTypes = (
  shape: ts.InterfaceDeclaration | ts.TypeLiteralNode
): ts.TypeNode[] =>
  shape.members.flatMap((member) => {
    if (ts.isPropertySignature(member) && member.type) {
      return [member.type];
    }
    if (ts.isIndexSignatureDeclaration(member) && member.type) {
      return [
        ...member.parameters.flatMap((parameter) =>
          parameter.type ? [parameter.type] : []
        ),
        member.type,
      ];
    }
    return [];
  });

const sorted = (
  values: { name: string; type: string; optional: boolean }[],
  label: string
) => {
  if (new Set(values.map((field) => field.name)).size !== values.length) {
    throw new Error(`Claude: duplicate field in ${label}`);
  }
  return values.toSorted((a, b) => (a.name < b.name ? -1 : 1));
};

const objectShape = (file: ts.SourceFile, name: string) => {
  const node = alias(file, name);
  if (!ts.isTypeLiteralNode(node) || !node.members.length) {
    throw new Error(`Claude: expected fields of ${name}`);
  }
  return node;
};

const payload = (file: ts.SourceFile, event: string) => {
  const parts: ts.TypeLiteralNode[] = [];
  let bases = 0;
  // Model switch inputs use a parenthesized intersection with more fields.
  const collect = (node: ts.TypeNode): void => {
    if (ts.isParenthesizedTypeNode(node)) {
      return collect(node.type);
    }
    if (ts.isIntersectionTypeNode(node)) {
      for (const type of node.types) {
        collect(type);
      }
      return;
    }
    if (
      ts.isTypeReferenceNode(node) &&
      node.typeName.getText(file) === "BaseHookInput" &&
      !node.typeArguments
    ) {
      bases += 1;
    } else if (ts.isTypeLiteralNode(node)) {
      parts.push(node);
    } else {
      throw new Error(`Claude: unexpected input type for ${event}`);
    }
  };
  collect(alias(file, `${event}HookInput`));
  const values = sorted(
    parts.flatMap((part) => fields(file, part)),
    event
  );
  const tag = values.find((field) => field.name === "hook_event_name");
  if (
    bases !== 1 ||
    !tag ||
    tag.optional ||
    !(tag.type === `'${event}'` || tag.type === `"${event}"`)
  ) {
    throw new Error(`Claude: missing base or wrong discriminator for ${event}`);
  }
  return { fields: values, types: parts.flatMap(fieldTypes) };
};

const toolFacts = (file: ts.SourceFile): SourcedFact[] => {
  // This generated input union ends with a reference to the output union.
  const tools = members(file, "ToolInputSchemas").filter(
    (name) => name !== "ToolOutputSchemas"
  );
  if (!tools.length) {
    throw new Error("Claude: empty tool input union");
  }
  const declarations = file.statements
    .filter(ts.isInterfaceDeclaration)
    .filter(exported);
  const roots: ts.TypeNode[] = [];
  const facts = tools.map((name) => {
    const found = declarations.filter((node) => node.name.text === name);
    const [declaration] = found;
    if (
      !/^.+Input$/u.test(name) ||
      found.length !== 1 ||
      !declaration ||
      declaration.heritageClauses
    ) {
      throw new Error(`Claude: expected a declared tool input for ${name}`);
    }
    roots.push(...fieldTypes(declaration));
    return {
      key: `input.${name.slice(0, -"Input".length)}`,
      source: "sdk-tools-types",
      subject: "cli",
      value: sorted(fields(file, declaration), name),
    };
  });
  return [
    ...facts,
    ...reachableDeclarationFacts(file, roots, "sdk-tools-types", "cli"),
  ];
};

export const extractClaudeFacts = (
  sdk: string,
  tools: string
): SourcedFact[] => {
  const file = parseSource("sdk.d.ts", sdk);
  const agent = objectShape(file, "AgentDefinition");
  const common = objectShape(file, "BaseHookInput");
  const facts: SourcedFact[] = [
    {
      key: "AgentDefinition",
      source: sdkSource,
      subject: "agents",
      value: sorted(fields(file, agent), "AgentDefinition"),
    },
    {
      key: "payload.common",
      source: sdkSource,
      subject: "hooks",
      value: sorted(fields(file, common), "BaseHookInput"),
    },
    ...toolFacts(parseSource("sdk-tools.d.ts", tools)),
  ];
  const hookTypes = fieldTypes(common);
  for (const event of hookEvents(file)) {
    const contract = payload(file, event);
    hookTypes.push(...contract.types);
    facts.push(
      {
        key: `event.${event}`,
        source: sdkSource,
        subject: "hooks",
        value: event,
      },
      {
        key: `payload.${event}`,
        source: sdkSource,
        subject: "hooks",
        value: contract.fields,
      }
    );
  }
  facts.push(
    ...reachableDeclarationFacts(file, fieldTypes(agent), sdkSource, "agents"),
    ...reachableDeclarationFacts(file, hookTypes, sdkSource, "hooks")
  );
  return sortFacts(facts);
};
