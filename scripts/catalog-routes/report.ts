import type { ChoiceFile, Expectation, Judge, Menu, MenuSource, ReferenceChoice, RequestOrigin, SkillChoice } from "./contract";
import { REPORT_SCHEMA } from "./contract";
import type { ExposureChange } from "./exposure";
import type { Destination, DroppedFile } from "./mapping";
import type { MenuInput } from "./menus";

/**
 * `newly-offered` stands in for `match` when only a person could invoke the
 * skill in the baseline and this menu offers it. Choosing the skill, or none,
 * is then right by one menu and wrong by the other, so the reader decides.
 * `newly-hidden` stands in for `match` when the baseline offers the skill and
 * only a person can invoke it here, so none is the only right answer left.
 */
export type SelectionOutcome = "explicit-only" | "match" | "missing" | "newly-hidden" | "newly-offered" | "not-in-menu" | "unknown" | "wrong";

/** `skipped` is the right skill opened without the file the request needs. */
export type ReferenceOutcome = "blocked" | "missing" | "not-in-skill" | "not-required" | "reached" | "skipped" | "unknown" | "wrong";

/** Characters a route loads. Zero means nothing was opened. `null` means what was opened is unknown, which is not zero. */
export interface LoadedContent {
  readonly entryBodyCharacters: number | null;
  readonly referenceCharacters: number | null;
}

/** What implicit routing should choose: a skill only a person can invoke is never the answer. */
export function wanted({ expect, explicitOnly }: Destination): Expectation {
  return explicitOnly ? { kind: "none" } : expect;
}

export interface Row {
  readonly choice: SkillChoice | undefined;
  readonly content: LoadedContent;
  readonly expected: Destination;
  /** What the reviewer wrote beside the skill choice. */
  readonly note?: string;
  readonly origin: RequestOrigin;
  readonly reference: ReferenceOutcome;
  readonly referenceChoice: ReferenceChoice | undefined;
  /** What the reviewer wrote beside the file choice. */
  readonly referenceNote?: string;
  readonly referenceTies: readonly string[];
  readonly request: string;
  readonly selection: SelectionOutcome;
  readonly ties: readonly string[];
  /** Skills the loaded text hands off to that this menu does not have. */
  readonly unavailableHandoffs: readonly string[];
}

/** Characters summed over requests, so a file two requests load counts twice. */
export interface SummedContent {
  readonly entryBodyCharacters: number;
  /** The same routes with each body and each file counted once for the whole group. */
  readonly oncePerGroup: { readonly entryBodyCharacters: number; readonly referenceCharacters: number };
  readonly referenceCharacters: number;
}

/** The five measures for one judge on one group of requests. They are never added together. */
export interface Measures {
  readonly content: SummedContent & {
    readonly menuCharacters: number;
    /** Requests whose body or reference size is unknown and so is left out of the sums. */
    readonly unknownRequests: number;
  };
  readonly explicitOnly: {
    readonly chosen: number;
    readonly expected: number;
    /** Requests whose skill the baseline offers and only a person can invoke here, whatever the judge chose. */
    readonly newlyHidden: number;
    /** Requests whose skill was explicit-only in the baseline and is offered here, whatever the judge chose. */
    readonly newlyOffered: number;
  };
  readonly handoffs: {
    readonly requests: number;
    readonly skills: readonly string[];
    /** Requests whose loaded text is not fully known, so a handoff in it would go unseen. */
    readonly unknownRequests: number;
  };
  readonly reference: Readonly<Record<Exclude<ReferenceOutcome, "not-required">, number>> & {
    readonly reachedByTieBreak: number;
    readonly required: number;
    /** Ties between files on the requests that need one. */
    readonly ties: number;
  };
  readonly requests: number;
  readonly selection: Readonly<Record<SelectionOutcome, number>> & { readonly matchedByTieBreak: number; readonly ties: number };
}

export interface JudgeReport {
  readonly groups: Readonly<Record<RequestOrigin, Measures>>;
  readonly judge: string;
  readonly kind: Judge["kind"];
  readonly rows: readonly Row[];
}

export interface Agreement {
  readonly different: number;
  readonly group: RequestOrigin;
  readonly judges: readonly [string, string];
  /** Requests where either judge gave no answer or `unknown`. */
  readonly incomparable: number;
  readonly same: number;
}

export interface ExpectedContent extends SummedContent {
  readonly menuCharacters: number;
}

/** Skills whose exposure to a model changed since the baseline, and the requests that expect them. */
export interface ExposureReport {
  readonly requests: readonly string[];
  readonly skills: readonly ExposureChange[];
}

export interface MenuReport {
  readonly agreement: readonly Agreement[];
  /** Requests whose own destination in the mapping needs no file, though the baseline expects one. */
  readonly droppedFiles: readonly DroppedFile[];
  /** What the expected routes would load, whatever any judge chose. */
  readonly expectedContent: Readonly<Record<RequestOrigin, ExpectedContent>>;
  readonly handoffs: readonly { readonly names: readonly string[]; readonly reference?: string; readonly skill: string }[];
  readonly id: string;
  readonly judges: readonly JudgeReport[];
  readonly kind: Menu["kind"];
  readonly label: string;
  /** Skills the baseline offers that only a person can invoke in this menu. */
  readonly newlyHidden: ExposureReport;
  /** Skills only a person could invoke in the baseline that this menu offers. */
  readonly newlyOffered: ExposureReport;
  readonly size: {
    readonly explicitOnly: readonly string[];
    readonly menuCharacters: number;
    readonly offered: number;
    readonly skills: number;
  };
  readonly source?: MenuSource;
  readonly unmappedSkills: readonly string[];
}

/** A file the comparison read, named so a report can be traced to its inputs. */
export interface InputFile {
  /** File name without its directory. */
  readonly file: string;
  readonly kind: "choices" | "mapping" | "menu" | "requests";
  /** SHA-256 of the file's bytes. */
  readonly sha256: string;
}

export interface Report {
  readonly baseline: string;
  readonly inputs: readonly InputFile[];
  readonly menus: readonly MenuReport[];
  readonly requests: Readonly<Record<RequestOrigin, number>>;
  readonly schema: typeof REPORT_SCHEMA;
  readonly simulation: {
    readonly agentActivated: false;
    readonly mode: "offline";
    readonly providerTrials: 0;
    readonly statement: string;
  };
}

export interface CompareInput extends MenuInput {
  readonly choices?: readonly ChoiceFile[];
  readonly inputs: readonly InputFile[];
}

export const SIMULATION_STATEMENT =
  "Offline simulation. No agent was activated and no provider was called. A choice is what a word matcher or a reviewer picked from the menu text, " +
  "not what an agent would load. Provider trials stay in the ungraded `skillset eval run` reports and are not part of this comparison.";
