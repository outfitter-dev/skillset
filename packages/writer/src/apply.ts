/**
 * Applies a set of planned writes as one unit. The file system is the
 * caller's: it must write each file atomically (temporary file, then rename).
 * This module adds the set-level guarantees: nothing is written if any target
 * changed since it was classified, and a failure part-way restores every file
 * already written.
 */
import type { PlannedWrite } from "./plan";

export interface WriterFs {
  /** The file's text, or null when it does not exist. */
  read(path: string): Promise<string | null>;
  /** Replaces the file atomically, creating parent directories as needed. */
  write(path: string, content: string): Promise<void>;
  /** Removes the file. Removing a missing file is not an error. */
  remove(path: string): Promise<void>;
}

export class StaleTargetError extends Error {
  constructor(readonly path: string) {
    super(`${path} changed after it was planned; nothing was written`);
    this.name = "StaleTargetError";
  }
}

export class WriteSetError extends Error {
  constructor(
    readonly path: string,
    override readonly cause: unknown,
    /** Paths whose earlier content could not be put back. */
    readonly unrestored: readonly string[]
  ) {
    super(
      unrestored.length === 0
        ? `writing ${path} failed; every earlier write was undone`
        : `writing ${path} failed and ${unrestored.join(", ")} could not be restored`
    );
    this.name = "WriteSetError";
  }
}

const put = (fs: WriterFs, path: string, content: string | null): Promise<void> =>
  content === null ? fs.remove(path) : fs.write(path, content);

export const applyWrites = async (
  writes: readonly PlannedWrite[],
  fs: WriterFs
): Promise<void> => {
  for (const { expected, path } of writes) {
    if ((await fs.read(path)) !== expected) throw new StaleTargetError(path);
  }
  const done: PlannedWrite[] = [];
  for (const write of writes) {
    try {
      await put(fs, write.path, write.content);
      done.push(write);
    } catch (error) {
      // The failed write is put back too: an atomic write that threw after its
      // rename would otherwise stay behind.
      const unrestored: string[] = [];
      for (const earlier of [write, ...done.toReversed()]) {
        try {
          await put(fs, earlier.path, earlier.expected);
        } catch {
          unrestored.push(earlier.path);
        }
      }
      throw new WriteSetError(write.path, error, unrestored);
    }
  }
};
