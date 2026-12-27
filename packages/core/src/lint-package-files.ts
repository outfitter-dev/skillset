import path from "node:path";

import type { LintPackageSource } from "@skillset/lint";
import { LintPolicyError, parseLintPackage, type LintPackageExampleOutcome, type LintPackageRef } from "@skillset/schema";

import { isMissingPathError, MISSING_PATH_ENOENT_OR_ENOTDIR } from "./fs-existence";
import { parseData, readFromWorkspace, type ReadPolicyFile } from "./lint-policy-data";
import { findLink } from "./lint-source-links";
import { markdownHeadings } from "./markdown-headings";
import { isPathInside, isRelativePathInside, logicalDiagnosticPath } from "./path";
import { realpath } from "./workspace-fs";

/** A package keeps everything Skillset reads in one of these, at its top. */
export const PACKAGE_MANIFESTS = ["skillset.lint-package.json", "skillset.lint-package.yaml"] as const;

const MODULES = "node_modules";

/** Told what each rule did with each of its examples. With one, a wrong example is not an error. */
export type OnLintPackageExample = (outcome: LintPackageExampleOutcome) => void;

/** A package as the policy `file` declares it. */
export interface LintPackageDeclaration {
  readonly file: string;
  readonly namespace: string;
  readonly reference: LintPackageRef;
}

/**
 * Read one package that the policy `file` declares. Only its manifest is read,
 * as data. A package's own code, scripts and dependencies are never loaded.
 * `onExample` is for a preview: see `parseLintPackage`.
 */
export async function loadLintPackage(
  rootPath: string,
  read: ReadPolicyFile,
  declaration: LintPackageDeclaration,
  onExample?: OnLintPackageExample
): Promise<LintPackageSource> {
  const identity = await locateLintPackage(rootPath, declaration);
  // `read` can give an earlier commit, and only the working tree has the installed package.
  return readManifest(identity.name === undefined ? read : readFromWorkspace(rootPath), identity, `packages.${identity.namespace}`, onExample);
}

/** Where a declared package is. A pinned one is known to be installed, at the version the policy pins. */
export async function locateLintPackage(
  rootPath: string,
  { file, namespace, reference }: LintPackageDeclaration
): Promise<LintPackageSource["identity"]> {
  const where = `packages.${namespace}`;
  if (typeof reference === "string") {
    // One spelling for a directory, so that two files can declare it with and without a trailing slash.
    const directory = path.posix.join(path.posix.dirname(file), reference).replace(/\/$/u, "");
    if (!isRelativePathInside(directory, { path: path.posix })) {
      throw new LintPolicyError(`${where} is ${reference}, which is outside the workspace`);
    }
    return { namespace, path: directory };
  }
  const { name, version } = reference;
  const directory = await installedDirectory(rootPath, name);
  const described = path.posix.join(directory, "package.json");
  const found = packageJson(described, await readFromWorkspace(rootPath)(described));
  if (found.name !== name || found.version !== version) {
    throw new LintPolicyError(
      `${where} pins ${name} ${version}, but ${directory} holds ${found.name} ${found.version}; install ${version}, or change the pin and review what the new version sets`
    );
  }
  return { name, namespace, path: directory, version };
}

async function readManifest(
  read: ReadPolicyFile,
  identity: LintPackageSource["identity"],
  where: string,
  onExample: OnLintPackageExample | undefined
): Promise<LintPackageSource> {
  const found: { readonly file: string; readonly text: string }[] = [];
  for (const name of PACKAGE_MANIFESTS) {
    const file = path.posix.join(identity.path, name);
    const text = await read(file);
    if (text !== undefined) found.push({ file, text });
  }
  const [manifest] = found;
  if (manifest === undefined) {
    throw new LintPolicyError(`${where} is ${identity.path}, which has no ${PACKAGE_MANIFESTS.join(" or ")}`);
  }
  if (found.length > 1) throw new LintPolicyError(`found ${found.map(({ file }) => file).join(" and ")}; keep one manifest`);
  try {
    const parsed = parseLintPackage(parseData(manifest.file, manifest.text), markdownHeadings, onExample);
    if (parsed.namespace !== identity.namespace) {
      throw new LintPolicyError(`its namespace is ${parsed.namespace}, so declare it as packages.${parsed.namespace}`);
    }
    return { identity, manifest: parsed };
  } catch (error) {
    if (!(error instanceof LintPolicyError)) throw error;
    throw new LintPolicyError(`${manifest.file}: ${error.message}`, { cause: error });
  }
}

/**
 * Where the workspace's own `node_modules` holds a package, from the workspace
 * root. Package managers that keep a store there link each package into it, so
 * that one link is followed, and only to a directory inside `node_modules`. A
 * link that leaves it, as a workspace package or `bun link` makes, is refused.
 */
async function installedDirectory(rootPath: string, name: string): Promise<string> {
  const entry = path.posix.join(MODULES, name);
  const link = findLink(rootPath, [path.posix.dirname(entry)], [], () => false);
  if (link !== undefined) throw new LintPolicyError(`${link} is a symbolic link, so ${name} can't be read from it`);
  try {
    const root = await realpath(rootPath);
    const real = await realpath(path.join(root, entry));
    if (isPathInside(path.join(root, MODULES), real)) return logicalDiagnosticPath(root, real);
  } catch (error) {
    if (isMissingPathError(error, MISSING_PATH_ENOENT_OR_ENOTDIR)) {
      throw new LintPolicyError(`${name} is not at ${entry}; install it with your package manager, because Skillset installs nothing`, { cause: error });
    }
    if (!(error instanceof Error && "code" in error)) throw error;
    throw new LintPolicyError(`${entry} can't be read (${String(error.code)})`, { cause: error });
  }
  throw new LintPolicyError(`${entry} is a link to a directory outside ${MODULES}; if that directory is in the workspace, declare it by its path`);
}

/** The name and version in a `package.json`. It is read as package managers read it, so a repeated key is allowed. */
function packageJson(file: string, text: string | undefined): { readonly name: string; readonly version: string } {
  if (text === undefined) throw new LintPolicyError(`${file} does not exist, so the version there is unknown`);
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/u, ""));
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new LintPolicyError(`${file}: invalid JSON: ${error.message}`, { cause: error });
  }
  if (typeof data !== "object" || data === null || !("name" in data) || !("version" in data) ||
    typeof data.name !== "string" || typeof data.version !== "string") {
    throw new LintPolicyError(`${file} must have a name and a version, so the version there is unknown`);
  }
  return { name: data.name, version: data.version };
}
