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

const sorted = (
  values: { name: string; type: string; optional: boolean }[],
  label: string
) => {
  if (new Set(values.map((field) => field.name)).size !== values.length) {
    throw new Error(`Claude: duplicate field in ${label}`);
  }
  return values.toSorted((a, b) => (a.name < b.name ? -1 : 1));
};

const objectFields = (file: ts.SourceFile, name: string) => {
  const node = alias(file, name);
  if (!ts.isTypeLiteralNode(node) || !node.members.length) {
    throw new Error(`Claude: expected fields of ${name}`);
  }
  return sorted(fields(file, node), name);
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
  return values;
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
  return tools.map((name) => {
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
    return {
      key: `input.${name.slice(0, -"Input".length)}`,
      source: "sdk-tools-types",
      subject: "cli",
      value: sorted(fields(file, declaration), name),
    };
  });
};

export const extractClaudeFacts = (
  sdk: string,
  tools: string
): SourcedFact[] => {
  const file = parseSource("sdk.d.ts", sdk);
  const facts: SourcedFact[] = [
    {
      key: "AgentDefinition",
      source: sdkSource,
      subject: "agents",
      value: objectFields(file, "AgentDefinition"),
    },
    {
      key: "payload.common",
      source: sdkSource,
      subject: "hooks",
      value: objectFields(file, "BaseHookInput"),
    },
    ...toolFacts(parseSource("sdk-tools.d.ts", tools)),
  ];
  for (const event of hookEvents(file)) {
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
        value: payload(file, event),
      }
    );
  }
  return sortFacts(facts);
};
