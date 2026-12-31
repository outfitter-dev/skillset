export type StandardCompatibilityId = "mcp-skills-extension";

export type StandardLifecycleStatus = "adopted" | "candidate" | "retired";

export interface StandardCompatibilitySource {
  readonly note?: string;
  readonly url: string;
}

export interface StandardCompatibilityEntry {
  readonly contentHash: `sha256:${string}`;
  readonly extensionId: string;
  readonly id: StandardCompatibilityId;
  readonly limits: {
    readonly maxResourcesPerSkill: number;
    readonly maxTotalResourceBytesPerSkill: number;
  };
  readonly observedAt: string;
  readonly optionalMethods: readonly string[];
  readonly protocolRevision: string;
  readonly proposal: string;
  readonly proposalStatus: "Final";
  readonly mergedAt: string;
  readonly extensionStage: "beta";
  readonly requiredMethods: readonly string[];
  readonly revision: string;
  readonly skillFormat: {
    readonly directoryNameMatchesSkillName: boolean;
    readonly name: string;
  };
  readonly sources: readonly StandardCompatibilitySource[];
  readonly status: StandardLifecycleStatus;
}

interface ConsumerEvidence {
  readonly consumer: string;
  readonly limitations: readonly string[];
  readonly observedAt: string;
  readonly source: StandardCompatibilitySource;
  readonly standardId: StandardCompatibilityId;
}

interface SubmissionProfile extends ConsumerEvidence {
  readonly id: "openai-plugin-submission-skill-import";
  readonly status: "withdrawn";
  readonly mode: "submission-snapshot";
  readonly limits: {
    readonly maxArchiveBytesPerScan: number;
    readonly maxCatalogPagesPerScan: number;
    readonly maxResourcesPerSkill: number;
    readonly maxSkillMarkdownBytes: number;
    readonly maxSkillsPerScan: number;
    readonly maxSupportingFileBytes: number;
    readonly maxTotalResourceBytesPerSkill: number;
  };
}

interface ClaudeCodeProfile extends ConsumerEvidence {
  readonly mode: "runtime";
  readonly minimumVersion: string;
  readonly skillName: "<server>:<skill>";
  readonly approval: "version-bound";
  readonly unavailable: readonly string[];
  readonly rejectedExtensions: readonly string[];
}

interface CurrentClaudeCodeProfile extends ClaudeCodeProfile {
  readonly id: "claude-code-mcp-skills";
  readonly status: "documented";
  readonly rejectedNames: readonly string[];
  readonly limits: {
    readonly maxSkillsPerServer: number;
    readonly maxResourcesPerSkill: number;
    readonly maxTotalResourceBytesPerSkill: number;
  };
}

interface HistoricalClaudeCodeProfile extends ClaudeCodeProfile {
  readonly id: "claude-code-mcp-skills-2026-11-24";
  readonly status: "historical";
  readonly rejectBinary: boolean;
  readonly rejectedDirectories: readonly string[];
  readonly limits: {
    readonly maxTextFileBytes: number;
    readonly maxTotalResourceBytesPerSkill: number;
  };
}

export type StandardConsumerProfile =
  | CurrentClaudeCodeProfile
  | HistoricalClaudeCodeProfile
  | SubmissionProfile;
export type StandardConsumerProfileId = StandardConsumerProfile["id"];

export interface StandardCompatibilityRegistry {
  readonly consumers: readonly StandardConsumerProfile[];
  readonly standards: readonly StandardCompatibilityEntry[];
}

const deepFreeze = <T>(value: T): T => {
  if (value === null || typeof value !== "object") {
    return value;
  }
  Object.freeze(value);
  for (const nested of Object.values(value)) {
    deepFreeze(nested);
  }
  return value;
};

const assertIdentifier = (value: string, label: string): void => {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(value)) {
    throw new Error(`skillset: invalid ${label} ${value}`);
  }
};

const assertRequiredText = (value: string, label: string): void => {
  if (value.trim().length === 0) {
    throw new Error(`skillset: ${label} is required`);
  }
};

const assertObservedDate = (value: string, label: string): void => {
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/u.test(value) ||
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== value
  ) {
    throw new Error(`skillset: ${label} has invalid observation date ${value}`);
  }
};

