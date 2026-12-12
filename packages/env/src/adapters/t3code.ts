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
 * - Each generated lifecycle payload runs through an explicit POSIX `sh`
 *   invocation that behaves identically in POSIX shells (`sh`, `bash`, `zsh`)
 *   and Fish.
 * - Provenance rides in-band via `: biner-setup` / `: biner-teardown` no-op
 *   prefixes inside the managed `command` strings, and edits use surgical
 *   JSONC field updates (`@skillset/writer`) so comments, trailing commas,
 *   foreign top-level fields, and user-authored `scripts` survive managed
 *   rewrites.
 * - Unmarked `t3.json` files are user-authored executable configuration —
 *   never overwritten, and adoption stays refuse-only.
 */

import { activatingSurfaces } from "../capabilities";
import { err, ok } from "../config/result";
import type { Result } from "../config/result";
import type { BinerConfig } from "../config/schema";
import { applyJsonOps } from "../emit/json-merge";
import { EMITTER_FORMAT_VERSION } from "../emit/types";
import type {
  EmitterAdapter,
  JsonOp,
  JsonValue,
  PlannedSurface,
} from "../emit/types";
import {
  hasT3ProjectProvenance,
  isManagedT3Script,
  isManagedT3SetupScript,
  isManagedT3TeardownScript,
  parseT3ProjectJsonc,
  SETUP_MARKER_PREFIX,
  stripUtf8Bom,
  T3_PROJECT_PATH,
  T3_SCHEMA_URL,
  TEARDOWN_MARKER_PREFIX,
} from "../surfaces/native";
import { composePosixCommand } from "./os-command";

export { T3_PROJECT_PATH, T3_SCHEMA_URL } from "../surfaces/native";

/** T3 Code's contract (`packages/contracts/src/t3ProjectFile.ts`) caps `scripts` at 50 entries. */
export const T3_MAX_SCRIPTS = 50;

export interface T3ManagedScript {
  readonly name: string;
  readonly command: string;
  readonly icon: "configure" | "build";
  readonly runOnWorktreeCreate?: true;
  readonly async?: false;
  readonly runOnSettle?: true;
}

const isUnmarkedT3LifecycleScript = (entry: unknown): boolean => {
  if (
    typeof entry !== "object" ||
    entry === null ||
    Array.isArray(entry) ||
    isManagedT3Script(entry)
  ) {
    return false;
  }
  const script = entry as Record<string, unknown>;
  if (typeof script["command"] !== "string") {
    return false;
  }
  return (
    (script["name"] === "Setup Worktree" &&
      script["icon"] === "configure" &&
      script["runOnWorktreeCreate"] === true &&
      script["async"] === false) ||
    (script["name"] === "Teardown Worktree" &&
      script["icon"] === "build" &&
      script["runOnSettle"] === true)
  );
};

const toJsonObject = (
  script: T3ManagedScript
): { readonly [key: string]: JsonValue } => ({
  ...(script.async === undefined ? {} : { async: script.async }),
  command: script.command,
  icon: script.icon,
  name: script.name,
  ...(script.runOnSettle === undefined
    ? {}
    : { runOnSettle: script.runOnSettle }),
  ...(script.runOnWorktreeCreate === undefined
    ? {}
    : { runOnWorktreeCreate: script.runOnWorktreeCreate }),
});

/**
 * Wrap a POSIX shell script so it runs through `/bin/sh` identically in POSIX
 * shells (`sh`, `bash`, `zsh`) and Fish:
 * - Single-quoted strings without `'` or `\` parse identically in POSIX shells
 *   and Fish, so normal commands and composed `case` switches stay readable.
 * - Scripts containing `'` or `\` (where Fish and POSIX single-quote escaping
 *   diverge) pass an unquoted base64 payload (`[A-Za-z0-9+/=]`) to `base64 -d | sh`.
 */
const invokePosixShell = (command: string): string => {
  if (!command.includes("'") && !command.includes("\\")) {
    return `sh -c '${command}'`;
  }
  const encoded = Buffer.from(command, "utf8").toString("base64");
  return `printf %s ${encoded} | base64 -d | sh`;
};

const managedSetupCommand = (command: string): string =>
  `${SETUP_MARKER_PREFIX} fmt-v${EMITTER_FORMAT_VERSION}; ${invokePosixShell(command)}`;

const managedTeardownCommand = (command: string): string =>
  `${TEARDOWN_MARKER_PREFIX} fmt-v${EMITTER_FORMAT_VERSION}; ${invokePosixShell(command)}`;

const serializeT3Project = (document: Record<string, unknown>): string =>
  `${JSON.stringify(document, null, 2)}\n`;

