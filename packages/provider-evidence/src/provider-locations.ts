import { PROVIDER_SCHEMA_TARGETS } from "./schema-snapshots";

export const PROVIDER_LOCATION_KINDS = [
  "config",
  "marketplace",
  "plugin-storage",
  "runtime-hook",
  "skill-discovery",
] as const;

/** Static consumers planned by SET-468; none of them gain write or launch authority here. */
export const PROVIDER_LOCATION_CONSUMERS = [
  "doctor",
  "install-verification",
  "router-preflight",
] as const;

export type ProviderLocationKind = (typeof PROVIDER_LOCATION_KINDS)[number];
export type ProviderLocationTarget = (typeof PROVIDER_SCHEMA_TARGETS)[number];

const PROVIDER_SURFACE_LOCATION_KINDS = PROVIDER_LOCATION_KINDS.filter(
  (kind) => kind !== "runtime-hook"
);

export const PROVIDER_LOCATION_SURFACE_TARGETS = {
  "chatgpt-desktop": "codex",
  "chatgpt-web": "codex",
  "claude-code-cli": "claude",
  "claude-code-cloud": "claude",
  "claude-desktop": "claude",
  "claude-web": "claude",
  "codex-cli": "codex",
  "codex-cloud": "codex",
  "codex-ide": "codex",
  "cursor-agent-cli": "cursor",
  "cursor-cloud": "cursor",
  "cursor-ide": "cursor",
} as const satisfies Readonly<Record<string, ProviderLocationTarget>>;

export type ProviderLocationSurface =
  keyof typeof PROVIDER_LOCATION_SURFACE_TARGETS;

const PROVIDER_RUNTIME_HOOK_SURFACES = {
  claude: "claude-code-cli",
  codex: "codex-cli",
  cursor: "cursor-ide",
} as const satisfies Readonly<
  Record<ProviderLocationTarget, ProviderLocationSurface>
>;

export interface ProviderLocationSource {
  readonly note?: string;
  readonly url: string;
}

export interface ProviderLocationObservation {
  readonly fields: Readonly<Record<string, string>>;
  readonly kind: "installed-app-metadata";
  readonly observedAt: string;
  readonly path: string;
}

export type RuntimeHookScope = "project" | "local" | "user";

export type ProviderLocationFact =
  | {
      /** Unscoped runtime-hook facts refer to the shared project destination. */
      readonly hookScope?: RuntimeHookScope;
      readonly kind: ProviderLocationKind;
      readonly note?: string;
      readonly path: string;
      readonly status: "verified";
      /** A later check of this fact alone leaves the other locations at the entry version. */
      readonly verification?: {
        readonly providerVersion: string;
        readonly verifiedAt: string;
      };
    }
  | {
      readonly kind: ProviderLocationKind;
      readonly reason: string;
      readonly status: "unknown";
    };

export type ProviderRuntimeHookDestination = ProviderLocationFact & {
  readonly kind: "runtime-hook";
};

export interface ProviderLocationEvidence {
  readonly facts: readonly ProviderLocationFact[];
  readonly observations?: readonly ProviderLocationObservation[];
  readonly providerName: string;
  readonly providerVersion: string;
  readonly sources: readonly ProviderLocationSource[];
  readonly surface: ProviderLocationSurface;
  readonly target: ProviderLocationTarget;
  readonly verifiedAt: string;
}

export interface ProviderLocationQuery {
  readonly providerVersion: string;
  readonly surface: ProviderLocationSurface;
  readonly target: ProviderLocationTarget;
}

export type ProviderLocationSelection =
  | { readonly evidence: ProviderLocationEvidence; readonly kind: "matched" }
  | {
      readonly kind: "unknown";
      readonly providerVersion: string;
      readonly reason: string;
      readonly surface: ProviderLocationSurface;
      readonly target: ProviderLocationTarget;
    };

const VERIFIED_AT = "2026-09-11";
const UNKNOWN_REASON =
  "Current primary evidence does not establish an on-disk location for this provider surface.";

