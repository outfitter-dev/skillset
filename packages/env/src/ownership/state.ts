import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
/**
 * Per-repo XDG state manifest — DIAGNOSTICS ONLY.
 *
 * State enables stale-vs-hand-edited disambiguation when local history
 * exists. It may influence classification and refusal messages; it has no
 * code path into emitted bytes, and deleting it never changes what apply
 * would write.
 */
import { homedir } from "node:os";
import path from "node:path";

import { z } from "zod";

import { writeFileAtomic } from "../emit/atomic";
import { ENGINE_VERSION } from "../version";

export interface FileRecord {
  /** null records that this emission did not own Claude's link field. */
  readonly claudeLinks?: readonly string[] | null | undefined;
  /** SHA-256 hex of the file content biner last emitted. */
  readonly lastEmittedHash: string;
  /** SHA-256 of the managed-only projection for shared whole-file formats. */
  readonly lastManagedHash?: string | undefined;
  readonly kind: "file" | "json-fields";
}

export interface StateManifest {
  readonly generator: string;
  readonly emitterFormatVersion: number;
  /** Input hash of the biner.toml the last apply compiled. */
  readonly inputHash: string;
  readonly files: Readonly<Record<string, FileRecord>>;
}

/** Resolve the state directory for a repo state key. */
export const stateDir = (
  key: string,
  env: Readonly<Record<string, string | undefined>>
): string => {
  const override = env["CLIMB_ENVIRONMENT_STATE_HOME"];
  if (override !== undefined && path.isAbsolute(override)) {
    return path.join(override, key);
  }
  const xdg = env["XDG_STATE_HOME"];
  // XDG spec: empty means unset.
  const base =
    xdg !== undefined && xdg.length > 0 && path.isAbsolute(xdg)
      ? xdg
      : path.join(
          env["HOME"] !== undefined && path.isAbsolute(env["HOME"])
            ? env["HOME"]
            : homedir(),
          ".local",
          "state"
        );
  return path.join(base, "biner", key);
};

const stateSchema = z.object({
  emitterFormatVersion: z.number().int(),
  files: z.record(
    z.string(),
    z.object({
      claudeLinks: z.array(z.string()).nullable().optional(),
      kind: z.enum(["file", "json-fields"]),
      lastEmittedHash: z.string().min(1),
      lastManagedHash: z.string().min(1).optional(),
    })
  ),
  generator: z.string(),
  inputHash: z.string(),
});

/** Read old keys only from Climb's own checkout-scoped history. */
const readPreviousClimbState = (
  key: string,
  env: Readonly<Record<string, string | undefined>>
): StateManifest | null => {
  const scope = env["CLIMB_ENVIRONMENT_STATE_HOME"];
  if (
    scope === undefined ||
    !path.isAbsolute(scope) ||
    !/^[a-z0-9-]+-[a-f0-9]{12}$/u.test(key)
  ) {
    return null;
  }
  try {
    const raw: unknown = JSON.parse(
      readFileSync(path.join(stateDir(key, env), "state.json"), "utf-8")
    );
    const parsed = stateSchema.safeParse(raw);
    return parsed.success && parsed.data.generator === "climb environment v1"
      ? parsed.data
      : null;
  } catch {
    return null;
  }
};

export const loadState = (
  key: string,
  env: Readonly<Record<string, string | undefined>>,
  previousClimbKey?: string
): StateManifest | null => {
  try {
    let raw: string;
    try {
      raw = readFileSync(path.join(stateDir(key, env), "state.json"), "utf-8");
    } catch (error) {
      if (
        !(
          error instanceof Error &&
          "code" in error &&
          error.code === "ENOENT"
        ) ||
        env["CLIMB_ENVIRONMENT_STATE_HOME"] === undefined
      ) {
        return null;
      }
      if (previousClimbKey !== undefined && previousClimbKey !== key) {
        const previous = readPreviousClimbState(previousClimbKey, env);
        if (previous !== null) {
          return previous;
        }
      }
      const legacy = { ...env };
      delete legacy["CLIMB_ENVIRONMENT_STATE_HOME"];
      raw = readFileSync(
        path.join(stateDir(key, legacy), "state.json"),
        "utf-8"
      );
    }
    const parsed: unknown = JSON.parse(raw);
    const result = stateSchema.safeParse(parsed);
    return result.success ? result.data : null;
  } catch {
    // Absent or corrupt state provides no ownership history.
    return null;
  }
};

export const saveState = (
  key: string,
  env: Readonly<Record<string, string | undefined>>,
  manifest: Omit<StateManifest, "generator">
): void => {
  const dir = stateDir(key, env);
  mkdirSync(dir, { recursive: true });
  const full: StateManifest = {
    generator:
      env["CLIMB_ENVIRONMENT_STATE_HOME"] === undefined
        ? `biner ${ENGINE_VERSION}`
        : "climb environment v1",
    ...manifest,
  };
  writeFileAtomic(
    path.join(dir, "state.json"),
    `${JSON.stringify(full, null, 2)}\n`
  );
};

export const contentHash = (content: string): string => {
  const hasher = createHash("sha256");
  hasher.update(content);
  return hasher.digest("hex");
};
