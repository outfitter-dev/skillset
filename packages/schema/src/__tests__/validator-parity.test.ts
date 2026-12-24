import { describe, expect, it } from "bun:test";
import Ajv2020 from "ajv/dist/2020";

import {
  adaptiveHookContract,
  agentFrontmatterContract,
  pluginConfigContract,
  ROOT_DRAFT_SELECTOR_PATTERN,
  ruleFrontmatterContract,
  SOURCE_UNIT_SELECTOR_PATTERN,
  skillFrontmatterContract,
  skillsetSchemaExamples,
  sourceMetadataContract,
  TARGET_NAMES,
  testDeclarationContract,
  validateAdaptiveHookUnitSource,
  validateAgentFrontmatter,
  validatePluginConfig,
  validateRootSourceManifest,
  validateRuleFrontmatter,
  validateSingleFileRootConfig,
  validateSkillFrontmatter,
  validateSourceMetadata,
  validateSplitWorkspaceConfig,
  validateTestDeclaration,
  validateWorkspaceConfig,
  workspaceConfigContract,
} from "../index";
import type {
  SchemaJsonRecord,
  SchemaJsonValue,
  SkillsetSchemaContract,
  SkillsetSchemaValidationResult,
} from "../index";

interface ParityCase {
  readonly contract: SkillsetSchemaContract;
  readonly invalid: readonly SchemaJsonRecord[];
  readonly valid: readonly SchemaJsonRecord[];
  readonly validators: readonly ((value: unknown) => SkillsetSchemaValidationResult)[];
}

function example(id: string): SchemaJsonRecord {
  const found = skillsetSchemaExamples.find((candidate) => candidate.id === id);
  if (found === undefined) throw new Error(`missing schema example ${id}`);
  return found.value;
}

const validSkillSelections = [
  true,
  false,
  ["review"],
  { enabled: true, include: ["review"] },
  { enabled: false },
];
const invalidSkillSelections = [
  "generated/skills",
  [1],
  { path: "generated/skills" },
  { enabled: true, path: "generated/skills" },
  { enabled: "yes" },
  { include: "review" },
];
const targetSkillFixtures = (selections: readonly SchemaJsonValue[]) =>
  TARGET_NAMES.flatMap((target) =>
    selections.map((skills) => ({ [target]: { skills } }))
  );
const legacyOutputRoots = TARGET_NAMES.map((target) => ({
  outputs: { skills: { [target]: `generated/${target}/skills` } },
}));

const configFixtures = {
  invalid: [
    ...targetSkillFixtures(invalidSkillSelections),
    ...legacyOutputRoots.map((skillset) => ({ skillset })),
  ],
  valid: [
    ...targetSkillFixtures(validSkillSelections),
    { skillset: { outputs: { plugins: { codex: "generated/codex/plugins" } } } },
  ],
};

const sourceMetadataFixtures = {
  invalid: [...legacyOutputRoots, { outputs: { skills: "generated/skills" } }],
  valid: [
    { outputs: { plugins: { codex: "generated/codex/plugins" } } },
    { outputs: { skills: {} } },
  ],
};
const withSkillset = (base: SchemaJsonRecord) => ({
  invalid: sourceMetadataFixtures.invalid.map((skillset) => ({ ...base, skillset })),
  valid: sourceMetadataFixtures.valid.map((skillset) => ({ ...base, skillset })),
});
// Documents whose `skillset` block routes through the shared source-metadata check.
const skillsetBlockCase = (
  contract: SkillsetSchemaContract,
  validator: (value: unknown) => SkillsetSchemaValidationResult,
  base: SchemaJsonRecord
): ParityCase => ({ contract, ...withSkillset(base), validators: [validator] });
const skillsetBlockCases: Record<string, ParityCase> = {
  "agent frontmatter": skillsetBlockCase(agentFrontmatterContract, validateAgentFrontmatter, {
    description: "Reviews code.",
  }),
  "rule frontmatter": skillsetBlockCase(
    ruleFrontmatterContract,
    validateRuleFrontmatter,
    { description: "Review rules." }
  ),
  "skill frontmatter": skillsetBlockCase(skillFrontmatterContract, validateSkillFrontmatter, {
    description: "Reviews code.",
    name: "review",
  }),
  // The split root manifest is the `skillset`/`dependencies`/`supports` subset of the root config schema.
  "split root source manifest": skillsetBlockCase(
    workspaceConfigContract,
    validateRootSourceManifest,
    {}
  ),
};

