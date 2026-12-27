/* eslint-disable func-style, no-await-in-loop -- Files are walked in a stable order so the plan is deterministic. */
/* eslint-disable unicorn/import-style -- Named path helpers keep the walk concise. */

import { lstat, readdir } from "node:fs/promises";
import { join, relative } from "node:path";

import { compareStrings } from "./path";
import { SourceRefactorPlanError } from "./source-refactor-types";
import { display, toPosix } from "./source-rename-paths";

export const ENTRY_FILE = "SKILL.md";

export interface RefactorFile {
  readonly from: string;
  readonly role: "companion" | "entry";
  readonly to: string;
}

/** Every authored file under `root`. A link is refused, and a generated file stays with the build. */
export async function mappedFiles(
  rootPath: string,
  root: string,
  generatedPaths: ReadonlySet<string>,
  destination: (relativeFile: string) => string,
  onlyRole?: "companion"
): Promise<readonly RefactorFile[]> {
  const files: RefactorFile[] = [];
  const walk = async (directory: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries.toSorted((left, right) => compareStrings(left.name, right.name))) {
      const path = join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        throw new SourceRefactorPlanError(`${display(rootPath, path)} is a symbolic link; replace it with the file it names first`);
      }
      if (entry.isDirectory()) {
        await walk(path);
      } else if (entry.isFile() && !generatedPaths.has(display(rootPath, path))) {
        const relativeFile = toPosix(relative(root, path));
        files.push({
          from: path,
          role: onlyRole ?? (relativeFile === ENTRY_FILE ? "entry" : "companion"),
          to: destination(relativeFile),
        });
      }
    }
  };
  if (!(await lstat(root)).isDirectory()) {
    throw new SourceRefactorPlanError(`${display(rootPath, root)} is not a directory`);
  }
  await walk(root);
  return files;
}
