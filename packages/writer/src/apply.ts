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

/** The synchronous form of `WriterFs`, for callers whose writes are synchronous. */
export interface WriterFsSync {
  read(path: string): string | null;
  write(path: string, content: string): void;
  remove(path: string): void;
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

/** One file operation the set asks its driver to perform. */
type Step =
  | { readonly op: "read"; readonly path: string }
  | { readonly op: "put"; readonly path: string; readonly content: string | null };

type Steps<T> = Generator<Step, T, string | null | undefined>;

function* read(path: string): Steps<string | null> {
  return (yield { op: "read", path }) ?? null;
}

function* put(path: string, content: string | null): Steps<void> {
  yield { content, op: "put", path };
}

/**
 * Puts back each write whose target still holds what this set wrote, and
 * returns the paths it could not put back. A target someone changed after the
 * write is left alone, so undoing never overwrites their edit.
 */
function* undo(writes: readonly PlannedWrite[]): Steps<string[]> {
  const unrestored: string[] = [];
  for (const write of writes) {
    try {
      const current = yield* read(write.path);
      if (current === write.expected) continue;
      if (current !== write.content) {
        unrestored.push(write.path);
        continue;
      }
      yield* put(write.path, write.expected);
    } catch {
      unrestored.push(write.path);
    }
  }
  return unrestored;
}

function* applySteps(writes: readonly PlannedWrite[]): Steps<void> {
  for (const { expected, path } of writes) {
    if ((yield* read(path)) !== expected) throw new StaleTargetError(path);
  }
  const done: PlannedWrite[] = [];
  for (const write of writes) {
    let changed: boolean;
    try {
      // Checked again so an edit made while earlier targets were being written
      // stops the set instead of being overwritten.
      changed = (yield* read(write.path)) !== write.expected;
      if (!changed) yield* put(write.path, write.content);
    } catch (error) {
      // The failed write is undone too: an atomic write that threw after its
      // rename would otherwise stay behind.
      throw new WriteSetError(write.path, error, yield* undo([write, ...done.toReversed()]));
    }
    if (changed) {
      const stale = new StaleTargetError(write.path);
      const unrestored = yield* undo(done.toReversed());
      throw unrestored.length === 0 ? stale : new WriteSetError(write.path, stale, unrestored);
    }
    done.push(write);
  }
}

export const applyWrites = async (
  writes: readonly PlannedWrite[],
  fs: WriterFs
): Promise<void> => {
  const steps = applySteps(writes);
  let next = steps.next();
  while (!next.done) {
    const step = next.value;
    let result: string | null | undefined;
    try {
      if (step.op === "read") result = await fs.read(step.path);
      else if (step.content === null) await fs.remove(step.path);
      else await fs.write(step.path, step.content);
    } catch (error) {
      next = steps.throw(error);
      continue;
    }
    next = steps.next(result);
  }
};

/** `applyWrites` with the same guarantees, for a synchronous file system. */
export const applyWritesSync = (writes: readonly PlannedWrite[], fs: WriterFsSync): void => {
  const steps = applySteps(writes);
  let next = steps.next();
  while (!next.done) {
    const step = next.value;
    let result: string | null | undefined;
    try {
      if (step.op === "read") result = fs.read(step.path);
      else if (step.content === null) fs.remove(step.path);
      else fs.write(step.path, step.content);
    } catch (error) {
      next = steps.throw(error);
      continue;
    }
    next = steps.next(result);
  }
};
