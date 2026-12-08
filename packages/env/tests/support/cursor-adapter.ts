import { cursorAdapter } from "../../src/adapters/cursor";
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
    compileProjection(config, [cursorAdapter], toml, isolatedSurfaceRegistry)
  );
};
