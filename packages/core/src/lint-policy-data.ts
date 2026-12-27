import path from "node:path";

import { LintPolicyError } from "@skillset/schema";
import { parseTree, type ParseError } from "jsonc-parser";
import YAML from "yaml";

import { isMissingPathError, MISSING_PATH_ENOENT_OR_ENOTDIR } from "./fs-existence";
import { findLink } from "./lint-source-links";
import { readFile } from "./workspace-fs";

/** The two ways to write a policy or a package manifest. */
export const EXTENSIONS = ["yaml", "json"] as const;

/**
 * The text of a file by its path from the workspace root, or `undefined` when
 * there is none. It throws `LintPolicyError` for a symbolic link, because Git
 * would not report a change behind one, and for bytes that are not UTF-8,
 * because text that replaces them is not what the file says.
 */
export type ReadPolicyFile = (file: string) => Promise<string | undefined>;

/** Text that isn't JSON, with the one-based place where reading it stopped. */
export class LintJsonSyntaxError extends LintPolicyError {
  readonly column: number;
  readonly line: number;

  constructor(text: string, cause: SyntaxError) {
    super(`invalid JSON: ${cause.message}`, { cause });
    // JSON.parse decides what is JSON, but only its message can say where it stopped, and that differs by runtime.
    const errors: ParseError[] = [];
    parseTree(text, errors, { allowEmptyContent: false, allowTrailingComma: false, disallowComments: true });
    const before = text.slice(0, errors[0]?.offset ?? 0);
    this.column = before.length - before.lastIndexOf("\n");
    this.line = before.split("\n").length;
  }
}

/** The data in a policy or package file. YAML and JSON are read alike, and nothing in them runs. */
export function parseData(file: string, text: string): unknown {
  if (!EXTENSIONS.some((extension) => file.endsWith(`.${extension}`))) {
    throw new LintPolicyError(`a policy is a ${EXTENSIONS.map((extension) => `.${extension}`).join(" or ")} file`);
  }
  if (file.endsWith(".json")) {
    try {
      JSON.parse(text);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      throw new LintJsonSyntaxError(text, error);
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

/** Read from the working tree, and refuse a link anywhere on the way to the file. */
export function readFromWorkspace(rootPath: string): ReadPolicyFile {
  return async (file) => {
    try {
      const link = findLink(rootPath, [file], [], () => false);
      if (link !== undefined) throw new LintPolicyError(`${link} is a symbolic link; a lint policy must be a regular file`);
      const bytes = await readFile(path.join(rootPath, file));
      try {
        // A byte order mark stays, so that the text has every byte of the file.
        return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
      } catch (error) {
        throw new LintPolicyError(`${file} is not valid UTF-8; save it as UTF-8`, { cause: error });
      }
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
