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
 *
 * An expectation may also pin `differences`: how many differing round-trip
 * files fall in each difference class. A class it leaves out is pinned at zero,
 * so a known-good baseline that gains a new `content` difference drifts rather
 * than accepting it.
 */

import { DIFFERENCE_CLASSES, type DifferenceClass } from "./external-differences";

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

/** Pinned count of differing files per class; a class left out is pinned at zero. */
export type ExternalDifferencePin = Readonly<Partial<Record<DifferenceClass, number>>>;

export type ExternalExpectation = (
  | { readonly result: "pass" }
  | {
      /** Text the failing stage's detail must contain, naming the known cause. */
      readonly detail: string;
      readonly result: "fail";
      readonly stage: ExternalStageName;
    }
) & { readonly differences?: ExternalDifferencePin };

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

function isDifferenceClass(value: string): value is DifferenceClass {
  return DIFFERENCE_CLASSES.some((differenceClass) => differenceClass === value);
}

function parseDifferencePin(raw: unknown, prefix: string): ExternalDifferencePin | undefined {
  if (raw === undefined) {return undefined;}
  if (!isRecord(raw)) {
    throw new Error(`${prefix} differences must be a mapping`);
  }
  const pin: Partial<Record<DifferenceClass, number>> = {};
  for (const [key, count] of Object.entries(raw)) {
    if (!isDifferenceClass(key)) {
      throw new Error(`${prefix} differences has unknown class ${key}; use ${DIFFERENCE_CLASSES.join(", ")}`);
    }
    if (typeof count !== "number" || !Number.isInteger(count) || count < 1) {
      throw new Error(`${prefix} differences ${key} must be a whole number above zero; leave out a class to pin it at zero`);
    }
    pin[key] = count;
  }
  return pin;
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
    (key) => key !== "detail" && key !== "differences" && key !== "result" && key !== "stage"
  );
  if (unknownKeys.length > 0) {
    throw new Error(`${prefix} has unknown key ${unknownKeys.join(", ")}`);
  }
  const { detail, result, stage } = raw;
  const differences = parseDifferencePin(raw.differences, prefix);
  const pinned = differences === undefined ? {} : { differences };
  if (result === "pass") {
    if (stage !== undefined || detail !== undefined) {
      throw new Error(`${prefix} result pass takes no stage or detail`);
    }
    return { result: "pass", ...pinned };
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
  return { detail: detail.trim(), result: "fail", stage, ...pinned };
}

/** Renders an expectation as the indented block `renderExternalManifest` writes. */
export function renderExternalExpectation(
  expectation: ExternalExpectation
): readonly string[] {
  const lines =
    expectation.result === "pass"
      ? ["    expect:", "      result: pass"]
      : [
          "    expect:",
          "      result: fail",
          `      stage: ${expectation.stage}`,
          `      detail: ${JSON.stringify(expectation.detail)}`,
        ];
  const { differences } = expectation;
  if (differences === undefined) {return lines;}
  // An empty pin holds every class at zero; a bare key would read back as null.
  if (Object.keys(differences).length === 0) {
    lines.push("      differences: {}");
    return lines;
  }
  lines.push("      differences:");
  for (const differenceClass of DIFFERENCE_CLASSES) {
    const count = differences[differenceClass];
    if (count !== undefined) {lines.push(`        ${differenceClass}: ${count}`);}
  }
  return lines;
}

/**
 * Compares a run's difference-class counts with the pin. `undefined` when they
 * agree or nothing is pinned; otherwise the drift detail.
 */
export function differencePinDrift(
  counts: Readonly<Record<DifferenceClass, number>>,
  pin: ExternalDifferencePin | undefined
): string | undefined {
  if (pin === undefined) {return undefined;}
  const changed = DIFFERENCE_CLASSES.filter((differenceClass) => counts[differenceClass] !== (pin[differenceClass] ?? 0));
  if (changed.length === 0) {return undefined;}
  return `differences drifted: ${changed.map((differenceClass) => `${differenceClass} ${pin[differenceClass] ?? 0} pinned, ${counts[differenceClass]} found`).join("; ")}`;
}

function firstLine(text: string): string {
  return text.split("\n")[0] ?? "";
}

/**
 * Compares one run with the entry's pinned expectation: its stages, then any
 * pinned difference-class counts.
 */
export function evaluateExternalExpectation(
  stages: readonly StageOutcome[],
  expectation: ExternalExpectation,
  differenceCounts?: Readonly<Record<DifferenceClass, number>>
): ExternalExpectationOutcome {
  const outcome = evaluateStages(stages, expectation);
  if (!outcome.matched || differenceCounts === undefined) {return outcome;}
  const drift = differencePinDrift(differenceCounts, expectation.differences);
  return drift === undefined ? outcome : { detail: `${outcome.detail}; ${drift}`, matched: false };
}

function evaluateStages(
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
