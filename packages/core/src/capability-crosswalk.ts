import {
  getStandardProfile,
  getProviderSchemaSnapshot,
  providerSchemaManualOverlays,
  getProviderDestinationFormatSnapshot,
} from "@skillset/provider-evidence";
import type {
  ProviderDestinationFormatSnapshot,
  StandardProfileId,
} from "@skillset/provider-evidence";
import { skillsetSchemaContracts } from "@skillset/schema";
import type {
  CapabilityFidelity,
  SkillsetSchemaContractId,
} from "@skillset/schema";

import { capabilityAuthorityHash as hashCapabilityAuthority } from "./capability-fidelity";
import { featureEvidenceId, getSkillsetFeature } from "./feature-registry";
import type {
  SkillsetFeatureId,
  SkillsetFeatureEvidence,
  SkillsetProviderSupportEvidence,
  SkillsetTargetSupportStatus,
} from "./feature-registry";
import { compareStrings } from "./path";
import {
  pluginComponentPath,
  pluginManifestDefaultPath,
  pluginPackageComponentPath,
} from "./plugin-component-paths";
import { AGENT_PLUGINS_MCP_FILE, pluginPackageManifestFile } from "./plugin-output";
import type { TargetName } from "./types";

export interface CapabilityEvidenceAssessment {
  /** Existing authority identity, such as provider-snapshot:codex-subagent. */
  readonly id: string;
  readonly status: "current" | "stale" | "missing" | "insufficient";
  /** The semantics the evidence actually establishes, not merely a provider name. */
  readonly scope: string;
}

export interface CapabilityFidelityAssessment {
  readonly fidelity: CapabilityFidelity;
  readonly reasons: readonly string[];
}

/**
 * Evidence qualifies an explicit semantic judgment; it never supplies one from
 * a destination's presence, a support status, or a successful build.
 */
export const assessCapabilityFidelity = (
  judgment: CapabilityFidelity | undefined,
  evidence: readonly CapabilityEvidenceAssessment[]
): CapabilityFidelityAssessment => {
  const reasons: string[] = [];
  if (judgment === undefined) {
    reasons.push("No semantic fidelity judgment is recorded.");
  }
  if (evidence.length === 0) {
    reasons.push("No semantic evidence is recorded.");
  }
  for (const item of evidence) {
    if (item.status !== "current") {
      reasons.push(`${item.id}: ${item.status}`);
    } else if (item.scope.trim().length === 0) {
      reasons.push(`${item.id}: insufficient semantic scope`);
    }
  }
  return {
    fidelity: reasons.length === 0 ? (judgment ?? "unknown") : "unknown",
    reasons: [...new Set(reasons)].toSorted(compareStrings),
  };
};

export interface CapabilityDefinition {
  readonly id: string;
  readonly title: string;
  readonly family:
    | "skills"
    | "agents"
    | "rules"
    | "hooks"
    | "plugins"
    | "mcp"
    | "standards";
  /** Query aliases only: these do not authorize source-text transformations. */
  readonly aliases: readonly string[];
  readonly featureIds: readonly SkillsetFeatureId[];
  readonly sourceContractIds: readonly SkillsetSchemaContractId[];
  readonly standardProfileIds: readonly StandardProfileId[];
}