const validHookContexts: readonly SchemaJsonValue[] = [
  { strategy: "none" },
  { strategy: "toolkit", includeRaw: true },
  { strategy: "inline", env: ["provider", "hook.event", "session.id"], includeRaw: false },
  { strategy: "none", env: ["provider"] },
  { strategy: "toolkit", env: ["session.id"] },
];
const invalidHookContexts: readonly SchemaJsonValue[] = [
  {},
  { env: ["provider"] },
  { strategy: "inline" },
  { strategy: "inline", env: [] },
  { strategy: "inline", env: ["provider", "provider"] },
  { strategy: "inline", env: ["unknown"] },
  { strategy: "inline", env: "provider" },
  { strategy: "none", env: [] },
  { strategy: "unknown" },
  { strategy: "none", includeRaw: "yes" },
  { strategy: "none", typo: true },
  "none",
  [],
  false,
];
const hookBase = { events: ["PreToolUse"], run: { command: "echo context" } };
const hookContextFixtures = (contexts: readonly SchemaJsonValue[]) =>
  contexts.flatMap((context) => [
    { ...hookBase, context },
    ...TARGET_NAMES.map((target) => ({ ...hookBase, [target]: { context } })),
  ]);

const validHookRuns: readonly SchemaJsonValue[] = [
  { command: "echo run" },
  { script: "./ok.sh" },
  // Handler ambiguity is classified by rendering; source validation permits both.
  { command: "echo run", script: "./ok.sh" },
  { command: "echo run", args: ["arg"], cwd: "subdir", env: { FLAG: "1" } },
];
const invalidHookRuns: readonly SchemaJsonValue[] = [
  {},
  { args: ["arg"] },
  { env: { FLAG: "1" } },
  { command: "" },
  { script: "" },
  { command: " \t\n" },
  { command: "\uFEFF\u00A0" },
  { script: " \t\n" },
  { command: " ", script: "./ok.sh" },
  { command: "echo run", script: " " },
  { command: null },
  { script: 1 },
  null,
  [],
];
const hookRunFixtures = (runs: readonly SchemaJsonValue[]) =>
  runs.flatMap((run) => [
    { ...hookBase, run },
    ...TARGET_NAMES.map((target) => ({ ...hookBase, [target]: { run } })),
  ]);

const runtimeExpectationFixtures = (expectations: readonly SchemaJsonValue[]) =>
  expectations.map((expect) => ({
    activation: [{ expect: { skill: "demo" }, prompt: "Say demo.", runtime: { expect } }],
    checks: { projection: true },
  }));
const invalidExpectationTexts: readonly SchemaJsonValue[] = [500, true, null, "", " \t", ["forbidden", "secret"]];

const invalidPortableTools: readonly SchemaJsonRecord[] = [
  { x: 1 },
  { reed: true },
  { read: "yes" },
  { search: 1 },
  { write: null },
  { shell: "" },
  { shell: " " },
  { shell: ["git *", " "] },
  { shell: [] },
  { shell: { allow: true } },
  { mcp: true },
  { mcp: { "*": true } },
  { mcp: { docs: [] } },
  { mcp: { docs: 1 } },
  { mcp: { " ": true } },
  { mcp: { docs: " " } },
  { mcp: { docs: ["get_*", " "] } },
];
const validPortableTools: readonly SchemaJsonRecord[] = [
  {},
  { read: true, search: false, write: false },
  { shell: true },
  { shell: "git *" },
  { shell: ["git *", "bun *"] },
  { mcp: false },
  { mcp: { docs: true, github: "list_*", linear: ["get_*", "list_*"] } },
];
const toolsFixtures = (policies: readonly SchemaJsonValue[]) =>
  policies.map((tools) => ({ description: "Demo skill.", name: "demo", tools }));
const attachmentCase = (
  contract: SkillsetSchemaContract,
  validator: (value: unknown) => SkillsetSchemaValidationResult,
  base: SchemaJsonRecord
): ParityCase => ({
  contract,
  invalid: [
    { auto: [] },
    { PreToolUse: [] },
    { auto: [{}] },
    { auto: [{ match: "Bash" }] },
    { PreToolUse: [{ providers: ["claude"] }] },
    { " ": ["guard"] },
    { auto: [" "] },
    { PreToolUse: [{ hook: " " }] },
    { PreToolUse: [{ hook: "guard", match: " " }] },
    { PreToolUse: [{ hook: "guard", status: " " }] },
  ].map((hooks) => ({ ...base, hooks })),
  valid: [
    {},
    { auto: ["guard"] },
    { PreToolUse: [{ hook: "guard" }, { hook: "guard", match: "Bash", providers: ["claude"] }] },
  ].map((hooks) => ({ ...base, hooks })),
  validators: [validator],
});