const claudeSettings = [
  {
    hookScope: "user",
    note: "User settings across projects.",
    path: "~/.claude/settings.json",
  },
  {
    hookScope: "project",
    note: "Shared project SessionStart destination managed by Skillset when enabled.",
    path: "<project>/.claude/settings.json",
  },
  {
    hookScope: "local",
    note: "Local project suggestions for PostToolUse and Stop.",
    path: "<project>/.claude/settings.local.json",
  },
] as const;

const cursorHookFiles = [
  {
    hookScope: "user",
    note: "User hooks across projects; scripts run from ~/.cursor/.",
    path: "~/.cursor/hooks.json",
  },
  {
    hookScope: "project",
    note: "Project hooks in a trusted workspace; scripts run from the project root.",
    path: "<project>/.cursor/hooks.json",
  },
] as const;

/** Codex checks each root for these catalogs in order and reads the first that exists. */
const CODEX_MARKETPLACE_CATALOGS = [
  ".agents/plugins/marketplace.json",
  ".agents/plugins/api_marketplace.json",
  ".claude-plugin/marketplace.json",
  ".cursor-plugin/marketplace.json",
] as const;

const entries = [
  evidence({
    facts: [
      verified(
        "plugin-storage",
        "~/.claude/plugins/cache/<marketplace>/<plugin>/<version>"
      ),
      verified(
        "plugin-storage",
        "~/.claude/skills/<plugin>",
        "Skills-directory plugins are discovered in place."
      ),
      verified("skill-discovery", "~/.claude/skills/<skill>/SKILL.md"),
      verified("skill-discovery", "<project>/.claude/skills/<skill>/SKILL.md"),
      verified(
        "skill-discovery",
        "<installed-plugin-root>/skills/<skill>/SKILL.md"
      ),
      verified("marketplace", "~/.claude/plugins/known_marketplaces.json"),
      verified("marketplace", "~/.claude/plugins/marketplaces/<marketplace>"),
      ...claudeSettings.map(({ path }) => ({
        kind: "config" as const,
        path,
        status: "verified" as const,
      })),
      ...claudeSettings.map((setting) => ({
        ...setting,
        kind: "runtime-hook" as const,
        status: "verified" as const,
        verification: { providerVersion: "2.1.346", verifiedAt: "2026-12-12" },
      })),
    ],
    providerName: "Claude Code",
    providerVersion: "2.1.269",
    sources: [
      {
        note: "Claude Code 2.1.269 package metadata; tarball SHA-256 5a7234b0418bfc821dedae7726c04326f89f140d1299eb70bce2c144bc03c021.",
        url: "https://registry.npmjs.org/@anthropic-ai/claude-code/2.1.269",
      },
      { url: "https://code.claude.com/docs/en/plugin-marketplaces" },
      { url: "https://code.claude.com/docs/en/plugins-reference" },
      { url: "https://code.claude.com/docs/en/settings" },
      { url: "https://code.claude.com/docs/en/skills" },
      {
        note: "Hook locations checked 2026-12-12. Claude Code 2.1.346 --help lists user, project and local setting sources. No hook activation was tested.",
        url: "https://code.claude.com/docs/en/hooks",
      },
    ],
    surface: "claude-code-cli",
    target: "claude",
  }),
  unknownEvidence(
    "claude",
    "Claude Code cloud",
    "unversioned@2026-09-11",
    "claude-code-cloud",
    [{ url: "https://code.claude.com/docs/en/claude-code-on-the-web" }]
  ),
  unknownEvidence(
    "claude",
    "Claude desktop",
    "unversioned@2026-09-11",
    "claude-desktop",
    [{ url: "https://code.claude.com/docs/en/desktop" }]
  ),
  unknownEvidence(
    "claude",
    "Claude web",
    "unversioned@2026-09-11",
    "claude-web",
    [{ url: "https://claude.ai" }]
  ),
  evidence({
    facts: [
      verified(
        "plugin-storage",
        "${CODEX_HOME}/plugins/cache/<marketplace>/<plugin>/<version>"
      ),
      verified(
        "skill-discovery",
        "<cwd-or-parent-through-repo-root>/.agents/skills/<skill>/SKILL.md"
      ),
      verified("skill-discovery", "$HOME/.agents/skills/<skill>/SKILL.md"),
      verified("skill-discovery", "/etc/codex/skills/<skill>/SKILL.md"),
      verified(
        "skill-discovery",
        "<installed-plugin-root>/skills/<skill>/SKILL.md"
      ),
      verified("marketplace", "${CODEX_HOME}/.tmp/marketplaces/<marketplace>"),
      ...codexMarketplaceCatalogs(),
      verified(
        "marketplace",
        "${CODEX_HOME}/config.toml",
        "Marketplace declarations live in the marketplaces table."
      ),
      verified("config", "${CODEX_HOME}/config.toml"),
      verified("config", "<project-or-ancestor>/.codex/config.toml"),
      verified("runtime-hook", "<project>/.codex/hooks.json"),
    ],
    providerName: "Codex",
    providerVersion: "0.154.0",
    sources: codexSources(),
    surface: "codex-cli",
    target: "codex",
  }),
  unknownEvidence(
    "codex",
    "Codex IDE extension",
    "unversioned@2026-09-11",
    "codex-ide",
    [
      { url: "https://developers.openai.com/codex/ide" },
      { url: "https://developers.openai.com/codex/config-basic" },
      { url: "https://developers.openai.com/codex/skills" },
    ]
  ),
  unknownEvidence(
    "codex",
    "Codex cloud",
    "unversioned@2026-09-11",
    "codex-cloud",
    [{ url: "https://developers.openai.com/codex/cloud" }]
  ),
  unknownEvidence(
    "codex",
    "ChatGPT desktop",
    "unversioned@2026-09-11",
    "chatgpt-desktop",
    [{ url: "https://learn.chatgpt.com/docs/app" }]
  ),
  unknownEvidence(
    "codex",
    "ChatGPT web",
    "unversioned@2026-09-11",
    "chatgpt-web",
    [{ url: "https://chatgpt.com" }]
  ),
  evidence({
    facts: [
      verified(
        "plugin-storage",
        "~/.cursor/plugins/local/<plugin>",
        "Local development plugins are discovered in place."
      ),
      unknown(
        "plugin-storage",
        "Cursor documents local plugin imports but not the on-disk root for marketplace-installed plugins."
      ),
      verified("skill-discovery", "~/.cursor/skills/<skill>/SKILL.md"),
      verified("skill-discovery", "<project>/.cursor/skills/<skill>/SKILL.md"),
      verified("skill-discovery", "<plugin-root>/skills/<skill>/SKILL.md"),
      verified("config", "~/.cursor/permissions.json"),
      verified("config", "<project>/.cursor/permissions.json"),
      unknown(
        "marketplace",
        "Cursor documents `.cursor-plugin/marketplace.json` as the catalog a multi-plugin repository publishes for a team marketplace imported from GitHub, but not an on-disk catalog location it reads locally."
      ),
      unknown(
        "config",
        "Current Cursor plugin documentation does not establish a supported on-disk plugin configuration file."
      ),
      ...cursorHookFiles.map((file) => ({
        ...file,
        kind: "runtime-hook" as const,
        status: "verified" as const,
        verification: { providerVersion: "unversioned@2026-12-26", verifiedAt: "2026-12-26" },
      })),
    ],
    providerName: "Cursor",
    providerVersion: "3.17.8",
    observations: [
      {
        fields: {
          CFBundleShortVersionString: "3.17.8",
          CFBundleVersion: "3.17.8",
        },
        kind: "installed-app-metadata",
        observedAt: VERIFIED_AT,
        path: "/Applications/Cursor.app/Contents/Info.plist",
      },
    ],
    sources: [
      {
        note: "Rolling official documentation for plugin paths; it does not pin Cursor 3.17.8.",
        url: "https://cursor.com/docs/plugins",
      },
      {
        note: "Rolling official plugin reference; it does not pin Cursor 3.17.8.",
        url: "https://cursor.com/docs/reference/plugins",
      },
      {
        note: "Rolling official documentation for skill paths; it does not pin Cursor 3.17.8.",
        url: "https://cursor.com/docs/skills",
      },
      {
        note: "Rolling official permissions reference for user and project configuration paths; it does not pin Cursor 3.17.8.",
        url: "https://cursor.com/docs/reference/permissions",
      },
      {
        note: "Rolling official hooks documentation for user and project hooks.json paths, checked 2026-12-26; it does not pin Cursor 3.17.8.",
        url: "https://cursor.com/docs/hooks",
      },
    ],
    surface: "cursor-ide",
    target: "cursor",
  }),
  unknownEvidence(
    "cursor",
    "Cursor Agent CLI",
    "2026.07.23-e383d2b",
    "cursor-agent-cli",
    [
      { url: "https://cursor.com/docs/cli/headless" },
      { url: "https://cursor.com/docs/plugins" },
    ]
  ),
  unknownEvidence(
    "cursor",
    "Cursor Cloud Agents",
    "unversioned@2026-09-11",
    "cursor-cloud",
    [
      { url: "https://cursor.com/docs/cloud-agent" },
      { url: "https://cursor.com/docs/plugins" },
    ]
  ),
] as const satisfies readonly ProviderLocationEvidence[];