// This is the semantic index. Provider fields, source shapes, support, and
// evidence stay with the referenced authorities and are joined by lookup.
const definitions = [
  {
    aliases: ["skill", "SKILL.md"],
    family: "skills",
    featureIds: ["standalone-skills", "plugin-skills"],
    id: "skills",
    sourceContractIds: ["skill-frontmatter"],
    standardProfileIds: ["agent-skills"],
    title: "Reusable skill content",
  },
  {
    aliases: [
      "implicit_invocation",
      "disable-model-invocation",
      "allow_implicit_invocation",
    ],
    family: "skills",
    featureIds: ["skill-invocation-policy"],
    id: "skill-invocation",
    sourceContractIds: ["skill-frontmatter"],
    standardProfileIds: [],
    title: "Implicit skill invocation",
  },
  {
    aliases: ["subagents", "developer_instructions"],
    family: "agents",
    featureIds: ["project-agents"],
    id: "project-agents",
    sourceContractIds: ["agent-frontmatter"],
    standardProfileIds: [],
    title: "Project agent instructions",
  },
  {
    aliases: ["rules", "AGENTS.md", "CLAUDE.md", "alwaysApply"],
    family: "rules",
    featureIds: ["project-instructions"],
    id: "project-rules",
    sourceContractIds: ["rule-frontmatter"],
    standardProfileIds: ["agent-instructions"],
    title: "Scoped project instructions",
  },
  {
    aliases: ["hooks", "hook.json"],
    family: "hooks",
    featureIds: ["adaptive-hooks"],
    id: "adaptive-hooks",
    sourceContractIds: ["adaptive-hook"],
    standardProfileIds: [],
    title: "Reusable hook behavior",
  },
  {
    aliases: ["hooks/hooks.json"],
    family: "hooks",
    featureIds: ["plugin-hooks"],
    id: "native-hooks",
    sourceContractIds: ["hook"],
    standardProfileIds: [],
    title: "Provider-native hook declarations",
  },
  {
    aliases: [],
    family: "plugins",
    featureIds: ["plugin-manifests"],
    id: "claude-manifest-identity",
    sourceContractIds: ["plugin-config", "source-metadata"],
    standardProfileIds: [],
    title: "Direct Claude manifest identity round trip",
  },
  {
    aliases: ["plugins", "plugin.json"],
    family: "plugins",
    featureIds: ["plugin-manifests"],
    id: "plugin-manifests",
    sourceContractIds: ["plugin-config", "source-metadata"],
    standardProfileIds: ["agent-plugins-1.0"],
    title: "Plugin identity and components",
  },
  {
    aliases: ["agents/"],
    family: "plugins",
    featureIds: ["plugin-agents"],
    id: "plugin-agents",
    sourceContractIds: ["plugin-config"],
    standardProfileIds: [],
    title: "Plugin-packaged agents",
  },
  {
    aliases: ["mcp", "mcpServers", ".mcp.json", "http_headers"],
    family: "mcp",
    featureIds: ["plugin-mcp"],
    id: "plugin-mcp",
    sourceContractIds: ["plugin-config"],
    standardProfileIds: ["agent-plugins-1.0"],
    title: "Plugin MCP servers",
  },
  {
    aliases: ["allowed-tools", "disallowed-tools", ".skillset.tools.yaml"],
    family: "mcp",
    featureIds: ["tools-policy"],
    id: "tools-policy",
    sourceContractIds: ["skill-frontmatter"],
    standardProfileIds: [],
    title: "Skill-local tool policy",
  },
  {
    aliases: ["agent-skills", "SKILL.md"],
    family: "standards",
    featureIds: [],
    id: "agent-skills-standard",
    sourceContractIds: [],
    standardProfileIds: ["agent-skills"],
    title: "Agent Skills portable baseline",
  },
  {
    aliases: ["agent-instructions", "AGENTS.md"],
    family: "standards",
    featureIds: [],
    id: "agent-instructions-standard",
    sourceContractIds: [],
    standardProfileIds: ["agent-instructions"],
    title: "Agent Instructions portable baseline",
  },
  {
    aliases: ["agent-plugins", "agent-plugins-1.0"],
    family: "standards",
    featureIds: [],
    id: "agent-plugins-standard",
    sourceContractIds: [],
    standardProfileIds: ["agent-plugins-1.0"],
    title: "Agent Plugins portable baseline",
  },
] as const satisfies readonly CapabilityDefinition[];

const capabilities: readonly CapabilityDefinition[] = Object.freeze(
  definitions
    .map((entry) =>
      Object.freeze({
        ...entry,
        aliases: Object.freeze([...entry.aliases]),
        featureIds: Object.freeze([...entry.featureIds]),
        sourceContractIds: Object.freeze([...entry.sourceContractIds]),
        standardProfileIds: Object.freeze([...entry.standardProfileIds]),
      })
    )
    .toSorted((left, right) => compareStrings(left.id, right.id))
);

export const listCapabilities = (): readonly CapabilityDefinition[] =>
  capabilities;

/** Exact aliases may name several concepts; preserve that ambiguity for callers. */
export const findCapabilities = (
  query: string
): readonly CapabilityDefinition[] => {
  const normalized = query.trim();
  return capabilities.filter(
    (entry) => entry.id === normalized || entry.aliases.includes(normalized)
  );
};

