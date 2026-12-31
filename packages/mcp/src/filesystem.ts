import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";

import {
  assertRealPathInside,
  resolveInside,
} from "@skillset/core/internal/path";

import { openCatalog } from "./catalog";
import type { Catalog } from "./catalog";

const regularFile = async (filename: string, size?: number) => {
  const file = await open(
    filename,
    // Open defensively even when a link or pipe replaces a checked file.
    // oxlint-disable-next-line no-bitwise
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  );
  try {
    const stats = await file.stat();
    if (!stats.isFile() || (size !== undefined && stats.size !== size)) {
      throw new Error("Expected a regular file with the declared size");
    }
    return await file.readFile();
  } finally {
    await file.close();
  }
};

/** Pin the explicit manifest at startup. Files are verified on demand, never scanned. */
export const filesystemCatalog = async (manifest: string): Promise<Catalog> => {
  const location = path.resolve(manifest);
  const root = await realpath(path.dirname(location));
  const file = path.join(root, path.basename(location));
  const stats = await lstat(file);
  if (!stats.isFile()) {
    throw new Error("Expected a regular catalog manifest");
  }
  return openCatalog(await regularFile(file), async (resource, segments) => {
    let current = root;
    for (const segment of segments) {
      current = resolveInside(current, segment);
      // Reject intermediate links as well as a link in the final component.
      // oxlint-disable-next-line no-await-in-loop
      const info = await lstat(current);
      if (info.isSymbolicLink()) {
        throw new Error("Catalog contains a link");
      }
    }
    const actual = await assertRealPathInside(root, current);
    return regularFile(actual, resource.size);
  });
};