const assertSource = (
  source: StandardCompatibilitySource,
  label: string
): void => {
  let parsed: URL;
  try {
    parsed = new URL(source.url);
  } catch {
    throw new Error(`skillset: ${label} requires an HTTPS source URL`);
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.username.length > 0 ||
    parsed.password.length > 0
  ) {
    throw new Error(`skillset: ${label} requires an HTTPS source URL`);
  }
};

const assertPositiveLimits = (limits: object, label: string): void => {
  if (
    Object.values(limits).some(
      (value) => !Number.isSafeInteger(value) || value <= 0
    )
  ) {
    throw new Error(`skillset: ${label} requires positive integer limits`);
  }
};

const assertMethodSets = (entry: StandardCompatibilityEntry): void => {
  const required = new Set(entry.requiredMethods);
  const optional = new Set(entry.optionalMethods);
  if (
    required.size === 0 ||
    required.size !== entry.requiredMethods.length ||
    optional.size !== entry.optionalMethods.length ||
    entry.requiredMethods.some((method) => optional.has(method))
  ) {
    throw new Error(
      `skillset: standard compatibility entry ${entry.id} requires unique, non-empty required methods disjoint from optional methods`
    );
  }
};

const consumerStates = {
  "claude-code-mcp-skills": { mode: "runtime", status: "documented" },
  "claude-code-mcp-skills-2026-11-24": {
    mode: "runtime",
    status: "historical",
  },
  "openai-plugin-submission-skill-import": {
    mode: "submission-snapshot",
    status: "withdrawn",
  },
} as const satisfies Record<
  StandardConsumerProfileId,
  Pick<StandardConsumerProfile, "mode" | "status">
>;

const assertConsumerState = (profile: StandardConsumerProfile): void => {
  const expected = consumerStates[profile.id];
  if (expected === undefined || profile.mode !== expected.mode) {
    throw new Error(
      `skillset: standard consumer profile ${profile.id} requires ${expected?.mode ?? "a known"} mode`
    );
  }
  if (profile.status !== expected.status) {
    throw new Error(
      `skillset: invalid status for standard consumer profile ${profile.id}`
    );
  }
};

export const assertStandardCompatibilityRegistry = (
  registry: StandardCompatibilityRegistry
): void => {
  const standardsById = new Map<string, StandardCompatibilityEntry>();
  for (const entry of registry.standards) {
    assertIdentifier(entry.id, "standard compatibility ID");
    if (standardsById.has(entry.id)) {
      throw new Error(
        `skillset: duplicate standard compatibility ID ${entry.id}`
      );
    }
    standardsById.set(entry.id, entry);
    if (
      !(["adopted", "candidate", "retired"] as const).includes(entry.status)
    ) {
      throw new Error(
        `skillset: standard compatibility entry ${entry.id} has invalid status ${entry.status}`
      );
    }
    assertObservedDate(entry.mergedAt, "SEP merge");
    if (entry.proposalStatus !== "Final" || entry.extensionStage !== "beta") {
      throw new Error(
        "skillset: unexpected MCP Skills specification lifecycle"
      );
    }
    assertRequiredText(
      entry.extensionId,
      `standard compatibility entry ${entry.id} extensionId`
    );
    assertRequiredText(
      entry.proposal,
      `standard compatibility entry ${entry.id} proposal`
    );
    assertRequiredText(
      entry.protocolRevision,
      `standard compatibility entry ${entry.id} protocolRevision`
    );
    assertRequiredText(
      entry.skillFormat.name,
      `standard compatibility entry ${entry.id} skill format name`
    );
    if (!/^[a-f0-9]{40}$/u.test(entry.revision)) {
      throw new Error(
        `skillset: standard compatibility entry ${entry.id} requires a full immutable revision`
      );
    }
    if (!/^sha256:[a-f0-9]{64}$/u.test(entry.contentHash)) {
      throw new Error(
        `skillset: standard compatibility entry ${entry.id} requires an exact SHA-256 content hash`
      );
    }
    assertObservedDate(
      entry.observedAt,
      `standard compatibility entry ${entry.id}`
    );
    if (entry.sources.length === 0) {
      throw new Error(
        `skillset: standard compatibility entry ${entry.id} requires source evidence`
      );
    }
    for (const source of entry.sources) {
      assertSource(source, `standard compatibility entry ${entry.id}`);
    }
    assertPositiveLimits(
      entry.limits,
      `standard compatibility entry ${entry.id}`
    );
    assertMethodSets(entry);
  }

  const consumerIds = new Set<string>();
  for (const profile of registry.consumers) {
    assertIdentifier(profile.id, "standard consumer profile ID");
    if (consumerIds.has(profile.id)) {
      throw new Error(
        `skillset: duplicate standard consumer profile ID ${profile.id}`
      );
    }
    consumerIds.add(profile.id);
    const standard = standardsById.get(profile.standardId);
    if (standard === undefined) {
      throw new Error(
        `skillset: standard consumer profile ${profile.id} references missing standard ${profile.standardId}`
      );
    }
    assertConsumerState(profile);
    assertRequiredText(
      profile.consumer,
      `standard consumer profile ${profile.id} consumer`
    );
    assertObservedDate(
      profile.observedAt,
      `standard consumer profile ${profile.id}`
    );
    assertSource(profile.source, `standard consumer profile ${profile.id}`);
    assertPositiveLimits(
      profile.limits,
      `standard consumer profile ${profile.id}`
    );
    if (
      "maxResourcesPerSkill" in profile.limits &&
      profile.limits.maxResourcesPerSkill > standard.limits.maxResourcesPerSkill
    ) {
      throw new Error(
        `skillset: standard consumer profile ${profile.id} exceeds standard ${standard.id} resource bounds`
      );
    }
    if (
      profile.limits.maxTotalResourceBytesPerSkill >
      standard.limits.maxTotalResourceBytesPerSkill
    ) {
      throw new Error(
        `skillset: standard consumer profile ${profile.id} exceeds standard ${standard.id} byte bounds`
      );
    }
  }
};