export const providerLocationEvidence = defineProviderLocationEvidence(entries);

export function defineProviderLocationEvidence(
  values: readonly ProviderLocationEvidence[]
): readonly ProviderLocationEvidence[] {
  assertProviderLocationEvidence(values);
  return deepFreeze(
    values
      .map((entry) => ({
        ...entry,
        facts: [...entry.facts],
        ...(entry.observations === undefined
          ? {}
          : {
              observations: entry.observations.map((observation) => ({
                ...observation,
                fields: { ...observation.fields },
              })),
            }),
        sources: [...entry.sources].toSorted((left, right) =>
          compareStrings(left.url, right.url)
        ),
      }))
      .toSorted((left, right) =>
        compareStrings(
          `${left.target}\0${left.surface}\0${left.providerVersion}`,
          `${right.target}\0${right.surface}\0${right.providerVersion}`
        )
      )
  );
}

/**
 * Legacy Codex skill directory: the skill loader still reads `.codex/skills`
 * but prefers `.agents/skills` (openai/codex codex-rs/core-skills/src/loader.rs,
 * verified 2026-06-11). Adoption imports from it; builds never write it.
 */
export const LEGACY_CODEX_SKILLS_DIRECTORY = ".codex/skills";

/**
 * The project-level config directory a target's CLI reads (`.claude`, `.codex`),
 * from its verified project config location, or undefined when none is pinned.
 */
