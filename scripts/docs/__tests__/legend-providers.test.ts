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
  sources: Source[];
}
interface ProvidersLegend {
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
