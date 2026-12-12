// Behavioral parity fixtures ported from Biner under its MIT license.
import { describe, expect, test } from "bun:test";

import { inputHash, provenanceLine } from "../src/emit/provenance";
import { classifyWrites } from "../src/ownership/drift";
import type { StateManifest } from "../src/ownership/state";
import { contentHash } from "../src/ownership/state";
import { write } from "./support/ownership";

describe("drift classification", () => {
  test("create / unchanged / shared-fields update", () => {
    const managed = `${provenanceLine("#", inputHash("x"))}\nsame\n`;
    const report = classifyWrites(
      [
        write({ existing: null, path: "a" }),
        write({
          changed: false,
          content: managed,
          existing: managed,
          path: "b",
        }),
        write({
          content: '{"x":1}\n',
          existing: "{}\n",
          kind: "json-fields",
          path: "c",
        }),
      ],
      null
    );
    expect(report.files.map((f) => f.status.kind)).toEqual([
      "create",
      "unchanged",
      "update-managed",
    ]);
    expect(report.dirty).toBe(true);
    expect(report.refusals).toEqual([]);
  });
  test("whole file with provenance marker is provably managed", () => {
    const marked = `${provenanceLine("#", inputHash("x"))}\nold-content\n`;
    const report = classifyWrites(
      [write({ existing: marked, path: "gen" })],
      null
    );
    expect(report.files[0]?.status).toEqual({
      kind: "update-managed",
      reason: "provenance-marker",
    });
  });
  test("a marked whole file edited since the last apply is refused", () => {
    const emitted = `${provenanceLine("#", inputHash("x"))}\nbun install\n`;
    const edited = `${provenanceLine("#", inputHash("x"))}\nbun ci\n`;
    const state: StateManifest = {
      emitterFormatVersion: 1,
      files: { gen: { kind: "file", lastEmittedHash: contentHash(emitted) } },
      generator: "biner",
      inputHash: inputHash("x"),
    };
    const report = classifyWrites(
      [write({ content: emitted, existing: edited, path: "gen" })],
      state
    );
    expect(report.files[0]?.status.kind).toBe("refuse-foreign");
    expect(report.refusals.join(",")).toMatch(/edited by hand/u);
    expect(report.refusals.join(",")).toMatch(/- bun ci/u);
  });
  test("a marked whole file untouched since the last apply follows a source change", () => {
    const emitted = `${provenanceLine("#", inputHash("x"))}\nbun install\n`;
    const next = `${provenanceLine("#", inputHash("y"))}\nbun ci\n`;
    const state: StateManifest = {
      emitterFormatVersion: 1,
      files: { gen: { kind: "file", lastEmittedHash: contentHash(emitted) } },
      generator: "biner",
      inputHash: inputHash("x"),
    };
    const report = classifyWrites(
      [write({ content: next, existing: emitted, path: "gen" })],
      state
    );
    expect(report.files[0]?.status).toEqual({
      kind: "update-managed",
      reason: "provenance-marker",
    });
    expect(report.refusals).toEqual([]);
  });
  test("unmarked foreign file refuses conservatively without history", () => {
    const report = classifyWrites(
      [write({ existing: "hand-made\n", path: "gen" })],
      null
    );
    expect(report.files[0]?.status.kind).toBe("refuse-foreign");
    expect(report.refusals.join(",")).toMatch(
      /never replaces unmanaged content/u
    );
    expect(report.refusals.join(",")).toMatch(/- hand-made/u);
    expect(report.refusals.join(",")).toMatch(/\+ new/u);
  });
  test("byte-identical unmarked whole file is not implicitly adopted", () => {
    const content = "same\n";
    const report = classifyWrites(
      [
        write({
          changed: false,
          content,
          existing: content,
          path: "gen",
        }),
      ],
      null
    );
    expect(report.files[0]?.status.kind).toBe("refuse-foreign");
    expect(report.refusals.join(",")).toMatch(/cannot prove it emitted it/u);
  });
  test("byte-identical recognized foreign whole file remains respected", () => {
    const content = "same\n";
    const report = classifyWrites(
      [
        write({
          changed: false,
          classifyForeign: () => "respect",
          content,
          existing: content,
          path: "gen",
        }),
      ],
      null
    );
    expect(report.files[0]?.status.kind).toBe("respect-foreign");
    expect(report.refusals).toEqual([]);
  });
  test("compatible history authorizes a byte-identical whole-file no-op", () => {
    const content = "same\n";
    const state: StateManifest = {
      emitterFormatVersion: 1,
      files: {
        gen: { kind: "file", lastEmittedHash: contentHash(content) },
      },
      generator: "biner 0.0.0",
      inputHash: "old",
    };
    const report = classifyWrites(
      [
        write({
          changed: false,
          content,
          existing: content,
          path: "gen",
        }),
      ],
      state
    );
    expect(report.files[0]?.status.kind).toBe("unchanged");
    expect(report.refusals).toEqual([]);
  });
  test("state history upgrades refusal to provably-stale update", () => {
    const existing = "previously-emitted\n";
    const state: StateManifest = {
      emitterFormatVersion: 1,
      files: {
        gen: { kind: "file", lastEmittedHash: contentHash(existing) },
      },
      generator: "biner 0.0.0",
      inputHash: "old",
    };
    const report = classifyWrites([write({ existing, path: "gen" })], state);
    expect(report.files[0]?.status).toEqual({
      kind: "update-managed",
      reason: "state-history",
    });
  });
  test("state history never authorizes an incompatible ownership kind", () => {
    const existing = "previously-emitted\n";
    const state: StateManifest = {
      emitterFormatVersion: 1,
      files: {
        gen: {
          kind: "json-fields",
          lastEmittedHash: contentHash(existing),
        },
      },
      generator: "biner 0.0.0",
      inputHash: "old",
    };
    const report = classifyWrites([write({ existing, path: "gen" })], state);
    expect(report.files[0]?.status.kind).toBe("refuse-foreign");
  });
  test("shared-field safety does not depend on whole-file state history", () => {
    const existing = `{"foreign":true}\n`;
    const state: StateManifest = {
      emitterFormatVersion: 1,
      files: {
        settings: {
          kind: "file",
          lastEmittedHash: contentHash(existing),
        },
      },
      generator: "biner 0.0.0",
      inputHash: "old",
    };
    const report = classifyWrites(
      [
        write({
          content: `{"foreign":true,"managed":true}\n`,
          existing,
          kind: "json-fields",
          path: "settings",
        }),
      ],
      state
    );
    expect(report.files[0]?.status).toEqual({
      kind: "update-managed",
      reason: "shared-fields",
    });
  });

  test("a hand edit to the managed portion of a merged file is refused", () => {
    const emitted = "managed=A\nforeign=one\n";
    const edited = "managed=B\nforeign=two\n";
    const state: StateManifest = {
      emitterFormatVersion: 1,
      files: {
        gen: {
          kind: "file",
          lastEmittedHash: contentHash(emitted),
          lastManagedHash: contentHash("managed=A\n"),
        },
      },
      generator: "biner",
      inputHash: inputHash("x"),
    };
    const report = classifyWrites(
      [
        write({
          content: "managed=C\nforeign=two\n",
          existing: edited,
          managedContent: {
            desired: "managed=C\n",
            existing: "managed=B\n",
          },
          mergesForeignContent: true,
          path: "gen",
        }),
      ],
      state
    );
    expect(report.files[0]?.status.kind).toBe("refuse-foreign");
    expect(report.refusals.join("\n")).toMatch(/edited by hand/u);
  });

  test("matching source refreshes stale managed history without a refusal", () => {
    const state: StateManifest = {
      emitterFormatVersion: 1,
      files: {
        gen: {
          kind: "file",
          lastEmittedHash: contentHash("managed=A\n"),
          lastManagedHash: contentHash("managed=A\n"),
        },
      },
      generator: "biner",
      inputHash: inputHash("x"),
    };
    const report = classifyWrites(
      [
        write({
          changed: false,
          content: "managed=B\nforeign=remote\n",
          existing: "managed=B\nforeign=remote\n",
          hasManagedProvenance: () => true,
          managedContent: {
            desired: "managed=B\n",
            existing: "managed=B\n",
          },
          mergesForeignContent: true,
          path: "gen",
        }),
      ],
      state
    );
    expect(report.files[0]?.status.kind).toBe("unchanged");
    expect(report.refusals).toEqual([]);
  });

  test("old ambiguous history refuses until matching source refreshes it", () => {
    const emitted = "managed=A\nforeign=one\n";
    const state: StateManifest = {
      emitterFormatVersion: 1,
      files: {
        gen: { kind: "file", lastEmittedHash: contentHash(emitted) },
      },
      generator: "biner",
      inputHash: inputHash("x"),
    };
    const report = classifyWrites(
      [
        write({
          content: "managed=C\nforeign=two\n",
          existing: "managed=A\nforeign=two\n",
          hasManagedProvenance: () => true,
          managedContent: {
            desired: "managed=C\n",
            existing: "managed=A\n",
          },
          mergesForeignContent: true,
          path: "gen",
        }),
      ],
      state
    );
    expect(report.files[0]?.status.kind).toBe("refuse-foreign");
    expect(report.refusals.join("\n")).toMatch(/predates managed content/u);
  });
});
