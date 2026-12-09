import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020";

const LEGEND = new URL("../../../docs/reference/legend/v1/", import.meta.url);
const readJson = async (name: string) => JSON.parse(await readFile(new URL(name, LEGEND), "utf8"));

interface Source {
  id: string;
  kind: string;
  rung: number;
  subjects: string[];
}
interface Provider {
  id: string;
  rendered: boolean;
  capabilities: string[];
  sources: Source[];
}
interface ProvidersLegend {
  capabilities: string[];
  kinds: string[];
  providers: Provider[];
  subjects: string[];
}

const legend: ProvidersLegend = await readJson("providers.json");
const validate = new Ajv2020({ strict: true }).compile(await readJson("providers.schema.json"));
const withFirstProvider = (change: (provider: Provider) => Provider) => ({
  ...legend,
  providers: legend.providers.map((provider, index) => (index === 0 ? change(provider) : provider)),
});

test("the providers legend matches its schema", () => {
  expect(validate(legend)).toBe(true);
  expect(validate({ ...legend, schemaVersion: "v2" })).toBe(false);
});

test("the schema rejects a provider with no sources and an unknown kind", () => {
  expect(validate(withFirstProvider((provider) => ({ ...provider, sources: [] })))).toBe(false);
  expect(
    validate(
      withFirstProvider((provider) => ({
        ...provider,
        sources: provider.sources.map((source) => ({ ...source, kind: "guessed" })),
      }))
    )
  ).toBe(false);
});

test("provider ids are unique, and source ids are unique within a provider", () => {
  const ids = legend.providers.map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
  for (const { sources } of legend.providers) {
    const sourceIds = sources.map(({ id }) => id);
    expect(new Set(sourceIds).size).toBe(sourceIds.length);
  }
});

test("sources are listed best first and use the declared kinds and subjects", () => {
  for (const { sources } of legend.providers) {
    const rungs = sources.map(({ rung }) => rung);
    expect(rungs).toEqual(rungs.toSorted((left, right) => left - right));
    for (const { kind, subjects } of sources) {
      expect(legend.kinds).toContain(kind);
      for (const subject of subjects) expect(legend.subjects).toContain(subject);
    }
  }
});

test("the rendered providers are exactly the targets of the hooks legend", async () => {
  const hooks: { targets: string[] } = await readJson("hooks.json");
  const rendered = legend.providers.filter(({ rendered }) => rendered).map(({ id }) => id);
  expect(rendered.toSorted()).toEqual(hooks.targets.toSorted());
});

test("provider capabilities use the declared vocabulary and align with the worktrees and hosts legends", async () => {
  const worktrees: { targets: string[] } = await readJson("worktrees.json");
  const hosts: { hosts: { id: string }[] } = await readJson("hosts.json");
  const hostIds = new Set(hosts.hosts.map(({ id }) => id));

  for (const { capabilities, id } of legend.providers) {
    expect(capabilities.length).toBeGreaterThan(0);
    for (const capability of capabilities) {
      expect(legend.capabilities).toContain(capability);
    }
    if (capabilities.includes("host")) {
      expect(hostIds.has(id)).toBe(true);
    }
  }

  const withWorktrees = legend.providers
    .filter(({ capabilities }) => capabilities.includes("worktrees"))
    .map(({ id }) => id);
  expect(withWorktrees.toSorted()).toEqual(worktrees.targets.toSorted());
});

// Providers recorded before every provider required a legend-sourcing adapter
// (tracked in SET-956, SET-957, SET-958, SET-959 under SET-948).
// Remove an entry once its adapter lands; an unused entry fails below.
const ADAPTER_BACKLOG = new Set(["claude", "codex", "cursor", "t3code"]);

test("every provider has a legend-sourcing adapter unless tracked in the backlog", async () => {
  const sourcingDir = new URL(
    "../../../packages/provider-evidence/src/legend-sourcing/",
    import.meta.url
  );
  const unused = new Set(ADAPTER_BACKLOG);
  for (const { id } of legend.providers) {
    const adapterExists = await Bun.file(new URL(`${id}.ts`, sourcingDir)).exists();
    if (adapterExists) {
      expect(ADAPTER_BACKLOG.has(id)).toBe(false);
      continue;
    }
    expect(ADAPTER_BACKLOG.has(id)).toBe(true);
    unused.delete(id);
  }
  expect([...unused]).toEqual([]);
});
