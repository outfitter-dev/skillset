import { readFileSync } from "node:fs";
import nodePath from "node:path";

import { codexAdapter } from "../../src/adapters/codex";
import type { Result } from "../../src/config/result";
import { parseBinerConfig } from "../../src/config/schema";
import { compileProjection } from "../../src/emit/project";
import type { NativeSurfaceCompiler } from "../../src/emit/types";

export const unwrap = <T>(result: Result<T>): T => {
  if (!result.ok) {
    throw new Error(`unexpected errors: ${result.errors.join("; ")}`);
  }
  return result.value;
};
export const FIXTURES = nodePath.join(
  import.meta.dir,
  "../fixtures",
  "codex"
);
export const APP_SKILLSET = readFileSync(
  nodePath.join(FIXTURES, "app-skillset.toml"),
  "utf-8"
);
export const APP_GALLIGAN = readFileSync(
  nodePath.join(FIXTURES, "app-galligan-web.toml"),
  "utf-8"
);
export const FULL_TOML = `
version = 1
targets = ["codex"]

[setup]
run = ["bun install", "bun run build"]

[teardown]
run = ["rm -rf .turbo dist"]

[codex]
name = "biner"
`;
export const isolatedSurfaceRegistry: readonly NativeSurfaceCompiler[] = [
  {
    id: "worktreeinclude",
    plan: () => ({ ok: true, value: [] }),
    retire: () => [],
  },
];
export const planFor = (toml: string) => {
  const config = unwrap(parseBinerConfig(toml));
  return unwrap(
    compileProjection(config, [codexAdapter], toml, isolatedSurfaceRegistry)
  );
};
