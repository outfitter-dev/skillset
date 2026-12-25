import path from "node:path";

import { orderPolicyLayers, type LintPolicySource, type ResolvedLintPolicy } from "@skillset/lint";
import { LintPolicyError, parseLintPolicy, policyRules } from "@skillset/schema";
import YAML from "yaml";

import { isMissingPathError, MISSING_PATH_ENOENT_OR_ENOTDIR } from "./fs-existence";
import { InputValidationError } from "./input-validation-error";
import { findLink } from "./lint-source-links";
import { isRelativePathInside } from "./path";
import { readFile } from "./workspace-fs";

const EXTENSIONS = ["yaml", "json"] as const;
/** The workspace's own policy, which is one of these at the root. */
const POLICY_FILES = EXTENSIONS.map((extension) => `skillset.lint.${extension}`);
/** Names people might expect to work. Finding one is an error, so that it is not quietly ignored. */
const UNSUPPORTED_FILES = ["cjs", "cts", "js", "jsonc", "mjs", "mts", "ts", "yml"]
  .map((extension) => `skillset.lint.${extension}`);

/**
 * The text of a file by its path from the workspace root, or `undefined` when
 * there is none. It throws `LintPolicyError` for a symbolic link, because Git
 * would not report a change behind one.
 */
export type ReadPolicyFile = (file: string) => Promise<string | undefined>;

/** Every file the policy comes from, and where the workspace's own would be. */
export function policyFiles(policy: ResolvedLintPolicy): readonly string[] {
  return [...new Set([
    ...POLICY_FILES,
    ...policy.flatMap(({ origin }) => origin.kind === "policy" ? [origin.path] : []),
  ])];
}

/**
 * Read the workspace's lint policy and every policy it extends. All of them are
 * data: nothing is run, fetched, or looked for outside the workspace. The result
 * is `undefined` when the workspace has no policy.
 */
export async function loadLintPolicy(
  rootPath: string,
  read: ReadPolicyFile = readFromWorkspace(rootPath)
): Promise<ResolvedLintPolicy | undefined> {
  try {
    const found: { readonly file: string; readonly text: string }[] = [];
    for (const file of [...POLICY_FILES, ...UNSUPPORTED_FILES]) {
      const text = await read(file);
      if (text !== undefined) found.push({ file, text });
    }
    const [root] = found;
    if (root === undefined) return undefined;
    if (found.length > 1) {
      throw new LintPolicyError(`found ${found.map(({ file }) => file).join(" and ")}; keep one lint policy`);
    }
    return await orderPolicyLayers(parse(root.file, root.text), async (reference, from) => {
      if (reference.includes("\\")) throw new LintPolicyError(`${from} extends ${reference}; separate directories with /`);
      const file = path.posix.join(path.posix.dirname(from), reference);
      if (!isRelativePathInside(file, { path: path.posix })) {
        throw new LintPolicyError(`${from} extends ${reference}, which is outside the workspace`);
      }
      const text = await read(file);
      if (text === undefined) throw new LintPolicyError(`${from} extends ${reference}, but ${file} does not exist`);
      return parse(file, text);
    });
  } catch (error) {
    if (!(error instanceof LintPolicyError)) throw error;
    throw new InputValidationError(`skillset: lint policy: ${error.message}`, { cause: error });
  }
}

function parse(file: string, text: string): LintPolicySource {
  try {
    return { path: file, policy: parseLintPolicy(parseData(file, text), policyRules) };
  } catch (error) {
    if (!(error instanceof LintPolicyError)) throw error;
    throw new LintPolicyError(`${file}: ${error.message}`, { cause: error });
  }
}

function parseData(file: string, text: string): unknown {
  if (!EXTENSIONS.some((extension) => file.endsWith(`.${extension}`))) {
    throw new LintPolicyError(`a policy is a ${EXTENSIONS.map((extension) => `.${extension}`).join(" or ")} file`);
  }
  if (file.endsWith(".json")) {
    try {
      JSON.parse(text);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      throw new LintPolicyError(`invalid JSON: ${error.message}`, { cause: error });
    }
  }
  // JSON is YAML too, and this parser rejects a repeated key where JSON.parse keeps the last.
  const document = YAML.parseDocument(text);
  const issue = document.errors[0] ?? document.warnings[0];
  if (issue !== undefined) throw new LintPolicyError(issue.message, { cause: issue });
  try {
    return document.toJS();
  } catch (error) {
    // An alias without an anchor, or one that expands too far.
    if (!(error instanceof ReferenceError)) throw error;
    throw new LintPolicyError(error.message, { cause: error });
  }
}

function readFromWorkspace(rootPath: string): ReadPolicyFile {
  return async (file) => {
    try {
      const link = findLink(rootPath, [file], [], () => false);
      if (link !== undefined) throw new LintPolicyError(`${link} is a symbolic link; a lint policy must be a regular file`);
      return await readFile(path.join(rootPath, file), "utf8");
    } catch (error) {
      if (isMissingPathError(error, MISSING_PATH_ENOENT_OR_ENOTDIR)) return undefined;
      if (!(error instanceof Error && "code" in error)) throw error;
      throw new LintPolicyError(
        error.code === "EISDIR"
          ? `${file} is a directory; a lint policy must be a regular file`
          : `${JSON.stringify(file)} can't be read (${String(error.code)})`,
        { cause: error }
      );
    }
  };
}
