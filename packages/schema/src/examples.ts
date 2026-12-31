import { schemaUri } from "./contracts";
import type { SchemaJsonRecord, SkillsetSchemaContractId } from "./types";

export interface SkillsetSchemaExample {
  readonly description: string;
  readonly format?: "json" | "yaml";
  readonly id: SkillsetSchemaContractId;
  readonly path: string;
  readonly value: SchemaJsonRecord;
}

export interface SkillsetExampleArtifact {
  readonly contractId: SkillsetSchemaContractId;
  readonly description: string;
  readonly format: "json" | "yaml";
  readonly path: string;
  readonly value: SchemaJsonRecord;
}

export const skillsetSchemaExamples: readonly SkillsetSchemaExample[] = [
  {
    description: "Adoption receipt with manifest round-trip proof and marketplace assignment evidence.",
    format: "json", id: "report", path: "report-adoption-manifest-roundtrip.json",
    value: {
      createdAt: "2026-10-30T00:00:00.000Z", id: "6ba7b810-9dad-4c8e-8a46-7e8dd6f4e6d6",
      kind: "adoption", schemaVersion: "skillset.report@1", skillset: { version: "0.1.1" },
      workspace: { id: "workspace--local-12abcdef3456" }, result: { command: "init.adopt", exitCode: 0, ok: true },
      payload: {
        alreadyAdopted: false, candidateIds: ["plugin:."], destinations: [], diagnosticCodes: [], importedUnitIds: ["plugin:demo"],
        listCounts: { candidateIds: 1, destinations: 0, importedUnitIds: 1 }, migrationFlagCodes: [],
        phases: { build: { count: 3, status: "passed" }, import: { count: 1, status: "passed" }, lint: { count: 0, status: "passed" }, setup: { count: 2, status: "passed" } },
        renderResults: { failed: 0, rendered: 1, skipped: 0, unsupported: 0 },
        normalizations: [{
          code: "manifest.name", dialect: "claude", occurrences: 1, fidelity: "unknown",
          source: { path: ".claude-plugin/plugin.json", pointer: "/name" },
          destination: { path: ".skillset/plugins/demo/skillset.yaml", pointer: "/skillset/name" },
          roundTrip: {
            scope: "claude-manifest-identity", target: "claude", fidelity: "exact",
            output: { path: ".skillset/cache/latest/plugins/demo/.claude-plugin/plugin.json", pointer: "/name" },
            outputHash: "sha256:" + "a".repeat(64), authorityHash: "sha256:" + "b".repeat(64),
            evidence: ["docs/adrs/0048-adoption-is-a-reviewable-migration.md", "Selected direct metadata equality in the same successful isolated build."],
          },
          evidence: ["https://code.claude.com/docs/en/plugins/manifest-reference#fields", "Selected direct name assignment."],
        }, {
          code: "marketplace.plugin", dialect: "claude", occurrences: 1, fidelity: "unknown",
          source: { path: ".claude-plugin/marketplace.json", pointer: "/plugins/2/name" },
          destination: { path: "skillset.yaml", pointer: "/marketplaces/community/plugins/0/plugin" },
          evidence: ["https://code.claude.com/docs/en/plugins/marketplace-reference", "Observed selected membership assignment; complete curated scope and runtime fidelity are not established."],
        }],
      },
    },
  },
  {
    description: "Import receipt retaining value-free MCP, manifest and Agent Plugins normalization observations.",
    format: "json", id: "report", path: "report-import-normalizations.json",
    value: {
      createdAt: "2026-10-30T00:00:00.000Z", id: "6ba7b810-9dad-4c8e-8a46-7e8dd6f4e6d5",
      kind: "import", schemaVersion: "skillset.report@1", skillset: { version: "0.1.1" },
      workspace: { id: "workspace--local-12abcdef3456" }, result: { command: "import", exitCode: 0, ok: true },
      payload: {
        destinations: [".skillset/plugins/demo"], diagnosticCodes: [], fields: { inferred: 0, preserved: 0, unsupported: 0 },
        fileCount: 2, importedUnitIds: ["plugin:demo"], listCounts: { destinations: 1, importedUnitIds: 1 },
        partial: false, requestedKind: "plugin", requestedProvider: "claude", warningCodes: [],
        renderResults: { failed: 0, rendered: 0, skipped: 0, unsupported: 0 },
        capabilityAssessments: [{
          construct: "native-skill-frontmatter", source: { path: ".skillset/skills/demo/SKILL.md", pointer: "/claude/frontmatter/allowed-tools" },
          sourceProvider: "claude", candidateTarget: "codex", fidelity: "unknown", eligibility: "no-capability",
          reasons: ["No matching semantic capability judgment."], evidence: ["docs/adrs/0048-adoption-is-a-reviewable-migration.md"],
        }],
        normalizations: [{
          code: "mcp.claude-http-transport", dialect: "claude",
          source: { path: ".mcp.json", pointer: "/mcpServers/demo/type" },
          destination: { path: ".skillset/plugins/demo/.mcp.json", pointer: "/mcpServers/demo/type" },
          occurrences: 1, fidelity: "unknown", providerVersion: "2.1.269", observedAt: "2026-09-12",
          evidence: ["https://code.claude.com/docs/en/mcp", "Observed source conversion; runtime fidelity is not established."],
        }, {
          code: "agent-plugins.allowed-tools", dialect: "agent-plugins",
          source: { path: "skills/review/SKILL.md", pointer: "/allowed-tools" },
          destination: { path: ".skillset/plugins/demo/skills/review/SKILL.md", pointer: "/allowed_tools/agents" },
          occurrences: 1, fidelity: "unknown",
          evidence: ["https://agentskills.io/specification", "Observed source conversion; tool enforcement is not established."],
        }, {
          code: "manifest.name", dialect: "claude",
          source: { path: ".claude-plugin/plugin.json", pointer: "/name" },
          destination: { path: ".skillset/plugins/demo/skillset.yaml", pointer: "/skillset/name" },
          occurrences: 1, fidelity: "unknown", observedAt: "2026-09-11",

          evidence: ["https://code.claude.com/docs/en/plugins-reference#metadata-fields", "Observed manifest assignment; runtime fidelity is not established."],
        }, {
          code: "manifest.author", dialect: "claude",
          source: { path: ".claude-plugin/plugin.json", pointer: "/author" },
          destination: { path: ".skillset/plugins/demo/skillset.yaml", pointer: "/skillset/author/name" },
          occurrences: 1, fidelity: "unknown",
          evidence: ["https://code.claude.com/docs/en/plugins-reference#metadata-fields", "Observed author contribution; runtime fidelity is not established."],
        }, {
          code: "manifest.metadata", dialect: "claude",
          source: { path: ".claude-plugin/plugin.json", pointer: "/keywords" },
          destination: { path: ".skillset/plugins/demo/skillset.yaml", pointer: "/skillset/keywords" },
          occurrences: 1, fidelity: "unknown",
          evidence: ["https://code.claude.com/docs/en/plugins-reference#metadata-fields", "Observed selected metadata assignment; runtime fidelity is not established."],
        }, {
          code: "manifest.listing", dialect: "claude",
          source: { path: ".claude-plugin/plugin.json", pointer: "/keywords" },
          destination: { path: ".skillset/plugins/demo/skillset.yaml", pointer: "/skillset/listing/keywords" },
          occurrences: 1, fidelity: "unknown",
          evidence: ["https://code.claude.com/docs/en/plugins-reference#metadata-fields", "Observed selected listing assignment; runtime fidelity is not established."],
        }],
      },
    },
  },
  {
    description: "Workspace migration ledger with inline and sidecar review flags.",
    format: "json", id: "migration-state", path: "migration-state.json",
    value: {
      schemaVersion: "skillset.migration-state@1",
      flags: [{
        id: "adopt-0123456789abcdef01234567", code: "ambiguous-document-reference",
        severity: "error", state: "open", disposition: "ambiguous",
        message: "Review whether this names a literal file or the guidance role.",
        source: { path: ".skillset/skills/demo/SKILL.md", line: 5, column: 1 },
        origin: { path: ".claude/skills/demo/SKILL.md", line: 4 },
        fingerprints: { content: `sha256:${"a".repeat(64)}`, context: `sha256:${"b".repeat(64)}` },
        placement: { kind: "inline", label: "todo", line: 4 },
        evidence: [{ summary: "Literal filename has no explicit role declaration.", reference: "fixture:literal-guidance" }],
        relatedReportIds: ["6ba7b810-9dad-4c8e-8a46-7e8dd6f4e6d5"], history: [],
      }, {
        id: "adopt-fedcba9876543210fedcba987", code: "provider-native-operation",
        severity: "warning", state: "accepted", disposition: "provider-native",
        message: "Keep the provider-specific procedure in its native boundary.",
        source: { path: ".skillset/_claude/settings.json" },
        fingerprints: { content: `sha256:${"c".repeat(64)}`, context: `sha256:${"d".repeat(64)}` },
        placement: { kind: "sidecar", reason: "JSON and native islands do not carry inline migration anchors." },
        evidence: [{ summary: "Provider-specific procedure has no portable counterpart." }], relatedReportIds: [],
        resolution: { reason: "The author intentionally retains the native procedure.", at: "2026-10-29T18:00:00.000Z" },
        history: [{ state: "resolved", reason: "An earlier alternative was replaced after review.", at: "2026-10-28T18:00:00.000Z" }],
      }],
    },
  },
  {
    description: "Immutable Skillset typed operational report receipt.",
    format: "json",
    id: "report",
    path: "report.json",
    value: {
      createdAt: "2026-08-14T21:30:00.000Z",
      id: "6ba7b810-9dad-4c8e-8a46-7e8dd6f4e6d5",
      kind: "external-fixture",
      payload: {
        evidence: [
          {
            available: true,
            bytes: 2048,
            entries: 3,
            id: "fixtures/browserbase/comparison",
            sha256:
              "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          },
        ],
        fixture: {
          manifestEntryCount: 7,
          manifestEntrySha256:
            "f08904795a14bde76202c787d3b203481d93752800a1d897dcf3ebf8854e5706",
          manifestSha256:
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          name: "browserbase",
          pinnedCommit: "cccccccccccccccccccccccccccccccccccccccc",
          repository: "github.com/browserbase/skills",
          targets: ["claude", "codex"],
        },
        pipelinePassed: true,
        phases: {
          acquire: { exitClass: "success", status: "passed" },
          init: { exitClass: "success", status: "passed" },
          import: { exitClass: "success", status: "passed" },
          lint: { exitClass: "success", status: "passed" },
          build: { exitClass: "success", status: "passed" },
          purity: { exitClass: "success", status: "passed" },
          compare: { exitClass: "success", status: "passed" },
        },
        runtime: {
          bunVersion: "1.4.0",
        },
        summaries: {
          comparisonDifferences: 2,
          importedUnits: 1,
          migrationFlags: 1,
          renderResults: {
            failed: 0,
            rendered: 2,
            skipped: 0,
            unsupported: 0,
          },
          surveyCandidates: 1,
        },
      },
      result: {
        command: "conformance.external",
        exitCode: 0,
        ok: true,
      },
      schemaVersion: "skillset.report@1",
      skillset: {
        version: "0.1.1",
      },
      workspace: {
        id: "skillset--local-12abcdef3456",
        name: "skillset",
        repository: {
          commit: "64618a42a23300b5cbbd308ed3fec0e64bae1a4e",
          dirty: false,
          identity: "github.com/outfitter-dev/skillset",
        },
      },
    },
  },
  {
    description:
      "Maximal workspace manifest; defaults.codex.agents configures project-agent rendering, not Agent standards selection.",
    id: "workspace-config",
    path: "workspace-config.yaml",
    value: {
      changes: {
        minimumRefLength: 6,
      },
      claude: {
        skills: {
          enabled: true,
          include: ["skillset"],
        },
      },
      codex: {
        plugins: true,
        skills: ["skillset"],
      },
      compile: {
        build: "updated",
        features: {
          promptArguments: true,
        },
        instruction_front_page: "claude-dir",
        mcp: { commit: "0123456789abcdef0123456789abcdef01234567", version: "1.0.0" },
        session_start_hook: "auto",
        skillset: {
          metadata: true,
        },
        targets: ["claude", "codex", "cursor"],
        unsupportedDestination: "error",
      },
      cursor: true,
      defaults: {
        claude: {
          skills: {
            model: "sonnet",
          },
        },
        codex: {
          agents: {
            model: "gpt-5.1-codex",
          },
          plugins: {
            enabled: true,
          },
          rules: {
            enabled: true,
          },
        },
      },
      dependencies: {
        plugins: [
          "acme-tools",
          {
            marketplace: "acme",
            name: "docs",
            plugin: "docs",
            range: "^2.4.0",
            unversioned: false,
          },
        ],
      },
      drafts: ["plugin.skillset.skill:experimental"],
      distributions: {
        "codex-marketplace": {
          from: {
            runtime: "codex-cli",
            selector: "plugin:outfitter-core",
            target: "codex",
          },
          to: {
            kind: "local",
            path: "../openai-codex-plugins/outfitter-core",
          },
        },
      },
      internal_marker: true,
      marketplaces: {
        outfitter: {
          description: "Curated Outfitter provider plugins.",
          plugins: [
            {
              codex: {
                interface: {
                  displayName: "Outfitter Core",
                  logo: "./assets/logo.svg",
                  shortDescription: "Core Outfitter workflows.",
                },
                policy: {
                  authentication: "ON_USE",
                  installation: "AVAILABLE",
                  products: [],
                },
                source: {
                  path: "./plugins/outfitter-core",
                  source: "local",
                },
              },
              plugin: "outfitter-core",
            },
            {
              channel: "latest",
              codex: {
                source: {
                  ref: "main",
                  sha: "0123456789abcdef0123456789abcdef01234567",
                  source: "url",
                  url: "github:outfitter-dev/trails",
                },
              },
              plugin: "trails-review",
              repo: "github:outfitter-dev/trails",
            },
            {
              codex: {
                source: {
                  path: "./plugins/skillset",
                  source: "git-subdir",
                  url: "github:outfitter-dev/skillset",
                },
              },
              plugin: "skillset",
              ref: "main",
              repo: "github:outfitter-dev/skillset",
              targets: ["claude"],
            },
            {
              codex: {
                author: { name: "Outfitter" },
                description: "Published npm plugin fallback.",
                homepage: "https://example.com/npm-plugin",
                keywords: ["agents", "plugin"],
                source: {
                  package: "@outfitter/npm-plugin",
                  registry: "https://registry.npmjs.org",
                  source: "npm",
                  version: "latest",
                },
                version: "1.2.3",
              },
              plugin: "npm-plugin",
            },
          ],
          targets: ["claude", "codex", "cursor"],
          title: "Outfitter",
        },
      },
      plugins: {
        internal_use: {
          drafts: {
            skillset: ["experimental"],
          },
          plugins: ["skillset"],
          skills: {
            skillset: ["!legacy-review"],
          },
        },
        output: {
          codex: {
            path: "plugins/[name]",
          },
          path: "plugins/[name]",
        },
      },
      skillset: {
        author: {
          email: "team@example.com",
          name: "Example Team",
        },
        description: "Source-first agent loadout for the example team.",
        homepage: "https://example.com/skillset",
        keywords: ["agents", "docs"],
        listing: {
          capabilities: ["Read", "Write"],
          category: "Developer Tools",
          display_name: "Example Team",
          summary: "Example team Skillset source.",
        },
        license: "MIT",
        name: "example-team",
        preprocess: true,
        repository: "https://github.com/example/team-skillset",
        schema: 1,
        strict: true,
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
      workspace: {
        cacheKey: "example-team",
        nativeAgents: true,
      },
    },
  },
  {
    description: "Maximal plugin manifest for a Skillset plugin.",
    id: "plugin-config",
    path: "plugin-config.yaml",
    value: {
      bin: true,
      changes: {
        minimumRefLength: 6,
      },
      claude: {
        bundle: {
          path: "dist/example-plugin",
        },
        opaque: ["config"],
      },
      codex: true,
      cursor: true,
      defaults: {
        codex: {
          agents: {
            model: "gpt-5.1-codex",
          },
        },
      },
      dependencies: {
        plugins: ["shared-tools"],
      },
      hooks: {
        Stop: ["cleanup"],
      },
      mcp: {
        source: "repo:features/example",
      },
      skillset: {
        description: "Example generated plugin.",
        name: "example-plugin",
        schema: 1,
      },
      supports: {
        packages: ["@example/plugin >=1.0.0"],
      },
    },
  },
  {
    description: "Shared source metadata used under the skillset key.",
    id: "source-metadata",
    path: "source-metadata.yaml",
    value: {
      author: {
        email: "team@example.com",
        name: "Example Team",
      },
      description: "Reusable source metadata example.",
      homepage: "https://example.com",
      keywords: ["agents", "skillset"],
      listing: {
        category: "Developer Tools",
        display_name: "Example Metadata",
        summary: "Metadata summary.",
      },
      license: "Apache-2.0",
      manifest: {
        source: "repo:skillset.yaml",
      },
      name: "example",
      origin: {
        path: "skillset.yaml",
        ref: "main",
        repo: "https://github.com/example/team-skillset",
      },
      outputs: {
        plugins: {
          claude: "plugins",
          codex: "plugins",
        },
      },
      preprocess: false,
      unresolved_frontmatter: ["unknown-provider-field"],
      repository: "https://github.com/example/team-skillset",
      schema: 1,
      strict: true,
    },
  },
  {
    description:
      "Adaptive skill frontmatter; allowed_tools.agents is Agent Skills tool policy, not a provider or standards selector.",
    id: "skill-frontmatter",
    path: "skill-frontmatter.yaml",
    value: {
      allowed_tools: {
        agents: ["Read", "Write"],
        claude: ["Read", "Write"],
        codex: false,
        cursor: false,
      },
      bin: {
        source: "repo:tools/docs-cli/bin",
      },
      claude: {
        allowed_tools: ["Read", "Write"],
      },
      compatibility: "Requires the docs CLI to be available in the workspace.",
      codex: {
        model: "gpt-5.1-codex",
      },
      dependencies: {
        plugins: [
          {
            name: "docs",
            range: "^1.0.0",
          },
        ],
      },
      description: "Use when working with the docs CLI.",
      dialect: "claude",
      hooks: {
        PreToolUse: ["shell-policy"],
        Stop: [
          {
            hook: "source-change-guard",
            match: {
              tool: ["Bash"],
            },
            providers: ["claude", "codex"],
            status: "Checking shell changes",
          },
        ],
        auto: ["session-metadata"],
      },
      implicit_invocation: {
        claude: true,
        codex: false,
      },
      mcp: {
        source: "repo:.mcp.json",
      },
      metadata: {
        "skillset.schema": "1",
        version: "1.0.0",
      },
      model: "sonnet",
      name: "docs-cli",
      resources: {
        references: ["references/api.md"],
      },
      schema: schemaUri("skill-frontmatter"),
      skillset: {
        origin: {
          path: ".skillset/skills/docs-cli/SKILL.md",
        },
        schema: 1,
      },
      summary: "Docs CLI skill.",
      supports: {
        packages: [
          {
            name: "@acme/docs-cli",
            onMismatch: "error",
            range: "^2.4.0",
          },
        ],
      },
      title: "Docs CLI",
      tools: {
        read: true,
        search: true,
        write: false,
      },
      version: "1.0.0",
    },
  },
  {
    description: "Adaptive project-agent frontmatter.",
    id: "agent-frontmatter",
    path: "agent-frontmatter.yaml",
    value: {
      claude: {
        model: "sonnet",
        skills: ["changelog", { native: "provider-release" }],
      },
      codex: {
        model: "gpt-5.1-codex",
      },
      description: "Use this agent for release review.",
      hooks: {
        auto: ["session-metadata"],
      },
      initialPrompt: "Review the release notes before changing code.",
      metadata: {
        owner: "release-engineering",
      },
      model: "release-review",
      name: "release-reviewer",
      skillset: {
        origin: {
          path: ".skillset/subagents/release-reviewer.md",
        },
        schema: 1,
      },
      skills: ["changelog", "release-policy"],
      supports: ["@acme/release-cli ^1.0.0"],
    },
  },
  {
    description: "Adaptive rule frontmatter.",
    id: "rule-frontmatter",
    path: "rule-frontmatter.yaml",
    value: {
      cursor: false,
      dialect: "claude",
      metadata: {
        owner: "source-platform",
      },
      name: "source-rules",
      paths: ["packages/source/**"],
      skillset: {
        origin: {
          path: ".skillset/rules/source.md",
        },
        schema: 1,
      },
      supports: {
        packages: ["@acme/source-kit >=1.0.0 <2.0.0"],
      },
    },
  },
  {
    description: "Hook definition source object.",
    id: "hook",
    path: "hook.yaml",
    value: {
      hooks: {
        PostToolUse: [
          {
            matcher: "Write|Edit|MultiEdit|apply_patch",
            hooks: [
              {
                type: "command",
                command:
                  "bun ./apps/skillset/src/cli.ts hooks run post-tool-use",
                statusMessage: "Checking Skillset source changes",
                timeout: 120,
              },
            ],
          },
        ],
      },
    },
  },
  {
    description: "Adaptive reusable hook unit.",
    id: "adaptive-hook",
    path: "adaptive-hook.yaml",
    value: {
      claude: {
        context: {
          strategy: "none",
        },
      },
      codex: {
        match: "Bash",
      },
      context: {
        env: ["provider", "hook.event", "session.id"],
        strategy: "toolkit",
      },
      description: "Checks shell commands before they run.",
      events: ["PreToolUse"],
      match: {
        tool: ["Bash"],
      },
      name: "shell-policy",
      providers: ["claude", "codex"],
      run: {
        args: ["--event", "pre-tool-use"],
        command: "node ./hooks/shell-policy/check.js",
        cwd: ".",
        env: {
          SKILLSET_HOOK: "shell-policy",
        },
        script: "./check.js",
      },
      status: "Checking shell policy",
    },
  },
  {
    description: "Compatibility-only legacy pending change-entry frontmatter.",
    id: "change-entry",
    path: "change-entry.yaml",
    value: {
      bump: "minor",
      evidence: [
        {
          scope: "skill:docs-cli",
          sourceHash: "sha256:123456",
        },
      ],
      group: {
        id: "DOCS-42",
        provider: "linear",
      },
      id: "01abcdef1234",
      ignored: false,
      scopes: ["skill:docs-cli", "plugin:docs"],
    },
  },
  {
    description:
      "Skill-local portable eval cases compatible with Anthropic skill-creator.",
    format: "json",
    id: "skill-eval",
    path: "skill-eval.json",
    value: {
      evals: [
        {
          expected_output: "A concise summary of the supplied document.",
          expectations: ["The response identifies the document title."],
          files: ["evals/files/brief.txt"],
          id: 1,
          prompt: "Summarize evals/files/brief.txt.",
          skillset: { targets: ["claude", "codex"] },
        },
        {
          expected_output: "A summary without local input files.",
          files: [],
          id: 2,
          prompt: "Summarize the guidance.",
        },
      ],
      skill_name: "docs-cli",
    },
  },
  {
    description:
      "Deterministic test with an explicit live-runtime activation assertion.",
    id: "test-declaration",
    path: "test-declaration.yaml",
    value: {
      activation: [
        {
          expect: { skill: "docs-cli" },
          name: "docs activation",
          promptFile: "prompts/docs-activation.md",
          runtime: {
            claude: { settingSources: "isolated" },
            expect: {
              contains: "docs-cli",
              notContains: "missing skill",
            },
            timeoutMs: 30_000,
          },
          targets: ["claude"],
        },
      ],
      checks: {
        projection: true,
      },
      select: {
        skills: { primary: ["docs-cli"] },
      },
      targets: ["claude", "codex", "cursor"],
    },
  },
];

export function deriveSkillsetExampleArtifacts(): readonly SkillsetExampleArtifact[] {
  return skillsetSchemaExamples.map((example) => ({
    contractId: example.id,
    description: example.description,
    format: example.format ?? "yaml",
    path: `docs/reference/examples/${example.path}`,
    value: example.value,
  }));
}
