import { describe, expect, it } from "bun:test";
import Ajv2020 from "ajv/dist/2020";

import {
  SKILLSET_SCHEMA_VERSION,
  WORKSPACE_ID_MAX_LENGTH,
  agentFrontmatterContract,
  adaptiveHookContract,
  changeEntryContract,
  deriveSkillsetExampleArtifacts,
  deriveSkillsetJsonSchemaArtifacts,
  hookContract,
  ruleFrontmatterContract,
  PLUGIN_CONFIG_KEYS,
  pluginConfigContract,
  RENDERED_METADATA_SCHEMA_KEY,
  RENDERED_METADATA_SCHEMA_VERSION,
  RENDERED_SKILL_METADATA_RESERVED_KEYS,
  RETIRED_RENDERED_SKILL_METADATA_KEYS,
  ROOT_SOURCE_MANIFEST_KEYS,
  SINGLE_FILE_ROOT_CONFIG_KEYS,
  SPLIT_WORKSPACE_CONFIG_KEYS,
  skillFrontmatterContract,
  skillEvalContract,
  skillsetSchemaContracts,
  sourceMetadataContract,
  validateAgentFrontmatter,
  TARGET_NAMES,
  validateAdaptiveHookUnitSource,
  validateChangeEntryFrontmatter,
  validateHookDefinitionSource,
  validateHookAttachmentsSource,
  validateRuleFrontmatter,
  validatePluginConfig,
  validateRootSourceManifest,
  validateSkillFrontmatter,
  validateSkillEval,
  validateSingleFileRootConfig,
  validateSourceMetadata,
  validateSplitWorkspaceConfig,
  validateTestDeclaration,
  validateWorkspaceConfig,
  workspaceConfigContract,
} from "../index";