const cases: Record<string, ParityCase> = {
  "agent hook attachments": attachmentCase(agentFrontmatterContract, validateAgentFrontmatter, {
    description: "Reviews code.",
  }),
  "plugin hook attachments": attachmentCase(pluginConfigContract, validatePluginConfig, {}),
  "skill hook attachments": attachmentCase(skillFrontmatterContract, validateSkillFrontmatter, {
    description: "Reviews code.",
    name: "review",
  }),
  "skill tools policy": {
    contract: skillFrontmatterContract,
    invalid: toolsFixtures([
      "all",
      true,
      ...invalidPortableTools,
      ...TARGET_NAMES.flatMap((target) => [
        { [target]: true },
        { [target]: { allow: "" } },
        { [target]: { allow: " " } },
        { [target]: { deny: ["Read", " "] } },
        { [target]: { deny: [] } },
        { [target]: { allow: true } },
        ...invalidPortableTools.map((policy) => ({ [target]: policy })),
      ]),
      { allow: "Read" },
      { deny: ["Bash"] },
    ]),
    valid: toolsFixtures([
      "readonly",
      ...validPortableTools,
      ...TARGET_NAMES.flatMap((target) => [
        { read: true, [target]: { allow: "Read", deny: ["Bash(rm *)"] } },
        { [target]: { allow: false, deny: false } },
        ...validPortableTools.map((policy) => ({ [target]: policy })),
      ]),
    ]),
    validators: [validateSkillFrontmatter],
  },
  ...skillsetBlockCases,
  "adaptive hook runtime paths": {
    contract: adaptiveHookContract,
    invalid: hookRunFixtures([
      ...["scripts/ok.sh", "../ok.sh", "/bin/x", "C:/x", "C:\\x",
        "./../x", "./a/../b", "./a\\..\\b", "./..", "{{scripts.dir}}/../x",
        ".\\ok.sh"].map((script) => ({ script })),
      ...[" ", "\t\n", "/tmp", "C:/x", "C:\\x", "..", "../x",
        "a/..", "a\\..\\b"].map((cwd) => ({ command: "echo ok", cwd })),
    ]),
    valid: hookRunFixtures([
      ...["./ok.sh", "{{scripts.dir}}/ok.sh", "./", "{{scripts.dir}}/",
        "./x..", "./...", "./ok\\nested", "./..\n", "./..\r", "./..\u2028"]
        .map((script) => ({ script })),
      // Preserve lexical validator acceptance; these are not filesystem safety claims.
      ...[".", "scripts/ok.sh", "C:relative", "\\\\server\\share", "\\root",
        "...", "x..", "a\\b", "..\n", "..\r", "..\u2028"]
        .map((cwd) => ({ command: "echo ok", cwd })),
    ]),
    validators: [validateAdaptiveHookUnitSource],
  },
  "adaptive hook provider membership": {
    contract: adaptiveHookContract,
    invalid: TARGET_NAMES.flatMap((target) => [
      { ...hookBase, providers: TARGET_NAMES.filter((other) => other !== target), [target]: {} },
      { ...hookBase, providers: [target], ...Object.fromEntries(TARGET_NAMES.map((name) => [name, {}])) },
      { ...hookBase, providers: [], [target]: {} },
      { ...hookBase, providers: [target, target], [target]: {} },
      { ...hookBase, providers: ["unknown"], [target]: {} },
      { ...hookBase, providers: target, [target]: {} },
      { ...hookBase, providers: [target], [target]: null },
    ]),
    valid: [
      ...TARGET_NAMES.flatMap((target) => [
        { ...hookBase, [target]: {} },
        { ...hookBase, providers: [target], [target]: {} },
        { ...hookBase, providers: [target], [target]: { context: null } },
        { ...hookBase, providers: TARGET_NAMES.filter((other) => other !== target) },
      ]),
      { ...hookBase, providers: [...TARGET_NAMES], ...Object.fromEntries(TARGET_NAMES.map((target) => [target, {}])) },
    ],
    validators: [validateAdaptiveHookUnitSource],
  },
  "adaptive hook handler": {
    contract: adaptiveHookContract,
    invalid: [
      { events: hookBase.events },
      ...hookRunFixtures(invalidHookRuns),
    ],
    valid: [
      hookBase,
      ...hookRunFixtures(validHookRuns),
      ...TARGET_NAMES.map((target) => ({ ...hookBase, [target]: {} })),
    ],
    validators: [validateAdaptiveHookUnitSource],
  },
  "adaptive hook context": {
    contract: adaptiveHookContract,
    invalid: [...hookContextFixtures(invalidHookContexts), { ...hookBase, context: null }],
    valid: [
      hookBase,
      ...hookContextFixtures(validHookContexts),
      ...TARGET_NAMES.map((target) => ({ ...hookBase, [target]: { context: null } })),
    ],
    validators: [validateAdaptiveHookUnitSource],
  },
  "plugin config": {
    contract: pluginConfigContract,
    invalid: configFixtures.invalid,
    valid: [example("plugin-config"), ...configFixtures.valid],
    validators: [validatePluginConfig],
  },
  "single-file root config": {
    contract: workspaceConfigContract,
    invalid: [
      ...configFixtures.invalid,
      { drafts: ["plugin.my.plugin.skill:review"] },
      { drafts: ["plugin.my_plugin.skill:review"] },
      { drafts: ["plugin.-demo.skill:review"] },
    ],
    valid: [
      example("workspace-config"),
      ...configFixtures.valid,
      { drafts: ["skill:standalone", "plugin.demo.skill:future", "plugin.demo-kit.skill:future"] },
    ],
    validators: [validateSingleFileRootConfig, validateWorkspaceConfig],
  },
  "test declaration file checks": {
    contract: testDeclarationContract,
    invalid: [
      { path: " " },
      { contains: " ", path: "dist/plugin.json" },
      { contains: 500, path: "dist/plugin.json" },
    ].map((file) => ({ checks: { files: [file] } })),
    valid: [
      { path: "dist/plugin.json" },
      { contains: "500", path: "dist/plugin.json" },
    ].map((file) => ({ checks: { files: [file] } })),
    validators: [validateTestDeclaration],
  },
  "test declaration runtime expectation": {
    contract: testDeclarationContract,
    invalid: runtimeExpectationFixtures([
      {},
      ...invalidExpectationTexts.flatMap((text) => [
        { contains: text },
        { notContains: text },
        { contains: "demo", notContains: text },
        { contains: text, notContains: "error" },
      ]),
    ]),
    valid: runtimeExpectationFixtures([
      { contains: "demo" },
      { notContains: "500" },
      { contains: "demo", notContains: "500" },
    ]),
    validators: [validateTestDeclaration],
  },
  "source metadata": {
    contract: sourceMetadataContract,
    invalid: sourceMetadataFixtures.invalid,
    valid: [example("source-metadata"), ...sourceMetadataFixtures.valid],
    validators: [validateSourceMetadata],
  },
  // Split `.skillset/config.yaml` keys are a subset of the root config schema.
  "split workspace config": {
    contract: workspaceConfigContract,
    invalid: targetSkillFixtures(invalidSkillSelections),
    valid: targetSkillFixtures(validSkillSelections),
    validators: [validateSplitWorkspaceConfig],
  },
};

