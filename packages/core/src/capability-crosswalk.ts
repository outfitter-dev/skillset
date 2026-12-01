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
import { getSkillsetFeature } from "./feature-registry";
import type {
  SkillsetFeatureId,
  SkillsetFeatureEvidence,
  SkillsetProviderSupportEvidence,
  SkillsetTargetSupportStatus,
} from "./feature-registry";
import { compareStrings } from "./path";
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
      // oxlint-disable-next-line sort-keys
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
      "sha256:19713db35fc38ff601965fb3ad88fa98e74d9e9c3cc3bf744f48c14915046a33",
    capabilityId: "claude-manifest-identity",
    featureId: "plugin-manifests",
    fidelity: "exact",
    implementationPaths: [
      "packages/core/src/import-manifest-roundtrip.ts",
      "packages/core/src/render-plugin-manifest.ts",
      "packages/core/src/plugin-manifest-identity.ts",
      "apps/skillset/src/import.ts",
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
      "sha256:86162871ff9d4e0de5c9cddf498cdeb564cd5adb90018a8e60eb809a4f1bb4d7",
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
      "sha256:8ef90765af35eee69eabc5d166e12f82afe0b6b72859a2e7d7cd2bb41b523bce",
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
      "sha256:e0334f3d7d50f07395dcf19d04261e1d9e62dc4eb7785eb1688d9327f9e1c241",
    capabilityId: "project-agents",
    featureId: "project-agents",
    fidelity: "partial",
    implementationPaths: [
      "packages/core/src/render.ts",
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
      "sha256:1c7c37291996f44896222e680259fe9f9fcb196735d529d18d65fee97c42bba4",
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
      "This judgment excludes paths narrowing, which is degraded, and wildcard scopes, which are unsupported. It describes generated files only. Native context limits and AGENTS.override.md shadowing still apply.",
    ],
    scope:
      "Generated rules with literal directory scope and no paths narrowing are combined in deterministic source-path order into the directory AGENTS.md.",
    target: "codex",
  },
  {
    authorityHash:
      "sha256:69cdb29880ac838f610030b9a714229efeb9fa034c35cd909426e1a0f5ac65fd",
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
      "The declaration is provider-native; identically spelled events on other providers do not establish equivalence. Use adaptive hooks for explicitly supported adaptation.",
    ],
    scope:
      "Claude-native plugin hook declarations retain Claude event and handler semantics through validated pass-through.",
    target: "claude",
  },
  {
    authorityHash:
      "sha256:78204cd4eeafac8f51c188cb9155d7f47e9702f4c4515224d033ed0f865f66d8",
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
      "sha256:9aae325c89c69850911d3a5b4566132b21aae5f2c5a9b9977ae106639505ce87",
    path: "packages/core/src/render-plugin-manifest.ts",
  },
  {
    contentHash:
      "sha256:15202f1df9b1110ef430e6cf7e5fb51fea2f660e380ea48376b33bcbde0e10fa",
    path: "apps/skillset/src/import.ts",
  },
  {
    contentHash:
      "sha256:dd8de49cb722b452190ec31543781abb8f6272711b3960deea7f7bf17a374e00",
    path: "apps/skillset/src/adopt.ts",
  },
  {
    contentHash:
      "sha256:72533296cfbbd54a40dd7910d00c174239a9184d84bfe1323ddff80049da7d78",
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
      "sha256:9c26cf845810e05b38b7d4f24027d79bf9d8b8ce609819f76e26b67914fe7b40",
    path: "docs/guides/importing.md",
  },
  {
    contentHash:
      "sha256:6e0a1024c6eefc5c2edd4ffd67cc41ee48f869d4ed0213e3075152685aaafbeb",
    path: "apps/skillset/src/__tests__/authoring-model-rules.test.ts",
  },
  {
    contentHash:
      "sha256:5fa1039d810f8544d156af883f294bb287346c8faabb11cf173596a0d1aa420f",
    path: "packages/core/src/render-codex-skill-sidecars.ts",
  },
  {
    contentHash:
      "sha256:a3cd690ca95a2b4ea42e18bfee256c31cb222ec5a2923b74a86b528f6336c505",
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
      "sha256:98db4ceaabaa00aa6cbcf63a6e1224d526186d2fee6f0e05fe52d5ad9d855ac2",
    path: "apps/skillset/src/__tests__/skillset.test.ts",
  },
  {
    contentHash:
      "sha256:a3eb58e3a089c6d02cbc2764dcef12f95d5cc92408583bfe8748840176c777c4",
    path: "packages/core/src/render-rules.ts",
  },
  {
    contentHash:
      "sha256:608f1171d11ce31c910871a2027a2d6909a3a1106e750d5057eea46eebae33c2",
    path: "packages/core/src/render-standard-instructions.ts",
  },
  {
    contentHash:
      "sha256:ea2548155b937c075f2d7b5aaf105866ff36a92bee277cba3d812fd94a8297f2",
    path: "packages/core/src/__tests__/render-standard-instructions.test.ts",
  },
  {
    contentHash:
      "sha256:8659ebcef8468a700f3240075b2f6128fd21cccd2364379734e7057239d75d70",
    path: "packages/core/src/hooks.ts",
  },
  {
    contentHash:
      "sha256:68a0eba7f8a144e4cc6da29c5435df929395aad1bb94086e88ce99e7f271cf0d",
    path: "packages/core/src/render-hooks.ts",
  },
  {
    contentHash:
      "sha256:e826d394225da940ec7693ebf4887feb4f0e94d9c482bfa5961e97d0afc36fa1",
    path: "packages/core/src/hook-capabilities.ts",
  },
  {
    contentHash:
      "sha256:ca8a77f9780c48bbb0161194c2108ac945c0e040fefe23792dcd9ec5532eee79",
    path: "docs/reference/features/skills.md",
  },
  {
    contentHash:
      "sha256:e721f30c2fdf7587f0bb7660c6e63b21500453d24b853e6a0fa7ead01d1b14fc",
    path: "docs/reference/features/agents.md",
  },
  {
    contentHash:
      "sha256:c4c5336a510285a4489beb5b2987e96a50a6fb902584ca2205d025f5b0914aa0",
    path: "docs/reference/features/rules.md",
  },
  {
    contentHash:
<<<<<<< HEAD
      "sha256:a8119f7c2ead5c0db569c2e0735de8628395138918676a1474366a869bfbefbc",
=======
      "sha256:0b5043c3669064e80731c47148a9f9653249ed9d505ca9db54f9c8d9efb091ef",
>>>>>>> bf7c7ce7 (feat: port backlog batch 858-877)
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
              const id = `${item.kind}:${item.ref}`;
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
