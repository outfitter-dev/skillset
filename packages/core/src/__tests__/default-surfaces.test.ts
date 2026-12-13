import { expect, test } from "bun:test";

import {
  resolveFeatureTargets,
  resolveTarget,
  resolveTargets,
  validateConfigDocument,
} from "../config";
import { targetNames, targetRecord } from "../targets";
import type { JsonRecord } from "../types";

const parent = targetRecord(() => ({ enabled: true, options: {} }));

for (const target of targetNames()) {
  for (const shorthand of [false, true]) {
    const configFor = (surface: string): JsonRecord =>
      shorthand
        ? { defaults: { [target]: { [surface]: {} } } }
        : { [target]: { defaults: { [surface]: {} } } };
    const path = shorthand
      ? `fixture.defaults.${target}`
      : `fixture.${target}.defaults`;

    test(`Core preserves the retired remedy at ${path}`, () => {
      const config = configFor("instructions");
      const message = `${path}.instructions is retired; use ${path}.rules`;
      expect(() =>
        resolveTargets(parent, config, "fixture", { allowDefaults: true })
      ).toThrow(message);
      expect(() =>
        validateConfigDocument(config, "fixture", { allowCompile: true })
      ).toThrow(message);
      expect(() =>
        resolveTargets(parent, configFor("rule"), "fixture", {
          allowDefaults: true,
        })
      ).toThrow(
        `unsupported defaults surface "rule" in ${path}; expected agents, plugins, rules, or skills`
      );
      expect(() =>
        resolveTargets(parent, configFor("rules"), "fixture", {
          allowDefaults: true,
        })
      ).not.toThrow();
    });
  }
}

test("surface values retain feature-specific validation timing", () => {
  const record = {
    defaults: { rules: false, skills: { model: "local" } },
  };
  expect(() =>
    resolveTarget(parent.claude, record, "fixture.claude", {
      allowDefaults: true,
    })
  ).not.toThrow();
  expect(() => resolveTarget(parent.claude, record, "skill.claude")).toThrow(
    "defaults is only supported in root or plugin config"
  );
  expect(() =>
    resolveFeatureTargets(parent, { claude: record }, "fixture", "rules", {
      allowDefaults: true,
    })
  ).toThrow("expected rules to be an object");
});
