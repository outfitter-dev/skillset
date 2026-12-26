import path from "node:path";

import { bodyIncludes, matchCondition, packageRules, settingFor, type ResolvedLintPolicy } from "@skillset/lint";
import {
  countRules,
  lintWhenLeaves,
  type LintDraftAffectedSource,
  type LintDraftChangedMatch,
  type LintDraftMatch,
  type LintDraftReport,
  type LintFactSet,
  type LintFinding,
  type LintHeading,
  type LintReferenceEdge,
  type LintReport,
  type LintRuleId,
  type LintUnitSource,
  type LintWhenLeaf,
} from "@skillset/schema";

import { markdownHeadings } from "./markdown-headings";
import { readFile } from "./workspace-fs";

/** One policy and what it reported. */
export interface LintDraftJudged {
  readonly policy: ResolvedLintPolicy;
  readonly report: LintReport;
}

/** The headings of each file that a body includes, or `undefined` for one that can't be read. */
type IncludedHeadings = ReadonlyMap<string, readonly LintHeading[] | undefined>;

/**
 * Compare what two policies report over the same facts. Findings are the same
 * one on both sides when the same rule reports the same units at the same file.
 */
export async function compareFindings(
  rootPath: string,
  facts: LintFactSet,
  { baseline, current, selected }: {
    readonly baseline: LintDraftJudged;
    readonly current: LintDraftJudged;
    readonly selected: readonly LintRuleId[];
  }
): Promise<{
  readonly comparison: Omit<LintDraftReport["comparison"], "complete">;
  readonly matches: Readonly<Record<"baseline" | "current", readonly LintDraftMatch[]>>;
}> {
  const headings = await readIncludedHeadings(rootPath, facts);
  const matcher = ({ policy }: LintDraftJudged) => (finding: LintFinding) => matchOf(facts, headings, policy, finding);
  const [then, now] = [matcher(baseline), matcher(current)];
  const isSelected = ({ ruleId }: LintFinding) => selected.includes(ruleId);
  const { added, both, removed } = pairUp(baseline.report.findings, current.report.findings);
  const changed = both.flatMap(([before, after]): LintDraftChangedMatch[] => isChanged(before, after) ? [{ ...now(after), before }] : []);
  const lists = { added: added.map(now), changed, removed: removed.map(then) };
  return {
    comparison: {
      ...lists,
      affectedSources: affected(facts, lists),
      unchanged: both.flatMap(([before, after]) => isSelected(after) && !isChanged(before, after) ? [now(after)] : []),
    },
    matches: {
      baseline: baseline.report.findings.filter(isSelected).map(then),
      current: current.report.findings.filter(isSelected).map(now),
    },
  };
}

const isChanged = (before: LintFinding, after: LintFinding): boolean =>
  before.severity !== after.severity || before.threshold?.max !== after.threshold?.max;

const identityOf = ({ featureId, owners, range, ruleId }: LintFinding): string =>
  JSON.stringify([ruleId, owners, featureId ?? null, range?.path ?? null]);

/** What only the second list has, what only the first has, and each pair that both have. */
function pairUp(before: readonly LintFinding[], after: readonly LintFinding[]) {
  const waiting = new Map<string, LintFinding[]>();
  for (const finding of before) waiting.set(identityOf(finding), [...(waiting.get(identityOf(finding)) ?? []), finding]);
  const added: LintFinding[] = [];
  const both: (readonly [LintFinding, LintFinding])[] = [];
  for (const finding of after) {
    const earlier = waiting.get(identityOf(finding))?.shift();
    if (earlier === undefined) added.push(finding);
    else both.push([earlier, finding]);
  }
  const left = new Set([...waiting.values()].flat());
  return { added, both, removed: before.filter((finding) => left.has(finding)) };
}

async function readIncludedHeadings(rootPath: string, { references }: LintFactSet): Promise<IncludedHeadings> {
  const files = new Set(references.edges.flatMap(({ kind, to }) => kind === "inline" && "path" in to ? [to.path] : []));
  return new Map(await Promise.all([...files].map(async (file) =>
    [file, await readFile(path.join(rootPath, file), "utf8").then((text) => markdownHeadings(text), () => undefined)] as const
  )));
}

function matchOf(facts: LintFactSet, headings: IncludedHeadings, policy: ResolvedLintPolicy, finding: LintFinding): LintDraftMatch {
  const owners = finding.owners.flatMap((owner) => facts.units.find(({ id }) => id === owner) ?? []);
  const shared = finding.range?.path;
  const known = new Set<LintReferenceEdge>(
    // A finding about a shared file's reach points at the file, and every reader's way to it is behind it.
    owners.some((unit) => unit.path === shared) ? [] : facts.references.edges.filter(({ to }) => "path" in to && to.path === shared)
  );
  const possible = new Set<LintReferenceEdge>();
  // Text that an include puts in the body can only be behind a finding about the rendered body.
  for (const unit of finding.phase === "rendered" ? owners : []) {
    const behind = includesBehind(facts, headings, policy, finding.ruleId, unit);
    for (const edge of behind.known) known.add(edge);
    for (const edge of behind.possible) possible.add(edge);
  }
  const expansionPaths = chainsOf([...known]);
  const covered = new Set(expansionPaths.map((chain) => JSON.stringify(chain)));
  const possiblePaths = chainsOf([...possible]).filter((chain) => !covered.has(JSON.stringify(chain)));
  return { expansionPaths, finding, ...(possiblePaths.length === 0 ? {} : { possiblePaths }), sources: owners.map((unit) => unit.path) };
}