export const defineStandardCompatibilityRegistry = (
  registry: StandardCompatibilityRegistry
): StandardCompatibilityRegistry => {
  assertStandardCompatibilityRegistry(registry);
  return deepFreeze({
    consumers: structuredClone(registry.consumers).toSorted((left, right) =>
      left.id.localeCompare(right.id)
    ),
    standards: registry.standards
      .map((entry) => ({
        ...entry,
        limits: { ...entry.limits },
        optionalMethods: [...entry.optionalMethods],
        requiredMethods: [...entry.requiredMethods],
        skillFormat: { ...entry.skillFormat },
        sources: entry.sources.map((source) => ({ ...source })),
      }))
      .toSorted((left, right) => left.id.localeCompare(right.id)),
  });
};

const standardEntries = [
  {
    contentHash:
      "sha256:6e33a33762783a02dc4c13c889dda5b8d7c525649012cf77da12d80c04ce6851",
    extensionId: "io.modelcontextprotocol/skills",
    extensionStage: "beta",
    id: "mcp-skills-extension",
    limits: {
      maxResourcesPerSkill: 512,
      maxTotalResourceBytesPerSkill: 16 * 1024 * 1024,
    },
    mergedAt: "2026-09-13",
    observedAt: "2026-12-31",
    optionalMethods: ["resources/directory/read"],
    proposal: "SEP-2640",
    proposalStatus: "Final",
    protocolRevision: "2026-07-28",
    requiredMethods: ["resources/read", "skills/get", "skills/list"],
    revision: "0daf88cf65b3ce45b75a8c76e05564561d758a62",
    skillFormat: {
      directoryNameMatchesSkillName: true,
      name: "Agent Skills",
    },
    sources: [
      {
        note: "Immutable Beta extension text for the Final proposal.",
        url: "https://github.com/modelcontextprotocol/ext-skills/blob/0daf88cf65b3ce45b75a8c76e05564561d758a62/specification/beta/skills.mdx",
      },
      {
        note: "The proposal merged on September 13, 2026.",
        url: "https://github.com/modelcontextprotocol/modelcontextprotocol/pull/2640",
      },
    ],
    status: "candidate",
  },
] as const satisfies readonly StandardCompatibilityEntry[];

const claudeCode = {
  approval: "version-bound",
  consumer: "Claude Code",
  minimumVersion: "2.1.331",
  mode: "runtime",
  skillName: "<server>:<skill>",
  source: {
    url: "https://code.claude.com/docs/en/mcp#use-skills-from-mcp-servers",
  },
  standardId: "mcp-skills-extension",
} as const;

