import { createHash } from "node:crypto";
import path from "node:path";

import { isExplicitOnly, observeWorkspace } from "@skillset/core/internal/lint-facts";
import { loadBuildGraph } from "@skillset/core/internal/resolver";
import { targetNames } from "@skillset/core/internal/targets";
import { loadSkillsetTestDeclarationsFromGraph } from "@skillset/core/internal/test-declaration";
import { CODEX_SKILL_SIDECAR_FILE } from "@skillset/provider-evidence";
import { Parser } from "commonmark";

import {
  CatalogRouteError,
  compareText,
  countCharacters,
  MENU_SCHEMA,
  PROBES_SCHEMA,
  type Menu,
  type MenuSkill,
  type ProbeSet,
} from "./contract";
import { skillName } from "./handoffs";

export interface SnapshotOptions {
  /** The commit `root` was unpacked from. Without one the menu is a `working-tree` menu. */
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

/**
 * Names a Markdown text puts in code spans, as the Markdown parser reads them
 * and as the author wrote them. A name may be qualified, as in `/skill`. The
 * comparison decides whether it means a skill, because only it knows every id.
 */
export function namedIds(markdown: string): readonly string[] {
  const names = new Set<string>();
  const walker = new Parser().parse(markdown).walker();
  for (let event = walker.next(); event !== null; event = walker.next()) {
    const literal = event.entering && event.node.type === "code" ? event.node.literal : null;
    if (literal !== null && skillName(literal) !== undefined) names.add(literal);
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
 *
 * It measures the live catalog. A workspace can render a draft beside the skill
 * it would replace, under the same source id, so drafts are left out by the
 * status the compiler resolved, never by a name.
 */
export async function snapshotWorkspace(options: SnapshotOptions): Promise<Snapshot> {
  const target = targetNames().find((name) => name === (options.target ?? "claude"));
  if (target === undefined) throw new CatalogRouteError(`catalog-routes: \`${options.target}\` is not a target; use one of ${targetNames().join(", ")}`);
  const graph = await loadBuildGraph(options.root).catch((error: unknown) => {
    throw new CatalogRouteError(`catalog-routes: could not read the workspace at ${options.root}: ${error instanceof Error ? error.message : String(error)}`);
  });
  const { described } = await observeWorkspace(graph);
  if (described.state !== "observed") {
    throw new CatalogRouteError(`catalog-routes: the workspace did not render, so its menu is unknown: ${described.reason}`);
  }
  const { files, skills: rendered } = described.value;
  const read = (file: string) => new TextDecoder().decode(files.get(file)?.content);
  const hash = createHash("sha256");
  const skills = new Map<string, MenuSkill>();
  const isDraft = ({ units }: (typeof rendered)[number]) => units.some(({ unit }) => unit.draft);
  const seen = rendered
    .filter((artifact) => !isDraft(artifact))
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
    // Codex reads who may invoke a skill from a file beside it, so that file feeds the menu too.
    const sidecar = path.posix.join(directory, CODEX_SKILL_SIDECAR_FILE);
    if (target === "codex" && files.has(sidecar)) hash.update(`${sidecar}\n${read(sidecar)}\n`);
    skills.set(id, {
      bodyCharacters: countCharacters(artifact.body),
      description,
      explicitOnly: isExplicitOnly(artifact, files, target),
      id,
      namedIds: namedIds(artifact.body),
      references,
    });
  }
  if (skills.size === 0) throw new CatalogRouteError(`catalog-routes: the workspace builds no live skill for ${target}, so there is no menu to measure`);

  const declarations = await loadSkillsetTestDeclarationsFromGraph(graph);
  const declared = declarations.flatMap((declaration) =>
    declaration.activationProbes
      .filter(({ targets }) => targets.includes(target))
      .map((probe) => ({ expect: probe.expect, name: probe.name, prompt: probe.prompt, test: declaration.name }))
  );
  // A probe names a draft by its source id, or by the name it renders under. A live skill of that id comes first.
  const drafts = new Set([
    ...[graph, ...graph.plugins].flatMap(({ discoveredSkills }) => discoveredSkills ?? []).filter(({ status }) => status === "draft").map(({ id }) => id),
    ...rendered.filter(isDraft).map(({ frontmatter }) => frontmatter.name),
  ]);
  const probes = declared.flatMap(({ expect, name, prompt, test }) =>
    expect.kind === "skill" && (skills.has(expect.name) || !drafts.has(expect.name)) ? [{ name, prompt, skill: expect.name, test }] : []
  );
  return {
    menu: {
      id: options.id,
      kind: options.commit === undefined ? "working-tree" : "pinned",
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