/** Validate references at the consumption boundary without introducing import-time cycles. */
export const assertCapabilityAuthorities = (): void => {
  const ids = new Set<string>();
  for (const entry of capabilities) {
    if (ids.has(entry.id)) {
      throw new Error(`skillset: duplicate capability ${entry.id}`);
    }
    ids.add(entry.id);
    for (const id of entry.featureIds) {
      if (getSkillsetFeature(id) === undefined) {
        throw new Error(
          `skillset: ${entry.id} references missing feature ${id}`
        );
      }
    }
    for (const id of entry.sourceContractIds) {
      if (!skillsetSchemaContracts.some((contract) => contract.id === id)) {
        throw new Error(
          `skillset: ${entry.id} references missing source contract ${id}`
        );
      }
    }
    for (const id of entry.standardProfileIds) {
      getStandardProfile(id);
    }
  }
};

export interface CapabilityComparison {
  readonly capabilityId: string;
  readonly title: string;
  readonly featureId: SkillsetFeatureId;
  readonly target: TargetName;
  readonly canonical: {
    readonly shape: string;
    readonly contracts: readonly SkillsetSchemaContractId[];
  };
  readonly destination?: ProviderDestinationFormatSnapshot;
  /** Default path in the pinned provider plugin format, relative to the plugin. */
  readonly providerDefault?: string;
  /** Shared-package path for a rendered component, excluding verbatim islands. */
  readonly compilerOutput?: string;
  readonly providerEvidence?: SkillsetProviderSupportEvidence;
  readonly realization: {
    readonly description: string;
    readonly owner: string;
    readonly destinationSupport: SkillsetTargetSupportStatus;
  };
  readonly fidelity: CapabilityFidelity;
  readonly semanticScope?: string;
  readonly authorityHash: string;
  readonly evidenceStatus: "current" | "stale" | "missing";
  readonly implementationEvidence: readonly {
    readonly path: string;
    readonly contentHash: string;
  }[];
  readonly limitations: readonly string[];
  readonly evidence: readonly (SkillsetFeatureEvidence & {
    readonly id: string;
  })[];
  readonly standards: readonly StandardProfileId[];
}

// Placement describes the package layout. It does not qualify a semantic judgment.
const pluginPaths = (featureId: SkillsetFeatureId, target: TargetName) => {
  if (featureId === "plugin-manifests") {
    return {
      compilerOutput: `./${pluginPackageManifestFile(target)}`,
      providerDefault: pluginManifestDefaultPath(target),
    };
  }
  if (featureId === "plugin-mcp") {
    return {
      // Codex consumes the portable Agent Plugins root instead of a native sidecar.
      compilerOutput:
        target === "codex"
          ? `./${AGENT_PLUGINS_MCP_FILE}`
          : pluginPackageComponentPath(target, "mcp"),
      providerDefault: pluginComponentPath(target, "mcp"),
    };
  }
  if (featureId === "plugin-hooks") {
    return {
      compilerOutput: pluginPackageComponentPath(target, "hooks"),
      providerDefault: pluginComponentPath(target, "hooks"),
    };
  }
  return {};
};

export interface CapabilityJudgment {
  readonly implementationPaths: readonly string[];
  readonly capabilityId: string;
  readonly featureId: SkillsetFeatureId;
  readonly target: TargetName;
  readonly fidelity: CapabilityFidelity;
  readonly scope: string;
  readonly limitations: readonly string[];
  /** Reviewed authority state, not a hash recomputed to bless new evidence. */
  readonly authorityHash: string;
}

