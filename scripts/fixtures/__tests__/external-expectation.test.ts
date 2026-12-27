import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { parseExternalManifest, renderExternalManifest } from "../external";
import {
  evaluateExternalExpectation,
  type ExternalExpectation,
  type ExternalStageName,
} from "../external-expectation";

const SHA = "4719dc509fdc45656a830e3ed6060f674e206076";

const manifest = (expectBlock: string): string =>
  [
    "repos:",
    "  - name: demo",
    "    repo: https://github.com/example/demo",
    `    ref: ${SHA}`,
    expectBlock,
    "",
  ].join("\n");

const stages = (
  failing?: { readonly stage: ExternalStageName; readonly detail: string }
) => [
  { detail: "pinned fixture acquired", ok: true, stage: "acquire" as const },
  { detail: "1 candidate", ok: true, stage: "init" as const },
  ...(failing === undefined
    ? [{ detail: "isolated build ok", ok: true, stage: "build" as const }]
    : [{ ...failing, ok: false }]),
];

const knownFailure: ExternalExpectation = {
  detail: "evals.json is reserved",
  result: "fail",
  stage: "import",
};

test("manifest expectations parse and round-trip through render", () => {
  const entries = parseExternalManifest(
    manifest(
      '    expect:\n      result: fail\n      stage: import\n      detail: "evals.json is reserved"'
    ),
    "m"
  );
  expect(entries[0]?.expect).toEqual(knownFailure);
  expect(parseExternalManifest(renderExternalManifest(entries), "re-rendered")).toEqual(entries);

  const passing = parseExternalManifest(manifest("    expect:\n      result: pass"), "m");
  expect(passing[0]?.expect).toEqual({ result: "pass" });
  expect(parseExternalManifest(renderExternalManifest(passing), "re-rendered")).toEqual(passing);
});

test("manifest rejects expectations that cannot name a known cause", () => {
  const parse = (block: string) => () => parseExternalManifest(manifest(block), "m");
  expect(parse("    expect: pass")).toThrow("expect must be a mapping");
  expect(parse("    expect:\n      result: maybe")).toThrow("result must be pass or fail");
  expect(parse("    expect:\n      result: fail\n      stage: deploy\n      detail: x")).toThrow("stage must be one of");
  expect(parse("    expect:\n      result: fail\n      stage: build")).toThrow("detail must name the known cause");
  expect(parse("    expect:\n      result: pass\n      stage: build")).toThrow("takes no stage or detail");
  expect(parse("    expect:\n      result: pass\n      reason: x")).toThrow("unknown key reason");
});

test("a run matches a pinned failure only at the same stage for the named cause", () => {
  const atImport = (detail: string) => stages({ detail, stage: "import" });
  expect(
    evaluateExternalExpectation(atImport("skillset: skills/x/evals/evals.json is reserved for ..."), knownFailure)
  ).toEqual({ detail: 'failed at import as expected ("evals.json is reserved")', matched: true });

  const otherCause = evaluateExternalExpectation(atImport("license notice conflict"), knownFailure);
  expect(otherCause.matched).toBe(false);
  expect(otherCause.detail).toContain("failed there for another reason: license notice conflict");

  const laterStage = evaluateExternalExpectation(
    stages({ detail: "evals.json is reserved", stage: "build" }),
    knownFailure
  );
  expect(laterStage.matched).toBe(false);
  expect(laterStage.detail).toContain("failed at build");
});

test("an unexpected pass is drift, and a pinned pass drifts on any failure", () => {
  const fixed = evaluateExternalExpectation(stages(), knownFailure);
  expect(fixed.matched).toBe(false);
  expect(fixed.detail).toContain("the run passed");

  expect(evaluateExternalExpectation(stages(), { result: "pass" })).toEqual({
    detail: "expected pass; passed",
    matched: true,
  });
  const regressed = evaluateExternalExpectation(
    stages({ detail: "first line\nsecond line", stage: "build" }),
    { result: "pass" }
  );
  expect(regressed).toEqual({ detail: "expected pass; failed at build: first line", matched: false });
});

test("every pinned external fixture declares an expectation", async () => {
  const path = join(import.meta.dir, "../../../fixtures/external/repos.yaml");
  const entries = parseExternalManifest(await readFile(path, "utf8"), path);
  expect(entries.length).toBeGreaterThan(0);
  expect(entries.filter((entry) => entry.expect === undefined).map((entry) => entry.name)).toEqual([]);
});

test("a pinned failure does not hide another failed stage", () => {
  const run = [
    ...stages({ detail: "skillset: skills/x/evals/evals.json is reserved", stage: "import" }),
    { detail: "dirty paths outside skillset.yaml and .skillset/: README.md", ok: false, stage: "purity" as const },
  ];
  const outcome = evaluateExternalExpectation(run, knownFailure);
  expect(outcome.matched).toBe(false);
  expect(outcome.detail).toContain("1 more stage(s) failed: purity: dirty paths");
});

test("a compare pin that names its finding count drifts when a second blocker appears", () => {
  const pinned = "1 open adoption finding(s) need review: adopt.runtime-reference-omitted at hooks/a.sh";
  const pin: ExternalExpectation = {
    detail: pinned,
    result: "fail",
    stage: "compare",
  };
  const compare = (detail: string) => [{ detail, ok: false, stage: "compare" as const }];
  expect(evaluateExternalExpectation(compare(`${pinned}; harness cross-check: 1 dropped file(s)`), pin).matched).toBe(true);
  expect(
    evaluateExternalExpectation(
      compare("2 open adoption finding(s) need review: adopt.runtime-reference-omitted at hooks/a.sh; adopt.runtime-reference-omitted at hooks/b.sh"),
      pin
    ).matched
  ).toBe(false);
  expect(evaluateExternalExpectation(compare(`1${pinned}; adopt.runtime-reference-omitted at hooks/b.sh`), pin).matched).toBe(false);
});
