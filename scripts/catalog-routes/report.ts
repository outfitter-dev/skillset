import type { ChoiceFile, Judge, Mapping, Menu, MenuSource, ReferenceChoice, RequestOrigin, RouteRequest, SkillChoice } from "./contract";
import { REPORT_SCHEMA } from "./contract";
import type { Destination } from "./mapping";

export type SelectionOutcome = "explicit-only" | "match" | "missing" | "not-in-menu" | "unknown" | "wrong";

/** `skipped` is the right skill opened without the file the request needs. */
export type ReferenceOutcome = "blocked" | "missing" | "not-in-skill" | "not-required" | "reached" | "skipped" | "unknown" | "wrong";

/** Characters a route loads. `null` means the judge left it unknown, which is not zero. */
export interface LoadedContent {
  readonly entryBodyCharacters: number | null;
  readonly referenceCharacters: number | null;
}

export interface Row {
  readonly choice: SkillChoice | undefined;
  readonly content: LoadedContent;
  readonly expected: Destination;
  readonly origin: RequestOrigin;
  readonly reference: ReferenceOutcome;
  readonly referenceChoice: ReferenceChoice | undefined;
  readonly request: string;
  readonly selection: SelectionOutcome;
  readonly ties: readonly string[];
  /** Skills the loaded text hands off to that this menu does not have. */
  readonly unavailableHandoffs: readonly string[];
}

/** The five measures for one judge on one group of requests. They are never added together. */
export interface Measures {
  readonly content: {
    readonly entryBodyCharacters: number;
    readonly menuCharacters: number;
    readonly referenceCharacters: number;
    /** Requests whose body or reference size is unknown and so is left out of the sums. */
    readonly unknownRequests: number;
  };
  readonly explicitOnly: { readonly chosen: number; readonly expected: number };
  readonly handoffs: { readonly requests: number; readonly skills: readonly string[] };
  readonly reference: Readonly<Record<Exclude<ReferenceOutcome, "not-required">, number>> & { readonly required: number };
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

export interface ExpectedContent {
  readonly entryBodyCharacters: number;
  readonly menuCharacters: number;
  readonly referenceCharacters: number;
}

export interface MenuReport {
  readonly agreement: readonly Agreement[];
  /** What the expected routes would load, whatever any judge chose. */
  readonly expectedContent: Readonly<Record<RequestOrigin, ExpectedContent>>;
  readonly handoffs: readonly { readonly names: readonly string[]; readonly reference?: string; readonly skill: string }[];
  readonly id: string;
  readonly judges: readonly JudgeReport[];
  readonly kind: Menu["kind"];
  readonly label: string;
  readonly size: {
    readonly explicitOnly: readonly string[];
    readonly menuCharacters: number;
    readonly offered: number;
    readonly skills: number;
  };
  readonly source?: MenuSource;
  readonly unmappedSkills: readonly string[];
}

export interface Report {
  readonly baseline: string;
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

export interface CompareInput {
  readonly baseline: string;
  readonly choices?: readonly ChoiceFile[];
  readonly mappings: readonly Mapping[];
  readonly menus: readonly Menu[];
  readonly requests: readonly RouteRequest[];
}

export const SIMULATION_STATEMENT =
  "Offline simulation. No agent was activated and no provider was called. A choice is what a word matcher or a reviewer picked from the menu text, " +
  "not what an agent would load. Provider trials stay in the ungraded `skillset eval run` reports and are not part of this comparison.";
