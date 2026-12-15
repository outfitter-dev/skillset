import { createHash } from "node:crypto";

import { compareStrings } from "@skillset/core/internal/path";

import type { SourceUnit } from "./change-status";

// Compatibility belongs only to this inventory read. Never serialize an old
// digest into a new lock, change record, release or public status report.
const historicalHashes = new WeakMap<SourceUnit, string>();

export const rememberHistoricalHash = (
  unit: SourceUnit,
  hash: string
): void => {
  historicalHashes.set(unit, hash);
};

export const includesSourceHash = (
  hashes: readonly string[],
  expected: string,
  unit: SourceUnit | undefined
): boolean => {
  if (hashes.includes(expected)) {
    return true;
  }
  if (unit?.hash !== expected) {
    return false;
  }
  const historical = historicalHashes.get(unit);
  return historical !== undefined && hashes.includes(historical);
};

type Chunk = string | Uint8Array;
const executableMarker = "mode\u00000755\0";

// Windows used native directory keys inside v3 hashes. Fork only where the
// streams diverge, so both digests describe the same reads, modes and metadata.
export class SourceHash {
  readonly #current = createHash("sha256");
  #windows?: ReturnType<typeof createHash>;
  #ambiguous = false;

  update(current: Chunk, windows: Chunk = current): void {
    if (current !== windows) {
      this.#windows ??= this.#current.copy();
    }
    this.#current.update(current);
    this.#windows?.update(windows);
  }

  executable(executable: boolean, windows = executable): void {
    if (executable || windows) {
      this.update(
        executable ? executableMarker : "",
        windows ? executableMarker : ""
      );
    }
  }

  child(unit: SourceUnit): void {
    this.update(unit.hash, historicalHashes.get(unit));
  }

  async directory(
    files: readonly { path: string; key: string }[],
    read: (path: string) => Promise<{ executable: boolean; bytes: Chunk }>
  ): Promise<void> {
    const entries = files.map(({ path, key }) => ({
      key,
      path,
      windows: key.replaceAll("/", "\\"),
    }));
    if (entries.some(({ key }) => key.includes("\\"))) {
      this.#ambiguous = true;
    }

    // A slash sorts before "0" and a backslash after it. Hold only files
    // that are waiting for their turn in the other order. Never reread them.
    const old = entries.toSorted((a, b) =>
      compareStrings(a.windows, b.windows)
    );
    const pending = new Map<string, Awaited<ReturnType<typeof read>>>();
    const take = async (path: string) => {
      const cached = pending.get(path);
      if (cached) {
        pending.delete(path);
        return cached;
      }
      const data = await read(path);
      pending.set(path, data);
      return data;
    };
    this.update("dir\0");
    await Array.fromAsync(entries, async (entry, index) => {
      const previous = old[index] ?? entry;
      const currentFile = await take(entry.path);
      const oldFile = await take(previous.path);
      this.update(entry.key, previous.windows);
      this.update("\0");
      this.executable(currentFile.executable, oldFile.executable);
      this.update(currentFile.bytes, oldFile.bytes);
      this.update("\0");
    });
  }

  digest(): string {
    return `sha256:${this.#current.digest("hex")}`;
  }

  unit(fields: Omit<SourceUnit, "hash">): SourceUnit {
    const unit = { hash: this.digest(), ...fields };
    if (
      this.#windows &&
      !this.#ambiguous &&
      !unit.sourcePaths.some((p) => p.includes("\\"))
    ) {
      rememberHistoricalHash(unit, `sha256:${this.#windows.digest("hex")}`);
    }
    return unit;
  }
}
