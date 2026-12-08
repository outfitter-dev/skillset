import type { Result } from "../../src/config/result";
import { provenanceLine } from "../../src/emit/provenance";
import type {
  EmitterAdapter,
  JsonValue,
} from "../../src/emit/types";

export const isRecord = (
  e: JsonValue
): e is Readonly<Record<string, JsonValue>> =>
  typeof e === "object" && e !== null && !Array.isArray(e);
export const isManaged = (e: JsonValue): boolean =>
  isRecord(e) && e["marker"] === "biner";
export const unwrap = <T>(result: Result<T>): T => {
  if (!result.ok) {
    throw new Error(`unexpected errors: ${result.errors.join("; ")}`);
  }
  return result.value;
};
export const SAMPLE_TOML = `
version = 1
targets = ["claude"]
[setup]
run = ["bun install"]
[share]
copy = [".env"]
`;
/** A minimal fake adapter — real adapters arrive with BNR-4/BNR-5. */
export const fakeAdapter: EmitterAdapter = {
  plan: (config, ctx) => ({
    ok: true,
    value: [
      {
        content: `${provenanceLine("#", ctx.inputHash)}\n${config.share.copy.join("\n")}\n`,
        kind: "file",
        path: ".fake-worktreeinclude",
      },
      {
        kind: "json-fields",
        ops: [
          {
            keyPath: ["managed", "value"],
            kind: "set",
            value: config.setup.run.join(" && "),
          },
        ],
        path: ".fake/settings.json",
      },
    ],
  }),
  target: "claude",
};