/** Canonical managed lifecycle scripts; user scripts and top-level keys are foreign. */
export const managedT3ProjectContent = (content: string): Result<string> => {
  const parsed = parseT3ProjectJsonc(content);
  if (parsed === null) {
    return err(`${T3_PROJECT_PATH}: existing file is not parseable JSON`);
  }
  if (typeof parsed !== "object" || Array.isArray(parsed)) {
    return ok("null");
  }
  const record = z.record(z.string(), z.unknown()).parse(parsed);
  const { scripts } = record;
  if (scripts !== undefined && !Array.isArray(scripts)) {
    return err(
      `${T3_PROJECT_PATH}: existing "scripts" field is not an array — refusing to rewrite it`
    );
  }
  const entries = scripts ?? [];
  return ok(
    JSON.stringify([
      ...entries.filter(isManagedT3SetupScript),
      ...entries.filter(isManagedT3TeardownScript),
    ])
  );
};

/**
 * Carry comments, trailing commas, foreign top-level fields, and user-authored
 * `scripts` entries through managed rewrites while enforcing T3 Code's 50-script
 * maximum.
 */
export const mergeForeignT3ProjectContent = (
  existing: string,
  planned: string,
  setupScript: T3ManagedScript | null,
  teardownScript: T3ManagedScript | null
): Result<string> => {
  const parsed = parseT3ProjectJsonc(existing);
  if (parsed === null) {
    return err(
      `${T3_PROJECT_PATH}: existing file is not parseable JSON — biner cannot prove ` +
        "foreign content is preserved; refusing to rewrite it"
    );
  }
  if (typeof parsed !== "object" || Array.isArray(parsed)) {
    return ok(planned);
  }
  const record = z.record(z.string(), z.unknown()).parse(parsed);
  const existingScripts = record["scripts"];
  if (existingScripts !== undefined && !Array.isArray(existingScripts)) {
    return err(
      `${T3_PROJECT_PATH}: existing "scripts" field is not an array — refusing to rewrite it`
    );
  }
  if ((existingScripts ?? []).some(isUnmarkedT3LifecycleScript)) {
    return err(
      `${T3_PROJECT_PATH}: a lifecycle-shaped script is missing its biner ownership marker — ` +
        "refusing to preserve it as foreign content or create a duplicate managed command"
    );
  }
  const foreignCount = (existingScripts ?? []).filter(
    (entry) => !isManagedT3Script(entry)
  ).length;
  const managedCount =
    (setupScript === null ? 0 : 1) + (teardownScript === null ? 0 : 1);
  const totalScripts = foreignCount + managedCount;
  if (totalScripts > T3_MAX_SCRIPTS) {
    return err(
      `${T3_PROJECT_PATH}: T3 Code allows at most ${T3_MAX_SCRIPTS} scripts — refusing to write ${totalScripts}`
    );
  }

  const ops: JsonOp[] = [];
  if (typeof record["$schema"] !== "string") {
    ops.push({ keyPath: ["$schema"], kind: "set", value: T3_SCHEMA_URL });
  }
  if (setupScript !== null) {
    ops.push({
      entry: toJsonObject(setupScript),
      isManaged: isManagedT3SetupScript,
      keyPath: ["scripts"],
      kind: "ensure-entry",
    });
  } else {
    ops.push({
      isManaged: isManagedT3SetupScript,
      keyPath: ["scripts"],
      kind: "remove-entry",
    });
  }
  if (teardownScript !== null) {
    ops.push({
      entry: toJsonObject(teardownScript),
      isManaged: isManagedT3TeardownScript,
      keyPath: ["scripts"],
      kind: "ensure-entry",
    });
  } else {
    ops.push({
      isManaged: isManagedT3TeardownScript,
      keyPath: ["scripts"],
      kind: "remove-entry",
    });
  }

  const hasBom = existing.startsWith("\uFEFF");
  const edited = applyJsonOps(stripUtf8Bom(existing), T3_PROJECT_PATH, ops);
  if (!edited.ok) {
    return edited;
  }
  return ok(hasBom ? `\uFEFF${edited.value}` : edited.value);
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

    const setupScript: T3ManagedScript | null =
      setup.value === null
        ? null
        : {
            async: false,
            command: managedSetupCommand(setup.value),
            icon: "configure",
            name: "Setup Worktree",
            runOnWorktreeCreate: true,
          };
    const teardownScript: T3ManagedScript | null =
      teardown.value === null
        ? null
        : {
            command: managedTeardownCommand(teardown.value),
            icon: "build",
            name: "Teardown Worktree",
            runOnSettle: true,
          };

    const managedScripts = [
      ...(setupScript === null ? [] : [setupScript]),
      ...(teardownScript === null ? [] : [teardownScript]),
    ];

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
        managedContent: managedT3ProjectContent,
        mergeExisting: (existing, planned) =>
          hasT3ProjectProvenance(existing)
            ? mergeForeignT3ProjectContent(
                existing,
                planned,
                setupScript,
                teardownScript
              )
            : ok(planned),
        path: T3_PROJECT_PATH,
      },
    ]);
  },
  retire: () => [retirementSurface()],
  target: "t3code",
};
