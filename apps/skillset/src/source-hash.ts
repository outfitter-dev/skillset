import { createHash } from "node:crypto";

import { compareStrings } from "@skillset/core/internal/path";

import type { SourceUnit } from "./change-status";

// Compatibility belongs only to this inventory read. Never serialize an old
// digest into a new lock, change record, release or public status report.
const historicalHashes = new WeakMap<
  SourceUnit,
  { native: string; slash: string } | null
>();

export const rememberHistoricalHash = (
  unit: SourceUnit,
  native: string,
  slash = native
): void => {
  historicalHashes.set(unit, { native, slash });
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
  return (
    !!historical &&
    (hashes.includes(historical.native) || hashes.includes(historical.slash))
  );
};

type Chunk = string | Uint8Array;
const executableMarker = ["mode", "0755", ""].join("\0");

// Old Windows inventories hashed native names after sorting raw glob results.
// Reconstruct both possible orders from the same bytes. Only fork a hash
// when its input diverges, and keep each order consistent across children.
export class SourceHash {
  readonly #current = createHash("sha256");
  #windows?: ReturnType<typeof createHash>;
  #slashGlob?: ReturnType<typeof createHash>;
  #ambiguous = false;

  update(
    current: Chunk,
    windows: Chunk = current,
    slashGlob: Chunk = windows
  ): void {
    if (windows !== slashGlob) {
      this.#slashGlob ??= (this.#windows ?? this.#current).copy();
    }
    if (current !== windows) {
      this.#windows ??= this.#current.copy();
    }
    this.#current.update(current);
    this.#windows?.update(windows);
    this.#slashGlob?.update(slashGlob);
  }

  executable(executable: boolean, windows = executable): void {
    if (executable || windows) {
      this.update(
        executable ? executableMarker : "",
        windows ? executableMarker : "",
        executable ? executableMarker : ""
      );
    }
  }

  child(unit: SourceUnit): void {
    const historical = historicalHashes.get(unit);
    if (historical === null) {
      this.#ambiguous = true;
    }
    this.update(unit.hash, historical?.native, historical?.slash);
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
      this.update(entry.key, previous.windows, entry.windows);
      this.update("\0");
      this.executable(currentFile.executable, oldFile.executable);
      this.update(currentFile.bytes, oldFile.bytes, currentFile.bytes);
      this.update("\0");
    });
  }

  digest(): string {
    return `sha256:${this.#current.digest("hex")}`;
  }

  unit(fields: Omit<SourceUnit, "hash">): SourceUnit {
    const unit = { hash: this.digest(), ...fields };
    if (this.#ambiguous || unit.sourcePaths.some((p) => p.includes("\\"))) {
      historicalHashes.set(unit, null);
    } else if (this.#windows || this.#slashGlob) {
      const native = this.#windows
        ? `sha256:${this.#windows.digest("hex")}`
        : unit.hash;
      const slash = this.#slashGlob
        ? `sha256:${this.#slashGlob.digest("hex")}`
        : native;
      rememberHistoricalHash(unit, native, slash);
    }
    return unit;
  }
}
