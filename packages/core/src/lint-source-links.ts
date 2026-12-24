import path from "node:path";

import { isPathInside, logicalDiagnosticPath } from "./path";
import { lstatSync, readdirSync, realpathSync } from "./workspace-fs";

/** A symbolic link in the source. Git reports a change behind it at `target`, not at `path`. */
export interface SourceLink {
  /** Relative to the workspace root, with forward slashes. */
  readonly path: string;
  /** Relative to the workspace root, or `undefined` when it is outside the workspace or missing. */
  readonly target: string | undefined;
}

/** Every link at or below `inputs`, and every link behind one of those. */
export function findSourceLinks(
  rootPath: string,
  inputs: readonly string[],
  skip: (file: string) => boolean
): readonly SourceLink[] {
  const root = realpathSync(rootPath);
  const links: SourceLink[] = [];
  const seen = new Set<string>();

  const visit = (file: string, expected: string): void => {
    if (skip(file)) return;
    const real = realPathOf(expected);
    const inside = real !== undefined && isPathInside(root, real, { allowEqual: true });
    if (real !== expected) links.push({ path: file, target: inside ? logicalDiagnosticPath(root, real) : undefined });
    if (!inside || seen.has(real)) return;
    seen.add(real);
    if (!lstatSync(real).isDirectory()) return;
    for (const entry of readdirSync(real, { withFileTypes: true })) {
      if (entry.name !== ".git" && (entry.isDirectory() || entry.isSymbolicLink())) {
        visit(path.posix.join(file, entry.name), path.join(real, entry.name));
      }
    }
  };
  for (const input of inputs) {
    const expected = path.join(root, input);
    if (lstatSync(expected, { throwIfNoEntry: false }) !== undefined) visit(input, expected);
  }
  return links;
}

function realPathOf(file: string): string | undefined {
  try {
    return realpathSync(file);
  } catch {
    // A link to nothing, or a loop.
    return undefined;
  }
}
