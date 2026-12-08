/**
 * Atomic writes — generated files land via temp file + rename in the target
 * directory, so a crash never leaves a half-written surface. Replacing an
 * existing file preserves its permission bits (a 0600 or executable surface
 * must not silently become 0644); new files keep the umask-derived default.
 */

import {
  chmodSync,
  closeSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import nodePath from "node:path";

const { dirname, join } = nodePath;

export const writeFileAtomic = (
  absolutePath: string,
  content: string
): void => {
  const dir = dirname(absolutePath);
  mkdirSync(dir, { recursive: true });
  let existingMode: number | null = null;
  try {
    // oxlint-disable-next-line no-bitwise -- POSIX permission mask
    existingMode = statSync(absolutePath).mode & 0o7777;
  } catch {
    // No existing file: the temp file's default mode stands.
  }
  const temp = join(
    dir,
    `.biner-write-${process.pid}-${Date.now().toString(36)}`
  );
  let descriptor: number | null = null;
  try {
    // Existing files keep their exact mode. New files use normal open(2)
    // creation semantics so the destination directory's default ACL and the
    // process umask both participate; deriving a mode and chmodding afterward
    // would discard that ACL-derived mask.
    descriptor = openSync(temp, "wx", existingMode ?? 0o666);
    writeFileSync(descriptor, content, "utf-8");
    closeSync(descriptor);
    descriptor = null;
    if (existingMode !== null) {
      chmodSync(temp, existingMode);
    }
    renameSync(temp, absolutePath);
  } catch (error) {
    if (descriptor !== null) {
      closeSync(descriptor);
    }
    rmSync(temp, { force: true });
    throw error;
  }
};
