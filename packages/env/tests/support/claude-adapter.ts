import { claudeAdapter } from "../../src/adapters/claude";
import type { Result } from "../../src/config/result";
import { parseBinerConfig } from "../../src/config/schema";
import { compileProjection } from "../../src/emit/project";
import { SURFACE_COMPILERS } from "../../src/surfaces/worktreeinclude";

export const unwrap = <T>(result: Result<T>): T => {
  if (!result.ok) {
    throw new Error(`unexpected errors: ${result.errors.join("; ")}`);
  }
  return result.value;
};
export const FULL_TOML = `
version = 1
targets = ["claude"]

[setup]
run = ["bun install", "bun run build"]

[teardown]
run = ["rm -rf dist"]

[share]
copy = ["/.env", "/.envrc"]
link = ["node_modules"]
`;
export const planFor = (toml: string) => {
  const config = unwrap(parseBinerConfig(toml));
  return unwrap(
    compileProjection(config, [claudeAdapter], toml, SURFACE_COMPILERS)
  );
};
