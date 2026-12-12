import { readFile } from "node:fs/promises";
import path from "node:path";

import ts from "typescript";

import { listSkillsetFeatures } from "../../packages/core/src/feature-registry";
import type { SkillsetFeatureEntry } from "../../packages/core/src/feature-registry";
import {
  assertRealPathInside,
  resolveInside,
} from "../../packages/core/src/path";

const SUPPORTED_TEST_MODIFIERS = new Set([
  "concurrent",
  "only",
  "skip",
  "todo",
]);

/** Static declarations only. This neither executes tests nor judges their assertions. */
export const declaredTestTitles = (
  text: string,
  filename = "/feature-evidence.ts"
): readonly string[] => {
  const source = ts.createSourceFile(
    filename,
    text,
    ts.ScriptTarget.Latest,
    true
  );
  const options = { allowJs: true, noLib: true, noResolve: true };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = (name) => (name === filename ? source : undefined);
  const checker = ts.createProgram([filename], options, host).getTypeChecker();
  const titles: string[] = [];

  const isImportedBunTest = (callee: ts.Identifier): boolean => {
    const declaration = checker.getSymbolAtLocation(callee)?.declarations?.[0];
    if (
      declaration === undefined ||
      !ts.isImportSpecifier(declaration) ||
      declaration.isTypeOnly
    ) {
      return false;
    }
    const imported = declaration.propertyName?.text ?? declaration.name.text;
    const clause = declaration.parent.parent;
    const statement = clause.parent;
    return (
      !clause.isTypeOnly &&
      (imported === "test" || imported === "it") &&
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      statement.moduleSpecifier.text === "bun:test"
    );
  };

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      let callee = node.expression;
      if (
        ts.isPropertyAccessExpression(callee) &&
        SUPPORTED_TEST_MODIFIERS.has(callee.name.text)
      ) {
        callee = callee.expression;
      }
      const [title] = node.arguments;
      if (
        ts.isIdentifier(callee) &&
        title !== undefined &&
        (ts.isStringLiteral(title) ||
          ts.isNoSubstitutionTemplateLiteral(title)) &&
        isImportedBunTest(callee)
      ) {
        titles.push(title.text);
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(source);
  return titles;
};

export const checkTestEvidenceAnchors = async (
  root: string,
  features: readonly SkillsetFeatureEntry[] = listSkillsetFeatures()
): Promise<readonly string[]> => {
  const anchors: {
    readonly featureId: string;
    readonly field: string;
    readonly item: SkillsetFeatureEntry["evidence"][number];
  }[] = [];

  for (const feature of features) {
    const groups = [
      ["evidence", feature.evidence] as const,
      ...Object.entries(feature.targetSupport).map(
        ([target, support]) =>
          [`targetSupport.${target}`, support.evidence ?? []] as const
      ),
      ...Object.entries(feature.runtimeSupport ?? {}).map(
        ([runtime, support]) =>
          [`runtimeSupport.${runtime}`, support.evidence ?? []] as const
      ),
    ];

    for (const [field, evidence] of groups) {
      for (const item of evidence) {
        if (item.testTitle !== undefined) {
          anchors.push({ featureId: feature.id, field, item });
        }
      }
    }
  }

  const declarations = new Map<string, Promise<readonly string[]>>();
  const issues = await Promise.all(
    anchors.map(async ({ featureId, field, item }) => {
      const label = `${featureId} ${field} ${item.ref} ${JSON.stringify(item.testTitle)}`;
      try {
        if (
          item.kind !== "test" ||
          item.testTitle === undefined ||
          item.testTitle.trim().length === 0
        ) {
          throw new Error(
            "testTitle requires test evidence and a nonblank literal title"
          );
        }
        if (
          path.isAbsolute(item.ref) ||
          item.ref.includes("#") ||
          !/\.[cm]?[jt]sx?$/u.test(item.ref)
        ) {
          throw new Error(
            "expected a repository-relative test source path without a fragment"
          );
        }
        const testPath = await assertRealPathInside(
          root,
          resolveInside(root, item.ref)
        );
        const declarationKey = `${testPath}\0${path.extname(item.ref)}`;
        let titles = declarations.get(declarationKey);
        if (titles === undefined) {
          titles = readFile(testPath, "utf-8").then((text) =>
            declaredTestTitles(text, item.ref)
          );
          declarations.set(declarationKey, titles);
        }
        const declaredTitles = await titles;
        const count = declaredTitles.filter(
          (title) => title === item.testTitle
        ).length;
        return count === 1
          ? undefined
          : `${label}: found ${count} static Bun test declarations; expected exactly one`;
      } catch (error) {
        return `${label}: ${error instanceof Error ? error.message : String(error)}`;
      }
    })
  );

  return issues.filter((issue): issue is string => issue !== undefined);
};