describe("@skillset/schema validator parity", () => {
  for (const [name, { contract, invalid, valid, validators }] of Object.entries(cases)) {
    it(`agrees with the ${name} JSON Schema on every fixture`, () => {
      const ajv = new Ajv2020({ allErrors: true, strict: false }).compile(contract.schema);
      const fixtures = [
        ...valid.map((fixture) => ({ expected: true, fixture })),
        ...invalid.map((fixture) => ({ expected: false, fixture })),
      ];
      for (const { expected, fixture } of fixtures) {
        const label = JSON.stringify(fixture);
        expect({ fixture: label, ok: ajv(fixture) }).toEqual({ fixture: label, ok: expected });
        for (const validate of validators) {
          expect({ fixture: label, ok: validate(fixture).ok }).toEqual({
            fixture: label,
            ok: expected,
          });
        }
      }
    });
  }

  it("preserves distinct hook path diagnostics for base and provider runs", () => {
    for (const [run, codes] of [
      [{ script: "/absolute.sh" }, ["schema/adaptive-hook/path", "schema/adaptive-hook/runtime-path-proof"]],
      [{ script: "./../escape.sh" }, ["schema/adaptive-hook/path"]],
      [{ script: "scripts/ok.sh" }, ["schema/adaptive-hook/runtime-path-proof"]],
      [{ command: "echo ok", cwd: "../escape" }, ["schema/adaptive-hook/path"]],
    ] as const) {
      for (const fixture of hookRunFixtures([run])) {
        expect(validateAdaptiveHookUnitSource(fixture).diagnostics.map((item) => item.code)).toEqual([...codes]);
      }
    }
  });

  it("limits selector plugin segments to Core's slug plugin ids", () => {
    const sourceUnit = new RegExp(SOURCE_UNIT_SELECTOR_PATTERN, "u");
    const rootDraft = new RegExp(ROOT_DRAFT_SELECTOR_PATTERN, "u");
    for (const selector of ["plugin:demo-kit", "plugin.demo-kit.skill:review", "plugin.demo.config:root"]) {
      expect({ selector, ok: sourceUnit.test(selector) }).toEqual({ selector, ok: true });
    }
    for (const selector of [
      "plugin:my.plugin",
      "plugin:my_plugin",
      "plugin.my.plugin.skill:review",
      "plugin.my_plugin.config:root",
    ]) {
      expect({ selector, ok: sourceUnit.test(selector) }).toEqual({ selector, ok: false });
    }
    expect(rootDraft.test("plugin.demo-kit.skill:review")).toBe(true);
    expect(rootDraft.test("plugin.my.plugin.skill:review")).toBe(false);
    expect(rootDraft.test("plugin.my_plugin.skill:review")).toBe(false);
  });
});
