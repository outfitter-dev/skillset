/**
 * Pinned expectations for external fixture runs.
 *
 * Each `fixtures/external/repos.yaml` entry may declare what its pinned run is
 * expected to do: pass every stage, or fail at exactly one named stage with a
 * detail that names the known cause. Any other failed stage is drift. A
 * compare detail should pin its finding count ("1 open adoption finding(s)
 * need review: ..."), so a second blocker in the same stage is drift too. A run that matches its expectation is reported
 * as such and does not fail the lane; any other outcome is drift and does.
 * Entries without an expectation keep the plain pass/fail exit.
 */

/** Stage names, in pipeline order, that a fixture run reports. */
export const EXTERNAL_STAGES = [
  "acquire",
  "init",
  "import",
  "lint",
  "build",
  "purity",
  "compare",
] as const;

export type ExternalStageName = (typeof EXTERNAL_STAGES)[number];

export type ExternalExpectation =
  | { readonly result: "pass" }
  | {
      /** Text the failing stage's detail must contain, naming the known cause. */
      readonly detail: string;
      readonly result: "fail";
      readonly stage: ExternalStageName;
    };

export interface ExternalExpectationOutcome {
  readonly detail: string;
  readonly matched: boolean;
}

interface StageOutcome {
  readonly detail: string;
  readonly ok: boolean;
  readonly stage: ExternalStageName;
}

function isStageName(value: unknown): value is ExternalStageName {
  return EXTERNAL_STAGES.some((stage) => stage === value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parses an entry's optional `expect` mapping; `undefined` when absent. */
export function parseExternalExpectation(
  raw: unknown,
  name: string,
  label: string
): ExternalExpectation | undefined {
  if (raw === undefined) {return undefined;}
  const prefix = `skillset: ${label} entry ${name} expect`;
  if (!isRecord(raw)) {
    throw new Error(`${prefix} must be a mapping`);
  }
  const unknownKeys = Object.keys(raw).filter(
    (key) => key !== "detail" && key !== "result" && key !== "stage"
  );
  if (unknownKeys.length > 0) {
    throw new Error(`${prefix} has unknown key ${unknownKeys.join(", ")}`);
  }
  const { detail, result, stage } = raw;
  if (result === "pass") {
    if (stage !== undefined || detail !== undefined) {
      throw new Error(`${prefix} result pass takes no stage or detail`);
    }
    return { result: "pass" };
  }
  if (result !== "fail") {
    throw new Error(`${prefix} result must be pass or fail`);
  }
  if (!isStageName(stage)) {
    throw new Error(
      `${prefix} stage must be one of ${EXTERNAL_STAGES.join(", ")}`
    );
  }
  if (typeof detail !== "string" || detail.trim().length === 0) {
    throw new Error(
      `${prefix} detail must name the known cause of the failure`
    );
  }
  return { detail: detail.trim(), result: "fail", stage };
}

/** Renders an expectation as the indented block `renderExternalManifest` writes. */
export function renderExternalExpectation(
  expectation: ExternalExpectation
): readonly string[] {
  if (expectation.result === "pass") {
    return ["    expect:", "      result: pass"];
  }
  return [
    "    expect:",
    "      result: fail",
    `      stage: ${expectation.stage}`,
    `      detail: ${JSON.stringify(expectation.detail)}`,
  ];
}

function firstLine(text: string): string {
  return text.split("\n")[0] ?? "";
}

/** Compares one run's stages with the entry's pinned expectation. */
export function evaluateExternalExpectation(
  stages: readonly StageOutcome[],
  expectation: ExternalExpectation
): ExternalExpectationOutcome {
  const failed = stages.find((stage) => !stage.ok);
  if (expectation.result === "pass") {
    return failed === undefined
      ? { detail: "expected pass; passed", matched: true }
      : {
          detail: `expected pass; failed at ${failed.stage}: ${firstLine(failed.detail)}`,
          matched: false,
        };
  }
  const wanted = `expected failure at ${expectation.stage} naming ${JSON.stringify(expectation.detail)}`;
  if (failed === undefined) {
    return { detail: `${wanted}; the run passed`, matched: false };
  }
  // The pinned failure accounts for one stage only. Any other failed stage,
  // such as purity after a known build error or a second import, is new.
  const others = stages.filter((stage) => !stage.ok && stage !== failed);
  if (others.length > 0) {
    return {
      detail: `${wanted}; ${others.length} more stage(s) failed: ${others.map((stage) => `${stage.stage}: ${firstLine(stage.detail)}`).join("; ")}`,
      matched: false,
    };
  }
  if (failed.stage !== expectation.stage) {
    return {
      detail: `${wanted}; failed at ${failed.stage}: ${firstLine(failed.detail)}`,
      matched: false,
    };
  }
  if (!containsAtTokenBoundary(failed.detail, expectation.detail)) {
    return {
      detail: `${wanted}; failed there for another reason: ${firstLine(failed.detail)}`,
      matched: false,
    };
  }
  return {
    detail: `failed at ${failed.stage} as expected (${JSON.stringify(expectation.detail)})`,
    matched: true,
  };
}

/**
 * Whether `detail` contains `fragment` with no word character joined to its
 * start, so a pin of "1 open adoption finding(s)" does not match "11 open
 * adoption finding(s)".
 */
function containsAtTokenBoundary(detail: string, fragment: string): boolean {
  for (let index = detail.indexOf(fragment); index !== -1; index = detail.indexOf(fragment, index + 1)) {
    if (index === 0 || !/[\p{L}\p{N}_]/u.test(detail.charAt(index - 1))) {
      return true;
    }
  }
  return false;
}
