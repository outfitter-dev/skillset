import path from "node:path";

import { isPathInside } from "@skillset/core/internal/path";

// Check native names before converting separators. A literal POSIX backslash
// must not make two different files compare equal or redirect a staged copy.
export const portableImportPath = (nativePath: string): string => {
  if (path.sep === "/" && nativePath.includes("\\")) {
    throw new Error(
      `skillset: import source contains non-portable backslash path: ${nativePath}`
    );
  }
  return nativePath.replaceAll("\\", "/");
};

export const resolveImportDestination = (
  targetPath: string,
  relativePath: string
): string => {
  const root = path.resolve(targetPath);
  const destination = path.resolve(root, relativePath);
  if (!isPathInside(root, destination)) {
    throw new Error(
      `skillset: import source path resolves outside staging root: ${relativePath}`
    );
  }
  return destination;
};
