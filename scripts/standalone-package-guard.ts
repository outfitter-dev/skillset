/**
 * Standalone package guard (SET-928).
 *
 * `@skillset/legend`, `@skillset/writer` and `@skillset/env` must install
 * without bringing in the Skillset compiler. Three rules hold for every package
 * listed in `STANDALONE_PACKAGES`:
 *
 * - The manifest declares no dependencies of any kind, except the runtime
 *   `dependencies` named for that package in `ALLOWED_DEPENDENCIES`.
 * - Source imports only relative files inside the package itself, plus the
 *   exact specifiers `ALLOWED_DEPENDENCIES` lists. Any other bare specifier is
 *   a dependency, and `node:` or `bun:` modules are file, process or network
 *   access. Test files may import `bun:test`.
 * - Source does not reach for ambient runtime globals (`Bun`, `process`,
 *   `fetch`, `require`, `Deno`, the global object, `import.meta`). Readers take
 *   explicit inputs.
 *
 * A package in `RUNTIME_PACKAGES` reads and writes files and runs Git, so the
 * second and third rules relax for it: `node:` and `bun:` modules and the
 * runtime globals are allowed, and its tests may import the repository's
 * shared test helpers under `scripts/test-helpers/`. The dependency rule and
 * the ban on any other outside import still hold.
 *
 * The packed-tarball check (`scripts/legend-smoke.ts`) covers what is published.
 */

import { existsSync } from "node:fs";
import { dirname, posix } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";

import { gitSafeEnv } from "../apps/skillset/src/git-env";

export const STANDALONE_PACKAGES = ["packages/legend", "packages/writer", "packages/env"] as const;

/** Standalone packages that may use the runtime: they read and write files and run Git. */
export const RUNTIME_PACKAGES: ReadonlySet<(typeof STANDALONE_PACKAGES)[number]> = new Set(["packages/env"]);

const TEST_HELPERS_DIR = "scripts/test-helpers";

/**
 * The few runtime dependencies a standalone package may declare, each with the
 * import specifiers its source may use. The design for the writer settled on
 * jsonc-parser: it edits JSON in place, and Bun's JSONC support only parses.
 */
export const ALLOWED_DEPENDENCIES: Readonly<
  Partial<Record<(typeof STANDALONE_PACKAGES)[number], Readonly<Record<string, readonly string[]>>>>
> = {
  "packages/env": {
    "@js-temporal/polyfill": ["@js-temporal/polyfill"],
    "@skillset/legend": ["@skillset/legend", "@skillset/legend/worktrees"],
    "@skillset/writer": ["@skillset/writer"],
    "jsonc-parser": ["jsonc-parser/lib/esm/main.js"],
    picomatch: ["picomatch"],
    toml: ["toml"],
    zod: ["zod"],
  },
  "packages/writer": { "jsonc-parser": ["jsonc-parser/lib/esm/main.js"] },
};

const allowedFor = (packageDir: string): Readonly<Record<string, readonly string[]>> =>
  Object.entries(ALLOWED_DEPENDENCIES).find(([dir]) => dir === packageDir)?.[1] ?? {};

export interface StandalonePackageViolation {
  readonly file: string;
  readonly line: number;
  readonly rule: "ambient-global" | "dependency" | "import";
  readonly text: string;
}