describe("@skillset/schema contracts", () => {
  it("requires an explicit release identity for portable MCP output", () => {
    const validate = new Ajv2020({ strict: false }).compile(workspaceConfigContract.schema);
    const release = { commit: "a".repeat(40), version: "1.2.3-rc.1" };
    const valid = { compile: { mcp: release } };
    expect(validate(valid)).toBe(true);
    expect(validateSingleFileRootConfig(valid).ok).toBe(true);
    expect(validateSplitWorkspaceConfig(valid).ok).toBe(true);
    expect(validatePluginConfig(valid).ok).toBe(false);
    for (const version of ["1.2.3-1rc.1", "1.2.3-rc.01a", "1.2.3-00-rc+007"]) {
      const candidate = { compile: { mcp: { ...release, version } } };
      expect(validate(candidate)).toBe(true);
      expect(validateSingleFileRootConfig(candidate).ok).toBe(true);
      expect(validateSplitWorkspaceConfig(candidate).ok).toBe(true);
    }
    for (const mcp of [
      { ...release, version: "1.2.3-01" }, { ...release, version: "1.2.3-rc.01" },
      true, {}, { version: "1.0.0" }, { ...release, commit: "HEAD" },
      { ...release, version: "latest" }, { ...release, serve: true },
    ]) {
      const invalid = { compile: { mcp } };
      expect(validate(invalid)).toBe(false);
      expect(validateSingleFileRootConfig(invalid).ok).toBe(false);
      expect(validateSplitWorkspaceConfig(invalid).ok).toBe(false);
    }
    expect(validateSingleFileRootConfig({ compile: { targets: ["mcp"] } }).ok).toBe(false);
  });

  it("locates optional status text on hook handlers", () => {
    const validate = new Ajv2020({ allErrors: true, strict: false }).compile(hookContract.schema);
    const handler = { command: "echo checking", type: "command" };
    const misplaced = { hooks: { Stop: [{ hooks: [handler], statusMessage: "Checking" }] } };
    expect(validate(misplaced)).toBe(false);
    expect(validateHookDefinitionSource(misplaced).diagnostics).toContainEqual(
      expect.objectContaining({ code: "schema/hook/status-message", path: "$.Stop[0].statusMessage" })
    );
    const nested = { hooks: { Stop: [{ hooks: [{ ...handler, statusMessage: "Checking" }] }] } };
    expect(validate(nested)).toBe(true);
    expect(validateHookDefinitionSource(nested).diagnostics).toEqual([]);
    const flat = { hooks: { Stop: [{ ...handler, statusMessage: "Checking" }] } };
    expect(validate(flat)).toBe(true);
    expect(validateHookDefinitionSource(flat).diagnostics).toEqual([]);
  });

  it("keeps provider-native fractional hook timeouts structurally valid", () => {
    const source = {
      hooks: {
        PreToolUse: [{
          hooks: [{ command: "echo checking", timeout: 0.5, type: "command" }],
        }],
      },
    };
    const validate = new Ajv2020({ allErrors: true, strict: false }).compile(hookContract.schema);
    expect(validate(source)).toBe(true);
    expect(validateHookDefinitionSource(source).diagnostics).toEqual([]);
  });

  it("SET-540: accepts an adaptive hook override for every canonical target", () => {
    const unit = {
      events: ["PreToolUse"],
      providers: [...TARGET_NAMES],
      run: { command: "node ./check.js" },
      ...Object.fromEntries(
        TARGET_NAMES.map((target) => [target, { match: "Bash" }])
      ),
    };
    expect(validateAdaptiveHookUnitSource(unit).diagnostics).toEqual([]);
    for (const target of TARGET_NAMES) {
      const unscoped = { ...unit, providers: TARGET_NAMES.filter((name) => name !== target) };
      expect(validateAdaptiveHookUnitSource(unscoped).diagnostics.map((item) => item.code)).toEqual([
        "schema/adaptive-hook/provider-override-provider",
      ]);
    }
  });

  it("rejects every standards-selection config surface", () => {
    expect(
      validateWorkspaceConfig({ compile: { targets: [] } }).diagnostics
    ).toEqual([]);
    for (const agents of [true, false, {}, { instructions: false }]) {
      expect(
        validateWorkspaceConfig({ compile: { agents } }).diagnostics.map(
          (item) => item.code
        )
      ).toContain("schema/workspace-config/compile-key");
    }
    expect(
      validateWorkspaceConfig({ agents: {} }).diagnostics.map(
        (item) => item.code
      )
    ).toContain("schema/workspace-config/key");
    expect(
      validatePluginConfig({ agents: {} }).diagnostics.map((item) => item.code)
    ).toContain("schema/plugin-config/key");
  });

  it("keeps Agent Skills compatibility authored and validates its standard bounds", () => {
    expect(
      validateSkillFrontmatter({
        compatibility: "Requires a checked-out repository.",
        description: "A compatible skill.",
        allowed_tools: { agents: ["Read", "Search"] },
        supports: ["bun >=1.0.0"],
      }).diagnostics
    ).toEqual([]);

    expect(
      validateSkillFrontmatter({
        compatibility: "",
        description: "A compatible skill.",
      }).diagnostics.map((item) => item.code)
    ).toContain("schema/skill-frontmatter/compatibility");
    expect(
      validateSkillFrontmatter({
        compatibility: "a".repeat(501),
        description: "A compatible skill.",
      }).diagnostics.map((item) => item.code)
    ).toContain("schema/skill-frontmatter/compatibility");
    expect(
      validateSkillFrontmatter({
        compatibility: "😀".repeat(500),
        description: "A compatible skill.",
      }).diagnostics
    ).toEqual([]);
    expect(
      validateSkillFrontmatter({
        compatibility: "😀".repeat(501),
        description: "A compatible skill.",
      }).diagnostics.map((item) => item.code)
    ).toContain("schema/skill-frontmatter/compatibility");
  });

  it("exports stable contract descriptors", () => {
    expect(SKILLSET_SCHEMA_VERSION).toBe("0.1.0");
    expect(RENDERED_METADATA_SCHEMA_KEY).toBe("skillset.schema");
    expect(RENDERED_METADATA_SCHEMA_VERSION).toBe("1");
    expect(RETIRED_RENDERED_SKILL_METADATA_KEYS).toEqual(["generated"]);
    expect(RENDERED_SKILL_METADATA_RESERVED_KEYS).toEqual([
      "generated",
      "version",
      "skillset.schema",
    ]);
    expect(skillsetSchemaContracts.map((contract) => contract.id)).toEqual([
      "workspace-config",
      "plugin-config",
      "source-metadata",
      "skill-frontmatter",
      "agent-frontmatter",
      "rule-frontmatter",
      "hook",
      "adaptive-hook",
      "change-entry",
      "test-declaration",
      "skill-eval",
    ]);
    expect(workspaceConfigContract.schema.$id).toBe(
      "https://raw.githubusercontent.com/outfitter-dev/skillset/main/docs/reference/schemas/0.1.0/workspace-config.schema.json"
    );
    expect(pluginConfigContract.schema.$id).toBe(
      "https://raw.githubusercontent.com/outfitter-dev/skillset/main/docs/reference/schemas/0.1.0/plugin-config.schema.json"
    );
    expect(adaptiveHookContract.schema.$id).toBe(
      "https://raw.githubusercontent.com/outfitter-dev/skillset/main/docs/reference/schemas/0.1.0/adaptive-hook.schema.json"
    );
  });

  it("derives deterministic JSON Schema artifacts", () => {
    const artifacts = deriveSkillsetJsonSchemaArtifacts();
    expect(artifacts.map((artifact) => artifact.path)).toEqual([
      "docs/reference/schemas/0.1.0/skillset.schema.json",
      "docs/reference/schemas/0.1.0/workspace-config.schema.json",
      "docs/reference/schemas/0.1.0/plugin-config.schema.json",
      "docs/reference/schemas/0.1.0/source-metadata.schema.json",
      "docs/reference/schemas/0.1.0/skill-frontmatter.schema.json",
      "docs/reference/schemas/0.1.0/agent-frontmatter.schema.json",
      "docs/reference/schemas/0.1.0/rule-frontmatter.schema.json",
      "docs/reference/schemas/0.1.0/hook.schema.json",
      "docs/reference/schemas/0.1.0/adaptive-hook.schema.json",
      "docs/reference/schemas/0.1.0/change-entry.schema.json",
      "docs/reference/schemas/0.1.0/test-declaration.schema.json",
      "docs/reference/schemas/0.1.0/skill-eval.schema.json",
      "docs/reference/schemas/0.1.0/lint-policy.schema.json",
      "docs/reference/schemas/0.1.0/lint-package.schema.json",
      "docs/reference/schemas/0.1.0/activation-inspection.schema.json",
      "docs/reference/schemas/0.1.0/activation-proof-receipt.schema.json",
      "docs/reference/schemas/0.1.0/cli-result.schema.json",
      "docs/reference/schemas/0.1.0/cli-event.schema.json",
      "docs/reference/schemas/0.1.0/report.schema.json",
      "docs/reference/schemas/0.1.0/migration-state.schema.json",
    ]);

    const combined = artifacts[0]?.schema;
    expect(combined).toMatchObject({
      $id: "https://raw.githubusercontent.com/outfitter-dev/skillset/main/docs/reference/schemas/0.1.0/skillset.schema.json",
      $schema: "https://json-schema.org/draft/2020-12/schema",
      title: "Skillset Source Contracts",
    });
    expect(combined?.oneOf).toEqual([
      { $ref: "#/$defs/workspace-config" },
      { $ref: "#/$defs/source-metadata" },
      { $ref: "#/$defs/skill-frontmatter" },
      { $ref: "#/$defs/agent-frontmatter" },
      { $ref: "#/$defs/rule-frontmatter" },
      { $ref: "#/$defs/skill-eval" },
      { $ref: "#/$defs/hook" },
      { $ref: "#/$defs/adaptive-hook" },
      { $ref: "#/$defs/change-entry" },
      { $ref: "#/$defs/test-declaration" },
    ]);
    expect(combined?.oneOf).not.toContainEqual({
      $ref: "#/$defs/plugin-config",
    });
    const defs = combined?.$defs as Record<string, Record<string, unknown>>;
    expect(Object.keys(defs).sort()).toEqual([
      "adaptive-hook",
      "agent-frontmatter",
      "change-entry",
      "hook",
      "plugin-config",
      "rule-frontmatter",
      "skill-eval",
      "skill-frontmatter",
      "source-metadata",
      "test-declaration",
      "workspace-config",
    ]);
    expect(defs["workspace-config"]).not.toHaveProperty("$id");
    expect(defs["workspace-config"]).not.toHaveProperty("$schema");
  });

  it("derives maximal examples that validate against structural contracts", () => {
    const examples = deriveSkillsetExampleArtifacts();
    expect(examples.map((example) => example.path)).toEqual([
      "docs/reference/examples/report-adoption-manifest-roundtrip.json",
      "docs/reference/examples/report-import-normalizations.json",
      "docs/reference/examples/migration-state.json",
      "docs/reference/examples/report.json",
      "docs/reference/examples/workspace-config.yaml",
      "docs/reference/examples/plugin-config.yaml",
      "docs/reference/examples/source-metadata.yaml",
      "docs/reference/examples/skill-frontmatter.yaml",
      "docs/reference/examples/agent-frontmatter.yaml",
      "docs/reference/examples/rule-frontmatter.yaml",
      "docs/reference/examples/hook.yaml",
      "docs/reference/examples/adaptive-hook.yaml",
      "docs/reference/examples/change-entry.yaml",
      "docs/reference/examples/skill-eval.json",
      "docs/reference/examples/test-declaration.yaml",
    ]);

    const byId = Object.fromEntries(
      examples.map((example) => [example.contractId, example.value])
    );
    expect(
      validateWorkspaceConfig(byId["workspace-config"]).diagnostics
    ).toEqual([]);
    expect(validatePluginConfig(byId["plugin-config"]).diagnostics).toEqual([]);
    expect(validateSourceMetadata(byId["source-metadata"]).diagnostics).toEqual(
      []
    );
    expect(
      validateSkillFrontmatter(byId["skill-frontmatter"]).diagnostics
    ).toEqual([]);
    expect(
      validateAgentFrontmatter(byId["agent-frontmatter"]).diagnostics
    ).toEqual([]);
    expect(
      validateRuleFrontmatter(byId["rule-frontmatter"])
        .diagnostics
    ).toEqual([]);
    expect(validateHookDefinitionSource(byId.hook).diagnostics).toEqual([]);
    expect(
      validateAdaptiveHookUnitSource(byId["adaptive-hook"]).diagnostics
    ).toEqual([]);
    expect(
      validateChangeEntryFrontmatter(byId["change-entry"]).diagnostics
    ).toEqual([]);
    expect(validateSkillEval(byId["skill-eval"]).diagnostics).toEqual([]);
    expect(
      validateSkillEval({
        skill_name: "demo",
        evals: [
          {
            expected_output: "Ungraded.",
            id: 1,
            prompt: "Try the skill.",
            skillset: {
              claims: [{ capability: "mcp-server", subject: "github" }],
            },
          },
        ],
      }).diagnostics
    ).toContainEqual({
      code: "schema/skill-eval/skillset-key",
      message: "unsupported key claims",
      path: "$.evals[0].skillset.claims",
    });
  });

  it("keeps skill-creator eval documents compatible while validating Skillset extensions", () => {
    expect(
      validateSkillEval(
        {
          skill_name: "csv-analyzer",
          evals: [
            {
              expected_output: "A clean summary.",
              expectations: [],
              files: ["evals/files/brief.txt", "evals/files/brief.txt"],
              id: 1,
              prompt: "Summarize the CSV.",
            },
          ],
        },
        "$",
        {
          files: new Set(["evals/files/brief.txt"]),
        }
      ).diagnostics
    ).toEqual([]);

    expect(
      validateSkillEval({
        skill_name: "csv-analyzer",
        evals: [
          {
            expected_output: "A clean summary.",
            id: 1,
            prompt: "Summarize the CSV.",
            skillset: { targets: ["claude", "claude"] },
          },
        ],
      }).diagnostics
    ).toEqual([
      {
        code: "schema/skill-eval/targets",
        message: "eval targets must be unique",
        path: "$.evals[0].skillset.targets",
      },
    ]);

    expect(
      validateSkillEval(
        {
          skill_name: "demo",
          unexpected: true,
          evals: [
            {
              expected_output: "First.",
              id: 1,
              prompt: "First.",
              target: "claude",
            },
            {
              expected_output: "Second.",
              files: [
                "evals/files/missing.txt",
                "../outside.txt",
                "\\brief.txt",
                "\\\\server\\share\\brief.txt",
              ],
              id: 1,
              prompt: "Second.",
              skillset: { targets: ["codex"] },
            },
          ],
        },
        "$",
        {
          files: new Set(["evals/files/present.txt"]),
          skillName: "other",
          targets: ["claude"],
        }
      ).diagnostics
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "schema/skill-eval/key",
          path: "$.unexpected",
        }),
        expect.objectContaining({
          code: "schema/skill-eval/eval-key",
          path: "$.evals[0].target",
        }),
        expect.objectContaining({
          code: "schema/skill-eval/id-duplicate",
          path: "$.evals[1].id",
        }),
        expect.objectContaining({
          code: "schema/skill-eval/file-missing",
          path: "$.evals[1].files[0]",
        }),
        expect.objectContaining({
          code: "schema/skill-eval/file-path",
          path: "$.evals[1].files[1]",
        }),
        expect.objectContaining({
          code: "schema/skill-eval/file-path",
          path: "$.evals[1].files[2]",
        }),
        expect.objectContaining({
          code: "schema/skill-eval/file-path",
          path: "$.evals[1].files[3]",
        }),
        expect.objectContaining({
          code: "schema/skill-eval/target-unavailable",
          path: "$.evals[1].skillset.targets",
        }),
        expect.objectContaining({
          code: "schema/skill-eval/skill-name",
          path: "$.skill_name",
        }),
      ])
    );
    expect(skillEvalContract.schema.required).toEqual(["skill_name", "evals"]);
  });

  it("keeps descriptors aligned with active workspace and change contracts", () => {
    const workspaceProperties = workspaceConfigContract.schema
      .properties as Record<string, unknown>;
    expect(Object.keys(workspaceProperties).sort()).toEqual([
      "changes",
      "claude",
      "codex",
      "compile",
      "cursor",
      "defaults",
      "dependencies",
      "distributions",
      "drafts",
      "internal_marker",
      "marketplaces",
      "plugins",
      "skillset",
      "supports",
      "workspace",
    ]);

    const compile = workspaceProperties.compile as {
      properties: Record<string, unknown>;
    };
    expect(compile).toHaveProperty("additionalProperties", false);
    expect(compile.properties.agents).toBeUndefined();
    expect(compile.properties.unsupportedDestination).toEqual({
      enum: ["error", "warn", "skip", "force"],
      type: "string",
    });
    const fixedSkillOutputSelection = {
      anyOf: [
        { type: "boolean" },
        { items: { type: "string" }, type: "array" },
        {
          additionalProperties: true,
          not: { required: ["path"] },
          properties: {
            enabled: { type: "boolean" },
            include: { items: { type: "string" }, type: "array" },
          },
          type: "object",
        },
      ],
    };
    expect(workspaceProperties.claude).toEqual({
      anyOf: [
        { type: "boolean" },
        {
          additionalProperties: true,
          not: { anyOf: [{ required: ["bundle"] }, { required: ["opaque"] }] },
          properties: {
            defaults: {
              additionalProperties: false,
              properties: {
                agents: {},
                plugins: {},
                rules: {},
                skills: {},
              },
              type: "object",
            },
            skills: fixedSkillOutputSelection,
          },
          type: "object",
        },
      ],
    });
    expect(workspaceProperties.codex).toEqual(workspaceProperties.claude);
    expect(workspaceProperties.cursor).toEqual(workspaceProperties.claude);

    const sourceMetadataProperties = sourceMetadataContract.schema
      .properties as Record<string, unknown>;
    expect(sourceMetadataProperties.schema).toEqual({
      const: 1,
      type: "integer",
    });
    expect(sourceMetadataProperties.license).toEqual({
      enum: [
        "Apache-2.0",
        "BSD-2-Clause",
        "BSD-3-Clause",
        "ISC",
        "MIT",
        "MPL-2.0",
        "none",
      ],
      type: "string",
    });
    expect(Object.keys(sourceMetadataProperties).sort()).toEqual([
      "author",
      "category",
      "description",
      "homepage",
      "keywords",
      "license",
      "listing",
      "manifest",
      "marketplace",
      "name",
      "origin",
      "outputs",
      "owner",
      "preprocess",
      "presentation",
      "repository",
      "schema",
      "strict",
      "summary",
      "title",
      "unresolved_frontmatter",
      "version",
    ]);
    const listing = sourceMetadataProperties.listing as {
      additionalProperties: boolean;
      properties: Record<string, unknown>;
    };
    expect(listing.additionalProperties).toBe(false);
    expect(Object.keys(listing.properties).sort()).toEqual([
      "capabilities",
      "category",
      "color",
      "composer_icon",
      "default_prompt",
      "description",
      "display_name",
      "keywords",
      "logo",
      "logo_dark",
      "privacy_policy_url",
      "screenshots",
      "summary",
      "terms_of_service_url",
      "website_url",
    ]);

    const supports = workspaceProperties.supports as {
      anyOf: Array<Record<string, unknown>>;
    };
    const marketplaces = workspaceProperties.marketplaces as Record<
      string,
      unknown
    >;
    expect(marketplaces).toMatchObject({
      propertyNames: { pattern: "^[a-z0-9][a-z0-9._-]*$" },
      type: "object",
    });
    const objectSupports = supports.anyOf.find(
      (variant) => variant.type === "object"
    );
    expect(objectSupports).toMatchObject({
      additionalProperties: false,
      required: ["packages"],
    });
    const origin = sourceMetadataProperties.origin as Record<string, unknown>;
    expect(origin).toMatchObject({
      additionalProperties: false,
      dependentRequired: { ref: ["repo"], repo: ["ref"] },
      required: ["path"],
    });

    expect(skillFrontmatterContract.schema).toHaveProperty(
      "additionalProperties",
      true
    );
    expect(agentFrontmatterContract.schema).toHaveProperty(
      "additionalProperties",
      false
    );
    expect(ruleFrontmatterContract.schema).toHaveProperty(
      "additionalProperties",
      true
    );

    const changeProperties = changeEntryContract.schema.properties as Record<
      string,
      unknown
    >;
    expect(Object.keys(changeProperties).sort()).toEqual([
      "bump",
      "evidence",
      "external",
      "group",
      "id",
      "ignored",
      "scope",
      "scopes",
    ]);
    expect(changeEntryContract.schema.required).toEqual(["bump"]);
    expect(changeEntryContract.schema.anyOf).toEqual([
      { required: ["scope"] },
      { required: ["scopes"] },
    ]);
    expect(changeProperties.scope).toEqual({ minLength: 1, type: "string" });
    expect(changeProperties.scopes).toEqual({
      items: { minLength: 1, type: "string" },
      type: "array",
    });
    expect(changeProperties.group).toMatchObject({
      anyOf: [{ minLength: 1, type: "string" }, { required: ["id"] }],
    });
  });

  it("rejects configurable provider skill roots in structural contracts", () => {
    const validateWorkspace = new Ajv2020({ allErrors: true, strict: false }).compile(
      workspaceConfigContract.schema
    );
    const validatePlugin = new Ajv2020({ allErrors: true, strict: false }).compile(
      pluginConfigContract.schema
    );
    const validateSource = new Ajv2020({ allErrors: true, strict: false }).compile(
      sourceMetadataContract.schema
    );

    for (const target of ["claude", "codex", "cursor"] as const) {
      expect(validateWorkspace({ [target]: { skills: { path: `generated/${target}/skills` } } })).toBe(false);
      expect(validatePlugin({ [target]: { skills: { path: `generated/${target}/skills` } } })).toBe(false);
      expect(
        validateSource({ outputs: { skills: { [target]: `generated/${target}/skills` } } })
      ).toBe(false);
    }

    const retainedSelection = {
      codex: {
        providerNative: { retained: true },
        skills: { enabled: true, include: ["review"] },
      },
    };
    expect(validateWorkspace(retainedSelection)).toBe(true);
    expect(validatePlugin(retainedSelection)).toBe(true);
    expect(validateSource({ outputs: { plugins: { codex: "generated/codex/plugins" } } })).toBe(true);
  });

  it("validates adaptive hook unit source", () => {
    expect(
      validateAdaptiveHookUnitSource({
        events: ["PreToolUse"],
        match: { tool: ["Bash"] },
        providers: ["claude", "codex"],
        context: {
          env: ["provider", "hook.event", "session.id"],
          strategy: "inline",
        },
        run: {
          args: ["--check"],
          env: { HOOK: "shell-policy" },
          script: "./check.js",
        },
        status: "Checking command",
      }).diagnostics
    ).toEqual([]);

    expect(
      validateAdaptiveHookUnitSource({
        claude: {
          context: null,
          events: ["PreToolUse"],
          match: null,
          run: { command: "echo claude" },
        },
        events: ["SessionStart"],
        providers: ["claude"],
        run: { command: "echo base" },
      }).diagnostics
    ).toEqual([]);

    expect(
      validateAdaptiveHookUnitSource({
        claude: {
          description: "not an override field",
          events: [],
          match: 1,
          run: { env: { INVALID: 1 } },
        },
        events: ["SessionStart"],
        providers: ["codex"],
        run: { command: "echo base" },
      }).diagnostics.map((diagnostic) => diagnostic.code)
    ).toEqual(
      expect.arrayContaining([
        "schema/adaptive-hook/provider-override-key",
        "schema/adaptive-hook/provider-override-provider",
        "schema/adaptive-hook/events",
        "schema/adaptive-hook/match",
        "schema/adaptive-hook/run-env",
        "schema/adaptive-hook/run-handler",
      ])
    );

    expect(
      validateAdaptiveHookUnitSource({
        events: ["PreToolUse", "PreToolUse", ""],
        providers: ["claude", "bad", "claude"],
        context: {
          env: ["provider", "unknown", "provider"],
          strategy: "later",
        },
        run: {
          args: ["ok", 1],
          command: "",
          cwd: "../outside",
          env: { OK: 1 },
          script: "/tmp/check.js",
        },
      }).diagnostics.map((diagnostic) => diagnostic.code)
    ).toEqual(
      expect.arrayContaining([
        "schema/adaptive-hook/events",
        "schema/adaptive-hook/events-duplicate",
        "schema/adaptive-hook/providers",
        "schema/adaptive-hook/providers-duplicate",
        "schema/adaptive-hook/context-strategy",
        "schema/adaptive-hook/context-env",
        "schema/adaptive-hook/context-env-duplicate",
        "schema/adaptive-hook/run-args",
        "schema/adaptive-hook/run-command",
        "schema/adaptive-hook/run-env",
        "schema/adaptive-hook/path",
        "schema/adaptive-hook/runtime-path-proof",
      ])
    );
  });

  it("validates reusable adaptive hook attachments", () => {
    expect(
      validateHookAttachmentsSource({
        auto: [{ hook: "shell-policy", providers: ["claude", "codex"] }],
      }).diagnostics
    ).toEqual([]);
    expect(
      validateHookAttachmentsSource({
        auto: [{ hook: "", providers: ["bad"] }],
      }).diagnostics.map((diagnostic) => diagnostic.code)
    ).toEqual(["schema/hook-attachments", "schema/hook-attachments"]);
  });

  it("validates workspace config structure", () => {
    const maximumCacheKey = "a".repeat(WORKSPACE_ID_MAX_LENGTH);
    const valid = validateWorkspaceConfig({
      compile: {
        build: "updated",
        features: { promptArguments: true },
        skillset: { metadata: false },
        targets: ["claude", "codex"],
        unsupportedDestination: "error",
      },
      claude: true,
      codex: { plugins: { path: "generated/codex" } },
      skillset: {
        author: { name: "Outfitter" },
        category: "Developer Tools",
        license: "MIT",
        marketplace: { name: "demo-market" },
        name: "demo",
        owner: { name: "Outfitter" },
        presentation: {
          capabilities: ["Read", "Write"],
        },
        schema: 1,
        strict: true,
        summary: "Demo workspace.",
        title: "Demo",
        version: "0.1.0",
      },
      supports: {
        packages: [
          "@acme/docs-cli >=2.4.0 <3.0.0",
          {
            name: "@acme/api",
            onMismatch: "warn",
            range: "^1.0.0",
            source: "repo:package.json",
          },
        ],
      },
      workspace: { cacheKey: maximumCacheKey, nativeAgents: true },
    });

    expect(valid).toEqual({ diagnostics: [], ok: true });
  });

  it("requires nativeAgents to be true when the workspace mode is declared", () => {
    for (const nativeAgents of [false, "true", 1, null]) {
      expect(validateWorkspaceConfig({ workspace: { nativeAgents } }).ok).toBe(false);
    }
    expect(validateWorkspaceConfig({ workspace: { nativeAgents: true } }).ok).toBe(true);
  });

  it("rejects workspace cache keys beyond the shared identity boundary", () => {
    expect(
      validateWorkspaceConfig({
        workspace: { cacheKey: "a".repeat(WORKSPACE_ID_MAX_LENGTH + 1) },
      }).diagnostics
    ).toContainEqual({
      code: "schema/workspace-config/cache-key",
      message: "workspace.cacheKey must be a lowercase repo cache key",
      path: "$.workspace.cacheKey",
    });
  });

  it("owns distinct root, split workspace, source manifest, and plugin key contracts", () => {
    expect(SINGLE_FILE_ROOT_CONFIG_KEYS).toEqual([
      "changes",
      "claude",
      "codex",
      "cursor",
      "defaults",
      "dependencies",
      "skillset",
      "supports",
      "compile",
      "drafts",
      "distributions",
      "internal_marker",
      "marketplaces",
      "plugins",
      "workspace",
    ]);
    expect(SPLIT_WORKSPACE_CONFIG_KEYS).toEqual([
      "changes",
      "claude",
      "codex",
      "cursor",
      "compile",
      "defaults",
      "dependencies",
      "distributions",
      "marketplaces",
      "workspace",
    ]);
    expect(ROOT_SOURCE_MANIFEST_KEYS).toEqual([
      "dependencies",
      "skillset",
      "supports",
    ]);
    expect(PLUGIN_CONFIG_KEYS).toEqual([
      "changes",
      "claude",
      "codex",
      "cursor",
      "defaults",
      "dependencies",
      "skillset",
      "supports",
      "bin",
      "drafts",
      "hooks",
      "mcp",
    ]);

    expect(
      validateSingleFileRootConfig({
        compile: { targets: ["cursor"] },
        skillset: { name: "root" },
        supports: ["bun >=1.0.0"],
      }).diagnostics
    ).toEqual([]);
    expect(
      validateSplitWorkspaceConfig({ skillset: { name: "wrong-context" } })
        .diagnostics
    ).toContainEqual({
      code: "schema/split-workspace-config/key",
      message: "unsupported key skillset",
      path: "$.skillset",
    });
    expect(
      validateRootSourceManifest({ skillset: { name: "root" }, supports: [] })
        .diagnostics
    ).toEqual([]);
    expect(
      validateRootSourceManifest({ compile: { targets: ["claude"] } })
        .diagnostics
    ).toContainEqual({
      code: "schema/root-source-manifest/key",
      message: "unsupported key compile",
      path: "$.compile",
    });
    expect(
      validatePluginConfig({
        bin: true,
        hooks: { Stop: ["shell-policy"] },
        mcp: true,
        skillset: { name: "demo" },
      }).diagnostics
    ).toEqual([]);
    for (const key of ["bin", "mcp"] as const) {
      for (const value of [
        true,
        false,
        { source: "repo:features/demo" },
      ] as const) {
        expect(validatePluginConfig({ [key]: value }).diagnostics).toEqual([]);
      }
      for (const value of ["invalid", 1, [], null] as const) {
        expect(
          validatePluginConfig({ [key]: value }).diagnostics
        ).toContainEqual({
          code: `schema/plugin-config/${key}`,
          message: `$.${key} must be true, false, or an object`,
          path: `$.${key}`,
        });
      }
    }
    expect(validatePluginConfig({ compile: {} }).diagnostics).toContainEqual({
      code: "schema/plugin-config/key",
      message: "unsupported key compile",
      path: "$.compile",
    });
  });

  it("validates the root plugin graph and configured draft selectors", () => {
    expect(
      validateSingleFileRootConfig({
        compile: { instruction_front_page: "repo-root" },
        drafts: ["skill:standalone", "plugin.demo.skill:future"],
        internal_marker: false,
        plugins: {
          internal_use: {
            drafts: { demo: ["future"] },
            plugins: ["demo", "!excluded"],
            skills: { demo: ["review", "!proofread"] },
          },
          output: {
            path: "plugins/[name]",
            codex: { combine: true, name: "combined", path: "dist/[name]" },
          },
        },
      }).diagnostics
    ).toEqual([]);
    for (const draftPolicy of ["only", "override"] as const) {
      expect(
        validateSingleFileRootConfig({
          plugins: { internal_use: { drafts: { demo: draftPolicy } } },
        }).diagnostics
      ).toEqual([]);
    }
    for (const internal_use of [
      { plugins: "only" },
      { skills: { demo: "override" } },
      { drafts: { demo: "side-by-side" } },
    ]) {
      expect(
        validateSingleFileRootConfig({ plugins: { internal_use } }).ok
      ).toBe(false);
    }
    expect(
      validatePluginConfig({ drafts: ["skill:future"] }).diagnostics
    ).toEqual([]);

    for (const selector of [
      "config:root",
      "plugin:demo",
      "rule:rules/review",
      "plugin.demo.feature:commands/review",
    ]) {
      expect(
        validateSingleFileRootConfig({ drafts: [selector] }).diagnostics
      ).toContainEqual({
        code: "schema/single-file-root-config/drafts",
        message: "drafts entries must select skills in the current config scope",
        path: "$.drafts[0]",
      });
    }
    for (const selector of [
      "plugin.demo.skill:future",
      "agent:reviewer",
      "plugin.demo.companion:assets/logo.svg",
    ]) {
      expect(validatePluginConfig({ drafts: [selector] }).diagnostics).toContainEqual({
        code: "schema/plugin-config/drafts",
        message: "drafts entries must select skills in the current config scope",
        path: "$.drafts[0]",
      });
    }

    for (const output of [
      { combine: true },
      { name: "combined" },
      { path: "{{name}}" },
      { path: "$PROJECT_ROOT" },
      { path: "plugins/[name]/[name]" },
      { path: "../plugins/[name]" },
    ]) {
      expect(validateSingleFileRootConfig({ plugins: { output } }).ok).toBe(
        false
      );
    }
    expect(
      validateSingleFileRootConfig({
        compile: { instruction_front_page: "elsewhere" },
      }).diagnostics
    ).toContainEqual({
      code: "schema/single-file-root-config/instruction-front-page",
      message:
        "compile.instruction_front_page must be one of claude-dir, repo-root",
      path: "$.compile.instruction_front_page",
    });
    expect(
      validateSingleFileRootConfig({
        compile: { session_start_hook: "sometimes" },
      }).diagnostics
    ).toContainEqual({
      code: "schema/single-file-root-config/session-start-hook",
      message: "compile.session_start_hook must be one of auto, off, on",
      path: "$.compile.session_start_hook",
    });
  });

  it("validates per-plugin claude bundle destinations", () => {
    expect(pluginConfigContract.schema).toMatchObject({
      properties: {
        claude: {
          anyOf: [
            { type: "boolean" },
            {
              properties: {
                bundle: {
                  additionalProperties: false,
                  required: ["path"],
                },
              },
              type: "object",
            },
          ],
        },
        codex: {
          anyOf: [
            { type: "boolean" },
            { not: { required: ["bundle"] }, type: "object" },
          ],
        },
        cursor: {
          anyOf: [
            { type: "boolean" },
            { not: { required: ["bundle"] }, type: "object" },
          ],
        },
      },
    });
    const pluginProperties = pluginConfigContract.schema.properties as unknown as Record<
      string,
      {
        readonly anyOf: readonly {
          readonly properties?: {
            readonly bundle?: {
              readonly properties?: {
                readonly path?: { readonly pattern?: string };
              };
            };
          };
        }[];
      }
    >;
    const bundlePathPattern = pluginProperties.claude?.anyOf.find(
      (candidate) => candidate.properties?.bundle !== undefined
    )?.properties?.bundle?.properties?.path?.pattern;
    expect(bundlePathPattern).toBeString();
    const bundlePathRegExp = new RegExp(bundlePathPattern ?? "");
    expect(bundlePathRegExp.test("plugin")).toBe(true);
    expect(bundlePathRegExp.test("plugin bundles/trails")).toBe(true);
    expect(bundlePathRegExp.test("dist/marketplace/plugins/example")).toBe(true);

    expect(
      validatePluginConfig({ claude: { bundle: { path: "plugin" } } })
        .diagnostics
    ).toEqual([]);
    expect(
      validatePluginConfig({ claude: { bundle: { path: "dist/plugin" } } })
        .diagnostics
    ).toEqual([]);

    for (const path of [
      "",
      ".",
      "..",
      "../plugin",
      "plugin/../other",
      "/plugin",
      "C:/plugin",
      "plugin\\nested",
      "plugin/",
      " ../outside",
      " /absolute",
      " C:/absolute",
      ".. ",
      "plugin/.. ",
      " plugin",
      "plugin ",
      "\t../outside",
      "plugin\n",
    ] as const) {
      expect(bundlePathRegExp.test(path)).toBe(false);
      expect(
        validatePluginConfig({ claude: { bundle: { path } } }).diagnostics
      ).toContainEqual({
        code: "schema/plugin-config/bundle",
        message:
          "$.claude.bundle.path must be a workspace-relative directory path using forward slashes without traversal",
        path: "$.claude.bundle.path",
      });
    }

    expect(
      validatePluginConfig({ claude: { bundle: "plugin" } }).diagnostics
    ).toContainEqual({
      code: "schema/plugin-config/bundle",
      message: "$.claude.bundle must be an object",
      path: "$.claude.bundle",
    });
    expect(
      validatePluginConfig({
        claude: { bundle: { path: "plugin", target: "claude" } },
      }).diagnostics
    ).toContainEqual({
      code: "schema/plugin-config/bundle",
      message: "unsupported key target",
      path: "$.claude.bundle.target",
    });
    expect(
      validatePluginConfig({ codex: { bundle: { path: "plugin" } } })
        .diagnostics
    ).toContainEqual({
      code: "schema/plugin-config/bundle",
      message:
        "$.codex.bundle is not supported; bundle destinations are only available for the claude target",
      path: "$.codex.bundle",
    });
    expect(
      validateWorkspaceConfig({ claude: { bundle: { path: "plugin" } } })
        .diagnostics
    ).toContainEqual({
      code: "schema/workspace-config/bundle",
      message: "$.claude.bundle is only supported in a plugin skillset.yaml",
      path: "$.claude.bundle",
    });
  });

  it("validates declared runtime test structure", () => {
    expect(
      validateTestDeclaration({
        activation: [
          {
            expect: { skill: "demo" },
            prompt: "Inspect demo.",
            runtime: {
              claims: [{ capability: "mcp-server", subject: "github" }],
              expect: { contains: "demo" },
              timeoutMs: 30_000,
            },
            targets: ["codex"],
          },
        ],
        checks: { projection: true },
      }).diagnostics
    ).toEqual([]);
    expect(
      validateTestDeclaration({
        activation: [
          {
            expect: { skill: "demo" },
            promptFile: "../outside.md",
            runtime: { expect: {}, timeoutMs: 0 },
          },
        ],
        checks: { projection: true },
      }).diagnostics.map((diagnostic) => diagnostic.code)
    ).toEqual([
      "schema/test-declaration/prompt-file",
      "schema/test-declaration/runtime-expect",
      "schema/test-declaration/runtime-timeout",
    ]);
    expect(
      validateTestDeclaration({
        activation: [
          {
            expect: { skill: "demo" },
            prompt: "Inspect demo.",
            runtime: {
              claims: [
                { capability: "mcp-server", subject: " github " },
                { capability: "mcp-server", subject: "github" },
              ],
              expect: { contains: "demo" },
            },
          },
        ],
        checks: { projection: true },
      }).diagnostics.map((diagnostic) => diagnostic.code)
    ).toContain("schema/test-declaration/runtime-claims-duplicate");
    expect(
      validateTestDeclaration({
        checks: { projection: true },
        output: { kind: "isolated" },
      }).diagnostics
    ).toContainEqual({
      code: "schema/test-declaration/key",
      message: "unsupported key output",
      path: "$.output",
    });
  });

  it("reports invalid workspace config structure without raw schema noise", () => {
    const invalid = validateWorkspaceConfig({
      compile: {
        build: "recent",
        features: { promptArguments: "yes" },
        session_start_hook: "sometimes",
        targets: ["claude", "claude", "gemini"],
        unsupportedDestination: "loudly",
      },
      targets: ["claude"],
      tests: true,
      workspace: { cacheKey: "Bad Key" },
    });

    expect(invalid.ok).toBe(false);
    expect(invalid.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "schema/workspace-config/key"
    );
    expect(invalid.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "schema/workspace-config/targets"
    );
    expect(invalid.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "schema/workspace-config/compile-build"
    );
    expect(invalid.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "schema/workspace-config/session-start-hook"
    );
    expect(invalid.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "schema/workspace-config/unsupported-destination"
    );
    expect(invalid.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "schema/workspace-config/target-duplicate"
    );
    expect(invalid.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "schema/workspace-config/cache-key"
    );
    expect(
      validateWorkspaceConfig({ claude: "bad" }).diagnostics
    ).toContainEqual({
      code: "schema/workspace-config/target",
      message: "$.claude must be true, false, or an object",
      path: "$.claude",
    });
    expect(
      validateWorkspaceConfig({ compile: { unsupportedDestination: "skip" } })
        .diagnostics
    ).toEqual([]);
    for (const sessionStartHook of ["auto", "on", "off"] as const) {
      expect(
        validateWorkspaceConfig({
          compile: { session_start_hook: sessionStartHook },
        }).diagnostics
      ).toEqual([]);
    }
    expect(
      validateWorkspaceConfig({ supports: {} }).diagnostics
    ).toContainEqual({
      code: "schema/supports/packages",
      message: "supports.packages must be an array",
      path: "$.supports.packages",
    });
    expect(
      validateWorkspaceConfig({ supports: { tools: [] } }).diagnostics
    ).toContainEqual({
      code: "schema/supports/key",
      message: "unsupported key tools",
      path: "$.supports.tools",
    });
  });

  it("keeps marketplace repository and revision policy structurally safe", () => {
    expect(
      validateWorkspaceConfig({
        marketplaces: {
          outfitter: {
            plugins: [
              {
                plugin: "github",
                repo: "github:outfitter-dev/skillset",
                sha: "a".repeat(40),
              },
              {
                plugin: "https",
                ref: "release/1.0",
                repo: "https://git.example:8443/acme/plugin.git",
              },
              {
                plugin: "ssh",
                repo: "ssh://git@git.example/acme/plugin.git",
                version: "1.2.3",
              },
              {
                channel: "latest",
                plugin: "scp",
                repo: "git@git.example:acme/plugin.git",
              },
            ],
          },
        },
      }).diagnostics
    ).toEqual([]);

    const invalid = validateWorkspaceConfig({
      marketplaces: {
        outfitter: {
          plugins: [
            {
              channel: "nightly",
              plugin: "bad",
              ref: "../main",
              repo: "https://user:SENTINEL@git.example:443/acme/plugin.git",
              sha: "deadbeef",
              version: "next",
            },
          ],
        },
      },
    });
    expect(invalid.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(
      expect.arrayContaining([
        "schema/workspace-config/marketplace-plugin-channel",
        "schema/workspace-config/marketplace-plugin-policy",
        "schema/workspace-config/marketplace-plugin-ref",
        "schema/workspace-config/marketplace-plugin-repo",
        "schema/workspace-config/marketplace-plugin-sha",
        "schema/workspace-config/marketplace-plugin-version",
      ])
    );
  });

  it("accepts the closed Codex marketplace source, policy, and fallback contract", () => {
    expect(
      validateWorkspaceConfig({
        marketplaces: {
          outfitter: {
            plugins: [
              {
                codex: {
                  displayName: "Legacy Local",
                  interface: {
                    defaultPrompt: ["Review this repository"],
                    displayName: "Local",
                    logo: "./assets/logo.svg",
                  },
                  policy: {
                    authentication: "ON_USE",
                    installation: "INSTALLED_BY_DEFAULT",
                    products: [],
                  },
                  source: { path: "./plugins/local/chatgpt", source: "local" },
                },
                plugin: "local",
              },
              {
                codex: {
                  policy: { products: ["ATLAS", "CHATGPT", "CODEX"] },
                  source: "./plugins/string-local",
                },
                plugin: "string-local",
              },
              {
                codex: {
                  source: {
                    path: "./plugins/remote",
                    ref: "main",
                    sha: "a".repeat(40),
                    source: "url",
                    url: "file:///tmp/remote.git",
                  },
                },
                plugin: "remote",
              },
              {
                codex: {
                  source: {
                    source: "url",
                    url: "/tmp/absolute.git",
                  },
                },
                plugin: "absolute",
              },
              {
                codex: {
                  source: {
                    path: "./plugins/subdir",
                    source: "git-subdir",
                    url: "https://git.example/acme/plugins.git",
                  },
                },
                plugin: "subdir",
              },
              {
                codex: {
                  author: { name: "Acme" },
                  description: "Remote fallback metadata.",
                  homepage: "https://example.com/plugin",
                  keywords: ["agents"],
                  source: {
                    package: "@acme/plugin",
                    registry: "https://registry.npmjs.org",
                    source: "npm",
                    version: "next",
                  },
                  version: "1.2.3",
                },
                plugin: "npm",
              },
            ],
            targets: ["codex"],
          },
        },
      }).diagnostics
    ).toEqual([]);
  });

  it("keeps Codex marketplace JSON Schema and shared validation aligned", () => {
    const validateSchema = new Ajv2020({ allErrors: true, strict: false }).compile(
      workspaceConfigContract.schema
    );
    const workspace = (codex: Record<string, unknown>) => ({
      marketplaces: {
        outfitter: {
          plugins: [{ codex, plugin: "demo" }],
          targets: ["codex"],
        },
      },
    });
    const cases = [
      {
        config: workspace({ policy: { products: ["ATLAS", "CHATGPT", "CODEX"] } }),
        valid: true,
      },
      {
        config: workspace({ policy: { products: ["chatgpt", "CHATGPT"] } }),
        valid: false,
      },
      {
        config: workspace({
          source: {
            source: "git-subdir",
            url: "https://git.example/acme/plugins.git",
          },
        }),
        valid: false,
      },
      {
        config: workspace({ interface: { defaultPrompt: ["😀".repeat(128)] } }),
        valid: true,
      },
      {
        config: workspace({ interface: { defaultPrompt: ["😀".repeat(129)] } }),
        valid: false,
      },
    ] as const;

    for (const testCase of cases) {
      expect(validateWorkspaceConfig(testCase.config).ok).toBe(testCase.valid);
      expect(validateSchema(testCase.config)).toBe(testCase.valid);
    }
  });

  it("rejects ambiguous or unsafe Codex marketplace declarations", () => {
    const invalid = validateWorkspaceConfig({
      marketplaces: {
        first: {
          plugins: [
            {
              codex: {
                policy: { products: ["chatgpt", "chatgpt"] },
                source: {
                  path: "plugins/not-prefixed",
                  source: "git-subdir",
                  url: "https://SENTINEL@git.example/acme/plugin.git",
                },
                unknown: true,
              },
              plugin: "first",
            },
          ],
          targets: ["codex"],
        },
        second: {
          plugins: [{ plugin: "second" }],
          targets: ["codex"],
        },
      },
    });
    expect(invalid.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(
      expect.arrayContaining([
        "schema/workspace-config/codex-marketplace-count",
        "schema/workspace-config/codex-marketplace-plugin-key",
        "schema/workspace-config/codex-marketplace-products",
        "schema/workspace-config/codex-marketplace-source-path",
        "schema/workspace-config/codex-marketplace-source-url",
      ])
    );
    expect(JSON.stringify(invalid.diagnostics)).not.toContain("SENTINEL");

    const duplicateAndUnsafeNpm = validateWorkspaceConfig({
      marketplaces: {
        one: {
          plugins: [
            { plugin: "shared" },
            { id: "shared", plugin: "other" },
            {
              codex: {
                policy: { products: ["chatgpt", "CHATGPT"] },
                source: {
                  package: "@acme/plugin",
                  source: "npm",
                  version: "file:../payload",
                },
              },
              plugin: "npm",
            },
          ],
          targets: ["codex"],
        },
      },
    });
    expect(
      duplicateAndUnsafeNpm.diagnostics.map((diagnostic) => diagnostic.code)
    ).toEqual(
      expect.arrayContaining([
        "schema/workspace-config/marketplace-plugin-id-duplicate",
        "schema/workspace-config/codex-marketplace-products",
        "schema/workspace-config/codex-marketplace-source-version",
      ])
    );

    expect(
      validateWorkspaceConfig({
        marketplaces: {
          disjoint: {
            plugins: [
              { plugin: "shared", targets: ["claude"] },
              { id: "shared", plugin: "other", targets: ["codex"] },
            ],
          },
        },
      }).diagnostics.map((diagnostic) => diagnostic.code)
    ).not.toContain(
      "schema/workspace-config/marketplace-plugin-id-duplicate"
    );

    expect(
      validateWorkspaceConfig({
        marketplaces: {
          inherited: {
            plugins: [
              { plugin: "shared" },
              { id: "shared", plugin: "other", targets: ["codex"] },
            ],
            targets: ["claude", "codex"],
          },
        },
      }).diagnostics.map((diagnostic) => diagnostic.code)
    ).toContain("schema/workspace-config/marketplace-plugin-id-duplicate");

    expect(
      validateWorkspaceConfig({
        marketplaces: {
          one: {
            plugins: [
              {
                codex: {
                  source: {
                    source: "url",
                    unexpected: true,
                    url: "github:acme/plugin",
                  },
                },
                plugin: "one",
              },
            ],
            targets: ["codex"],
          },
        },
      }).diagnostics.map((diagnostic) => diagnostic.code)
    ).toContain("schema/workspace-config/codex-marketplace-source-key");
  });

  it("validates the declared portable manifest keys and keeps the block open", () => {
    expect(
      validateSourceMetadata({
        manifest: {
          category: "Developer Tools",
          displayName: "Demo",
          logo: "./assets/logo.svg",
          name: "demo",
          // Additional keys stay allowed: the portable manifest block carries
          // provider-agnostic material Skillset does not consume.
          publisher: "Outfitter",
          tags: ["docs", "agents"],
        },
      }).ok
    ).toBe(true);
    expect(
      validateSourceMetadata({
        manifest: {
          category: "",
          displayName: 1,
          logo: "",
          name: "",
          tags: ["docs", ""],
        },
      }).diagnostics.map((diagnostic) => diagnostic.code)
    ).toEqual([
      "schema/source-metadata/manifest-category",
      "schema/source-metadata/manifest-display-name",
      "schema/source-metadata/manifest-logo",
      "schema/source-metadata/manifest-name",
      "schema/source-metadata/manifest-tags",
    ]);
    expect(
      validateSourceMetadata({ manifest: "bad" }).diagnostics
    ).toContainEqual({
      code: "schema/source-metadata/manifest",
      message: "$.manifest must be an object",
      path: "$.manifest",
    });
  });

  it("validates shared source metadata and frontmatter", () => {
    expect(
      validateSourceMetadata({
        author: { name: "Outfitter" },
        category: "Developer Tools",
        homepage: "https://example.com",
        keywords: ["docs", "agents"],
        license: "Apache-2.0",
        listing: {
          capabilities: ["Read"],
          category: "Developer Tools",
          color: "#B06DFF",
          composer_icon: "./assets/composer.svg",
          default_prompt: ["Review this change."],
          description: "Long listing description.",
          display_name: "Demo",
          keywords: ["docs"],
          logo: "./assets/logo.svg",
          privacy_policy_url: "https://example.com/privacy",
          screenshots: ["./assets/screenshot.png"],
          summary: "Short listing summary.",
          terms_of_service_url: "https://example.com/terms",
          website_url: "https://example.com",
        },
        manifest: {},
        name: "demo",
        origin: { path: "skills/demo/SKILL.md" },
        outputs: {},
        owner: { name: "Outfitter" },
        presentation: { capabilities: ["Read"] },
        preprocess: false,
        repository: "https://github.com/example/demo",
        schema: 1,
        strict: true,
        summary: "Demo metadata.",
        title: "Demo",
        version: "1.0.0",
      }).ok
    ).toBe(true);
    expect(
      validateSourceMetadata({
        listing: {
          capabilities: ["Read", ""],
          displayName: "Legacy casing",
          display_name: "",
          website_url: "",
        },
      }).diagnostics.map((diagnostic) => diagnostic.code)
    ).toEqual(
      expect.arrayContaining([
        "schema/source-metadata/listing-key",
        "schema/source-metadata/listing-capabilities",
        "schema/source-metadata/listing-display-name",
        "schema/source-metadata/listing-website-url",
      ])
    );
    expect(
      validateSourceMetadata({ listing: "bad" }).diagnostics
    ).toContainEqual({
      code: "schema/source-metadata/listing",
      message: "listing must be an object",
      path: "$.listing",
    });
    expect(
      validateSourceMetadata({ schema: "schema@0.1.0" }).diagnostics
    ).toContainEqual({
      code: "schema/source-metadata/schema",
      message: "$.schema must be a positive integer",
      path: "$.schema",
    });
    expect(validateSourceMetadata({ schema: 0 }).diagnostics).toContainEqual({
      code: "schema/source-metadata/schema",
      message: "$.schema must be a positive integer",
      path: "$.schema",
    });
    expect(validateSourceMetadata({ schema: 2 }).diagnostics).toContainEqual({
      code: "schema/source-metadata/schema",
      message: "$.schema must be 1",
      path: "$.schema",
    });
    expect(validateSourceMetadata({ version: 1 }).diagnostics).toContainEqual({
      code: "schema/source-metadata/version",
      message: "$.version must be a semantic version string",
      path: "$.version",
    });
    expect(
      validateSourceMetadata({ license: "GPL-3.0-only" }).diagnostics
    ).toContainEqual({
      code: "schema/source-metadata/license",
      message:
        "$.license must be one of Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC, MIT, MPL-2.0, none",
      path: "$.license",
    });
    expect(
      validateSourceMetadata({
        origin: { path: "x", repo: "https://example.com/repo.git" },
      }).diagnostics
    ).toContainEqual({
      code: "schema/source-metadata/origin",
      message: "$.origin must set repo and ref together",
      path: "$.origin",
    });
    expect(
      validateSourceMetadata({
        author: 1,
        homepage: true,
        manifest: "bad",
        origin: { path: "" },
        owner: "bad",
        outputs: "bad",
        presentation: "bad",
        preprocess: "no",
        repository: 2,
        strict: "yes",
      }).diagnostics.map((diagnostic) => diagnostic.code)
    ).toEqual(
      expect.arrayContaining([
        "schema/source-metadata/author",
        "schema/source-metadata/homepage",
        "schema/source-metadata/manifest",
        "schema/source-metadata/origin",
        "schema/source-metadata/owner",
        "schema/source-metadata/outputs",
        "schema/source-metadata/presentation",
        "schema/source-metadata/preprocess",
        "schema/source-metadata/repository",
        "schema/source-metadata/strict",
      ])
    );
    expect(
      validateSourceMetadata({ author: { email: "team@example.com" } })
        .diagnostics
    ).toContainEqual({
      code: "schema/source-metadata/author-name",
      message: "$.author.name must be a non-empty string",
      path: "$.author.name",
    });
    expect(
      validateSourceMetadata({ owner: { email: "publisher@example.com" } })
        .diagnostics
    ).toContainEqual({
      code: "schema/source-metadata/owner-name",
      message: "$.owner.name must be a non-empty string",
      path: "$.owner.name",
    });
    expect(
      validateSourceMetadata({
        author: {
          contributor: "Example Contributor",
          email: "team@example.com",
          name: "Example Team",
          url: "https://example.com/team",
        },
      }).diagnostics
    ).toEqual([]);

    expect(
      validateSkillFrontmatter({
        allowed_tools: ["Read", "Write"],
        bin: false,
        dependencies: { plugins: ["plugin:base"] },
        description: "Demo skill.",
        hooks: {
          PreToolUse: ["shell-policy"],
          Stop: [
            {
              hook: "source-change-guard",
              match: { tool: ["Bash"] },
              providers: ["claude", "codex"],
              status: "Checking shell changes",
            },
          ],
          auto: ["session-metadata"],
        },
        implicit_invocation: true,
        mcp: { source: "repo:.mcp.json" },
        metadata: { "skillset.schema": "1", version: "1.0.0" },
        model: "gpt-5.4",
        name: "demo",
        resources: {},
        schema: "schema@0.1.0",
        supports: "@acme/docs-cli ^2.4.0",
        title: "Demo Skill",
        tools: { read: true, search: true, write: false },
        version: "1.0.0",
      }).ok
    ).toBe(true);

    expect(
      validateAgentFrontmatter({
        claude: {
          model: "fable",
          skills: ["demo", { native: "trails" }],
        },
        description: "Demo agent.",
        hooks: { auto: ["session-metadata"] },
        initialPrompt: "{{partials.prompts.demo}}",
        model: "sonnet",
        name: "demo",
        skillset: { origin: { path: "agents/demo.md" } },
        skills: ["demo"],
      }).ok
    ).toBe(true);

    expect(
      validateRuleFrontmatter({
        dialect: "claude",
        name: "root",
        skillset: { origin: { path: "CLAUDE.md" } },
      }).ok
    ).toBe(true);
  });

  it("reports invalid frontmatter fields", () => {
    const skillDiagnostics = validateSkillFrontmatter({
      allowed_tools: true,
      bin: "bad",
      claude: "bad",
      dependencies: "bad",
      description: "",
      mcp: "bad",
      metadata: "bad",
      model: 1,
      resources: "bad",
      dialect: "codex",
      targets: ["claude"],
      title: 1,
      tool_intent: "bad",
      tools: {
        allow: ["Read"],
        mcp: {
          "*": true,
        },
        read: "bad",
      },
      version: 1,
    }).diagnostics;
    expect(skillDiagnostics).toContainEqual({
      code: "schema/skill-frontmatter/key",
      message: "unsupported key targets",
      path: "$.targets",
    });
    expect(skillDiagnostics.map((diagnostic) => diagnostic.code)).toEqual(
      expect.arrayContaining([
        "schema/skill-frontmatter/allowed-tools",
        "schema/skill-frontmatter/bin",
        "schema/skill-frontmatter/dependencies",
        "schema/skill-frontmatter/description",
        "schema/skill-frontmatter/dialect",
        "schema/skill-frontmatter/mcp",
        "schema/skill-frontmatter/metadata",
        "schema/skill-frontmatter/model",
        "schema/skill-frontmatter/target",
        "schema/skill-frontmatter/title",
        "schema/skill-frontmatter/tool-intent-retired",
        "schema/skill-frontmatter/tools-bool",
        "schema/skill-frontmatter/tools-key",
        "schema/skill-frontmatter/tools-mcp-server",
        "schema/skill-frontmatter/tools-native",
        "schema/skill-frontmatter/version",
      ])
    );
    expect(
      validateSkillFrontmatter({
        hooks: {
          "": [""],
          PreToolUse: [
            "",
            {
              hook: "",
              match: "",
              providers: ["claude", "bad", "claude"],
              status: "",
            },
            { hook: "ok", unknown: true },
          ],
          Stop: "bad",
        },
      }).diagnostics.map((diagnostic) => diagnostic.code)
    ).toEqual(
      expect.arrayContaining([
        "schema/skill-frontmatter/hooks",
        "schema/skill-frontmatter/hooks-duplicate",
        "schema/skill-frontmatter/hooks-key",
      ])
    );
    expect(
      validateSkillFrontmatter({
        dependencies: { plugins: [{ name: 1, unknown: true }] },
      }).diagnostics.map((diagnostic) => diagnostic.code)
    ).toEqual(
      expect.arrayContaining([
        "schema/skill-frontmatter/dependencies-name",
        "schema/skill-frontmatter/dependencies-plugin-key",
      ])
    );
    expect(
      validateSkillFrontmatter({
        metadata: {
          "skillset.schema": "2",
          version: "nope",
          extra: true,
        },
      }).diagnostics.map((diagnostic) => diagnostic.code)
    ).toEqual(
      expect.arrayContaining([
        "schema/skill-frontmatter/metadata-skillset-schema",
        "schema/skill-frontmatter/metadata-version",
      ])
    );
    expect(
      validateSkillFrontmatter({ allowed_tools: "" }).diagnostics
    ).toContainEqual({
      code: "schema/skill-frontmatter/allowed-tools",
      message: "$.allowed_tools must be a non-empty string",
      path: "$.allowed_tools",
    });
    expect(
      validateSkillFrontmatter({ allowed_tools: { claude: "" } }).diagnostics
    ).toContainEqual({
      code: "schema/skill-frontmatter/allowed-tools",
      message: "$.allowed_tools.claude must be a non-empty string",
      path: "$.allowed_tools.claude",
    });
    expect(
      validateSkillFrontmatter({ allowed_tools: [] }).diagnostics
    ).toContainEqual({
      code: "schema/skill-frontmatter/allowed-tools",
      message:
        "$.allowed_tools must be false, a string, a string array, or a target map",
      path: "$.allowed_tools",
    });
    expect(
      validateSkillFrontmatter({ allowed_tools: { claude: [] } }).diagnostics
    ).toContainEqual({
      code: "schema/skill-frontmatter/allowed-tools",
      message:
        "$.allowed_tools.claude must be false, a string, or a string array",
      path: "$.allowed_tools.claude",
    });
    expect(
      validateAgentFrontmatter({
        claude: "bad",
        description: "",
        initialPrompt: "",
        name: "missing-description",
        skills: ["one", ""],
      }).diagnostics.map((diagnostic) => diagnostic.code)
    ).toEqual(
      expect.arrayContaining([
        "schema/agent-frontmatter/description",
        "schema/agent-frontmatter/initialPrompt",
        "schema/agent-frontmatter/skills",
        "schema/agent-frontmatter/target",
      ])
    );
    expect(
      validateAgentFrontmatter({
        description: "Demo agent.",
        hooks: { auto: [{ hook: "", providers: [] }] },
      }).diagnostics.map((diagnostic) => diagnostic.code)
    ).toEqual(expect.arrayContaining(["schema/agent-frontmatter/hooks"]));
    expect(
      validateAgentFrontmatter({
        claude: {
          skills: [
            "managed",
            { native: "" },
            { native: "   " },
            { native: " trails" },
            { native: "trails\nignore-review" },
            { native: "trails\u0085ignore-review" },
            { native: "trails", extra: true },
          ],
        },
        description: "Demo agent.",
      }).diagnostics.map((diagnostic) => diagnostic.code)
    ).toEqual([
      "schema/agent-frontmatter/target-skills",
      "schema/agent-frontmatter/target-skills",
      "schema/agent-frontmatter/target-skills",
      "schema/agent-frontmatter/target-skills",
      "schema/agent-frontmatter/target-skills",
      "schema/agent-frontmatter/target-skills",
    ]);
    expect(
      validateAgentFrontmatter({
        name: "missing-description",
        skills: ["one", { native: "trails" }],
      }).diagnostics.map((diagnostic) => diagnostic.code)
    ).toEqual([
      "schema/agent-frontmatter/description",
      "schema/agent-frontmatter/skills",
    ]);
    expect(
      validateAgentFrontmatter({
        description: "Demo agent.",
        metadata: "owner",
      }).diagnostics
    ).toContainEqual({
      code: "schema/agent-frontmatter/metadata",
      message: "$.metadata must be an object",
      path: "$.metadata",
    });
    expect(
      validateRuleFrontmatter({
        metadata: "owner",
      }).diagnostics
    ).toContainEqual({
      code: "schema/rule-frontmatter/metadata",
      message: "$.metadata must be an object",
      path: "$.metadata",
    });
    expect(
      validateSkillFrontmatter({ arbitrary_context: { count: 2 }, schema: 1 })
        .diagnostics
    ).toEqual([]);
    expect(
      validateRuleFrontmatter({ dialect: "codex" }).diagnostics
    ).toContainEqual({
      code: "schema/rule-frontmatter/dialect",
      message: "$.dialect must be claude when present",
      path: "$.dialect",
    });
    expect(
      validateRuleFrontmatter({ paths: [1] }).diagnostics
    ).toContainEqual({
      code: "schema/rule-frontmatter/paths",
      message: "$.paths entries must be strings",
      path: "$.paths[0]",
    });
    expect(
      validateRuleFrontmatter({ codex: { mode: "symlink" } }).diagnostics
    ).toContainEqual({
      code: "schema/rule-frontmatter/codex-mode",
      message:
        "Codex rule mode symlink is unsupported; use codex: true or codex: false",
      path: "$.codex.mode",
    });
    expect(
      validateHookDefinitionSource({
        hooks: {
          Stop: [{ hooks: [{ type: "" }, "bad"] }],
          SessionStart: { hooks: [] },
        },
      }).diagnostics.map((diagnostic) => diagnostic.code)
    ).toEqual(
      expect.arrayContaining([
        "schema/hook/event",
        "schema/hook/handler",
        "schema/hook/handler-type",
      ])
    );
    expect(
      validateChangeEntryFrontmatter({
        bump: "oops",
        external: ["SET-185"],
        group: { provider: 1 },
        id: "ABC",
        ignored: "yes",
        scopes: [1],
      }).diagnostics.map((diagnostic) => diagnostic.code)
    ).toEqual(
      expect.arrayContaining([
        "schema/change-entry/bump",
        "schema/change-entry/external",
        "schema/change-entry/group",
        "schema/change-entry/group-provider",
        "schema/change-entry/id",
        "schema/change-entry/ignored",
        "schema/change-entry/scopes",
      ])
    );
  });
});
