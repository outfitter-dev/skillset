import { expect } from "bun:test";
import { readFile } from "node:fs/promises";

import { sortFacts } from "../snapshot";
import type { SourcedFact } from "../snapshot";

export const fixture = (name: string) =>
  readFile(new URL(`fixtures/${name}`, import.meta.url), "utf-8");
export const legend = (name: string) =>
  readFile(
    new URL(
      `../../../../../docs/reference/legend/v1/${name}.json`,
      import.meta.url
    ),
    "utf-8"
  );

export const { providers } = JSON.parse(await legend("providers")) as {
  providers: {
    id: string;
    sources: { id: string; locator: string; subjects: string[] }[];
  }[];
};

export const expectSourcedFacts = (id: string, facts: SourcedFact[]) => {
  expect(facts).toEqual(sortFacts(facts));
  const provider = providers.find((entry) => entry.id === id);
  const sources = new Map(
    provider?.sources.map((source) => [source.id, source.subjects])
  );
  for (const fact of facts) {
    expect(sources.get(fact.source), `${id}/${fact.key}`).toContain(
      fact.subject
    );
  }
};
