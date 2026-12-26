import {
  CatalogRouteError,
  CHOICES_SCHEMA,
  MAPPING_SCHEMA,
  MENU_SCHEMA,
  PROBES_SCHEMA,
  REQUESTS_SCHEMA,
  RESERVED_ANSWERS,
  type ChoiceFile,
  type Expectation,
  type Mapping,
  type Menu,
  type MenuReference,
  type MenuSkill,
  type MenuSource,
  type Probe,
  type ProbeSet,
  type RequestSet,
  type RouteRequest,
  type SkillMapping,
} from "./contract";

type Fields = Readonly<Record<string, unknown>>;

const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/** Keys of a provider trial report, which belongs to `skillset eval` and never to this report. */
const PROVIDER_RUN_KEYS = ["command", "outcome", "outcomes", "target", "trials", "workspace"];

function fail(label: string, message: string): never {
  throw new CatalogRouteError(`catalog-routes: ${label} ${message}`);
}

function fields(value: unknown, label: string, required: readonly string[], optional: readonly string[] = []): Fields {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail(label, "must be an object");
  const entries: Fields = Object.fromEntries(Object.entries(value));
  for (const key of required) if (entries[key] === undefined) fail(label, `needs \`${key}\``);
  const unknown = Object.keys(entries).filter((key) => !required.includes(key) && !optional.includes(key));
  if (unknown.length > 0) fail(label, `has unknown ${unknown.map((key) => `\`${key}\``).join(", ")}`);
  return entries;
}

function text(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") fail(label, "must be a non-empty string");
  return value;
}

function count(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) fail(label, "must be a whole number, zero or more");
  return value;
}

function list<Item>(value: unknown, label: string, read: (item: unknown, label: string) => Item): readonly Item[] {
  if (!Array.isArray(value)) fail(label, "must be a list");
  return value.map((item, index) => read(item, `${label}[${index}]`));
}

function unique(values: readonly string[], label: string): void {
  const repeated = values.find((value, index) => values.indexOf(value) !== index);
  if (repeated !== undefined) fail(label, `repeats \`${repeated}\``);
}

function schema<Name extends string>(value: unknown, expected: Name, label: string): Name {
  if (value !== expected) fail(label, `must have schema \`${expected}\`; an unknown version is never read as this one`);
  return expected;
}

function id(value: unknown, label: string): string {
  const name = text(value, label);
  if (!ID.test(name)) fail(label, `\`${name}\` must be lowercase words joined by hyphens`);
  if (RESERVED_ANSWERS.some((reserved) => reserved === name)) fail(label, `\`${name}\` is an answer word, not an id`);
  return name;
}

function referencePath(value: unknown, label: string): string {
  const path = text(value, label);
  if (path.startsWith("/") || path.split("/").includes("..")) fail(label, `\`${path}\` must stay inside the skill directory`);
  if (RESERVED_ANSWERS.some((reserved) => reserved === path)) fail(label, `\`${path}\` is an answer word, not a path`);
  return path;
}

function expectation(value: unknown, label: string): Expectation {
  if (value === "none") return { kind: "none" };
  const entry = fields(value, label, ["skill"], ["reference"]);
  return {
    kind: "skill",
    skill: id(entry.skill, `${label}.skill`),
    ...(entry.reference === undefined ? {} : { reference: referencePath(entry.reference, `${label}.reference`) }),
  };
}

function reference(value: unknown, label: string): MenuReference {
  const entry = fields(value, label, ["path", "characters"], ["cue", "namedIds"]);
  return {
    characters: count(entry.characters, `${label}.characters`),
    cue: typeof entry.cue === "string" ? entry.cue : "",
    namedIds: list(entry.namedIds ?? [], `${label}.namedIds`, text),
    path: referencePath(entry.path, `${label}.path`),
  };
}

