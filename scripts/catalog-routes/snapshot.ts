import { createHash } from "node:crypto";
import path from "node:path";

import { isExplicitOnly, observeWorkspace } from "@skillset/core/internal/lint-facts";
import { loadBuildGraph } from "@skillset/core/internal/resolver";
import { targetNames } from "@skillset/core/internal/targets";
import { loadSkillsetTestDeclarationsFromGraph } from "@skillset/core/internal/test-declaration";
import { Parser } from "commonmark";

import {
  CatalogRouteError,
  compareText,
  countCharacters,
  MENU_SCHEMA,
  PROBES_SCHEMA,
  REQUESTS_SCHEMA,
  type Menu,
  type MenuSkill,
  type ProbeSet,
  type RequestSet,
} from "./contract";

export interface SnapshotOptions {
  readonly commit?: string;
  readonly id: string;
  readonly label: string;
  /** A checked-out Skillset workspace. */
  readonly root: string;
  readonly target?: string;
  readonly tree?: string;
}

export interface Snapshot {
  readonly menu: Menu;
  readonly probes: ProbeSet;
}

const NAMED_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/** Identifiers a Markdown text names in code spans, as the Markdown parser reads them. */
export function namedIds(markdown: string): readonly string[] {
  const names = new Set<string>();
  const walker = new Parser().parse(markdown).walker();
  for (let event = walker.next(); event !== null; event = walker.next()) {
    const literal = event.entering && event.node.type === "code" ? event.node.literal : null;
    if (literal !== null && NAMED_ID.test(literal)) names.add(literal);
  }
  return [...names].sort(compareText);
}

/** The lines of a body that mention a file, which is all a reader has to go on before opening it. */
function cue(body: string, file: string): string {
  return body.split("\n").filter((line) => line.includes(file)).map((line) => line.trim()).join("\n");
}

/**
 * Measure the menu one target sees, from the facts and the render the compiler
 * already produces for lint. Also lists the activation probes the workspace
 * declares, which are the requests its authors expect each skill to take.
 */
export async function snapshotWorkspace(options: SnapshotOptions): Promise<Snapshot> {
  const target = targetNames().find((name) => name === (options.target ?? "claude"));
  if (target === undefined) throw new CatalogRouteError(`catalog-routes: \`${options.target}\` is not a target; use one of ${targetNames().join(", ")}`);
  const graph = await loadBuildGraph(options.root);
  const { described } = await observeWorkspace(graph);
  if (described.state !== "observed") {
    throw new CatalogRouteError(`catalog-routes: the workspace did not render, so its menu is unknown: ${described.reason}`);
  }
  const { files, skills: rendered } = described.value;
  const read = (file: string) => new TextDecoder().decode(files.get(file)?.content);
  const hash = createHash("sha256");
  const skills = new Map<string, MenuSkill>();
  const seen = rendered
    .filter(({ artifact }) => artifact.consumers.some((consumer) => consumer.phase === "delta" && consumer.target === target))
    // A plugin skill copied for this workspace's own use repeats the packaged one.
    .sort((left, right) => Number(left.projectUse) - Number(right.projectUse) || compareText(left.artifact.path, right.artifact.path));
  for (const artifact of seen) {
    const [unit] = artifact.units;
    if (unit === undefined) continue;
    const id = unit.skill.id;
    if (skills.has(id)) {
      if (artifact.projectUse) continue;
      throw new CatalogRouteError(`catalog-routes: two skills are called \`${id}\` for ${target}, so a request cannot name one`);
    }
    const directory = path.posix.dirname(artifact.artifact.path);
    const { description } = artifact.frontmatter;
    if (typeof description !== "string") throw new CatalogRouteError(`catalog-routes: ${artifact.artifact.path} renders no description`);
    hash.update(`${artifact.artifact.path}\n${read(artifact.artifact.path)}\n`);
    const references = [...artifact.files]
      .filter((file) => file !== artifact.artifact.path && file.endsWith(".md"))
      .sort(compareText)
      .map((file) => {
        const content = read(file);
        const relative = path.posix.relative(directory, file);
        hash.update(`${file}\n${content}\n`);
        return { characters: countCharacters(content), cue: cue(artifact.body, relative), namedIds: namedIds(content), path: relative };
      });
    skills.set(id, {
      bodyCharacters: countCharacters(artifact.body),
      description,
      explicitOnly: isExplicitOnly(artifact, files, target),
      id,
      namedIds: namedIds(artifact.body),
      references,
    });
  }

  const declarations = await loadSkillsetTestDeclarationsFromGraph(graph);
  const declared = declarations.flatMap((declaration) =>
    declaration.activationProbes
      .filter(({ targets }) => targets.includes(target))
      .map((probe) => ({ expect: probe.expect, name: probe.name, prompt: probe.prompt, test: declaration.name }))
  );
  const probes = declared.flatMap(({ expect, name, prompt, test }) => (expect.kind === "skill" ? [{ name, prompt, skill: expect.name, test }] : []));
  return {
    menu: {
      id: options.id,
      kind: "pinned",
      label: options.label,
      schema: MENU_SCHEMA,
      skills: [...skills.values()].sort((left, right) => compareText(left.id, right.id)),
      source: {
        ...(options.commit === undefined ? {} : { commit: options.commit }),
        contentHash: hash.digest("hex"),
        target,
        ...(options.tree === undefined ? {} : { tree: options.tree }),
      },
    },
    probes: { menu: options.id, probes, schema: PROBES_SCHEMA, skipped: declared.length - probes.length },
  };
}

