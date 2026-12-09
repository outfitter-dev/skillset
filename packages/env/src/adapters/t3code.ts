import { z } from "zod";
/**
 * T3 Code project-file adapter — compiles `[setup]` and `[teardown]` into
 * root `t3.json` (`https://t3.codes/schema/t3.json`).
 *
 * - `[setup]` compiles into a `scripts` entry with `runOnWorktreeCreate: true`
 *   and `async: false` (holds the agent until setup finishes).
 * - `[teardown]` compiles into a `scripts` entry with `runOnSettle: true`
 *   (runs in the thread's worktree when the thread settles, skipped in main
 *   checkouts).
 * - Provenance rides in-band via `: biner-setup` / `: biner-teardown` no-op
 *   prefixes inside the managed `command` strings so foreign top-level fields
 *   (`iconPath`, `defaultThreadEnvMode`, `worktreeLayout`, etc.) and
 *   user-authored `scripts` entries survive managed rewrites.
 * - Unmarked `t3.json` files are user-authored executable configuration —
 *   never overwritten, and adoption stays refuse-only.
 */

import { activatingSurfaces } from "../capabilities";
import { err, ok } from "../config/result";
import type { Result } from "../config/result";
import type { BinerConfig } from "../config/schema";
import { EMITTER_FORMAT_VERSION } from "../emit/types";
import type { EmitterAdapter, PlannedSurface } from "../emit/types";
import {
  hasT3ProjectProvenance,
  isManagedT3Script,
  SETUP_MARKER_PREFIX,
  T3_PROJECT_PATH,
  T3_SCHEMA_URL,
  TEARDOWN_MARKER_PREFIX,
} from "../surfaces/native";
import { composePosixCommand } from "./os-command";

export { T3_PROJECT_PATH, T3_SCHEMA_URL } from "../surfaces/native";

export interface T3ManagedScript {
  readonly name: string;
  readonly command: string;
  readonly icon: "configure" | "build";
  readonly runOnWorktreeCreate?: true;
  readonly async?: false;
  readonly runOnSettle?: true;
}

const managedSetupCommand = (command: string): string =>
  `${SETUP_MARKER_PREFIX} fmt-v${EMITTER_FORMAT_VERSION}; ${command}`;

const managedTeardownCommand = (command: string): string =>
  `${TEARDOWN_MARKER_PREFIX} fmt-v${EMITTER_FORMAT_VERSION}; ${command}`;

const serializeT3Project = (document: Record<string, unknown>): string =>
  `${JSON.stringify(document, null, 2)}\n`;

/**
 * Carry foreign top-level fields and user-authored `scripts` entries through
 * managed rewrites: `$schema` first, other foreign top-level keys sorted,
 * `scripts` last (managed scripts followed by preserved foreign scripts).
 */
export const mergeForeignT3ProjectContent = (
  existing: string,
  planned: string,
  managedScripts: readonly T3ManagedScript[]
): Result<string> => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(existing);
  } catch {
    return err(
      `${T3_PROJECT_PATH}: existing file is not parseable JSON — biner cannot prove ` +
        "foreign content is preserved; refusing to rewrite it"
    );
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return ok(planned);
  }
  const record = z.record(z.string(), z.unknown()).parse(parsed);
  const existingScripts = record["scripts"];
  if (existingScripts !== undefined && !Array.isArray(existingScripts)) {
    return err(
      `${T3_PROJECT_PATH}: existing "scripts" field is not an array — refusing to rewrite it`
    );
  }
  const foreignScripts = (existingScripts ?? []).filter(
    (entry) => !isManagedT3Script(entry)
  );
  const merged: Record<string, unknown> = {
    $schema:
      typeof record["$schema"] === "string" ? record["$schema"] : T3_SCHEMA_URL,
  };
  for (const key of Object.keys(record)
    .filter((k) => k !== "$schema" && k !== "scripts")
    .toSorted()) {
    merged[key] = record[key];
  }
  merged["scripts"] = [...managedScripts, ...foreignScripts];
  return ok(serializeT3Project(merged));
};

const retirementSurface = (): PlannedSurface => ({
  hasManagedProvenance: hasT3ProjectProvenance,
  kind: "retire-file",
  path: T3_PROJECT_PATH,
});

export const t3codeAdapter: EmitterAdapter = {
  activates: activatingSurfaces("t3code"),
  plan(config: BinerConfig): Result<readonly PlannedSurface[]> {
    const setup = composePosixCommand(config.setup, "t3code setup");
    if (!setup.ok) {
      return setup;
    }
    const teardown = composePosixCommand(config.teardown, "t3code teardown");
    if (!teardown.ok) {
      return teardown;
    }

    const managedScripts: T3ManagedScript[] = [];
    if (setup.value !== null) {
      managedScripts.push({
        async: false,
        command: managedSetupCommand(setup.value),
        icon: "configure",
        name: "Setup Worktree",
        runOnWorktreeCreate: true,
      });
    }
    if (teardown.value !== null) {
      managedScripts.push({
        command: managedTeardownCommand(teardown.value),
        icon: "build",
        name: "Teardown Worktree",
        runOnSettle: true,
      });
    }

    if (managedScripts.length === 0) {
      return ok([retirementSurface()]);
    }

    return ok([
      {
        content: serializeT3Project({
          $schema: T3_SCHEMA_URL,
          scripts: managedScripts,
        }),
        hasManagedProvenance: hasT3ProjectProvenance,
        kind: "file",
        mergeExisting: (existing, planned) =>
          hasT3ProjectProvenance(existing)
            ? mergeForeignT3ProjectContent(existing, planned, managedScripts)
            : ok(planned),
        path: T3_PROJECT_PATH,
      },
    ]);
  },
  retire: () => [retirementSurface()],
  target: "t3code",
};