function skill(value: unknown, label: string): MenuSkill {
  const entry = fields(value, label, ["id", "description", "bodyCharacters"], ["explicitOnly", "namedIds", "references"]);
  if (entry.explicitOnly !== undefined && typeof entry.explicitOnly !== "boolean") fail(`${label}.explicitOnly`, "must be true or false");
  const references = list(entry.references ?? [], `${label}.references`, reference);
  unique(references.map(({ path }) => path), `${label}.references`);
  return {
    bodyCharacters: count(entry.bodyCharacters, `${label}.bodyCharacters`),
    description: text(entry.description, `${label}.description`),
    explicitOnly: entry.explicitOnly === true,
    id: id(entry.id, `${label}.id`),
    namedIds: list(entry.namedIds ?? [], `${label}.namedIds`, text),
    references,
  };
}

function source(value: unknown, label: string): MenuSource {
  const entry = fields(value, label, ["contentHash", "target"], ["commit", "tree"]);
  return {
    ...(entry.commit === undefined ? {} : { commit: text(entry.commit, `${label}.commit`) }),
    contentHash: text(entry.contentHash, `${label}.contentHash`),
    target: text(entry.target, `${label}.target`),
    ...(entry.tree === undefined ? {} : { tree: text(entry.tree, `${label}.tree`) }),
  };
}

export function parseMenu(value: unknown, label = "menu"): Menu {
  const entry = fields(value, label, ["schema", "id", "label", "kind", "skills"], ["source"]);
  if (entry.kind !== "pinned" && entry.kind !== "candidate") fail(`${label}.kind`, "must be `pinned` or `candidate`");
  const skills = list(entry.skills, `${label}.skills`, skill);
  unique(skills.map((item) => item.id), `${label}.skills`);
  if (entry.kind === "pinned" && entry.source === undefined) fail(label, "is pinned, so it needs the `source` it was measured from");
  return {
    id: id(entry.id, `${label}.id`),
    kind: entry.kind,
    label: text(entry.label, `${label}.label`),
    schema: schema(entry.schema, MENU_SCHEMA, label),
    skills,
    ...(entry.source === undefined ? {} : { source: source(entry.source, `${label}.source`) }),
  };
}

function probe(value: unknown, label: string): Probe {
  const entry = fields(value, label, ["name", "prompt", "skill", "test"]);
  return {
    name: text(entry.name, `${label}.name`),
    prompt: text(entry.prompt, `${label}.prompt`),
    skill: id(entry.skill, `${label}.skill`),
    test: text(entry.test, `${label}.test`),
  };
}

export function parseProbes(value: unknown, label = "probes"): ProbeSet {
  const entry = fields(value, label, ["schema", "menu", "probes", "skipped"]);
  return {
    menu: id(entry.menu, `${label}.menu`),
    probes: list(entry.probes, `${label}.probes`, probe),
    schema: schema(entry.schema, PROBES_SCHEMA, label),
    skipped: count(entry.skipped, `${label}.skipped`),
  };
}

function request(value: unknown, label: string): RouteRequest {
  const entry = fields(value, label, ["id", "prompt", "origin", "expect"], ["authored"]);
  if (entry.origin !== "shared" && entry.origin !== "near-miss") fail(`${label}.origin`, "must be `shared` or `near-miss`");
  const authored = Object.entries(fields(entry.authored ?? {}, `${label}.authored`, [], Object.keys(entry.authored ?? {})));
  return {
    authored: Object.fromEntries(authored.map(([menu, expected]) => [id(menu, `${label}.authored`), expectation(expected, `${label}.authored.${menu}`)])),
    expect: expectation(entry.expect, `${label}.expect`),
    id: id(entry.id, `${label}.id`),
    origin: entry.origin,
    prompt: text(entry.prompt, `${label}.prompt`),
  };
}

export function parseRequests(value: unknown, label = "requests"): RequestSet {
  const entry = fields(value, label, ["schema", "baseline", "requests"]);
  const requests = list(entry.requests, `${label}.requests`, request);
  unique(requests.map((item) => item.id), `${label}.requests`);
  unique(requests.map((item) => item.prompt), `${label}.requests prompts`);
  return { baseline: id(entry.baseline, `${label}.baseline`), requests, schema: schema(entry.schema, REQUESTS_SCHEMA, label) };
}