export interface SharedRequests {
  readonly counts: {
    readonly baselineDistinct: number;
    readonly baselineProbes: number;
    /** Shared requests whose expected skill id differs, for each other menu. */
    readonly changed: Readonly<Record<string, number>>;
    readonly shared: number;
  };
  readonly requests: RequestSet;
}

function distinct({ menu, probes }: ProbeSet): ReadonlyMap<string, string> {
  const byPrompt = new Map<string, string>();
  for (const { prompt, skill } of probes) {
    const earlier = byPrompt.get(prompt);
    if (earlier !== undefined && earlier !== skill) {
      throw new CatalogRouteError(`catalog-routes: menu \`${menu}\` has one prompt that expects both \`${earlier}\` and \`${skill}\``);
    }
    byPrompt.set(prompt, skill);
  }
  return byPrompt;
}

/**
 * The requests every probe set has, word for word, with the expectation each
 * side wrote. A prompt that any side lacks is left out and counted.
 */
export function sharedRequests(baseline: ProbeSet, others: readonly ProbeSet[]): SharedRequests {
  const first = distinct(baseline);
  const rest = others.map((set) => ({ menu: set.menu, prompts: distinct(set) }));
  const shared = [...first].filter(([prompt]) => rest.every(({ prompts }) => prompts.has(prompt)));
  const width = Math.max(2, String(shared.length).length);
  const requests = shared.map(([prompt, skill], index) => ({
    authored: Object.fromEntries(rest.map(({ menu, prompts }) => [menu, { kind: "skill" as const, skill: prompts.get(prompt) ?? skill }])),
    expect: { kind: "skill" as const, skill },
    id: `shared-${String(index + 1).padStart(width, "0")}`,
    origin: "shared" as const,
    prompt,
  }));
  return {
    counts: {
      baselineDistinct: first.size,
      baselineProbes: baseline.probes.length,
      changed: Object.fromEntries(rest.map(({ menu, prompts }) => [menu, shared.filter(([prompt, skill]) => prompts.get(prompt) !== skill).length])),
      shared: shared.length,
    },
    requests: { baseline: baseline.menu, requests, schema: REQUESTS_SCHEMA },
  };
}
