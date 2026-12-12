/**
 * Codex desktop adapter — compiles `[setup]`/`[teardown]` to
 * `.codex/environments/environment.toml` (a DESKTOP LOCAL-ENVIRONMENT
 * surface, not a universal Codex surface).
 *
 * - The emitted schema mirrors app-produced golden fixtures exactly
 *   (`version`, `name`, `[setup] script`, `[cleanup] script`); anything
 *   outside that observed shape fails closed.
 * - `[cleanup]` is an OBSERVED capability: compiled because current app
 *   fixtures show it, never relied on for preservation.
 * - Coexistence: the desktop app generates this file from its settings UI
 *   and a banner is not proof of ownership. Recognized app-owned files are
 *   RESPECTED by default (never overwritten, not an error); unrecognized
 *   foreign shapes refuse. `adopt` is an explicit init-time import.
 * - Stated limitation: tool-created worktrees don't run local environments
 *   (openai/codex#27584) — biner emits manual setup instructions for that
 *   path via doctor, it does not become the creator to close the gap.
 */

import { activatingSurfaces } from "../capabilities";
import { err, ok } from "../config/result";
import type { Result } from "../config/result";
import type { BinerConfig } from "../config/schema";
import { hasProvenanceMarker, provenanceLine } from "../emit/provenance";
import type {
  EmitterAdapter,
  PlannedSurface,
  ProjectionContext,
} from "../emit/types";
import {
  CODEX_ENV_PATH,
  isAppOwnedEnvironment,
} from "../surfaces/codex-environment";
import {
  managedEnvironmentContent,
  mergeForeignEnvironmentContent,
} from "./codex-foreign";
import { tomlString } from "./codex-string";
import { composePosixCommand } from "./os-command";

export { mergeForeignEnvironmentContent } from "./codex-foreign";

export {
  CODEX_ENV_PATH,
  isAppOwnedEnvironment,
} from "../surfaces/codex-environment";

/** Build the emitted environment.toml, or null when there is nothing to manage. */
export const buildEnvironmentToml = (
  config: BinerConfig,
  ctx: ProjectionContext
): Result<string | null> => {
  const setup = composePosixCommand(config.setup, "codex setup");
  if (!setup.ok) {
    return setup;
  }
  const teardown = composePosixCommand(config.teardown, "codex teardown");
  if (!teardown.ok) {
    return teardown;
  }

  if (setup.value === null && teardown.value === null) {
    return ok(null);
  }

  const { name } = config.codex;
  if (name === undefined) {
    return err(
      "codex: environment.toml requires a display name and none can be derived " +
        "deterministically (directory and remote names vary per clone). Add\n" +
        `  [codex]\n  name = "<project name>"\nto biner.toml.`
    );
  }

  const lines = [
    provenanceLine("#", ctx.inputHash),
    "version = 1",
    `name = ${tomlString(name)}`,
    "",
    "[setup]",
    `script = ${tomlString(setup.value ?? "")}`,
  ];
  if (teardown.value !== null) {
    lines.push("", "[cleanup]", `script = ${tomlString(teardown.value)}`);
  }
  return ok(`${lines.join("\n")}\n`);
};

export const codexAdapter: EmitterAdapter = {
  activates: activatingSurfaces("codex"),
  plan(config, ctx): Result<readonly PlannedSurface[]> {
    const content = buildEnvironmentToml(config, ctx);
    if (!content.ok) {
      return content;
    }
    if (content.value === null) {
      return ok([
        {
          hasManagedProvenance: hasProvenanceMarker,
          kind: "retire-file",
          path: CODEX_ENV_PATH,
        },
      ]);
    }
    return ok([
      {
        classifyForeign: (existing) =>
          isAppOwnedEnvironment(existing) ? "respect" : "refuse",
        content: content.value,
        kind: "file",
        managedContent: managedEnvironmentContent,
        mergeExisting: mergeForeignEnvironmentContent,
        path: CODEX_ENV_PATH,
      },
    ]);
  },
  retire: () => [
    {
      hasManagedProvenance: hasProvenanceMarker,
      kind: "retire-file",
      path: CODEX_ENV_PATH,
    },
  ],
  target: "codex",
};