/** Each chain once, and a chain that another continues only at its full length. */
function chainsOf(edges: readonly LintReferenceEdge[]): readonly (readonly string[])[] {
  const keys = [...new Set(edges.flatMap(({ chain, to }) => "path" in to ? [JSON.stringify([...chain, to.path])] : []))].toSorted();
  return keys.filter((key) => !keys.some((other) => other !== key && other.startsWith(`${key.slice(0, -1)},`)))
    .map((key) => JSON.parse(key) as string[]);
}

interface Behind {
  readonly known: readonly LintReferenceEdge[];
  readonly possible: readonly LintReferenceEdge[];
}

/**
 * The includes behind a rule's finding about a unit's rendered body. Every
 * include adds to the size of the body. A heading comes from the files that
 * have it. For anything else the facts don't say where the text came from.
 */
function includesBehind(facts: LintFactSet, headings: IncludedHeadings, policy: ResolvedLintPolicy, ruleId: LintRuleId, unit: LintUnitSource): Behind {
  const includes = bodyIncludes(facts, unit);
  const unknown: Behind = { known: [], possible: includes };
  const none: Behind = { known: [], possible: [] };
  const byCount = (name: string): Behind => name === "bodyCharacters" || name === "bodyLines" ? { known: includes, possible: [] } : none;
  if (ruleId === "skill/duplicate-description") return none;
  if (isCountRule(ruleId)) return byCount(countRules[ruleId].fact);
  const rule = packageRules(policy).get(ruleId);
  if (rule === undefined) return unknown;
  if (rule.when === undefined) return byCount(rule.count);
  const result = matchCondition(facts, rule, unit, settingFor(policy, ruleId, unit.path).max);
  const matched = result.state === "true" ? new Set(result.matches.flatMap(({ leaf, source }) => source.phase === "rendered" ? [leaf] : [])) : new Set<LintWhenLeaf>();
  const parts = matched.size > 0
    ? [...matched].map((leaf) => leaf.heading === undefined ? byCount(leaf.fact ?? "") : suppliers(facts, headings, includes, unit, leaf))
    // The condition holds because a test does not, so no one include is behind it.
    : lintWhenLeaves(rule.when).filter(({ phase }) => phase === "rendered")
      .map((leaf) => leaf.heading === undefined ? byCount(leaf.fact ?? "") : unknown);
  return { known: parts.flatMap(({ known }) => known), possible: parts.flatMap(({ possible }) => possible) };
}

const isCountRule = (ruleId: string): ruleId is keyof typeof countRules => Object.hasOwn(countRules, ruleId);

/**
 * The includes whose file has the heading that matched. They are known only
 * when the body has the heading at least as often as the skill's own text and
 * those files do. Otherwise some copy is not a heading there, as in a quote,
 * or a variable makes it, and which one it is can't be told. When the body has
 * it more often than that, a variable makes the rest, and any include may be
 * behind those too.
 */
function suppliers(facts: LintFactSet, headings: IncludedHeadings, includes: readonly LintReferenceEdge[], unit: LintUnitSource, leaf: LintWhenLeaf): Behind {
  const countIn = (found: readonly LintHeading[] | undefined): number =>
    (found ?? []).filter(({ level, text }) => text === leaf.heading && (leaf.level === undefined || leaf.level === level)).length;
  const inBody = (phase: "rendered" | "source"): number =>
    Math.max(0, ...facts.facts.map((fact) =>
      fact.id === "skill/headings" && fact.phase === phase && fact.owners.includes(unit.id) && fact.observation.state === "observed"
        ? countIn(fact.observation.value)
        : 0
    ));
  const supplied = includes.map((edge) => ({
    count: "path" in edge.to ? countIn(headings.get(edge.to.path)) * timesIncluded(includes, edge) : 0,
    edge,
  }));
  const total = supplied.reduce((sum, { count }) => sum + count, inBody("source"));
  const rendered = inBody("rendered");
  return total === 0 || total > rendered
    ? { known: [], possible: includes }
    : { known: supplied.flatMap(({ count, edge }) => count > 0 ? [edge] : []), possible: total < rendered ? includes : [] };
}

/** How often the body gets an include's text. A file that is included twice brings its own includes twice, as one edge each. */
function timesIncluded(includes: readonly LintReferenceEdge[], { chain }: LintReferenceEdge): number {
  if (chain.length === 1) return 1;
  const holder = JSON.stringify(chain);
  return includes
    .filter((edge) => "path" in edge.to && JSON.stringify([...edge.chain, edge.to.path]) === holder)
    .reduce((sum, edge) => sum + timesIncluded(includes, edge), 0);
}

function affected(
  facts: LintFactSet,
  lists: Readonly<Record<"added" | "changed" | "removed", readonly LintDraftMatch[]>>
): readonly LintDraftAffectedSource[] {
  const rulesIn = (matches: readonly LintDraftMatch[], unit: string): readonly LintRuleId[] =>
    [...new Set(matches.flatMap(({ finding }) => finding.owners.includes(unit) ? [finding.ruleId] : []))].toSorted();
  return facts.units.flatMap(({ id, path: source }) => {
    const entry = { added: rulesIn(lists.added, id), changed: rulesIn(lists.changed, id), path: source, removed: rulesIn(lists.removed, id), unit: id };
    return entry.added.length + entry.changed.length + entry.removed.length === 0 ? [] : [entry];
  }).toSorted((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
}
