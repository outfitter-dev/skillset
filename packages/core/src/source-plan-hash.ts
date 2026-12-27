/* eslint-disable func-style -- A replacer needs its own `this`. */

import { createHash } from "node:crypto";

/**
 * The hash a source plan is reviewed by. File contents count by their own
 * hash: written as JSON, a byte array is an object with one key for each byte,
 * which for the lock files of a large workspace is most of the time a plan takes.
 */
export function sourcePlanHash(plan: unknown): string {
  return createHash("sha256").update(JSON.stringify(plan, contentHashes)).digest("hex");
}

function contentHashes(this: unknown, key: string, value: unknown): unknown {
  // Read from the holder, because a Buffer has turned itself into JSON by the time `value` is given.
  const held: unknown = typeof this === "object" && this !== null ? Reflect.get(this, key) : value;
  return held instanceof Uint8Array ? { bytes: held.length, sha256: createHash("sha256").update(held).digest("hex") } : value;
}
