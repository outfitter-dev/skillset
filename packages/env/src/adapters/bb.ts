/** bb native managed-worktree setup adapter. */

import { activatingSurfaces } from "../capabilities";
import { ok } from "../config/result";
import type { Result } from "../config/result";
import type { BinerConfig } from "../config/schema";
import { hasProvenanceMarker, provenanceLine } from "../emit/provenance";
import type {
  EmitterAdapter,
  PlannedSurface,
  ProjectionContext,
} from "../emit/types";
import { BB_SETUP_PATH } from "../surfaces/native";
import { composePosixCommand } from "./os-command";

export { BB_SETUP_PATH } from "../surfaces/native";

const setupScript = (command: string, ctx: ProjectionContext): string =>
  `#!/usr/bin/env bash\n${provenanceLine("#", ctx.inputHash)}\n\n${command}\n`;

const retirementSurface = (): PlannedSurface => ({
  hasManagedProvenance: hasProvenanceMarker,
  kind: "retire-file",
  path: BB_SETUP_PATH,
});

export const bbAdapter: EmitterAdapter = {
  activates: activatingSurfaces("bb"),
  plan(config: BinerConfig, ctx): Result<readonly PlannedSurface[]> {
    const command = composePosixCommand(config.setup, "bb setup");
    if (!command.ok) {
      return command;
    }
    if (command.value === null) {
      return ok([retirementSurface()]);
    }
    return ok([
      {
        content: setupScript(command.value, ctx),
        kind: "file",
        path: BB_SETUP_PATH,
      },
    ]);
  },
  retire: () => [retirementSurface()],
  target: "bb",
};
