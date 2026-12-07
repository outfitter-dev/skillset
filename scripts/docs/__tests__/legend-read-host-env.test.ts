import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020";

import { readHostEnvWith } from "../../../packages/legend/src/read-host-env";
import type { HostsLegendInput } from "../../../packages/legend/src/read-host-env";

const LEGEND = new URL("../../../docs/reference/legend/v1/", import.meta.url);
const readJson = async (name: string) => JSON.parse(await readFile(new URL(name, LEGEND), "utf8"));

type HostFact = HostsLegendInput["hosts"][number] & {
  envPrefixes: string[];
  evidence: { source: string; status: string };
};
const legend: HostsLegendInput & { hosts: HostFact[] } = await readJson("hosts.json");
const read = (env: Record<string, string | undefined>) => readHostEnvWith(legend, env).hosts;
const located = (env: Record<string, string | undefined>) => read(env).map(({ fields, host }) => ({ fields, host }));

test("the hosts legend matches its schema and names its evidence", async () => {
  const validate = new Ajv2020({ strict: true }).compile(await readJson("hosts.schema.json"));
  expect(validate(legend)).toBe(true);
  expect(validate({ ...legend, schemaVersion: "v2" })).toBe(false);
  expect(legend.hosts).toHaveLength(24);
  const ids = new Set(legend.hosts.map(({ id }) => id));
  expect(ids.size).toBe(24);
  for (const { envPrefixes, evidence, fields, hides } of legend.hosts) {
    expect(envPrefixes).toBeArray();
    expect(evidence.source).not.toBe("");
    expect(evidence.status).toBe("inherited");
    for (const field of Object.keys(fields)) expect(legend.locationFields).toContain(field);
    for (const id of hides ?? []) expect(ids.has(id)).toBe(true);
  }
});

test("recognizes each marker with no ambient environment", () => {
  for (const { id, markers } of legend.hosts) {
    for (const marker of markers) {
      const env = typeof marker === "string" ? { [marker]: " present " } : { [marker.name]: ` ${marker.equals} ` };
      expect(read(env).map(({ host }) => host)).toContain(id);
    }
  }
});

test("requires actual markers, with exact values where specified", () => {
  expect(
    read({
      CONDUCTOR_ROOT_PATH: "/repo",
      REX_BLOCK: "   ",
      REX_SERVER: "unix:///tmp/rex.sock",
      TERM_PROGRAM: "Ghostty",
    })
  ).toEqual([]);
  expect(read(Object.create({ TMUX_PANE: "%1" }))).toEqual([]);
  expect(read({ tmux_pane: "%1" })).toEqual([]);
});

test("selects the first usable location and omits unavailable fields", () => {
  expect(read({ SUPERSET_PANE_ID: "old-pane", SUPERSET_TAB_ID: "tab", SUPERSET_TERMINAL_ID: "   " })).toEqual([
    {
      fields: { pane: "old-pane", tab: "tab" },
      host: "superset",
      sources: { pane: "SUPERSET_PANE_ID", tab: "SUPERSET_TAB_ID" },
    },
  ]);
  expect(located({ SUPERSET_PANE_ID: "old-pane", SUPERSET_TERMINAL_ID: "new-pane" })).toEqual([
    { fields: { pane: "new-pane" }, host: "superset" },
  ]);
});

test("skips a location value with a line break or of unreasonable length", () => {
  expect(located({ SUPERSET_PANE_ID: "old-pane", SUPERSET_TERMINAL_ID: "new\npane" })).toEqual([
    { fields: { pane: "old-pane" }, host: "superset" },
  ]);
  expect(located({ TMUX_PANE: "x".repeat(5000) })).toEqual([{ fields: {}, host: "tmux" }]);
});

test("keeps legend order and hides a host another is built on", () => {
  expect(
    located({
      CMUX_SURFACE_ID: "cmux",
      GHOSTTY_SURFACE_ID: "surface",
      HERDR_PANE_ID: "w1:p1",
      HERDR_SESSION: "work",
      REX_BLOCK: "block",
      TMUX_PANE: "%3",
    })
  ).toEqual([
    { fields: { pane: "block" }, host: "rex" },
    { fields: { pane: "cmux" }, host: "cmux" },
    { fields: { pane: "w1:p1", session: "work" }, host: "herdr" },
    { fields: { pane: "%3" }, host: "tmux" },
  ]);
});

test("returns only mapped values from the supplied environment", () => {
  expect(located({ ORCA_AGENT_LAUNCH: "launch", ORCA_PANE_KEY: "tab:leaf", ORCA_TERMINAL_HANDLE: "terminal" })).toEqual([
    { fields: { pane: "tab:leaf" }, host: "orca" },
  ]);
});

test("skips a location that only looks clean once trimmed", () => {
  const [t3] = located({
    T3CODE_PROJECT_ROOT: "/repos/project",
    T3CODE_WORKTREE_PATH: "/repos/worktree\n",
  });
  expect(t3?.fields.path).toBe("/repos/project");
  const [padded] = located({ T3CODE_THREAD_ID: "t1", T3CODE_WORKTREE_PATH: "  /repos/worktree  " });
  expect(padded?.fields.path).toBe("/repos/worktree");
});