const consumerProfiles = [
  {
    ...claudeCode,
    id: "claude-code-mcp-skills",
    limitations: [
      "Scanned skills can skip media and dependency lock files. Unreadable archives and compiled or minified code can fail scanning.",
      "Cloud sessions depend on plan and settings. Direct servers can be disabled with disableDirectMcpSkills.",
      "The permission pattern is Skill(mcp__<server>__*). Approval can depend on the invocation and mode.",
    ],
    limits: {
      maxResourcesPerSkill: 512,
      maxSkillsPerServer: 100,
      maxTotalResourceBytesPerSkill: 16 * 1024 * 1024,
    },
    observedAt: "2026-12-31",
    rejectedExtensions: [".zip"],
    rejectedNames: [".DS_Store"],
    status: "documented",
    unavailable: ["-p", "GitHub Actions", "Agent SDK"],
  },
  {
    ...claudeCode,
    id: "claude-code-mcp-skills-2026-11-24",
    limitations: [
      "Historical compatibility guidance only. Interpret the November KB limits in 1024-byte units. The live documentation has since changed.",
    ],
    limits: {
      maxTextFileBytes: 100 * 1024,
      maxTotalResourceBytesPerSkill: 400 * 1024,
    },
    observedAt: "2026-11-24",
    rejectBinary: true,
    rejectedDirectories: ["dist"],
    rejectedExtensions: [
      ".zip",
      ".tar",
      ".tar.gz",
      ".tgz",
      ".gz",
      ".bz2",
      ".xz",
      ".7z",
      ".rar",
    ],
    status: "historical",
    unavailable: ["cloud sessions", "-p", "Agent SDK"],
  },
  {
    consumer: "OpenAI plugin submission",
    id: "openai-plugin-submission-skill-import",
    limitations: [
      "Imports are submission-time snapshots, not live runtime skill discovery.",
      "The importer implements a bounded static subset of the MCP Skills extension.",
      "The documented resource example includes URI and digest but omits the extension specification's required size field.",
      "If any skill entry fails validation, tool discovery can still succeed while the draft's imported skills remain unchanged.",
    ],
    limits: {
      maxArchiveBytesPerScan: 8 * 1024 * 1024,
      maxCatalogPagesPerScan: 10,
      maxResourcesPerSkill: 100,
      maxSkillMarkdownBytes: 256 * 1024,
      maxSkillsPerScan: 5,
      maxSupportingFileBytes: 1024 * 1024,
      maxTotalResourceBytesPerSkill: 5 * 1024 * 1024,
    },
    mode: "submission-snapshot",
    observedAt: "2026-12-31",
    source: {
      note: "The September 11 submission snapshot is historical. The December 31 page no longer describes the skills/list importer.",
      url: "https://developers.openai.com/plugins/build/mcp-server",
    },
    standardId: "mcp-skills-extension",
    status: "withdrawn",
  },
] as const satisfies readonly StandardConsumerProfile[];

export const standardCompatibilityRegistry =
  defineStandardCompatibilityRegistry({
    consumers: consumerProfiles,
    standards: standardEntries,
  });

export const standardCompatibilityEntries =
  standardCompatibilityRegistry.standards;

export const standardConsumerProfiles = standardCompatibilityRegistry.consumers;

export const getStandardCompatibilityEntry = (
  id: StandardCompatibilityId
): StandardCompatibilityEntry => {
  const entry = standardCompatibilityEntries.find(
    (candidate) => candidate.id === id
  );
  if (entry === undefined) {
    throw new Error(`skillset: missing standard compatibility entry ${id}`);
  }
  return entry;
};

export const getStandardConsumerProfile = <
  Id extends StandardConsumerProfileId,
>(
  id: Id
): Extract<StandardConsumerProfile, { id: Id }> => {
  const profile = standardConsumerProfiles.find(
    (candidate): candidate is Extract<StandardConsumerProfile, { id: Id }> =>
      candidate.id === id
  );
  if (profile === undefined) {
    throw new Error(`skillset: missing standard consumer profile ${id}`);
  }
  return profile;
};
