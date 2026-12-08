import { bbAdapter } from "../../src/adapters/bb";
import { claudeAdapter } from "../../src/adapters/claude";
import { codexAdapter } from "../../src/adapters/codex";
import type { BinerConfig } from "../../src/config/schema";
import { compileProjection } from "../../src/emit/project";
import { SURFACE_COMPILERS } from "../../src/surfaces/worktreeinclude";

export const base: BinerConfig = {
  claude: { mode: "native" },
  codex: {},
  setup: { run: [] },
  share: { copy: ["/.env", "/.envrc"], link: [] },
  targets: ["claude"],
  teardown: { run: [] },
  version: 1,
};
export const projection = (targets: BinerConfig["targets"]) => {
  const result = compileProjection(
    { ...base, targets },
    [claudeAdapter, bbAdapter, codexAdapter],
    "source",
    SURFACE_COMPILERS
  );
  if (!result.ok) {
    throw new Error(result.errors.join("; "));
  }
  return result.value;
};
