/**
 * Reads the type declarations a released package ships. A `.d.ts` file is the
 * compiler's own account of the package, so it is read with the compiler's
 * parser and never by pattern. Only top-level exported enums, interfaces and
 * unions of string literals are returned. Nothing is resolved or type-checked,
 * so a field's type is the text the declaration gives for it.
 */
import type {
  Diagnostic,
  EnumDeclaration,
  InterfaceDeclaration,
  Node,
  SourceFile,
  TypeAliasDeclaration,
  TypeNode,
} from "typescript";
import {
  ScriptTarget,
  SyntaxKind,
  createSourceFile,
  isEnumDeclaration,
  isFunctionTypeNode,
  isIdentifier,
  isInterfaceDeclaration,
  isLiteralTypeNode,
  isPropertySignature,
  isStringLiteral,
  isTypeAliasDeclaration,
  isTypeLiteralNode,
  isUnionTypeNode,
} from "typescript";

export interface DeclaredParameter {
  readonly name: string;
  readonly type: string;
  /** The property names, when the parameter's type is written out as an object. */
  readonly fields?: readonly DeclaredField[];
}

export interface DeclaredField {
  readonly name: string;
  readonly optional: boolean;
  readonly type: string;
  /** Present when the field's type is a function. */
  readonly parameters?: readonly DeclaredParameter[];
}

export interface DeclaredInterface {
  readonly extends: readonly string[];
  readonly fields: readonly DeclaredField[];
}

export interface Declarations {
  /** Enum name to its members' string values, in declared order. */
  readonly enums: ReadonlyMap<string, readonly string[]>;
  readonly interfaces: ReadonlyMap<string, DeclaredInterface>;
  /** Alias name to the string literals in its union, in declared order. */
  readonly literalUnions: ReadonlyMap<string, readonly string[]>;
}

export const exported = (node: Node): boolean =>
  "modifiers" in node &&
  Array.isArray(node.modifiers) &&
  node.modifiers.some(
    (modifier: Node) => modifier.kind === SyntaxKind.ExportKeyword
  );

const oneLine = (text: string): string => text.replaceAll(/\s+/g, " ").trim();

const enumValues = (node: EnumDeclaration): string[] =>
  node.members.map((member) => {
    const { initializer } = member;
    if (initializer === undefined || !isStringLiteral(initializer)) {
      throw new Error(
        `declarations: enum ${node.name.text} has a member that is not a string`
      );
    }
    return initializer.text;
  });

interface Members {
  readonly members: InterfaceDeclaration["members"];
}

const fieldsOf = ({ members }: Members, file: SourceFile): DeclaredField[] =>
  members.flatMap((member): DeclaredField[] => {
    if (
      !isPropertySignature(member) ||
      !(isIdentifier(member.name) || isStringLiteral(member.name)) ||
      member.type === undefined
    ) {
      return [];
    }
    const parameters = parametersOf(member.type, file);
    return [
      {
        name: member.name.text,
        optional: member.questionToken !== undefined,
        type: oneLine(member.type.getText(file)),
        ...(parameters === undefined ? {} : { parameters }),
      },
    ];
  });

const parametersOf = (
  type: TypeNode,
  file: SourceFile
): DeclaredParameter[] | undefined =>
  isFunctionTypeNode(type)
    ? type.parameters.map((parameter) => ({
        name: parameter.name.getText(file),
        type: oneLine(parameter.type?.getText(file) ?? "unknown"),
        ...(parameter.type !== undefined && isTypeLiteralNode(parameter.type)
          ? { fields: fieldsOf(parameter.type, file) }
          : {}),
      }))
    : undefined;

const interfaceShape = (
  node: InterfaceDeclaration,
  file: SourceFile
): DeclaredInterface => ({
  extends: (node.heritageClauses ?? []).flatMap((clause) =>
    clause.types.map((type) => type.expression.getText(file))
  ),
  fields: fieldsOf(node, file),
});

const literalUnion = (node: TypeAliasDeclaration): string[] | undefined => {
  if (!isUnionTypeNode(node.type)) return undefined;
  const literals = node.type.types.flatMap((member) =>
    isLiteralTypeNode(member) && isStringLiteral(member.literal)
      ? [member.literal.text]
      : []
  );
  return literals.length === 0 ? undefined : literals;
};

const add = <Value>(map: Map<string, Value>, name: string, value: Value) => {
  if (map.has(name)) throw new Error(`declarations: ${name} is declared twice`);
  map.set(name, value);
};

/** The TypeScript parser can recover a partial AST from truncated release artifacts. */
export const parseSource = (name: string, text: string): SourceFile => {
  const file = createSourceFile(name, text, ScriptTarget.Latest, true);
  const [error] = (
    file as SourceFile & { readonly parseDiagnostics: readonly Diagnostic[] }
  ).parseDiagnostics;
  if (error) {
    throw new Error(`${name}: invalid TypeScript at offset ${error.start}`);
  }
  return file;
};

/** `text` is the content of one `.d.ts` file. */
export const readDeclarations = (text: string): Declarations => {
  const file = parseSource("source.d.ts", text);
  const enums = new Map<string, readonly string[]>();
  const interfaces = new Map<string, DeclaredInterface>();
  const literalUnions = new Map<string, readonly string[]>();
  for (const statement of file.statements) {
    if (!exported(statement)) continue;
    if (isEnumDeclaration(statement)) {
      add(enums, statement.name.text, enumValues(statement));
    } else if (isInterfaceDeclaration(statement)) {
      add(interfaces, statement.name.text, interfaceShape(statement, file));
    } else if (isTypeAliasDeclaration(statement)) {
      const literals = literalUnion(statement);
      if (literals !== undefined) add(literalUnions, statement.name.text, literals);
    }
  }
  return { enums, interfaces, literalUnions };
};