/** Pinned evidence freshness is revision-based, so ordinary lookup needs no clock or network. */
export const capabilityAuthorityHash = (
  definition: CapabilityDefinition,
  featureId: string,
  target: TargetName
): string => {
  const feature = getSkillsetFeature(featureId);
  if (feature === undefined) {
    throw new Error(`skillset: missing capability feature ${featureId}`);
  }
  const support = feature.targetSupport[target];
  const { provider } = support;
  // Key order is part of the reviewed authority digest.
  // oxlint-disable-next-line sort-keys
  return hashCapabilityAuthority({
    feature,
    target,
    destination:
      provider?.destinationFormat === undefined
        ? null
        : getProviderDestinationFormatSnapshot(provider.destinationFormat),
    schemas: (provider?.schemaSnapshots ?? []).map((id) =>
      getProviderSchemaSnapshot(id)
    ),
    overlays: (provider?.manualOverlays ?? []).map((id) =>
      providerSchemaManualOverlays.find((overlay) => overlay.id === id)
    ),
    contracts: definition.sourceContractIds.map((id) =>
      skillsetSchemaContracts.find((contract) => contract.id === id)
    ),
    standards: definition.standardProfileIds.map((id) => {
      const profile = getStandardProfile(id);
      // oxlint-disable-next-line sort-keys -- The reviewed digest includes this exact order of profile fields.
      return {
        id,
        lifecycle: profile.lifecycle,
        contentHash: profile.provenance.contentHash,
      };
    }),
  });
};

export const assessPinnedCapabilityJudgment = (
  judgment: CapabilityJudgment | undefined,
  authorityHash?: string
): CapabilityFidelityAssessment => {
  if (judgment === undefined) {
    return assessCapabilityFidelity(undefined, []);
  }
  let status: CapabilityEvidenceAssessment["status"] = "missing";
  if (authorityHash !== undefined) {
    status = authorityHash === judgment.authorityHash ? "current" : "stale";
  }
  return assessCapabilityFidelity(judgment.fidelity, [
    {
      id: `${judgment.capabilityId}:${judgment.featureId}:${judgment.target}`,
      scope: judgment.scope,
      status,
    },
  ]);
};

