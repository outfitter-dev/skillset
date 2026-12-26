import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020";

const TARGETS = ["claude", "codex", "cursor"] as const;
const LEGEND = new URL("../../../docs/reference/legend/v1/", import.meta.url);
const readJson = async (name: string) => JSON.parse(await readFile(new URL(name, LEGEND), "utf8"));

type Evidence = Record<string, { basis: string; target: string; urls: string[] }>;
type Mapping = {
  fidelity: "equivalent" | "partial" | "provider-only" | "unavailable" | "unknown";
  nativeFields: (string | string[])[];
  reason?: string;
  evidenceIds: string[];
};
type Payloads = { fields: Record<string, { providers: Record<string, Mapping> }>; evidence: Evidence };
type EnvVar = { status: "documented" | "source" | "unverified"; notes?: string; evidenceIds: string[] };
type Sessions = { providers: Record<string, { envVars: Record<string, EnvVar> }>; evidence: Evidence };

const DOC_HOSTS = new Set(["code.claude.com", "cursor.com", "developers.openai.com", "docs.grok.com", "learn.chatgpt.com"]);
const PINNED = /^\/[\w.-]+\/[\w.-]+\/(?:blob|tree)\/[0-9a-f]{40}\//u;

/** Evidence links are provider documentation or a provider repository pinned to a full commit. */
const expectPublicEvidence = (evidence: Evidence, usedIds: ReadonlySet<string>) => {
  expect(new Set(Object.keys(evidence))).toEqual(new Set(usedIds));
  for (const [id, { target, urls }] of Object.entries(evidence)) {
    expect(id.startsWith(`${target}:`)).toBe(true);
    for (const value of urls) {
      const url = new URL(value);
      expect(DOC_HOSTS.has(url.hostname) || (url.hostname === "github.com" && PINNED.test(url.pathname))).toBe(true);
    }
  }
};

test("payload, placement and session legends match their schemas", async () => {
  for (const name of ["payloads", "placements", "sessions"]) {
    const [legend, schema] = await Promise.all([readJson(`${name}.json`), readJson(`${name}.schema.json`)]);
    const validate = new Ajv2020({ strict: true }).compile(schema);
    expect(validate(legend)).toBe(true);
    expect(validate({ ...legend, schemaVersion: "v2" })).toBe(false);
    expect(legend.targets).toEqual([...TARGETS]);
  }
});

test("every payload mapping states its fidelity honestly and names its evidence", async () => {
  const payloads: Payloads = await readJson("payloads.json");
  const used = new Set<string>();
  for (const [field, { providers }] of Object.entries(payloads.fields)) {
    for (const target of TARGETS) {
      const mapping = providers[target];
      if (!mapping) throw new Error(`${field} has no ${target} mapping`);
      const mapped = mapping.fidelity !== "unavailable" && mapping.fidelity !== "unknown";
      expect(mapping.nativeFields.length > 0).toBe(mapped);
      if (mapping.fidelity !== "equivalent") expect(mapping.reason).toBeString();
      for (const id of mapping.evidenceIds) {
        expect(payloads.evidence[id]?.target).toBe(target);
        used.add(id);
      }
    }
  }
  expectPublicEvidence(payloads.evidence, used);
});

test("mapped payload fields appear in the hooks legend's field inventory where one exists", async () => {
  const [payloads, hooks]: [Payloads, { providers: Record<string, { events: Record<string, { input: { coverage: string; fields?: { name: string }[] } }> }> }] =
    await Promise.all([readJson("payloads.json"), readJson("hooks.json")]);
  // Fields the provider documents today that the hooks legend's older inventory does not record.
  // Remove an entry once the inventory records it; an unused entry fails below.
  const notYetInventoried = new Set([
    "claude:model",
    "claude:permission_mode",
    "claude:prompt_id",
  ]);
  const unused = new Set(notYetInventoried);
  for (const target of TARGETS) {
    const events = Object.values(hooks.providers[target]?.events ?? {});
    const inventoried = events.filter((event) => event.input.coverage === "field-inventory");
    if (inventoried.length === 0) continue;
    const known = new Set(inventoried.flatMap((event) => (event.input.fields ?? []).map((field) => field.name)));
    for (const { providers } of Object.values(payloads.fields)) {
      for (const native of providers[target]?.nativeFields ?? []) {
        // A nested native field is inventoried under its top-level key.
        const name = typeof native === "string" ? native : (native[0] ?? "");
        const id = `${target}:${name}`;
        if (known.has(name)) continue;
        expect(notYetInventoried.has(id)).toBe(true);
        unused.delete(id);
      }
    }
  }
  expect([...unused]).toEqual([]);
});

