/**
 * Codex Desktop environment.toml format knowledge shared by discovery,
 * adoption, and the codex adapter: the native path, the app-owned shape
 * recognizer, and the lossless-or-refuse adoption helpers. This module is
 * consumer-neutral — it never imports adapter runtime code.
 */

import { parseToml as parse } from "../toml";

import { err, ok } from "../config/result";
import type { Result } from "../config/result";
import { hasProvenanceMarker } from "../emit/provenance";
import { CODEX_ENV_PATH, parseError } from "./codex-path";

export { proveEnvironmentRoundTrip } from "./codex-roundtrip";

export { CODEX_ENV_PATH } from "./codex-path";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const validActions = (actions: unknown): boolean => {
  if (actions !== undefined) {
    if (!Array.isArray(actions)) {
      return false;
    }
    const allowedAction = new Set(["name", "icon", "command"]);
    for (const action of actions) {
      if (!isRecord(action)) {
        return false;
      }
      for (const key of Object.keys(action)) {
        if (!allowedAction.has(key)) {
          return false;
        }
      }
      const actionRecord = action;
      for (const key of ["name", "icon", "command"]) {
        if (
          typeof actionRecord[key] !== "string" ||
          actionRecord[key].length === 0
        ) {
          return false;
        }
      }
    }
  }
  return true;
};

/**
 * Recognize the app-produced environment.toml shape (golden fixtures from
 * the current ChatGPT desktop app: skillset, trails, galligan/web). Only
 * the observed keys, only version 1 — anything else is NOT app-owned and
 * falls through to fail-closed refusal.
 */
export const isAppOwnedEnvironment = (content: string): boolean => {
  let parsed: unknown;
  try {
    parsed = parse(content);
  } catch {
    return false;
  }
  if (!isRecord(parsed)) {
    return false;
  }
  const record = parsed;
  const allowedTop = new Set([
    "version",
    "name",
    "setup",
    "cleanup",
    "actions",
  ]);
  for (const key of Object.keys(record)) {
    if (!allowedTop.has(key)) {
      return false;
    }
  }
  if (record["version"] !== 1) {
    return false;
  }
  if (typeof record["name"] !== "string" || record["name"].length === 0) {
    return false;
  }
  for (const section of ["setup", "cleanup"]) {
    const table = record[section];
    if (table === undefined) {
      continue;
    }
    if (typeof table !== "object" || table === null || Array.isArray(table)) {
      return false;
    }
    const keys = Object.keys(table);
    if (keys.length !== 1 || keys[0] !== "script") {
      return false;
    }
    if (
      typeof Object.getOwnPropertyDescriptor(table, "script")?.value !==
      "string"
    ) {
      return false;
    }
  }
  return validActions(record["actions"]);
};

export interface EnvironmentAdoption {
  readonly setupRun: readonly string[];
  readonly teardownRun: readonly string[];
  readonly name: string | null;
}

/**
 * Extract the biner-manageable intent from an existing environment.toml.
 * Refuses unrecognized shapes and surfaces the app can only immediately
 * retire, so a failed adoption never writes anything.
 */
export const adoptEnvironment = (
  content: string
): Result<EnvironmentAdoption> => {
  if (!isAppOwnedEnvironment(content) && !hasProvenanceMarker(content)) {
    return err(
      `${CODEX_ENV_PATH} has an unrecognized shape — adoption cannot prove a lossless ` +
        `round-trip; refusing without writing anything.`
    );
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = parse(content);
  } catch (error) {
    return err(parseError("parse TOML during adoption", error));
  }
  const { setup } = parsed;
  const { cleanup } = parsed;
  const setupScript =
    typeof setup === "object" && setup !== null && !Array.isArray(setup)
      ? Object.getOwnPropertyDescriptor(setup, "script")?.value
      : undefined;
  const cleanupScript =
    typeof cleanup === "object" && cleanup !== null && !Array.isArray(cleanup)
      ? Object.getOwnPropertyDescriptor(cleanup, "script")?.value
      : undefined;
  const setupRun =
    typeof setupScript === "string" && setupScript.length > 0
      ? [setupScript]
      : [];
  const teardownRun =
    typeof cleanupScript === "string" && cleanupScript.length > 0
      ? [cleanupScript]
      : [];
  if (setupRun.length === 0 && teardownRun.length === 0) {
    return err(
      `${CODEX_ENV_PATH} has no setup or cleanup command for Biner to manage — ` +
        "refusing adoption because the generated config would immediately retire the surface"
    );
  }
  return ok({
    name: typeof parsed["name"] === "string" ? parsed["name"] : null,
    setupRun,
    teardownRun,
  });
};
