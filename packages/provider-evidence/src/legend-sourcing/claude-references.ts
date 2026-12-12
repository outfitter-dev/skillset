import ts from "typescript";

import type { SourcedFact } from "./snapshot";

// Nested tool inputs include documentation. A prose edit must not look like
// a change to the input type, and printed types must be stable across hosts.
export const printer = ts.createPrinter({
  newLine: ts.NewLineKind.LineFeed,
  removeComments: true,
});

type LocalTypeDeclaration =
  | ts.ClassDeclaration
  | ts.EnumDeclaration
  | ts.InterfaceDeclaration
  | ts.ModuleDeclaration
  | ts.TypeAliasDeclaration;

const TYPESCRIPT_GLOBALS = new Set([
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

const referenceName = (node: ts.Node): string | undefined => {
  if (ts.isTypeReferenceNode(node)) {
    return entityRoot(node.typeName);
  }
  if (ts.isExpressionWithTypeArguments(node)) {
    return node.expression.getText().split(".", 1)[0];
  }
};

const bindTypeParameters = (node: ts.Node, bound: ReadonlySet<string>) => {
  if (!("typeParameters" in node && Array.isArray(node.typeParameters))) {
    return bound;
  }
  const nested = new Set(bound);
  for (const parameter of node.typeParameters) {
    if (ts.isTypeParameterDeclaration(parameter)) {
      nested.add(parameter.name.text);
    }
  }
  return nested;
};

/** Follow types in the published file only. Never resolve imports on the host. */
export const reachableDeclarationFacts = (
  file: ts.SourceFile,
  roots: readonly ts.Node[],
  source: string,
  subject: string
): SourcedFact[] => {
  const declarations = localDeclarations(file);
  const external = importedTypes(file);
  const reached = new Set<string>();
  const visit = (node: ts.Node, bound: ReadonlySet<string>): void => {
    const name = referenceName(node);
    if (name && !bound.has(name)) {
      if (declarations.has(name)) {
        reached.add(name);
      } else if (!external.has(name) && !TYPESCRIPT_GLOBALS.has(name)) {
        throw new Error(`Claude: missing local declaration ${name}`);
      }
    }
    const nested = bindTypeParameters(node, bound);
    ts.forEachChild(node, (child) => visit(child, nested));
  };
  const topLevel = new Set<string>();
  for (const root of roots) {
    visit(root, topLevel);
  }

  // New references join the worklist. Each declaration is visited once,
  // outside the generic scope of the field that referred to it.
  const facts: SourcedFact[] = [];
  for (const name of reached) {
    const value = (declarations.get(name) ?? []).map((declaration) => {
      visit(declaration, topLevel);
      return printer.printNode(ts.EmitHint.Unspecified, declaration, file);
    });
    facts.push({ key: `declaration.${name}`, source, subject, value });
  }
  return facts;
};
