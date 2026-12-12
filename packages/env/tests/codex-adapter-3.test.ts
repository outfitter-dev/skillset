// Behavioral parity fixtures ported from Biner under its MIT license.
import { describe, expect, test } from "bun:test";

import { CODEX_ENV_PATH } from "../src/adapters/codex";
import { planWrites } from "../src/emit/project";
import { classifyWrites, manifestAfterApply } from "../src/ownership/drift";
import { contentHash } from "../src/ownership/state";
import {
  APP_SKILLSET,
  FULL_TOML,
  planFor,
  unwrap,
} from "./support/codex-adapter";

describe("codex adapter — coexistence policy", () => {
  test("app-owned environment is respected by default: no write, no error", () => {
    const projection = planFor(FULL_TOML);
    const writes = unwrap(
      planWrites(projection, (p) =>
        p === CODEX_ENV_PATH ? APP_SKILLSET : null
      )
    );
    const report = classifyWrites(writes, null);
    expect(report.files[0]?.status.kind).toBe("respect-foreign");
    expect(report.refusals).toEqual([]);
    expect(report.dirty).toBe(false);
  });
  test("an app-owned replacement is respected despite old generated history", () => {
    const projection = planFor(FULL_TOML);
    const generated = unwrap(planWrites(projection, () => null));
    const state = {
      generator: "biner",
      ...manifestAfterApply(
        projection.emitterFormatVersion,
        projection.inputHash,
        generated
      ),
    };
    const replacement = unwrap(
      planWrites(projection, (path) =>
        path === CODEX_ENV_PATH ? APP_SKILLSET : null
      )
    );
    const report = classifyWrites(replacement, state);
    expect(report.files[0]?.status.kind).toBe("respect-foreign");
    expect(report.refusals).toEqual([]);
    expect(report.dirty).toBe(false);
  });
  test("exact adopted history still authorizes a managed source update", () => {
    const changed = FULL_TOML.replace("bun run build", "bun run compile");
    const projection = planFor(changed);
    const writes = unwrap(
      planWrites(projection, (path) =>
        path === CODEX_ENV_PATH ? APP_SKILLSET : null
      )
    );
    const report = classifyWrites(writes, {
      emitterFormatVersion: projection.emitterFormatVersion,
      files: {
        [CODEX_ENV_PATH]: {
          kind: "file",
          lastEmittedHash: contentHash(APP_SKILLSET),
        },
      },
      generator: "biner",
      inputHash: "adopted",
    });
    expect(report.files[0]?.status).toEqual({
      kind: "update-managed",
      reason: "state-history",
    });
    expect(report.refusals).toEqual([]);
  });
  test("unrecognized foreign content still refuses", () => {
    const projection = planFor(FULL_TOML);
    const foreign = `version = 1\nname = "x"\nmystery_key = true\n`;
    const writes = unwrap(
      planWrites(projection, (p) => (p === CODEX_ENV_PATH ? foreign : null))
    );
    const report = classifyWrites(writes, null);
    expect(report.files[0]?.status.kind).toBe("refuse-foreign");
    expect(report.refusals.length).toBe(1);
  });
  test("app-added [[actions]] on a managed file are preserved through rewrites", () => {
    const projection = planFor(FULL_TOML);
    const first = unwrap(planWrites(projection, () => null));
    const emitted = first[0]?.content ?? "";
    // Config change: managed keys update, actions ride along.
    const withActions = `${emitted}\n[[actions]]\nname = "Run"\nicon = "run"\ncommand = "bun dev"\n`;
    const changed = FULL_TOML.replace("bun run build", "bun run compile");
    const projection2 = planFor(changed);
    const second = unwrap(planWrites(projection2, () => withActions));
    const merged = second[0]?.content ?? "";
    const parsed = Bun.TOML.parse(merged);
    expect(parsed).toMatchObject({
      setup: {
        script:
          '{\n:\nbun install\n}\nclimb_environment_status=$?\nif [ "$climb_environment_status" -ne 0 ]; then exit "$climb_environment_status"; fi\n{\n:\nbun run compile\n}',
      },
    });
    expect(parsed).toMatchObject({
      actions: [
        { command: "bun dev", icon: "run", name: "Run" },
        // Idempotent: replanning against the merged bytes changes nothing.
      ],
    });
    const third = unwrap(planWrites(projection2, () => merged));
    expect(third[0]?.changed).toBe(false);
  });
  test("managed TOML edits refuse while foreign edits and source changes remain safe", () => {
    const original = planFor(FULL_TOML);
    const first = unwrap(planWrites(original, () => null));
    const emitted = first[0]?.content ?? "";
    const state = {
      generator: "biner",
      ...manifestAfterApply(
        original.emitterFormatVersion,
        original.inputHash,
        first
      ),
    };
    const changedSource = FULL_TOML.replace("bun run build", "bun run compile");
    const next = planFor(changedSource);
    const foreignEdit = `${emitted}\n[[actions]]\nname = "Run"\ncommand = "bun dev"\n`;
    const safe = unwrap(planWrites(next, () => foreignEdit));
    expect(classifyWrites(safe, state).refusals).toEqual([]);
    expect(safe[0]?.content).toContain('command = "bun dev"');

    const managedEdit = foreignEdit.replace(
      "bun run build",
      "bun run hand-edit"
    );
    const refused = classifyWrites(
      unwrap(planWrites(next, () => managedEdit)),
      state
    );
    expect(refused.files[0]?.status.kind).toBe("refuse-foreign");
    expect(refused.refusals.join("\n")).toMatch(
      /managed part.*edited by hand/u
    );
  });
  test("unknown foreign top-level content is carried through rewrites (OS-626)", () => {
    const projection = planFor(FULL_TOML);
    const first = unwrap(planWrites(projection, () => null));
    // App adds a future table, an array-of-tables, and a top-level scalar
    const emitted = first[0]?.content ?? "";
    // (which must sit before the first section to BE top-level in TOML).

    const withForeign = `${emitted.replace("\n[setup]", "\nfuture_flag = true\n\n[setup]")}\n[env_vars]\nNODE_ENV = "test"\nENABLED = true\n\n[[watchers]]\npath = "src"\n`;
    const changed = FULL_TOML.replace("bun run build", "bun run compile");
    const merged = unwrap(planWrites(planFor(changed), () => withForeign));
    const parsed = Bun.TOML.parse(merged[0]?.content ?? "");
    expect(parsed).toMatchObject({
      setup: {
        script:
          '{\n:\nbun install\n}\nclimb_environment_status=$?\nif [ "$climb_environment_status" -ne 0 ]; then exit "$climb_environment_status"; fi\n{\n:\nbun run compile\n}',
      },
    });
    expect(parsed).toMatchObject({ future_flag: true });
    expect(parsed).toMatchObject({
      env_vars: { ENABLED: true, NODE_ENV: "test" },
    });
    // Idempotent: replanning against the merged bytes changes nothing.
    expect(parsed).toMatchObject({ watchers: [{ path: "src" }] });
    const again = unwrap(
      planWrites(planFor(changed), () => merged[0]?.content ?? "")
    );
    expect(again[0]?.changed).toBe(false);
  });
  test("foreign keys inside biner-managed [setup] refuse (conflict, not carriable)", () => {
    const projection = planFor(FULL_TOML);
    const first = unwrap(planWrites(projection, () => null));
    const emitted = first[0]?.content ?? "";
    const conflicted = emitted.replace("[setup]", '[setup]\nenv = "prod"');
    const result = planWrites(planFor(FULL_TOML), () => conflicted);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(",")).toMatch(
        /\[setup\] contains keys biner does not manage/u
      );
    }
  });
  test("action values biner cannot re-serialize refuse rather than guess", () => {
    const projection = planFor(FULL_TOML);
    const first = unwrap(planWrites(projection, () => null));
    // Scalars (incl. numbers) now carry; a NESTED table inside an action
    const emitted = first[0]?.content ?? "";
    // has no confident serialization — refuse.

    const bad = `${emitted}\n[[actions]]\nname = "Run"\n[actions.meta]\nx = 1\n`;
    const result = planWrites(planFor(FULL_TOML), () => bad);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(",")).toMatch(
        /cannot re-serialize confidently/u
      );
    }
  });
  test("unparseable managed TOML refuses instead of dropping foreign content", () => {
    const projection = planFor(FULL_TOML);
    const emitted =
      unwrap(planWrites(projection, () => null))[0]?.content ?? "";
    const broken = `${emitted}\n[[actions]]\nname = "Run"\ncommand = "unterminated\n`;
    const result = planWrites(planFor(FULL_TOML), () => broken);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join("\n")).toMatch(/not parseable TOML/u);
    }
  });
  test("foreign quoted TOML keys keep their literal-key semantics", () => {
    const projection = planFor(FULL_TOML);
    const emitted =
      unwrap(planWrites(projection, () => null))[0]?.content ?? "";
    const withQuotedKeys = `${emitted.replace("\n[setup]", '\n"future.flag" = true\n"display name" = "Biner"\n\n[setup]')}\n["future.table"]\n"x.y" = "literal"\n`;
    const changed = FULL_TOML.replace("bun run build", "bun run compile");
    const merged = unwrap(planWrites(planFor(changed), () => withQuotedKeys));
    const parsed = Bun.TOML.parse(merged[0]?.content ?? "");
    expect(parsed).toMatchObject({ "future.flag": true });
    expect(parsed).toMatchObject({ "display name": "Biner" });
    expect(parsed).toMatchObject({ "future.table": { "x.y": "literal" } });
    expect(parsed).not.toHaveProperty("future");
  });
  test("foreign integers outside JavaScript's safe range refuse", () => {
    const projection = planFor(FULL_TOML);
    const emitted =
      unwrap(planWrites(projection, () => null))[0]?.content ?? "";
    const withLargeInteger = emitted.replace(
      "\n[setup]",
      "\nforeign_integer = 9223372036854775807\n\n[setup]"
    );
    const result = planWrites(planFor(FULL_TOML), () => withLargeInteger);
    expect(result.ok).toBe(false);
    // Bun ≤1.3 lossily parses the out-of-range integer (the serializer
    if (!result.ok) {
      // fail-closed refusals that never rewrite the file.
      // refuses to carry it); Bun ≥1.4 rejects it at parse time. Both are
      expect(result.errors.join("\n")).toMatch(
        /cannot re-serialize confidently|not parseable TOML/u
      );
    }
  });
  test("foreign TOML numbers refuse when their original type and spelling cannot be proven", () => {
    const projection = planFor(FULL_TOML);
    const emitted =
      unwrap(planWrites(projection, () => null))[0]?.content ?? "";
    for (const literal of ["1", "1.0", "1e3", "1e-400", "inf", "nan"]) {
      const withNumber = emitted.replace(
        "\n[setup]",
        `\nforeign_number = ${literal}\n\n[setup]`
      );
      const result = planWrites(planFor(FULL_TOML), () => withNumber);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.join("\n")).toMatch(
          /cannot re-serialize confidently/u
        );
      }
    }
  });
});