export function providerProjectConfigDirectory(target: ProviderLocationTarget): string | undefined {
  for (const entry of providerLocationEvidence) {
    if (entry.target !== target) continue;
    for (const fact of entry.facts) {
      if (fact.kind !== "config" || fact.status !== "verified") continue;
      const match = /^<project(?:-or-ancestor)?>\/([^/]+)\//u.exec(fact.path);
      if (match?.[1] !== undefined) return match[1];
    }
  }
  return undefined;
}

export function listProviderLocationEvidence(): readonly ProviderLocationEvidence[] {
  return providerLocationEvidence;
}

export function selectProviderLocationEvidence(
  query: ProviderLocationQuery
): ProviderLocationSelection {
  const entry = providerLocationEvidence.find(
    (candidate) =>
      candidate.target === query.target &&
      candidate.surface === query.surface &&
      candidate.providerVersion === query.providerVersion
  );
  if (entry !== undefined) return { evidence: entry, kind: "matched" };
  return {
    kind: "unknown",
    providerVersion: query.providerVersion,
    reason: `No provider-location evidence is registered for ${query.target} ${query.surface} at version ${query.providerVersion}.`,
    surface: query.surface,
    target: query.target,
  };
}

export function getProviderRuntimeHookDestination(
  target: ProviderLocationTarget,
  values: readonly ProviderLocationEvidence[] = providerLocationEvidence,
  scope: RuntimeHookScope = "project"
): ProviderRuntimeHookDestination {
  const surface = PROVIDER_RUNTIME_HOOK_SURFACES[target];
  const matches = values.filter(
    (entry) => entry.target === target && entry.surface === surface
  );
  // A second version needs an explicit current-version choice, not sort order.
  if (matches.length > 1) {
    throw new Error(
      `skillset: multiple provider-location evidence versions for ${target} ${surface}: ${matches.map((entry) => entry.providerVersion).join(", ")}`
    );
  }
  const facts = matches[0]?.facts.filter(
    (candidate): candidate is ProviderRuntimeHookDestination => {
      if (candidate.kind !== "runtime-hook") {
        return false;
      }
      if (candidate.status === "unknown") {
        return scope === "project";
      }
      return (candidate.hookScope ?? "project") === scope;
    }
  ) ?? [];
  if (facts.length > 1) {
    throw new Error(
      `skillset: multiple provider runtime-hook destinations for ${target} ${surface} at version ${matches[0]?.providerVersion}`
    );
  }
  if (facts[0] !== undefined) return facts[0];
  throw new Error(
    `skillset: missing provider runtime-hook destination ${target}`
  );
}

