import { describe, expect, test } from "bun:test";

import { hostFacts } from "../../packages/registry-data/src/hosts";
import { resolveHosts } from "../../examples/provider-hosts/src/hosts";

describe("resolveHosts", () => {
  test("recognizes each catalog marker with no ambient environment", () => {
    expect(hostFacts).toHaveLength(24);
    expect(new Set(hostFacts.map(({ id }) => id)).size).toBe(24);
    for (const { id, markers, evidence } of hostFacts) {
      expect(evidence.source).not.toBe("");
      expect(evidence.status).toBe("inherited");
      for (const marker of markers) {
        const env =
          typeof marker === "string"
            ? { [marker]: " present " }
            : { [marker.name]: ` ${marker.equals} ` };
        expect(resolveHosts(env).map(({ host }) => host)).toContain(id);
      }
    }
  });

  test("requires actual markers, with exact values where specified", () => {
    expect(
      resolveHosts({
        REX_BLOCK: "   ",
        REX_SERVER: "unix:///tmp/rex.sock",
        TERM_PROGRAM: "Ghostty",
        CONDUCTOR_ROOT_PATH: "/repo",
      })
    ).toEqual([]);
    expect(resolveHosts(Object.create({ TMUX_PANE: "%1" }))).toEqual([]);
  });

  test("selects the first non-blank location and omits unavailable fields", () => {
    expect(
      resolveHosts({
        SUPERSET_TERMINAL_ID: "   ",
        SUPERSET_PANE_ID: "old-pane",
        SUPERSET_TAB_ID: "tab",
      })
    ).toEqual([{ host: "superset", fields: { pane: "old-pane", tab: "tab" } }]);
    expect(
      resolveHosts({
        SUPERSET_TERMINAL_ID: "new-pane",
        SUPERSET_PANE_ID: "old-pane",
      })
    ).toEqual([{ host: "superset", fields: { pane: "new-pane" } }]);
  });

  test("keeps host order and hides a built-on host", () => {
    expect(
      resolveHosts({
        HERDR_PANE_ID: "w1:p1",
        TMUX_PANE: "%3",
        GHOSTTY_SURFACE_ID: "surface",
        CMUX_SURFACE_ID: "cmux",
        REX_BLOCK: "block",
        HERDR_SESSION: "work",
      })
    ).toEqual([
      { host: "rex", fields: { pane: "block" } },
      { host: "cmux", fields: { pane: "cmux" } },
      { host: "herdr", fields: { session: "work", pane: "w1:p1" } },
      { host: "tmux", fields: { pane: "%3" } },
    ]);
  });

  test("returns only mapped values from the supplied environment", () => {
    expect(
      resolveHosts({
        ORCA_PANE_KEY: "tab:leaf",
        ORCA_AGENT_LAUNCH: "launch",
        ORCA_TERMINAL_HANDLE: "terminal",
      })
    ).toEqual([{ host: "orca", fields: { pane: "tab:leaf" } }]);
  });
});