test("event scopes name native events the hooks legend records", async () => {
  type Scope = { only: string[] } | { except: string[] };
  const [payloads, hooks]: [
    { fields: Record<string, { providers: Record<string, { events?: Scope }> }> },
    { providers: Record<string, { events: Record<string, unknown> }> },
  ] = await Promise.all([readJson("payloads.json"), readJson("hooks.json")]);
  // Native events the provider's source defines that the hooks legend does not record yet.
  // Remove an entry once the hooks legend records it; an unused entry fails below.
  const notYetRecorded = new Set<string>();
  const unused = new Set(notYetRecorded);
  for (const target of TARGETS) {
    const known = new Set(Object.keys(hooks.providers[target]?.events ?? {}));
    for (const { providers } of Object.values(payloads.fields)) {
      const scope = providers[target]?.events;
      if (!scope) continue;
      const names = "only" in scope ? scope.only : scope.except;
      expect(names.length).toBeGreaterThan(0);
      expect(new Set(names).size).toBe(names.length);
      for (const name of names) {
        const id = `${target}:${name}`;
        if (known.has(name)) continue;
        expect(notYetRecorded.has(id)).toBe(true);
        unused.delete(id);
      }
    }
  }
  expect([...unused]).toEqual([]);
});

test("session environment variables without evidence are marked unverified", async () => {
  const sessions: Sessions = await readJson("sessions.json");
  const used = new Set<string>();
  for (const target of TARGETS) {
    for (const [name, envVar] of Object.entries(sessions.providers[target]?.envVars ?? {})) {
      expect(name).toMatch(/^[A-Z][A-Z0-9_]*$/u);
      expect(envVar.evidenceIds.length === 0).toBe(envVar.status === "unverified");
      if (envVar.status === "unverified") expect(envVar.notes).toBeString();
      for (const id of envVar.evidenceIds) {
        const evidence = sessions.evidence[id];
        expect(evidence?.target).toBe(target);
        if (envVar.status === "documented") expect(evidence?.basis).toBe("provider-docs");
        used.add(id);
      }
    }
  }
  expectPublicEvidence(sessions.evidence, used);
});

test("every provider states plugin parity for every aspect and names its evidence", async () => {
  type Parity = { parity: "same" | "differs" | "undocumented"; detail: string; evidenceIds: string[] };
  type Placement = { location: string; evidenceIds: string[] };
  const placements: {
    aspects: Record<string, { description: string }>;
    providers: Record<string, { placements: Record<string, Placement>; pluginParity: Record<string, Parity> }>;
    evidence: Evidence;
  } = await readJson("placements.json");
  const aspects = Object.keys(placements.aspects);
  const used = new Set<string>();
  const cite = (target: string, ids: string[]) => {
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) {
      expect(placements.evidence[id]?.target).toBe(target);
      used.add(id);
    }
  };
  for (const target of TARGETS) {
    const provider = placements.providers[target];
    if (!provider) throw new Error(`no ${target} placements`);
    expect(provider.placements.plugin).toBeDefined();
    for (const placement of Object.values(provider.placements)) {
      expect(placement.location.length).toBeGreaterThan(0);
      cite(target, placement.evidenceIds);
    }
    expect(Object.keys(provider.pluginParity)).toEqual(aspects);
    for (const entry of Object.values(provider.pluginParity)) {
      expect(entry.detail.length).toBeGreaterThan(0);
      cite(target, entry.evidenceIds);
    }
  }
  expectPublicEvidence(placements.evidence, used);
});