export function assertProviderLocationEvidence(
  values: readonly ProviderLocationEvidence[]
): void {
  const keys = new Set<string>();
  for (const entry of values) {
    if (!PROVIDER_SCHEMA_TARGETS.includes(entry.target)) {
      throw new Error(
        `skillset: unsupported provider-location target ${entry.target}`
      );
    }
    if (!isProviderLocationSurface(entry.surface)) {
      throw new Error(
        `skillset: unsupported provider-location surface ${entry.surface}`
      );
    }
    const surfaceTarget = PROVIDER_LOCATION_SURFACE_TARGETS[entry.surface];
    if (surfaceTarget !== entry.target) {
      throw new Error(
        `skillset: provider-location surface ${entry.surface} belongs to ${surfaceTarget}, not ${entry.target}`
      );
    }
    const key = `${entry.target}\0${entry.surface}\0${entry.providerVersion}`;
    if (keys.has(key))
      throw new Error(
        `skillset: duplicate provider-location evidence ${entry.target} ${entry.surface} ${entry.providerVersion}`
      );
    keys.add(key);
    if (entry.providerName.length === 0 || entry.providerVersion.length === 0) {
      throw new Error(
        `skillset: provider-location evidence ${entry.surface} requires provider name and version`
      );
    }
    if (!isCalendarDate(entry.verifiedAt)) {
      throw new Error(
        `skillset: provider-location evidence ${entry.surface} has invalid verification date ${entry.verifiedAt}`
      );
    }
    if (entry.facts.length === 0 || entry.sources.length === 0) {
      throw new Error(
        `skillset: provider-location evidence ${entry.surface} requires facts and sources`
      );
    }
    for (const source of entry.sources) {
      if (!source.url.startsWith("https://"))
        throw new Error(
          `skillset: provider-location evidence ${entry.surface} source must use https`
        );
    }
    for (const observation of entry.observations ?? []) {
      if (
        observation.kind !== "installed-app-metadata" ||
        observation.path.length === 0 ||
        Object.keys(observation.fields).length === 0 ||
        !isCalendarDate(observation.observedAt)
      ) {
        throw new Error(
          `skillset: provider-location evidence ${entry.surface} has invalid observation provenance`
        );
      }
    }
    for (const fact of entry.facts) {
      const runtimeStatus: unknown = (
        fact as unknown as { readonly status?: unknown }
      ).status;
      if (!PROVIDER_LOCATION_KINDS.includes(fact.kind))
        throw new Error(
          `skillset: unsupported provider-location kind ${fact.kind}`
        );
      if (runtimeStatus !== "verified" && runtimeStatus !== "unknown") {
        throw new Error(
          `skillset: unsupported provider-location status ${String(runtimeStatus)}`
        );
      }
      if (fact.status === "verified" && fact.path.length === 0)
        throw new Error(
          `skillset: verified provider-location fact ${entry.surface} requires a path`
        );
      if (
        fact.status === "verified" &&
        fact.verification !== undefined &&
        (fact.verification.providerVersion.length === 0 ||
          !isCalendarDate(fact.verification.verifiedAt))
      ) {
        throw new Error(
          `skillset: provider-location evidence ${entry.surface} has invalid fact verification`
        );
      }
      if (fact.status === "unknown" && fact.reason.length === 0)
        throw new Error(
          `skillset: unknown provider-location fact ${entry.surface} requires a reason`
        );
    }
  }
}

