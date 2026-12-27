/**
 * Shapes for the catalog route comparison: an offline simulation that sets
 * skill menus side by side on one fixed set of requests. Nothing here runs an
 * agent, and none of these shapes is a public Skillset schema.
 */

export const MENU_SCHEMA = "catalog-route-menu@1";
export const PROBES_SCHEMA = "catalog-route-probes@1";
export const REQUESTS_SCHEMA = "catalog-route-requests@1";
export const MAPPING_SCHEMA = "catalog-route-mapping@1";
export const PACKET_SCHEMA = "catalog-route-packet@1";
export const KEY_SCHEMA = "catalog-route-key@2";
export const CHOICES_SCHEMA = "catalog-route-choices@1";
export const REPORT_SCHEMA = "catalog-route-report@2";

/** Words a reviewer writes instead of an id, so no skill or reference may use them. */
export const RESERVED_ANSWERS = ["none", "unknown"] as const;

export interface MenuReference {
  /** Lines of the entry body that name this file; empty when the body never does. */
  readonly cue: string;
  readonly characters: number;
  /** Names in the file's code spans that could be a skill, as written. */
  readonly namedIds: readonly string[];
  /** Path inside the skill directory, such as `references/guide.md`. */
  readonly path: string;
}

export interface MenuSkill {
  readonly bodyCharacters: number;
  readonly description: string;
  /** Only a person can invoke the skill, so a menu never offers it. */
  readonly explicitOnly: boolean;
  readonly id: string;
  /** Names in the entry body's code spans that could be a skill, as written. */
  readonly namedIds: readonly string[];
  readonly references: readonly MenuReference[];
}

export interface MenuSource {
  readonly commit?: string;
  /** Hash of every rendered file a field of the menu was read from. */
  readonly contentHash: string;
  readonly target: string;
  readonly tree?: string;
}

export interface Menu {
  readonly id: string;
  /** `pinned` is measured from a commit, `working-tree` from files no commit fixes, and `candidate` is a proposal nobody has built. */
  readonly kind: "candidate" | "pinned" | "working-tree";
  readonly label: string;
  readonly schema: typeof MENU_SCHEMA;
  readonly skills: readonly MenuSkill[];
  readonly source?: MenuSource;
}

export interface Probe {
  readonly name: string;
  readonly prompt: string;
  readonly skill: string;
  readonly test: string;
}

export interface ProbeSet {
  readonly menu: string;
  readonly probes: readonly Probe[];
  readonly schema: typeof PROBES_SCHEMA;
  /** Probes that expect an agent, a plugin or a draft, which a menu of live skills cannot route. */
  readonly skipped: number;
}

export type Expectation =
  | { readonly kind: "none" }
  | { readonly kind: "skill"; readonly reference?: string; readonly skill: string };

export type RequestOrigin = "near-miss" | "shared";

export interface RouteRequest {
  /** Expectations written against other menus, checked against the mapping. */
  readonly authored: Readonly<Record<string, Expectation>>;
  /** What the baseline menu should do with the request. */
  readonly expect: Expectation;
  readonly id: string;
  readonly origin: RequestOrigin;
  readonly prompt: string;
}

export interface RequestSet {
  readonly baseline: string;
  readonly requests: readonly RouteRequest[];
  readonly schema: typeof REQUESTS_SCHEMA;
}

/** Where one baseline skill went in another menu. */
export type SkillMapping =
  | { readonly kind: "kept" }
  | { readonly kind: "merged"; readonly reference?: string; readonly to: string }
  | { readonly kind: "removed" }
  | { readonly kind: "renamed"; readonly to: string }
  | { readonly kind: "split"; readonly to: readonly Expectation[] };

export interface Mapping {
  readonly from: string;
  /** Destination for one request, required where its skill was split and allowed where it was kept, renamed or merged. */
  readonly requests: Readonly<Record<string, Expectation>>;
  readonly schema: typeof MAPPING_SCHEMA;
  readonly skills: Readonly<Record<string, SkillMapping>>;
  readonly to: readonly string[];
}

export type SkillChoice =
  | { readonly kind: "none" }
  | { readonly kind: "skill"; readonly skill: string }
  | { readonly kind: "unknown" };

export type ReferenceChoice =
  | { readonly kind: "none" }
  | { readonly kind: "reference"; readonly path: string }
  | { readonly kind: "unknown" };

export type PacketStage = "reference" | "skill";

export interface ChoiceFile {
  /** `skill` stage: a skill id. `reference` stage: a path. Either: `none` or `unknown`. */
  readonly choices: readonly { readonly choice: string; readonly note?: string; readonly request: string }[];
  /** Hash of the packet the choices answer. */
  readonly packet: string;
  readonly reviewer: string;
  readonly schema: typeof CHOICES_SCHEMA;
}

/** A menu entry as a judge sees it: no label, no mapping, no expectation. */
export interface OfferedSkill {
  readonly description: string;
  readonly id: string;
}

export interface OfferedReference {
  readonly cue: string;
  readonly path: string;
}

export interface JudgedRequest {
  readonly id: string;
  readonly prompt: string;
}

export interface Judgment<Choice> {
  readonly choice: Choice;
  /** What the reviewer wrote beside the choice. */
  readonly note?: string;
  /** Every option that shared the top place, when more than one did. */
  readonly ties?: readonly string[];
}

/**
 * One way of choosing. A judge returns `undefined` when it has no answer for a
 * request, which is counted as missing and never as a pass. No judge may call
 * a model or the network.
 */
export interface Judge {
  readonly id: string;
  readonly kind: "lexical" | "recorded";
  reference(request: JudgedRequest, skill: string, offered: readonly OfferedReference[]): Judgment<ReferenceChoice> | undefined;
  skill(request: JudgedRequest, offered: readonly OfferedSkill[]): Judgment<SkillChoice> | undefined;
}

export class CatalogRouteError extends Error {
  override readonly name = "CatalogRouteError";
}

/** Unicode code points, the unit lint facts use for characters. */
export function countCharacters(text: string): number {
  return [...text].length;
}

/** The entry an object holds under an id. An id such as `constructor` must not reach an inherited property. */
export function own<Value>(record: Readonly<Record<string, Value>>, id: string): Value | undefined {
  return Object.hasOwn(record, id) ? record[id] : undefined;
}

export function compareText(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}

/** Skills a menu shows: everything a model may choose without being told to. */
export function offeredSkills(menu: Menu): readonly MenuSkill[] {
  return menu.skills.filter((skill) => !skill.explicitOnly);
}

/** Description characters of the offered entries, each counted once. */
export function menuCharacters(menu: Menu): number {
  return offeredSkills(menu).reduce((total, skill) => total + countCharacters(skill.description), 0);
}