// These narrow judgments were reviewed against the pinned authorities and the
// named compiler regressions. Updating an authority hash requires reviewing the
// semantics again; never regenerate these hashes merely to restore a verdict.
const judgments: readonly CapabilityJudgment[] = [
  {
    authorityHash:
      // Reviewed plugin-config defaults vocabulary. Direct identity and override exclusions are unchanged.
      // Reviewed the stricter hook attachment shape. Name and description are unchanged.
      // Mixed prerelease identifiers affect versions only. Direct name and description proof still excludes overrides.
      "sha256:591c5b6433942192cf94e340cd2281f48d52057526529e3bb1ac3fb7a7517054",
    capabilityId: "claude-manifest-identity",
    featureId: "plugin-manifests",
    fidelity: "exact",
    implementationPaths: [
      "packages/core/src/import-manifest-roundtrip.ts",
      "packages/core/src/render-plugin-manifest.ts",
      "packages/core/src/plugin-manifest-identity.ts",
      "apps/skillset/src/import.ts",
      "packages/core/src/path.ts",
      "apps/skillset/src/adopt.ts",
      "packages/core/src/build.ts",
      "packages/core/src/__tests__/import-manifest-roundtrip.test.ts",
      "apps/skillset/src/__tests__/adopt-manifest-roundtrip.test.ts",
      "docs/guides/importing.md",
    ],
    limitations: [
      "Excludes name remaps, defaults, whitespace changes, listing or native overrides, absent or unselected output, all other fields and providers, and runtime activation or behavior.",
    ],
    scope:
      "Selected direct Claude manifest name and description strings retain their identity and descriptive metadata meaning through canonical configuration and the actual same-provider manifest, only when all three values are equal and no overriding route participates.",
    target: "claude",
  },
  {
    authorityHash:
      // Reviewed the stricter `tools` and hook attachment shapes. implicit_invocation is unchanged.
      // The prerelease correction leaves the resolved invocation boolean and direct Codex mapping intact.
      "sha256:d0e1b580909fe1aa270ac45c0c4d6df2bd5eb1a18b61acd02b95f7e37826d406",
    capabilityId: "skill-invocation",
    featureId: "skill-invocation-policy",
    fidelity: "exact",
    implementationPaths: [
      "packages/core/src/render-codex-skill-sidecars.ts",
      "packages/core/src/skill-policy.ts",
      "packages/core/src/__tests__/skill-invocation-policy.test.ts",
      "docs/reference/features/skills.md",
    ],
    limitations: [
      "Scope is invocation eligibility only, not model compliance or user invocation. Explicit provider overrides are outside this judgment.",
    ],
    scope:
      "The resolved implicit_invocation boolean is represented directly as policy.allow_implicit_invocation in agents/openai.yaml.",
    target: "codex",
  },
  {
    authorityHash:
      // Reviewed the stricter `tools` and hook attachment shapes. implicit_invocation is unchanged.
      // The prerelease correction leaves Claude's boolean inversion and native override precedence intact.
      "sha256:2deb1166cd601eccc51cd44cae235984672fef71d36c2b81d49660fb2166858c",
    capabilityId: "skill-invocation",
    featureId: "skill-invocation-policy",
    fidelity: "equivalent",
    implementationPaths: [
      "packages/core/src/render.ts",
      "packages/core/src/skill-policy.ts",
      "packages/core/src/__tests__/skill-invocation-policy.test.ts",
      "docs/reference/features/skills.md",
    ],
    limitations: [
      "Scope is invocation eligibility only; this does not disable explicit user invocation or prove runtime enforcement. Explicit provider overrides are outside this judgment.",
    ],
    scope:
      "The resolved implicit_invocation boolean is inverted into disable-model-invocation; false eligibility becomes true disablement and vice versa.",
    target: "claude",
  },
  {
    authorityHash:
      // Reviewed the stricter hook attachment shape. The projected agent fields are unchanged.
      // Only the metadata version pattern changed. Native TOML fields and the advisory skills preface are unchanged.
      "sha256:e7b9cce828f7fe1435c28acf4d283a479bb2d19d9c63f8192621bc0864ffe855",
    capabilityId: "project-agents",
    featureId: "project-agents",
    fidelity: "partial",
    implementationPaths: [
      "packages/core/src/render.ts",
      "packages/core/src/project-agent-preprocess.ts",
      "packages/core/src/project-agent-skills.ts",
      "packages/core/src/__tests__/project-agent-skills.test.ts",
      "apps/skillset/src/__tests__/skillset.test.ts",
      "docs/reference/features/agents.md",
    ],
    limitations: [
      "The skills preface is advisory, not target-enforced skill metadata. Provider-only fields require explicit provider configuration.",
    ],
    scope:
      "Project-agent name, description and instructions receive native TOML fields; shared skill-loading intent is only an instruction preface.",
    target: "codex",
  },
  {
    authorityHash:
      // Version syntax leaves literal rule ordering intact. Wildcard expansion remains outside this scope.
      "sha256:3af77eab36e5e1ef1bdbf807fe73fc2a3dc774de665e609901d6e63e0919d0d4",
    capabilityId: "project-rules",
    featureId: "project-instructions",
    fidelity: "synthesized",
    implementationPaths: [
      "packages/core/src/render-rules.ts",
      "packages/core/src/render-standard-instructions.ts",
      "packages/core/src/__tests__/render-standard-instructions.test.ts",
      "apps/skillset/src/__tests__/authoring-model-rules.test.ts",
      "docs/reference/features/rules.md",
    ],
    limitations: [
      "This judgment excludes paths narrowing, which is degraded, and wildcard scopes, whose tree expansion and provider glob differences have separate render results. It describes generated files only. Native context limits and AGENTS.override.md shadowing still apply.",
    ],
    scope:
      "Generated rules with literal directory scope and no paths narrowing are combined in deterministic source-path order into the directory AGENTS.md.",
    target: "codex",
  },
  {
    authorityHash:
      "sha256:55285e8ca5692bdf3d9e6deb60fc9ef85a54267760413aa27723953605577ce0",
    capabilityId: "native-hooks",
    featureId: "plugin-hooks",
    fidelity: "provider-only",
    implementationPaths: [
      "packages/core/src/hooks.ts",
      "packages/core/src/render-hooks.ts",
      "packages/core/src/hook-capabilities.ts",
      "docs/reference/features/hooks.md",
    ],
    limitations: [
      "The declaration is provider-native; identically spelled events on other providers do not establish equivalence. Use adaptive hooks for explicitly supported adaptation. Explicit marked command arguments use the separately validated resource-lifting path and are outside this pass-through judgment.",
    ],
    scope:
      "Claude-native plugin hook declarations without explicit marked resource arguments retain Claude event and handler semantics through validated pass-through.",
    target: "claude",
  },
  {
    authorityHash:
      // Reviewed plugin-config defaults. They add no agent component to the pinned Codex plugin format.
      // Reviewed the stricter hook attachment shape. It adds no agent component.
      // The prerelease correction adds no component to the pinned Codex plugin format.
      "sha256:4652175be7f175fc6746165e34b9537fd1d2d65082e7a675d7b381641f164c18",
    capabilityId: "plugin-agents",
    featureId: "plugin-agents",
    fidelity: "unavailable",
    implementationPaths: [
      "packages/core/src/render.ts",
      "apps/skillset/src/__tests__/skillset.test.ts",
      "docs/reference/features/agents.md",
    ],
    limitations: [
      "This is a plugin-packaging limitation. It does not mean Codex project agents are unavailable.",
    ],
    scope:
      "The pinned Codex plugin contract has no plugin agents component; Skillset cannot faithfully emit plugin-packaged agents there.",
    target: "codex",
  },
];

