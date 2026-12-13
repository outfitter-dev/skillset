import { expect, test } from "bun:test";

import Ajv2020 from "ajv/dist/2020";

import {
  RETIRED_RULE_DEFAULTS_SURFACE,
  TARGET_NAMES,
  pluginConfigContract,
  validatePluginConfig,
  validateWorkspaceConfig,
  workspaceConfigContract,
} from "../index";

for (const [kind, contract, validate] of [
  ["workspace", workspaceConfigContract, validateWorkspaceConfig],
  ["plugin", pluginConfigContract, validatePluginConfig],
] as const) {
  const accepts = new Ajv2020({ allErrors: true, strict: false }).compile(
    contract.schema
  );

  for (const target of TARGET_NAMES) {
    for (const shorthand of [false, true]) {
      const configFor = (defaults: unknown) =>
        shorthand
          ? { defaults: { [target]: defaults } }
          : { [target]: { defaults } };
      const path = shorthand ? `$.defaults.${target}` : `$.${target}.defaults`;

      test(`${kind} ${path} accepts current surfaces and open nested options`, () => {
        const config = configFor({
          agents: { model: "demo" },
          plugins: {},
          rules: { extension: { custom: true } },
          skills: {},
        });
        expect(accepts(config)).toBe(true);
        expect(validate(config).ok).toBe(true);
      });

      for (const surface of [RETIRED_RULE_DEFAULTS_SURFACE, "rule", "typo"]) {
        test(`${kind} ${path} rejects ${surface} at the exact path`, () => {
          const config = configFor({ [surface]: {} });
          expect(accepts(config)).toBe(false);
          const result = validate(config);
          expect(result.ok).toBe(false);
          expect(result.diagnostics).toContainEqual(
            expect.objectContaining({ path: `${path}.${surface}` })
          );
          if (surface === RETIRED_RULE_DEFAULTS_SURFACE) {
            expect(result.diagnostics[0]?.message).toContain(
              `use ${path}.rules`
            );
          }
        });
      }

      for (const defaults of [null, [], false, "bad"]) {
        test(`${kind} ${path} requires an object: ${JSON.stringify(defaults)}`, () => {
          expect(accepts(configFor(defaults))).toBe(false);
          expect(validate(configFor(defaults)).ok).toBe(false);
        });
      }
    }
  }

  for (const defaults of [null, [], false, { missing: {} }]) {
    test(`${kind} rejects malformed target defaults ${JSON.stringify(defaults)}`, () => {
      expect(accepts({ defaults })).toBe(false);
      expect(validate({ defaults }).ok).toBe(false);
    });
  }

  test(`${kind} leaves unrelated provider extensions open`, () => {
    const config = { claude: { custom: { rules: true } }, defaults: {} };
    expect(accepts(config)).toBe(true);
    expect(validate(config).ok).toBe(true);
  });
}
