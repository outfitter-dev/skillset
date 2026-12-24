import path from "node:path";

import {
  assignErrorPath,
  isMissingPathError,
  MISSING_PATH_ENOENT,
} from "./fs-existence";
import { lstatSync, readdirSync } from "./workspace-fs";

/**
 * A symbolic link on the way to one of `locations`, or below one of `inputs`.
 * Git reports a change behind a link at another path, and says nothing when the
 * change is outside the repository, so lint does not try to follow it.
 */
export function findLink(
  rootPath: string,
  locations: readonly string[],
  inputs: readonly string[],
  skip: (file: string) => boolean
): string | undefined {
  const below = (directory: string): string | undefined => {
    for (const entry of readdirSync(path.join(rootPath, directory), { withFileTypes: true })) {
      const file = path.posix.join(directory, entry.name);
      if (entry.name === ".git" || skip(file)) continue;
      if (entry.isSymbolicLink()) return file;
      const link = entry.isDirectory() ? below(file) : undefined;
      if (link !== undefined) return link;
    }
    return undefined;
  };
  for (const location of [...locations, ...inputs]) {
    const link = linkOnTheWay(rootPath, location);
    if (link !== undefined) return link;
  }
  for (const input of inputs) {
    const link = kindOf(rootPath, input)?.isDirectory() === true ? below(input) : undefined;
    if (link !== undefined) return link;
  }
  return undefined;
}

function linkOnTheWay(rootPath: string, location: string): string | undefined {
  const parts = location.split("/").filter((part) => part !== "");
  return parts
    .map((_part, index) => parts.slice(0, index + 1).join("/"))
    .find((file) => kindOf(rootPath, file)?.isSymbolicLink() === true);
}

function kindOf(rootPath: string, file: string) {
  const absolute = path.join(rootPath, file);
  try {
    return lstatSync(absolute);
  } catch (error) {
    // ENOENT is absence. ENOTDIR is not: a parent that is a file is not
    // evidence the path is link-free.
    if (isMissingPathError(error, MISSING_PATH_ENOENT)) return undefined;
    throw assignErrorPath(error, absolute);
  }
}