export function getProviderLocationSurfaceTarget(
  surface: string
): ProviderLocationTarget | undefined {
  return isProviderLocationSurface(surface)
    ? PROVIDER_LOCATION_SURFACE_TARGETS[surface]
    : undefined;
}

function evidence(
  entry: Omit<ProviderLocationEvidence, "verifiedAt">
): ProviderLocationEvidence {
  return { ...entry, verifiedAt: VERIFIED_AT };
}

function unknownEvidence(
  target: ProviderLocationTarget,
  providerName: string,
  providerVersion: string,
  surface: ProviderLocationSurface,
  sources: readonly ProviderLocationSource[]
): ProviderLocationEvidence {
  return evidence({
    facts: PROVIDER_SURFACE_LOCATION_KINDS.map((kind) =>
      unknown(kind, UNKNOWN_REASON)
    ),
    providerName,
    providerVersion,
    sources,
    surface,
    target,
  });
}

function verified(
  kind: ProviderLocationKind,
  path: string,
  note?: string
): ProviderLocationFact {
  return {
    kind,
    ...(note === undefined ? {} : { note }),
    path,
    status: "verified",
  };
}

function unknown(
  kind: ProviderLocationKind,
  reason: string
): ProviderLocationFact {
  return { kind, reason, status: "unknown" };
}

function codexMarketplaceCatalogs(): readonly ProviderLocationFact[] {
  const roots = [
    { note: "Personal catalog; the first listed catalog that exists under the home directory wins.", root: "$HOME" },
    { note: "Workspace catalog directly under the working directory the client passes; checked before its Git root, and found without a Git repository.", root: "<cwd>" },
    { note: "Repository catalog at the working directory's Git root; used only when the working directory itself has none.", root: "<repo-root>" },
  ] as const;
  return roots.flatMap(({ note, root }) =>
    CODEX_MARKETPLACE_CATALOGS.map((catalog) => verified("marketplace", `${root}/${catalog}`, note))
  );
}

function codexSources(): readonly ProviderLocationSource[] {
  const revision = "6b9826e3aa83b1a5947db50f4332cb9c65f1b340";
  return [
    { url: "https://developers.openai.com/codex/config-basic" },
    {
      note: "Official project runtime hook destination documentation.",
      url: "https://developers.openai.com/codex/hooks",
    },
    { url: "https://developers.openai.com/codex/skills" },
    {
      note: "Released Codex 0.154.0 plugin cache and version layout.",
      url: `https://github.com/openai/codex/blob/${revision}/codex-rs/core-plugins/src/store.rs`,
    },
    {
      note: "Released Codex 0.154.0 marketplace installation root.",
      url: `https://github.com/openai/codex/blob/${revision}/codex-rs/core-plugins/src/installed_marketplaces.rs`,
    },
    {
      note: "Released Codex 0.154.0 marketplace catalog discovery: the home directory, then each working directory and, failing that, its Git root, each checked for four catalog paths in order.",
      url: `https://github.com/openai/codex/blob/${revision}/codex-rs/core-plugins/src/marketplace.rs`,
    },
    {
      note: "Rolling plugin packaging docs naming the repository, legacy-compatible and personal catalogs, checked 2026-12-26.",
      url: "https://developers.openai.com/plugins/build/plugins",
    },
  ];
}

function compareStrings(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function isProviderLocationSurface(
  value: string
): value is ProviderLocationSurface {
  return Object.hasOwn(PROVIDER_LOCATION_SURFACE_TARGETS, value);
}

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  Object.freeze(value);
  for (const nested of Object.values(value)) deepFreeze(nested);
  return value;
}
