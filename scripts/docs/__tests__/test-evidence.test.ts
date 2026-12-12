import { expect, test } from "bun:test";
import { symlink, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  featureEvidenceId,
  getSkillsetFeature,
} from "../../../packages/core/src/feature-registry";
import type { SkillsetFeatureEntry } from "../../../packages/core/src/feature-registry";
import { targetRecord } from "../../../packages/core/src/targets";
import { createTestFixtureRoot } from "../../test-helpers/fixture-root";
import { checkTestEvidenceAnchors, declaredTestTitles } from "../test-evidence";

const anchor = (testTitle: string) => ({
  kind: "test" as const,
  ref: "case.test.ts",
  testTitle,
});

const renderResultsFeature = (): SkillsetFeatureEntry => {
  const entry = getSkillsetFeature("render-results");
  if (entry === undefined) {
    throw new Error("missing render-results feature");
  }
  return entry;
};

const feature = (
  evidence: SkillsetFeatureEntry["evidence"]
): SkillsetFeatureEntry => ({
  ...renderResultsFeature(),
  evidence,
  targetSupport: targetRecord(() => ({ status: "not_applicable" })),
});

test("finds static Bun test declarations with import identity, aliases, and modifiers", () => {
  expect(
    declaredTestTitles(`
      import { test, it as example, describe } from "bun:test";
      test("direct", () => {}); example(\`alias\`, () => {});
      describe("suite", () => { test.only("nested", () => {}); });
      test.skip("skipped", () => {}); test.todo("planned");
      test.concurrent("parallel", () => {});
      // test("comment", () => {});
      const text = "test('string', () => {})";
      function shadow(test: unknown) { test("shadow", () => {}); }
      { const example = () => {}; example("local"); }
      describe("not a test", () => {});
      other.test("unrelated", () => {});
      test.each([1])("parameterized", () => {});
      test("computed" + name, () => {});
    `)
  ).toEqual(["direct", "alias", "nested", "skipped", "planned", "parallel"]);
});

test.each(["case.test.tsx", "case.test.jsx"])(
  "anchors real declarations after JSX without counting JSX text in %s",
  async (filename) => {
    const root = await createTestFixtureRoot("test-evidence-jsx-");
    await writeFile(
      path.join(root, filename),
      `import { test } from "bun:test";
       const view = <div>test("fake", () =&gt; {})</div>;
       test("real", () => {});`
    );

    const issues = await checkTestEvidenceAnchors(root, [
      feature([
        { ...anchor("real"), ref: filename },
        { ...anchor("fake"), ref: filename },
      ]),
    ]);

    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain(`${filename} "fake": found 0`);
  }
);

test("reports stale and ambiguous titles while retaining legacy notes", async () => {
  const root = await createTestFixtureRoot("test-evidence-");
  await writeFile(
    path.join(root, "case.test.ts"),
    `import { test } from "bun:test";
     test("first", () => {}); test("second", () => {});
     test("repeat", () => {}); test("repeat", () => {});`
  );

  const issues = await checkTestEvidenceAnchors(root, [
    feature([
      anchor("first"),
      anchor("second"),
      anchor("missing"),
      anchor("repeat"),
      {
        kind: "test",
        note: "not an asserted title",
        ref: "legacy.ts",
      },
    ]),
  ]);

  expect(issues).toHaveLength(2);
  expect(issues.join("\n")).toContain(
    'render-results evidence case.test.ts "missing": found 0'
  );
  expect(issues.join("\n")).toContain('"repeat": found 2');
});

test("checks target and runtime evidence with attribution", async () => {
  const root = await createTestFixtureRoot("test-evidence-support-");
  await writeFile(path.join(root, "case.test.ts"), "");
  const entry = feature([]);
  const issues = await checkTestEvidenceAnchors(root, [
    {
      ...entry,
      runtimeSupport: {
        "codex-cli": {
          evidence: [anchor("runtime")],
          status: "not_applicable",
        },
      },
      targetSupport: {
        ...entry.targetSupport,
        claude: {
          evidence: [anchor("target")],
          status: "not_applicable",
        },
      },
    },
  ]);

  expect(issues.join("\n")).toContain("targetSupport.claude");
  expect(issues.join("\n")).toContain("runtimeSupport.codex-cli");
});

test("rejects unsupported anchors without reading outside the root", async () => {
  const root = await createTestFixtureRoot("test-evidence-paths-");
  const outside = await createTestFixtureRoot("test-evidence-outside-");
  await writeFile(
    path.join(outside, "case.ts"),
    `import { test } from "bun:test"; test("outside", () => {});`
  );
  await symlink(path.join(outside, "case.ts"), path.join(root, "linked.ts"));

  const issues = await checkTestEvidenceAnchors(root, [
    feature([
      anchor("missing file"),
      { ...anchor("outside"), ref: "../case.ts" },
      { ...anchor("outside"), ref: "linked.ts" },
      { ...anchor("fragment"), ref: "case.test.ts#title" },
      { ...anchor("wrong kind"), kind: "source" },
    ]),
  ]);

  expect(issues).toHaveLength(5);
});

test("the shipped render-result anchors name actual test declarations", async () => {
  const entry = renderResultsFeature();
  expect(entry.evidence.filter((item) => item.testTitle)).toHaveLength(2);
  expect(
    await checkTestEvidenceAnchors(path.resolve(import.meta.dir, "../../.."), [
      entry,
    ])
  ).toEqual([]);
});

test("anchor identities retain legacy ids and distinguish exact titles", () => {
  expect(featureEvidenceId({ kind: "test", ref: "case.test.ts" })).toBe(
    "test:case.test.ts"
  );
  const entries = [
    anchor("a:b"),
    anchor("a#b"),
    anchor('a"b'),
    { ...anchor("b"), ref: "case.test.ts:a" },
  ];
  expect(new Set(entries.map(featureEvidenceId)).size).toBe(entries.length);
  for (const entry of entries) {
    expect(JSON.parse(featureEvidenceId(entry))).toEqual([
      entry.kind,
      entry.ref,
      entry.testTitle,
    ]);
  }
});
