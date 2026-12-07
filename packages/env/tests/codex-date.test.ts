import { expect, test } from "bun:test";

import { planWrites } from "../src/emit/project";
import {
  FULL_TOML,
  planFor,
  unwrap,
} from "./support/codex-adapter";

// smol-toml represents date/time scalars as TomlDate objects. Treating one as
// a table silently converts an authored timestamp to an empty table on rewrite.
test.each([
  "last_used = 2026-12-02T20:00:00Z\n",
  "last_used = 2026-12-02T20:00:00\n",
  "last_used = 2026-12-02\n",
  "last_used = 20:00:00\n",
  "[metadata]\nlast_used = 2026-12-02T20:00:00Z\n",
  '[[actions]]\nname = "Run"\nlast_used = 2026-12-02T20:00:00Z\n',
])("refuses to rewrite foreign TOML date/time content %s", (foreign) => {
  const projection = planFor(FULL_TOML);
  const initial = unwrap(planWrites(projection, () => null));
  const native = initial[0]?.content ?? "";
  const existing = foreign.startsWith("[")
    ? `${native}\n${foreign}`
    : `${foreign}\n${native}`;
  const changed = planFor(
    FULL_TOML.replace("bun run build", "bun run compile")
  );
  const result = planWrites(changed, () => existing);
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.errors.join("\n")).toContain("refusing to carry");
  }
});
