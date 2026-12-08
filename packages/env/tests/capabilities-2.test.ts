// Behavioral parity fixtures ported from Biner under its MIT license.
import { describe, expect, test } from "bun:test";

import {
  declaredIntents,
  resolveConfiguredCoverage,
} from "../src/capabilities";

describe("configured coverage resolution", () => {
  test("resolves all four intents with per-consumer facts", () => {
    const reports = resolveConfiguredCoverage({
      claude: { mode: "native" },
      codex: {},
      setup: { run: ["bun install"] },
      share: { copy: ["/.env"], link: [] },
      targets: ["codex", "bb"],
      teardown: { run: [] },
      version: 1,
    });
    expect(reports.map((r) => r.intent)).toEqual([
      "setup",
      "teardown",
      "share.copy",
      "share.link",
    ]);
    const copy = reports.find((r) => r.intent === "share.copy");
    expect(copy?.declared).toBe(true);
    expect(copy?.coverage).toBe("represented");
    expect(copy?.consumers.map((c) => c.target)).toEqual(["codex", "bb"]);
    const link = reports.find((r) => r.intent === "share.link");
    expect(link?.declared).toBe(false);
    expect(link?.coverage).toBe("unrepresented");
  });
  // composePosixCommand refuses any [setup.windows]; coverage must not
  test("Windows setup makes the configured setup intent unrepresented", () => {
    // claim representation the compiler will refuse.

    const reports = resolveConfiguredCoverage({
      claude: { mode: "native" },
      codex: {},
      setup: { run: [], windows: { run: ["setup.ps1"] } },
      share: { copy: [], link: [] },
      targets: ["cursor", "claude"],
      teardown: { run: [] },
      version: 1,
    });
    const setup = reports.find((r) => r.intent === "setup");
    expect(setup?.declared).toBe(true);
    // The verdict is configuration-level: the note must carry the cause so
    expect(setup?.coverage).toBe("unrepresented");
    // renderers never imply the consumers themselves are the gap.

    expect(setup?.note).toMatch(/\[setup\.windows\]/u);
    expect(setup?.consumers.every((c) => c.support !== "unsupported")).toBe(
      true
    );
  });
  // The composer refuses the table's presence, so readiness must not
  test("an empty [setup.windows] table still declares setup", () => {
    // report "not required" for a config the compiler rejects.

    expect(
      declaredIntents({
        claude: { mode: "native" },
        codex: {},
        setup: { run: [], windows: { run: [] } },
        share: { copy: [], link: [] },
        targets: ["claude"],
        teardown: { run: [] },
        version: 1,
      }).setup
    ).toBe(true);
  });
  test("declaredIntents reads per-OS setup and every intent independently", () => {
    expect(
      declaredIntents({
        claude: { mode: "native" },
        codex: {},
        setup: { macos: { run: ["mac"] }, run: [] },
        share: { copy: [], link: ["node_modules"] },
        targets: ["claude"],
        teardown: { run: [] },
        version: 1,
      })
    ).toEqual({
      setup: true,
      "share.copy": false,
      "share.link": true,
      teardown: false,
    });
  });
});