/** Reviewed implementation content; the crosswalk regression gate rejects drift. */
export const CAPABILITY_IMPLEMENTATION_EVIDENCE = [
  {
    contentHash:
      "sha256:d10cb0004cb89c6c70ee5bc3e1ae91c15a52618cf9acece984bcc991195d61bd",
    path: "packages/core/src/plugin-manifest-identity.ts",
  },
  {
    contentHash:
      "sha256:ef066fa15c81e4702d6479f2bf7296b8836374bdc6a18a592630cb7d8dcd762f",
    path: "packages/core/src/import-manifest-roundtrip.ts",
  },
  {
    contentHash:
      // Reviewed listing loss evidence: description and keywords moved into shared helpers and
      // pluginManifestListingFields was added. Manifest name identity is unchanged.
      "sha256:99f942f7d475c60e33b40e0de1e62ab8ef9b505a59ff7e41235b69501da2de7c",
    path: "packages/core/src/render-plugin-manifest.ts",
  },
  {
    contentHash:
      // Reviewed runtime reference capture (now told which notices import renamed) and manifest scope capture after the hook boundary. Both read staged files only; Claude name and description qualification is unchanged.
      // The portable skill key list moved to schema unchanged. Direct Claude manifest identity and override exclusions still apply.
      "sha256:09645e69929e1c451dbe2d32e2f7f4b1de85b256507af60b9cb7ddeaa92d9bf9",
    path: "apps/skillset/src/import.ts",
  },
  {
    contentHash:
      "sha256:0666363e0f3b5818fe839f0a03887f72cace704ff494bff34776c46df0e27863",
    path: "packages/core/src/path.ts",
  },
  {
    contentHash:
      // Reviewed the Behavior section added to the adoption report and the helpers its receipt shares. They only count records adoption already keeps; the identity proof is unchanged.
      "sha256:2104591cde4427e126ba11414583d35ed4de6b59823c5d164985f3c14f455cf0",
    path: "apps/skillset/src/adopt.ts",
  },
  {
    contentHash:
      // Reviewed the list of reconcile sources that a build rechecks. Import and adoption are untouched and build order is unchanged.
      // Catalog diagnostics and cleanup roots do not qualify an absent or failed Claude manifest as an identity round trip.
      "sha256:4610bd8a9cc063c4357000b52a53b61ccfe16de7a86390e592aac841f93aafe7",
    path: "packages/core/src/build.ts",
  },
  {
    contentHash:
      "sha256:e7be2ba62a564c10f5fd37ea4106b776d84de25695a0e740716bbccf55a8ea46",
    path: "packages/core/src/__tests__/import-manifest-roundtrip.test.ts",
  },
  {
    contentHash:
      "sha256:1b15aefb0d36f4e8352c978e30219fff4ea6ba6c094aa41e007ede6cfc9f3f6c",
    path: "apps/skillset/src/__tests__/adopt-manifest-roundtrip.test.ts",
  },
  {
    contentHash:
      // Reviewed the adoption report and receipt Behavior paragraph. Manifest identity guidance is unchanged.
      "sha256:5a3e78b73bf65367e3378194d6808ca1e417ddbe55454f4650dfeafe72063dac",
    path: "docs/guides/importing.md",
  },
  {
    contentHash:
      "sha256:49f70534f37a4d7413e38b87fcd42d63284fd184ec114b7060dc89fabdd4b004",
    path: "apps/skillset/src/__tests__/authoring-model-rules.test.ts",
  },
  {
    contentHash:
      // Reviewed the lint reference recorder. It only observes sidecar references; rendered bytes are unchanged.
      "sha256:f308badc2599646250d6ed335657cf3ea1c2e0e1472efd6f5761f95708b19bbe",
    path: "packages/core/src/render-codex-skill-sidecars.ts",
  },
  {
    contentHash:
      // Reviewed the lint reference recorder. It only observes agent and island references; rendered bytes are unchanged.
      // Reviewed the generated-lock marker. It labels lock files in memory; their bytes are unchanged.
      // Reviewed the lock-location and portable-name refusals. They stop a build before writing; rendered bytes are unchanged.
      // Reviewed the marketplace source hash. It drops change event times from a lock hash; rendered bytes are unchanged.
      // The optional catalog writer shares license resolution. Invocation inversion, Codex project-agent prefaces and plugin agent exclusions are unchanged.
      // Passing scopes to the catalog renderer leaves provider invocation and agent rendering unchanged.
      "sha256:c5f9819e3c97afcdf1d216556ff316ad43f37cfd140c9b539c44b9a105f9d071",
    path: "packages/core/src/render.ts",
  },
  {
    contentHash:
      "sha256:28cbfca4c3383b136c4bb27bd6bcbdc1144c5d0aba95f71704a2c2c34478689a",
    path: "packages/core/src/skill-policy.ts",
  },
  {
    contentHash:
      "sha256:c1efd8f659af4b136d97994960cf3512ba40164bb9cde5e47f8be06ae7af7d41",
    path: "packages/core/src/__tests__/skill-invocation-policy.test.ts",
  },
  {
    contentHash:
      // Reviewed the lint reference recorder. It only passes the recorder through; agent prompts are unchanged.
      // Reviewed the fragment flag. It only labels recorded references; agent prompts are unchanged.
      "sha256:7b73e5b9a0c4832cc25acd9159674b60dd54c188e7cc42f38f556fd4467eff29",
    path: "packages/core/src/project-agent-preprocess.ts",
  },
  {
    contentHash:
      "sha256:55e9dd9ee368a1153e2cf9262f98ea3cee428884e884ab680efd443e64d69085",
    path: "packages/core/src/project-agent-skills.ts",
  },
  {
    contentHash:
      "sha256:38865be157c31c3be4de6b3a12a027946cf0e9d6847faed38e24dcc50c4c6105",
    path: "packages/core/src/__tests__/project-agent-skills.test.ts",
  },
  {
    contentHash:
      "sha256:ca97c0c8eeed3b6695f37fded00e8c64314e4741af9435711e48e9f51776b724",
    path: "apps/skillset/src/__tests__/skillset.test.ts",
  },
  {
    contentHash:
      // Reviewed the lint reference recorder. It only observes rule references; rendered bytes are unchanged.
      "sha256:bc9dd6563bd722d08f6ec618dbf1490811dd851984072eeba5e7364d0e336c06",
    path: "packages/core/src/render-rules.ts",
  },
  {
    contentHash:
      "sha256:9caceb36a59ab9eedf2ef63575c9b781a54c2d46b02a802321584712881a8f35",
    path: "packages/core/src/render-standard-instructions.ts",
  },
  {
    contentHash:
      "sha256:ea2548155b937c075f2d7b5aaf105866ff36a92bee277cba3d812fd94a8297f2",
    path: "packages/core/src/__tests__/render-standard-instructions.test.ts",
  },
  {
    contentHash:
      "sha256:6d7ef2f51e4dc51c37723b529745ed8cf71e26d01ee46ae73d88a99eec7b4751",
    path: "packages/core/src/hooks.ts",
  },
  {
    contentHash:
      "sha256:e7a0fbd70f0d522c6754ddf152dadeed55cdbbaa87d0dd2ae148d2680dc49ba6",
    path: "packages/core/src/render-hooks.ts",
  },
  {
    contentHash:
      "sha256:e826d394225da940ec7693ebf4887feb4f0e94d9c482bfa5961e97d0afc36fa1",
    path: "packages/core/src/hook-capabilities.ts",
  },
  {
    contentHash:
      // Serving checks describe catalog compatibility. They make no change to Claude or Codex invocation eligibility.
      // The new filename guidance applies to catalog paths only. Invocation eligibility is unchanged.
      "sha256:820d41041386da3e268bb43ade11b0496bc142dfb82aa1f9c789af79c02ed39e",
    path: "docs/reference/features/skills.md",
  },
  {
    contentHash:
      "sha256:e85bc19d3efd02d7f03adff48a57ee12b0d1c4d08502d59b203fbc72a974fdf1",
    path: "docs/reference/features/agents.md",
  },
  {
    contentHash:
      "sha256:1a700ec8655b57dc0d885f435d598014db0f01e08504a61f5d0d03b4d1b3c94d",
    path: "docs/reference/features/rules.md",
  },
  {
    contentHash:
      // Claude preserves fractional seconds and handler-level status. Codex requires whole seconds.
      "sha256:92bc5173aaeeb7bd4d0fdd15427d44adadec63c23b0115061a0f0e2285a70761",
    path: "docs/reference/features/hooks.md",
  },
] as const;

