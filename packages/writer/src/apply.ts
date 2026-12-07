/**
 * Applies a set of planned writes as one unit. The file system is the
 * caller's: it must write each file atomically (temporary file, then rename).
 * This module adds the set-level guarantees: nothing is written if any target
 * changed since it was classified, each target is checked again just before it
 * is written, and a failure part-way restores every file already written.
 *
 * Those checks shrink the window in which another writer's edit can be lost,
 * but cannot close it: a file system read and the write after it are separate
 * steps. A caller that can race other writers should hold its own lock around
 * `applyWrites`.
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

/**
 * Puts back each write whose target still holds what this set wrote, and
 * returns the paths it could not put back. A target someone changed after the
 * write is left alone, so undoing never overwrites their edit.
 */
const undo = async (fs: WriterFs, writes: readonly PlannedWrite[]): Promise<string[]> => {
  const unrestored: string[] = [];
  for (const write of writes) {
    try {
      const current = await fs.read(write.path);
      if (current === write.expected) continue;
      if (current !== write.content) {
        unrestored.push(write.path);
        continue;
      }
      await put(fs, write.path, write.expected);
    } catch {
      unrestored.push(write.path);
    }
  }
  return unrestored;
};

export const applyWrites = async (
  writes: readonly PlannedWrite[],
  fs: WriterFs
): Promise<void> => {
  for (const { expected, path } of writes) {
    if ((await fs.read(path)) !== expected) throw new StaleTargetError(path);
  }
  const done: PlannedWrite[] = [];
  for (const write of writes) {
    let changed: boolean;
    try {
      // Checked again so an edit made while earlier targets were being written
      // stops the set instead of being overwritten.
      changed = (await fs.read(write.path)) !== write.expected;
      if (!changed) await put(fs, write.path, write.content);
    } catch (error) {
      // The failed write is undone too: an atomic write that threw after its
      // rename would otherwise stay behind.
      throw new WriteSetError(write.path, error, await undo(fs, [write, ...done.toReversed()]));
    }
    if (changed) {
      const stale = new StaleTargetError(write.path);
      const unrestored = await undo(fs, done.toReversed());
      throw unrestored.length === 0 ? stale : new WriteSetError(write.path, stale, unrestored);
    }
    done.push(write);
  }
};