const DEPENDENCY_FIELDS = [
  "bundleDependencies",
  "bundledDependencies",
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;
// The global object itself is listed so `globalThis.process` and
// `globalThis["Bun"]` cannot route around the named globals.
const AMBIENT_GLOBALS = new Set([
  "Bun",
  "Deno",
  "WebSocket",
  "XMLHttpRequest",
  "__dirname",
  "__filename",
  "eval",
  "fetch",
  "global",
  "globalThis",
  "module",
  "process",
  "require",
  "self",
  "window",
]);
const SOURCE_PATTERN = /\.(?:[cm]?[jt]s|[jt]sx)$/u;
const TEST_PATTERN = /(?:^|\/)__tests__\/|\.test\.[cm]?[jt]sx?$/u;

export function standalonePackageOf(path: string): string | undefined {
  return STANDALONE_PACKAGES.find((dir) => path.startsWith(`${dir}/`));
}

export function isStandaloneSourcePath(path: string): boolean {
  return standalonePackageOf(path) !== undefined && SOURCE_PATTERN.test(path);
}

export function scanStandaloneManifest(
  file: string,
  content: string
): readonly StandalonePackageViolation[] {
  const manifest: unknown = JSON.parse(content);
  if (typeof manifest !== "object" || manifest === null) return [];
  const allowed = Object.keys(allowedFor(posix.dirname(file)));
  return DEPENDENCY_FIELDS.filter((field) => Object.hasOwn(manifest, field)).flatMap((field) => {
    const declared: unknown = Object.getOwnPropertyDescriptor(manifest, field)?.value;
    const names = typeof declared === "object" && declared !== null ? Object.keys(declared) : [];
    if (field === "dependencies" && allowed.length > 0 && names.every((name) => allowed.includes(name))) {
      return [];
    }
    return [
      {
        file,
        line: lineOf(content, `"${field}"`),
        rule: "dependency" as const,
        text:
          allowed.length === 0
            ? `${field} is declared; a standalone package has no dependencies`
            : `${field} is declared; this standalone package may depend only on ${allowed.join(", ")}`,
      },
    ];
  });
}

export function scanStandaloneSource(
  file: string,
  content: string
): readonly StandalonePackageViolation[] {
  const packageDir = standalonePackageOf(file);
  if (packageDir === undefined) return [];
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true);
  const violations: StandalonePackageViolation[] = [];
  const runtime = RUNTIME_PACKAGES.has(packageDir as (typeof STANDALONE_PACKAGES)[number]);
  const isTest = TEST_PATTERN.test(file) || (runtime && file.startsWith(`${packageDir}/tests/`));
  const report = (node: ts.Node, rule: StandalonePackageViolation["rule"], text: string): void => {
    violations.push({
      file,
      line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
      rule,
      text,
    });
  };

  const checkSpecifier = (node: ts.Node, specifier: string): void => {
    if (isTest && specifier === "bun:test") return;
    if (Object.values(allowedFor(packageDir)).some((specifiers) => specifiers.includes(specifier))) return;
    if (runtime && /^(?:node|bun):/u.test(specifier)) return;
    if (!specifier.startsWith(".")) {
      report(node, "import", `"${specifier}" is not a relative file inside ${packageDir}`);
      return;
    }
    const resolved = posix.normalize(posix.join(posix.dirname(file), specifier));
    if (runtime && isTest && resolved.startsWith(`${TEST_HELPERS_DIR}/`)) return;
    if (!resolved.startsWith(`${packageDir}/`)) {
      report(node, "import", `"${specifier}" resolves outside ${packageDir}`);
    }
  };

  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      checkSpecifier(node, node.moduleSpecifier.text);
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteralLike(node.argument.literal)
    ) {
      checkSpecifier(node, node.argument.literal.text);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteralLike(node.moduleReference.expression)
    ) {
      checkSpecifier(node, node.moduleReference.expression.text);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [argument] = node.arguments;
      if (argument !== undefined && ts.isStringLiteralLike(argument)) {
        checkSpecifier(node, argument.text);
      } else {
        report(node, "import", "dynamic import with a computed specifier");
      }
    } else if (runtime && (ts.isMetaProperty(node) || ts.isIdentifier(node))) {
      // A runtime package may read the runtime directly.
    } else if (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword) {
      // `import.meta` carries `require`, `resolve`, `url`, `dir` and `env`: module loading and location.
      report(node, "ambient-global", "import.meta is ambient runtime access; take the value as an input");
    } else if (ts.isIdentifier(node) && AMBIENT_GLOBALS.has(node.text) && isAmbientReference(node)) {
      if (!(isTest && node.text === "process")) {
        report(node, "ambient-global", `${node.text} is ambient runtime access; take the value as an input`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return violations;
}

/** True when the identifier reads a global, not a property, key or declaration of that name. */
function isAmbientReference(node: ts.Identifier): boolean {
  const { parent } = node;
  if (isTypeOnlyPosition(node)) return false;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
  if (ts.isQualifiedName(parent) && parent.right === node) return false;
  if (ts.isModuleDeclaration(parent) && parent.name === node) return false;
  if (
    (ts.isPropertyAssignment(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isMethodSignature(parent) ||
      ts.isEnumMember(parent)) &&
    parent.name === node
  ) {
    return false;
  }
  if (
    (ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isBindingElement(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isImportClause(parent) ||
      ts.isNamespaceImport(parent) ||
      ts.isImportEqualsDeclaration(parent) ||
      ts.isImportSpecifier(parent) ||
      ts.isExportSpecifier(parent)) &&
    (parent.name === node || ("propertyName" in parent && parent.propertyName === node))
  ) {
    return false;
  }
  return !declaredInFile(node);
}

/**
 * True inside a type annotation, which is erased on emit: `(fetch: typeof globalThis.fetch) => …`
 * names the global's type without reading it. A class `extends` clause is a runtime read.
 */
function isTypeOnlyPosition(node: ts.Node): boolean {
  for (let current = node.parent; !ts.isSourceFile(current); current = current.parent) {
    if (ts.isExpressionWithTypeArguments(current)) {
      const clause = current.parent;
      return (
        ts.isHeritageClause(clause) &&
        (clause.token === ts.SyntaxKind.ImplementsKeyword || ts.isInterfaceDeclaration(clause.parent))
      );
    }
    if (ts.isTypeNode(current)) return true;
  }
  return false;
}

function declaredInFile(node: ts.Identifier): boolean {
  let found = false;
  const visit = (candidate: ts.Node): void => {
    if (found) return;
    if (
      (ts.isVariableDeclaration(candidate) ||
        ts.isParameter(candidate) ||
        ts.isBindingElement(candidate) ||
        ts.isFunctionDeclaration(candidate) ||
        ts.isImportClause(candidate) ||
        ts.isNamespaceImport(candidate) ||
        ts.isImportEqualsDeclaration(candidate) ||
        ts.isImportSpecifier(candidate)) &&
      candidate.name !== undefined &&
      ts.isIdentifier(candidate.name) &&
      candidate.name.text === node.text &&
      // `declare const fetch` is erased on emit, so the reference still reads the global.
      !isAmbientDeclaration(candidate) &&
      contains(scopeOf(candidate), node)
    ) {
      found = true;
      return;
    }
    ts.forEachChild(candidate, visit);
  };
  visit(node.getSourceFile());
  return found;
}

/** True for `declare` bindings and anything inside `declare global` or `declare module`. */
function isAmbientDeclaration(node: ts.Node): boolean {
  for (let current: ts.Node | undefined = node; current !== undefined; current = current.parent) {
    if (
      ts.canHaveModifiers(current) &&
      ts.getModifiers(current)?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword)
    ) {
      return true;
    }
  }
  return false;
}

function contains(scope: ts.Node, node: ts.Node): boolean {
  return node.pos >= scope.pos && node.end <= scope.end;
}

/** The region a declaration is visible in, so a name declared elsewhere does not hide a global. */
function scopeOf(declaration: ts.Node): ts.Node {
  let owner = declaration;
  while (ts.isBindingElement(owner)) owner = owner.parent.parent;
  if (ts.isParameter(owner)) return owner.parent;
  if (ts.isVariableDeclaration(owner)) {
    const list = owner.parent;
    if (ts.isCatchClause(list)) return list;
    const blockScoped = (list.flags & ts.NodeFlags.BlockScoped) !== 0;
    if (blockScoped && !ts.isVariableStatement(list.parent)) return list.parent;
    return enclosingScope(blockScoped ? list.parent : list, blockScoped);
  }
  if (ts.isFunctionDeclaration(owner)) return enclosingScope(owner, true);
  return owner.getSourceFile();
}

function enclosingScope(node: ts.Node, blockScoped: boolean): ts.Node {
  let current = node.parent;
  while (!ts.isSourceFile(current)) {
    if (ts.isFunctionLike(current) || ts.isModuleBlock(current)) return current;
    if (blockScoped && (ts.isBlock(current) || ts.isCaseBlock(current))) return current;
    current = current.parent;
  }
  return current;
}

function lineOf(content: string, needle: string): number {
  const index = content.indexOf(needle);
  return index === -1 ? 1 : content.slice(0, index).split("\n").length;
}

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));

async function trackedFiles(): Promise<readonly string[]> {
  const subprocess = Bun.spawn(
    ["git", "ls-files", "--cached", "--others", "--exclude-standard", "--", ...STANDALONE_PACKAGES],
    { cwd: rootDir, env: gitSafeEnv(), stderr: "pipe", stdout: "pipe" }
  );
  const [exitCode, stdout, stderr] = await Promise.all([
    subprocess.exited,
    new Response(subprocess.stdout).text(),
    new Response(subprocess.stderr).text(),
  ]);
  if (exitCode !== 0) throw new Error(`git ls-files failed: ${stderr.trim()}`);
  return stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

async function main(): Promise<void> {
  const files = await trackedFiles();
  const violations: StandalonePackageViolation[] = [];
  let scanned = 0;

  for (const dir of STANDALONE_PACKAGES) {
    const manifest = `${dir}/package.json`;
    if (!existsSync(`${rootDir}/${manifest}`)) {
      throw new Error(`Standalone package ${dir} has no package.json`);
    }
    violations.push(...scanStandaloneManifest(manifest, await Bun.file(`${rootDir}/${manifest}`).text()));
  }
  for (const file of files.filter(isStandaloneSourcePath)) {
    const path = `${rootDir}/${file}`;
    if (!existsSync(path)) continue;
    scanned += 1;
    violations.push(...scanStandaloneSource(file, await Bun.file(path).text()));
  }

  if (violations.length === 0) {
    console.error(
      `skillset: standalone package guard checked ${STANDALONE_PACKAGES.length} package manifest(s) and ${scanned} source file(s); no undeclared dependencies, outside imports or ambient runtime access found`
    );
    return;
  }

  console.error("skillset: standalone package guard found violations");
  for (const violation of violations) {
    console.error(`  ${violation.file}:${violation.line} [${violation.rule}] ${violation.text}`);
  }
  console.error(
    "A standalone package installs without the Skillset compiler: no dependencies, imports only from its own files, and explicit inputs instead of ambient runtime access."
  );
  process.exit(1);
}

if (import.meta.main) await main();
