/** Lexical aliases and literal property names used by the Git environment guard. */
import ts from "typescript";

const bindingNames = (name: ts.BindingName): readonly string[] => {
  if (ts.isIdentifier(name)) {
    return [name.text];
  }
  return name.elements.flatMap((element) =>
    ts.isOmittedExpression(element) ? [] : bindingNames(element.name)
  );
};

const scopeStatements = (
  node: ts.Node
): readonly ts.Statement[] | undefined => {
  if (ts.isBlock(node) || ts.isSourceFile(node) || ts.isModuleBlock(node)) {
    return node.statements;
  }
  if (ts.isCaseBlock(node)) {
    return node.clauses.flatMap((clause) => [...clause.statements]);
  }
  return undefined;
};

const scopeHeaderBinds = (node: ts.Node, name: string): boolean => {
  if (ts.isFunctionLike(node)) {
    if (ts.isFunctionExpression(node) && node.name?.text === name) {
      return true;
    }
    return node.parameters.some((parameter) =>
      bindingNames(parameter.name).includes(name)
    );
  }
  if (ts.isCatchClause(node)) {
    return (
      node.variableDeclaration !== undefined &&
      bindingNames(node.variableDeclaration.name).includes(name)
    );
  }
  if (
    ts.isForStatement(node) ||
    ts.isForInStatement(node) ||
    ts.isForOfStatement(node)
  ) {
    const { initializer } = node;
    return (
      initializer !== undefined &&
      ts.isVariableDeclarationList(initializer) &&
      initializer.declarations.some((declaration) =>
        bindingNames(declaration.name).includes(name)
      )
    );
  }
  return false;
};

/**
 * Resolves `id` to the initializer of the plain `const`/`let`/`var` declaration
 * it lexically refers to. Any other binding of the same name met on the way out
 * (parameters, destructuring, loop and catch bindings, function or class
 * declarations, or a declaration after the use) shadows outer declarations and
 * leaves the alias unresolved, so the guard treats it as unsanitized.
 */
export const localBinding = (
  id: ts.Identifier
): ts.Expression | ts.ImportSpecifier | undefined => {
  const source = id.getSourceFile();
  const usePosition = id.getStart(source);
  for (
    let current: ts.Node | undefined = id.parent;
    current !== undefined;
    current = current.parent
  ) {
    if (scopeHeaderBinds(current, id.text)) {
      return undefined;
    }
    const statements = scopeStatements(current);
    if (statements === undefined) {
      continue;
    }
    if (
      statements.some(
        (statement) =>
          (ts.isFunctionDeclaration(statement) ||
            ts.isClassDeclaration(statement) ||
            ts.isEnumDeclaration(statement)) &&
          statement.name?.text === id.text
      )
    ) {
      return undefined;
    }
    const declarations = statements
      .flatMap((statement) =>
        ts.isVariableStatement(statement)
          ? [...statement.declarationList.declarations]
          : []
      )
      .filter((candidate) => bindingNames(candidate.name).includes(id.text));
    if (declarations.length === 0) {
      if (ts.isSourceFile(current)) {
        for (const statement of statements) {
          if (!ts.isImportDeclaration(statement)) {
            continue;
          }
          const specifiers = statement.importClause?.namedBindings;
          if (specifiers === undefined || !ts.isNamedImports(specifiers)) {
            continue;
          }
          const binding = specifiers.elements.find(
            ({ name }) => name.text === id.text
          );
          if (binding) {
            return binding;
          }
        }
      }
      continue;
    }
    const declaration = declarations.findLast(
      (candidate) => candidate.getStart(source) < usePosition
    );
    if (declaration === undefined || !ts.isIdentifier(declaration.name)) {
      return undefined;
    }
    return declaration.initializer;
  }
  return undefined;
};

export const localInitializer = (
  id: ts.Identifier
): ts.Expression | undefined => {
  const binding = localBinding(id);
  return binding && !ts.isImportSpecifier(binding) ? binding : undefined;
};

export const importedName = (
  id: ts.Identifier,
  moduleName: string
): string | undefined => {
  const binding = localBinding(id);
  if (!binding || !ts.isImportSpecifier(binding)) {
    return undefined;
  }
  const declaration = binding.parent.parent.parent;
  if (
    !ts.isImportDeclaration(declaration) ||
    !ts.isStringLiteral(declaration.moduleSpecifier)
  ) {
    return undefined;
  }
  const from = declaration.moduleSpecifier.text;
  if (from !== moduleName && from !== `node:${moduleName}`) {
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
