/**
 * Reads the type declarations a released package ships. A `.d.ts` file is the
 * compiler's own account of the package, so it is read with the compiler's
 * parser and never by pattern. Only top-level exported enums, interfaces and
 * unions of string literals are returned. Nothing is resolved or type-checked,
 * so a field's type is the text the declaration gives for it.
 */
import {
  type EnumDeclaration,
  type InterfaceDeclaration,
  type Node,
  type SourceFile,
  type TypeAliasDeclaration,
  ScriptTarget,
  SyntaxKind,
  createSourceFile,
  isEnumDeclaration,
  isIdentifier,
  isInterfaceDeclaration,
  isLiteralTypeNode,
  isPropertySignature,
  isStringLiteral,
  isTypeAliasDeclaration,
  isUnionTypeNode,
} from "typescript";

export interface DeclaredField {
  readonly name: string;
  readonly optional: boolean;
  readonly type: string;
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

const exported = (node: Node): boolean =>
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

const interfaceShape = (
  node: InterfaceDeclaration,
  file: SourceFile
): DeclaredInterface => ({
  extends: (node.heritageClauses ?? []).flatMap((clause) =>
    clause.types.map((type) => type.expression.getText(file))
  ),
  fields: node.members.flatMap((member): DeclaredField[] =>
    isPropertySignature(member) &&
    (isIdentifier(member.name) || isStringLiteral(member.name)) &&
    member.type !== undefined
      ? [
          {
            name: member.name.text,
            optional: member.questionToken !== undefined,
            type: oneLine(member.type.getText(file)),
          },
        ]
      : []
  ),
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

/** `text` is the content of one `.d.ts` file. */
export const readDeclarations = (text: string): Declarations => {
  const file = createSourceFile("source.d.ts", text, ScriptTarget.Latest, true);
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
