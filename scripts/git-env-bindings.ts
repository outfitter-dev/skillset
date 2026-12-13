/** Lexical aliases and literal property names used by the Git environment guard. */
import ts from "typescript";

// Bind only the current file. TypeScript handles parameter shadows, hoisted var
// declarations and shorthand references without reading the dependency graph.
const checkers = new WeakMap<ts.SourceFile, ts.TypeChecker>();

const declarationOf = (id: ts.Identifier): ts.Declaration | undefined => {
  const source = id.getSourceFile();
  let checker = checkers.get(source);
  if (!checker) {
    const options: ts.CompilerOptions = {
      noLib: true,
      noResolve: true,
      types: [],
    };
    const host = ts.createCompilerHost(options);
    const file = source.fileName;
    host.getSourceFile = (name) => (name === file ? source : undefined);
    host.fileExists = (name) => name === file;
    host.readFile = (name) => (name === file ? source.text : undefined);
    checker = ts.createProgram([file], options, host).getTypeChecker();
    checkers.set(source, checker);
  }
  const symbol = ts.isShorthandPropertyAssignment(id.parent)
    ? checker.getShorthandAssignmentValueSymbol(id.parent)
    : checker.getSymbolAtLocation(id);
  return symbol?.declarations?.[0];
};

export const localInitializer = (
  id: ts.Identifier
): ts.Expression | undefined => {
  const declaration = declarationOf(id);
  if (
    !declaration ||
    !ts.isVariableDeclaration(declaration) ||
    declaration.getStart() >= id.getStart()
  ) {
    return undefined;
  }
  return declaration.initializer;
};

// Only a constant alias can establish that a sanitized environment survives
// until the command. A reassignment can restore hook variables on any branch.
export const untrustedAlias = (id: ts.Identifier): boolean => {
  const declaration = declarationOf(id);
  if (!declaration) {
    return false;
  }
  if (ts.isVariableDeclaration(declaration)) {
    return (
      !ts.isVariableDeclarationList(declaration.parent) ||
      declaration.parent.getFirstToken()?.kind !== ts.SyntaxKind.ConstKeyword
    );
  }
  if (
    !ts.isBindingElement(declaration) ||
    !ts.isObjectBindingPattern(declaration.parent)
  ) {
    return false;
  }
  const key = declaration.propertyName ?? declaration.name;
  const { parent } = declaration.parent;
  if (!ts.isVariableDeclaration(parent) || !parent.initializer) {
    return false;
  }
  return (
    (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) &&
    key.text === "env" &&
    ts.isIdentifier(parent.initializer) &&
    (parent.initializer.text === "Bun" || parent.initializer.text === "process")
  );
};

const importedFrom = (
  declaration: ts.Declaration,
  moduleName: string
): boolean => {
  const statement = ts.findAncestor(declaration, ts.isImportDeclaration);
  if (!statement || !ts.isStringLiteral(statement.moduleSpecifier)) {
    return false;
  }
  const source = statement.moduleSpecifier.text;
  return source === moduleName || source === `node:${moduleName}`;
};

// A bare name may be global. A local declaration must be the relevant import.
export const importedName = (
  id: ts.Identifier,
  moduleName: string
): string | undefined => {
  const binding = declarationOf(id);
  if (!binding) {
    return moduleName === "bun" ? undefined : id.text;
  }
  if (!ts.isImportSpecifier(binding) || !importedFrom(binding, moduleName)) {
    return undefined;
  }
  return (binding.propertyName ?? binding.name).text;
};

export const unwrapExpression = (node: ts.Expression): ts.Expression => {
  let current = node;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isNonNullExpression(current)
  ) {
    current = current.expression;
  }
  return current;
};

export const isModule = (
  receiver: ts.Expression,
  moduleName: string
): boolean => {
  const seen = new Set<ts.Identifier>();
  let current = unwrapExpression(receiver);
  while (ts.isIdentifier(current) && !seen.has(current)) {
    const initializer = localInitializer(current);
    if (initializer) {
      seen.add(current);
      current = unwrapExpression(initializer);
      continue;
    }
    const binding = declarationOf(current);
    if (!binding) {
      return moduleName === "child_process" || current.text === moduleName;
    }
    return (
      (ts.isNamespaceImport(binding) || ts.isImportClause(binding)) &&
      importedFrom(binding, moduleName)
    );
  }
  return false;
};

export const staticPropertyName = (
  node: ts.ObjectLiteralElementLike
): string | undefined => {
  if (ts.isSpreadAssignment(node)) {
    return undefined;
  }
  const { name } = node;
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) {
    return name.text;
  }
  return ts.isComputedPropertyName(name) &&
    ts.isStringLiteralLike(name.expression)
    ? name.expression.text
    : undefined;
};

export const findProperty = (
  node: ts.ObjectLiteralExpression,
  name: string
): ts.ObjectLiteralElementLike | undefined =>
  node.properties.findLast((property) => staticPropertyName(property) === name);

export const calleeName = (node: ts.CallExpression): string | undefined => {
  const expr = node.expression;
  if (ts.isIdentifier(expr)) {
    return expr.text;
  }
  if (ts.isPropertyAccessExpression(expr)) {
    return expr.name.text;
  }
  return undefined;
};
