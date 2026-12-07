// Behavioral parity fixtures ported from Biner under its MIT license.
import { describe, expect, test } from "bun:test";

import { planWrites } from "../src/emit/project";
import { classifyWrites } from "../src/ownership/drift";
import {
  FULL_TOML,
  planFor,
  unwrap,
} from "./support/codex-adapter";

describe("codex adapter — coexistence policy", () => {
  test("biner's own emitted file round-trips as managed (provenance wins)", () => {
    const projection = planFor(FULL_TOML);
    const first = unwrap(planWrites(projection, () => null));
    const emitted = first[0]?.content ?? "";
    const changed = FULL_TOML.replace("bun run build", "bun run compile");
    const projection2 = planFor(changed);
    const second = unwrap(planWrites(projection2, () => emitted));
    const report = classifyWrites(second, null);
    expect(report.files[0]?.status).toEqual({
      kind: "update-managed",
      reason: "provenance-marker",
    });
  });
});
