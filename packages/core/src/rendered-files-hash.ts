import { createHash } from "node:crypto";
import { relative } from "node:path";

import { compareStrings, toLogicalDiagnosticPath } from "./path";
import { normalizeManagedRelativePath } from "./render-support";
import type { RenderedFile } from "./types";

// Sort the same logical names on every host. A native separator can sort
// after characters that follow "/" in the other checkout.
export function compareRenderedPaths(left: RenderedFile, right: RenderedFile): number {
  return compareStrings(toLogicalDiagnosticPath(left.path), toLogicalDiagnosticPath(right.path));
}

export function hashRenderedFiles(outputRoot: string, files: readonly RenderedFile[]): string {
  const hash = createHash("sha256");
  hash.update("skillset-output-v2\0");
  for (const file of [...files].sort(compareRenderedPaths)) {
    hash.update(normalizeManagedRelativePath(relative(outputRoot, file.path)));
    hash.update("\0");
    hash.update(file.mode.toString(8).padStart(4, "0"));
    hash.update("\0");
    hash.update(file.content);
    hash.update("\0");
  }
  return `sha256:${hash.digest("hex")}`;
}
