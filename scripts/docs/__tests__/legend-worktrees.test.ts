import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020";

const LEGEND = new URL("../../../docs/reference/legend/v1/", import.meta.url);
const readJson = async (name: string) => JSON.parse(await readFile(new URL(name, LEGEND), "utf8"));

/** Hosts that serve each target's own documentation. Cursor's worktree docs now redirect to docs.grok.com. */
const DOC_HOSTS = new Set(["code.claude.com", "learn.chatgpt.com", "docs.grok.com", "t3.codes"]);
const PINNED = /^\/[\w.-]+\/[\w.-]+\/(?:blob|tree)\/[0-9a-f]{40}\//u;

interface Capability {
  support: "supported" | "limited" | "observed" | "unsupported";
  activatingSurface: string | null;
  lifecyclePath: string;
  platformBoundary: string;
  caveat: string;
  evidenceIds: string[];
}
interface WorktreesLegend {
  targets: string[];
  intents: Record<string, { description: string }>;
  supportLevels: Record<string, string>;
  providers: Record<string, { capabilities: Record<string, Capability> }>;
  evidence: Record<string, { basis: "provider-docs" | "observed"; target: string; urls: string[] }>;
}

const legend: WorktreesLegend = await readJson("worktrees.json");

test("the worktrees legend matches its schema", async () => {
  const validate = new Ajv2020({ strict: true }).compile(await readJson("worktrees.schema.json"));
  expect(validate(legend)).toBe(true);
  expect(validate({ ...legend, schemaVersion: "v2" })).toBe(false);
  const [first] = legend.targets;
  if (!first) throw new Error("no targets");
  const capabilities = legend.providers[first]?.capabilities;
  expect(validate({ ...legend, providers: { [first]: { capabilities: { ...capabilities, setup: undefined } } } })).toBe(
    false
  );
});

test("every target states every intent, and an unsupported intent names no surface", () => {
  expect(Object.keys(legend.providers).toSorted()).toEqual(legend.targets.toSorted());
  const intents = Object.keys(legend.intents);
  for (const target of legend.targets) {
    const capabilities = legend.providers[target]?.capabilities ?? {};
    expect(Object.keys(capabilities)).toEqual(intents);
    for (const capability of Object.values(capabilities)) {
      expect(Object.keys(legend.supportLevels)).toContain(capability.support);
      const unsupported = capability.support === "unsupported";
      expect(capability.activatingSurface === null).toBe(unsupported);
      expect(capability.lifecyclePath === "none").toBe(unsupported);
    }
  }
});

test("facts cite their own target's evidence, observed facts cite an observation, and links are provider docs", () => {
  const used = new Set<string>();
  for (const target of legend.targets) {
    for (const capability of Object.values(legend.providers[target]?.capabilities ?? {})) {
      const cited = capability.evidenceIds.map((id) => {
        used.add(id);
        const entry = legend.evidence[id];
        expect(entry?.target).toBe(target);
        return entry;
      });
      const observed = cited.some((entry) => entry?.basis === "observed");
      expect(observed).toBe(capability.support === "observed");
    }
  }
  expect(new Set(Object.keys(legend.evidence))).toEqual(used);
  for (const [id, { target, urls }] of Object.entries(legend.evidence)) {
    expect(id.startsWith(`${target}:`)).toBe(true);
    for (const value of urls) {
      const url = new URL(value);
      expect(
        DOC_HOSTS.has(url.hostname) || (url.hostname === "github.com" && PINNED.test(url.pathname))
      ).toBe(true);
    }
  }
});