/** Join current authorities without converting structural support into semantics. */
export const compareCapability = (
  definition: CapabilityDefinition,
  targets: readonly TargetName[]
): readonly CapabilityComparison[] => {
  assertCapabilityAuthorities();
  const featureIds = [
    ...new Set([
      ...definition.featureIds,
      ...(definition.family === "standards"
        ? definition.standardProfileIds.flatMap((id) =>
            getStandardProfile(id).envelopes.map(
              (envelope) => envelope.featureId
            )
          )
        : []),
    ]),
  ].toSorted(compareStrings);
  return featureIds.flatMap((featureId) => {
    const feature = getSkillsetFeature(featureId);
    if (feature === undefined) {
      throw new Error(`skillset: missing crosswalk feature ${featureId}`);
    }
    return [...new Set(targets)]
      .toSorted(compareStrings)
      .map((target): CapabilityComparison => {
        const support = feature.targetSupport[target];
        const destinationId = support.provider?.destinationFormat;
        const destination =
          destinationId === undefined
            ? undefined
            : getProviderDestinationFormatSnapshot(destinationId);
        const evidence = [
          ...new Map(
            [...feature.evidence, ...(support.evidence ?? [])].map((item) => {
              const id = featureEvidenceId(item);
              return [id, { ...item, id }] as const;
            })
          ).values(),
        ].toSorted((left, right) => compareStrings(left.id, right.id));
        const authorityHash = capabilityAuthorityHash(
          definition,
          featureId,
          target
        );
        const judgment = judgments.find(
          (entry) =>
            entry.capabilityId === definition.id &&
            entry.featureId === featureId &&
            entry.target === target
        );
        const assessment = assessPinnedCapabilityJudgment(
          judgment,
          authorityHash
        );
        const paths = pluginPaths(featureId, target);
        return {
          authorityHash,
          evidenceStatus:
            judgment === undefined
              ? "missing"
              : judgment.authorityHash === authorityHash
                ? "current"
                : "stale",
          canonical: {
            contracts: definition.sourceContractIds,
            shape: feature.sourceShape,
          },
          capabilityId: definition.id,
          ...(destination === undefined ? {} : { destination }),
          ...paths,
          evidence,
          featureId,
          fidelity: assessment.fidelity,
          implementationEvidence:
            judgment === undefined
              ? []
              : CAPABILITY_IMPLEMENTATION_EVIDENCE.filter(({ path }) =>
                  judgment.implementationPaths.includes(path)
                ),
          limitations: [
            ...(target === "codex" && paths.providerDefault !== undefined
              ? ["The provider default describes the legacy Codex plugin format. Skillset writes the shared Agent Plugins package."]
              : []),
            ...assessment.reasons,
            ...(assessment.fidelity === "unknown"
              ? []
              : (judgment?.limitations ?? [])),
            ...(support.reason === undefined ? [] : [support.reason]),
          ],
          ...(support.provider === undefined
            ? {}
            : { providerEvidence: support.provider }),
          realization: {
            description: support.note ?? feature.summary,
            destinationSupport: support.status,
            owner: feature.renderOwner,
          },
          ...(judgment !== undefined && assessment.fidelity !== "unknown"
            ? { semanticScope: judgment.scope }
            : {}),
          standards: definition.standardProfileIds,
          target,
          title: definition.title,
        };
      });
  });
};