function skillMapping(value: unknown, label: string): SkillMapping {
  const entry = fields(value, label, ["kind"], ["reference", "to"]);
  const only = (...allowed: readonly string[]) => {
    const extra = Object.keys(entry).filter((key) => key !== "kind" && !allowed.includes(key));
    if (extra.length > 0) fail(label, `is \`${String(entry.kind)}\`, which takes no \`${extra[0]}\``);
  };
  switch (entry.kind) {
    case "kept":
    case "removed":
      only();
      return { kind: entry.kind };
    case "renamed":
      only("to");
      return { kind: "renamed", to: id(entry.to, `${label}.to`) };
    case "merged":
      only("to", "reference");
      return {
        kind: "merged",
        ...(entry.reference === undefined ? {} : { reference: referencePath(entry.reference, `${label}.reference`) }),
        to: id(entry.to, `${label}.to`),
      };
    case "split": {
      only("to");
      const to = list(entry.to, `${label}.to`, expectation);
      if (to.length < 2) fail(label, "is a split, so it needs two or more destinations");
      return { kind: "split", to };
    }
    default:
      return fail(`${label}.kind`, "must be `kept`, `renamed`, `merged`, `split` or `removed`");
  }
}

export function parseMapping(value: unknown, label = "mapping"): Mapping {
  const entry = fields(value, label, ["schema", "from", "to", "skills"], ["requests"]);
  const to = list(entry.to, `${label}.to`, id);
  if (to.length === 0) fail(`${label}.to`, "must name a menu");
  unique(to, `${label}.to`);
  const skills = fields(entry.skills, `${label}.skills`, [], Object.keys(entry.skills ?? {}));
  const requests = fields(entry.requests ?? {}, `${label}.requests`, [], Object.keys(entry.requests ?? {}));
  return {
    from: id(entry.from, `${label}.from`),
    requests: Object.fromEntries(Object.entries(requests).map(([key, item]) => [id(key, `${label}.requests`), expectation(item, `${label}.requests.${key}`)])),
    schema: schema(entry.schema, MAPPING_SCHEMA, label),
    skills: Object.fromEntries(Object.entries(skills).map(([key, item]) => [id(key, `${label}.skills`), skillMapping(item, `${label}.skills.${key}`)])),
    to,
  };
}

export function parseChoices(value: unknown, label = "choices"): ChoiceFile {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const run = Object.keys(value).filter((key) => PROVIDER_RUN_KEYS.includes(key));
    if (run.length > 0) {
      fail(label, `has \`${run[0]}\`, so it reads as a provider trial. Trials stay in the ungraded \`skillset eval run\` reports and cannot join an offline comparison`);
    }
  }
  const entry = fields(value, label, ["schema", "packet", "reviewer", "choices"]);
  const choices = list(entry.choices, `${label}.choices`, (item, at) => {
    const choice = fields(item, at, ["request", "choice"], ["note"]);
    return {
      choice: text(choice.choice, `${at}.choice`),
      ...(choice.note === undefined ? {} : { note: text(choice.note, `${at}.note`) }),
      request: text(choice.request, `${at}.request`),
    };
  });
  unique(choices.map((item) => item.request), `${label}.choices`);
  return {
    choices,
    packet: text(entry.packet, `${label}.packet`),
    reviewer: text(entry.reviewer, `${label}.reviewer`),
    schema: schema(entry.schema, CHOICES_SCHEMA, label),
  };
}

/** Read JSON text from a file a person or another tool wrote. */
export function parseJson(content: string, label: string): unknown {
  try {
    const value: unknown = JSON.parse(content);
    return value;
  } catch (error) {
    return fail(label, `is not JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function expectationJson(expect: Expectation): unknown {
  if (expect.kind === "none") return "none";
  return expect.reference === undefined ? { skill: expect.skill } : { reference: expect.reference, skill: expect.skill };
}

/** The file form of a request set, which `parseRequests` reads back unchanged. */
export function requestsJson(set: RequestSet): unknown {
  return {
    schema: set.schema,
    baseline: set.baseline,
    requests: set.requests.map(({ authored, expect, id, origin, prompt }) => ({
      id,
      origin,
      prompt,
      expect: expectationJson(expect),
      ...(Object.keys(authored).length === 0
        ? {}
        : { authored: Object.fromEntries(Object.entries(authored).map(([menu, expected]) => [menu, expectationJson(expected)])) }),
    })),
  };
}
