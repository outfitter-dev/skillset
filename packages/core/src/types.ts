import type { SkillsetDiagnostic } from "./operation-result";
import type { McpRelease } from "@skillset/schema";
import type { SkillsetRenderResult } from "./render-result";
import type { NativeRootRuleSource } from "./native-root-rules";
import type { PreprocessReferenceObservation } from "./preprocess";

import type { StandardProfileId } from "@skillset/provider-evidence";

import type { PortableMcpModel } from "./portable-mcp";
import type { ResolvedInternalUseSelection } from "./internal-use";
import type { SkillsetXdgOptions } from "./xdg";

export type TargetName = "claude" | "codex" | "cursor";

/** Logical identity of one standards baseline or provider delta consumer. */
export type ProjectionConsumer =
  | {
      readonly phase: "baseline";
      readonly standardProfile: StandardProfileId;
    }
  | {
      readonly phase: "delta";
      readonly target: TargetName;
    };

/** Sole physical owner selected from a generated path's logical consumers. */
export type ProjectionOwner =
  | { readonly standardProfile: StandardProfileId }
  | { readonly target: TargetName };

/** Why one rendered projection occupies its physical destination. */
export type ProjectionRole = "bundle" | "project-use" | "standard";

export type JsonScalar = boolean | null | number | string;
export type JsonValue = JsonScalar | JsonValue[] | JsonRecord;

export interface JsonRecord {
  readonly [key: string]: JsonValue | undefined;
}

export interface MarkdownParts {
  readonly body: string;
  readonly frontmatter: JsonRecord;
}

export interface ResolvedTarget {
  readonly enabled: boolean;
  readonly options: JsonRecord;
}

export interface RootConfig {
  readonly compile: CompileConfig;
  readonly drafts: readonly string[];
  readonly distributions: Readonly<Record<string, DistributionConfig>>;
  readonly internalMarker: boolean;
  readonly marketplaces: Readonly<Record<string, MarketplaceCatalogConfig>>;
  readonly metadata: JsonRecord;
  readonly outputs: OutputConfig;
  readonly plugins: WorkspacePluginsConfig;
  readonly targets: Readonly<Record<TargetName, ResolvedTarget>>;
  readonly workspace: SkillsetWorkspaceConfig;
}

export interface SkillsetWorkspaceConfig {
  readonly nativeAgents?: true;
  readonly cacheKey?: string;
}

export interface ReleaseScopeState {
  readonly removed?: boolean;
  readonly sourceHash?: string;
  readonly updatedAt?: string;
  readonly version: string;
}

export interface ReleaseState {
  readonly scopes: Readonly<Record<string, ReleaseScopeState>>;
}

export type UnsupportedDestinationPolicy = "error" | "warn" | "skip" | "force";
export type CompileBuildMode = "updated" | "all";
export type SessionStartHookMode = "auto" | "on" | "off";
export type BuildScope = "repo" | "plugins" | "project" | "user";

export interface CompileSkillsetConfig {
  readonly metadata: boolean;
}

export interface CompileFeatureConfig {
  readonly promptArguments: boolean;
}

export interface CompileConfig {
  readonly build: CompileBuildMode;
  readonly features: CompileFeatureConfig;
  readonly instructionFrontPage: InstructionFrontPageDestination;
  readonly mcp?: McpRelease;
  readonly sessionStartHook: SessionStartHookMode;
  readonly skillset: CompileSkillsetConfig;
  readonly targets: readonly TargetName[];
  readonly unsupportedDestination: UnsupportedDestinationPolicy;
}

export type InstructionFrontPageDestination = "claude-dir" | "repo-root";

export type InternalUseSelector = boolean | readonly string[];
export type ProjectDraftPolicy = "only" | "override";
export type InternalUseDraftSelector = InternalUseSelector | ProjectDraftPolicy;

export interface InternalUseConfig {
  readonly drafts: Readonly<Record<string, InternalUseDraftSelector>>;
  readonly plugins: InternalUseSelector;
  readonly skills: Readonly<Record<string, InternalUseSelector>>;
}

export interface PackageOutputTargetConfig {
  readonly combine?: boolean;
  readonly name?: string;
  readonly path?: string;
}

export interface PackageOutputConfig {
  readonly path: string;
  readonly targets: Readonly<Record<TargetName, PackageOutputTargetConfig>>;
}

export interface WorkspacePluginsConfig {
  readonly internalUse: InternalUseConfig;
  readonly output: PackageOutputConfig;
}

export type DistributionDestinationKind = "git" | "local";

export interface DistributionFromConfig {
  readonly runtime?: string;
  readonly selector: string;
  readonly target: TargetName;
}

export interface DistributionToConfig {
  readonly branch?: string;
  readonly kind: DistributionDestinationKind;
  readonly path?: string;
  readonly repo?: string;
  readonly subdirectory?: string;
}

export interface DistributionConfig {
  readonly dryRun: boolean;
  readonly from: DistributionFromConfig;
  readonly to: DistributionToConfig;
}

export interface MarketplaceCatalogConfig {
  readonly description?: string;
  readonly plugins: readonly MarketplacePluginEntryConfig[];
  readonly targets: readonly TargetName[];
  readonly title?: string;
}

export interface MarketplacePluginEntryConfig {
  readonly channel?: string;
  readonly codex?: CodexMarketplacePluginConfig;
  readonly id: string;
  readonly plugin: string;
  readonly ref?: string;
  readonly repo?: string;
  readonly sha?: string;
  readonly targets?: readonly TargetName[];
  readonly version?: string;
}

export type CodexMarketplacePluginSource =
  | {
      readonly path: string;
      readonly source: "local";
    }
  | {
      readonly path?: string;
      readonly ref?: string;
      readonly sha?: string;
      readonly source: "url";
      readonly url: string;
    }
  | {
      readonly path: string;
      readonly ref?: string;
      readonly sha?: string;
      readonly source: "git-subdir";
      readonly url: string;
    }
  | {
      readonly package: string;
      readonly registry?: string;
      readonly source: "npm";
      readonly version?: string;
    };

export type CodexMarketplaceInstallationPolicy =
  | "AVAILABLE"
  | "INSTALLED_BY_DEFAULT"
  | "NOT_AVAILABLE";
export type CodexMarketplaceAuthenticationPolicy = "ON_INSTALL" | "ON_USE";
export type CodexMarketplaceProduct = "atlas" | "chatgpt" | "codex";

export interface CodexMarketplacePluginPolicy {
  readonly authentication?: CodexMarketplaceAuthenticationPolicy;
  readonly installation?: CodexMarketplaceInstallationPolicy;
  /** Omission means unrestricted; an explicit empty list preserves deny-all intent. */
  readonly products?: readonly CodexMarketplaceProduct[];
}

export interface CodexMarketplaceInterface {
  readonly brandColor?: string;
  readonly capabilities?: readonly string[];
  readonly category?: string;
  readonly composerIcon?: string;
  readonly defaultPrompt?: readonly string[];
  readonly developerName?: string;
  readonly displayName?: string;
  readonly logo?: string;
  readonly logoDark?: string;
  readonly longDescription?: string;
  readonly privacyPolicyUrl?: string;
  readonly screenshots?: readonly string[];
  readonly shortDescription?: string;
  readonly termsOfServiceUrl?: string;
  readonly websiteUrl?: string;
}

export interface CodexMarketplaceAuthor {
  readonly email?: string;
  readonly name: string;
  readonly url?: string;
}

export interface CodexMarketplacePluginConfig {
  readonly author?: CodexMarketplaceAuthor;
  readonly category?: string;
  readonly description?: string;
  /** @deprecated Input compatibility only; normalized to interface.displayName. */
  readonly displayName?: string;
  readonly homepage?: string;
  readonly interface?: CodexMarketplaceInterface;
  readonly keywords?: readonly string[];
  readonly policy?: CodexMarketplacePluginPolicy;
  readonly source?: CodexMarketplacePluginSource;
  readonly version?: string;
}

export interface PluginConfig {
  readonly drafts: readonly string[];
  readonly metadata: JsonRecord;
  readonly targets: Readonly<Record<TargetName, ResolvedTarget>>;
}

/**
 * Source dialect a skill or instruction body is authored in. Source-only:
 * declared in frontmatter, stripped from generated output. Absent means
 * portable (no build-time translation).
 */
export type SourceDialect = "claude";

export type AdaptiveHookScopeKind = "agent" | "plugin" | "root" | "skill";

export interface AdaptiveHookScope {
  readonly agentId?: string;
  readonly kind: AdaptiveHookScopeKind;
  readonly pluginId?: string;
  readonly skillId?: string;
}

export interface SourceHookAttachment {
  readonly event?: string;
  readonly hook: string;
  readonly match?: JsonValue;
  readonly providers?: readonly TargetName[];
  readonly scope: AdaptiveHookScope;
  readonly sourcePath: string;
  readonly status?: string;
}

export interface SourceAdaptiveHook {
  readonly events: readonly string[];
  readonly frontmatter: JsonRecord;
  readonly name: string;
  readonly providers?: readonly TargetName[];
  readonly scriptReferences: readonly SourceAdaptiveHookScriptReference[];
  readonly scope: AdaptiveHookScope;
  readonly sourcePath: string;
}

export interface SourceAdaptiveHookScriptReference {
  readonly mode: GeneratedFileMode;
  readonly kind: "hook-local" | "scripts-dir";
  readonly reference: string;
  readonly runtimePath: string;
  readonly sourcePath: string;
}

export interface SourceSkill {
  readonly adaptiveHooks: readonly SourceAdaptiveHook[];
  readonly body: string;
  /** Semantic body lines mapped to one-based authored document lines when anchors were removed. */
  readonly bodySourceLines?: readonly number[];
  readonly dialect?: SourceDialect;
  readonly draftOrigin?: "_drafts" | "config" | "status";
  readonly evalDeclaration?: SourceSkillEval;
  readonly frontmatter: JsonRecord;
  /** Organizational source segments between the skills root and skill leaf. */
  readonly groupPath?: readonly string[];
  readonly hookAttachments: readonly SourceHookAttachment[];
  readonly id: string;
  readonly metadata: JsonRecord;
  readonly relativePath: string;
  readonly resources: readonly SourceResource[];
  readonly sourceOrigin?: SourceOrigin;
  /** Exact primary source bytes with validated migration anchors removed. */
  readonly semanticSourceContent?: string;
  readonly sourcePath: string;
  readonly status?: "draft" | "live";
  readonly targets: Readonly<Record<TargetName, ResolvedTarget>>;
}

/** One validated portable eval file owned by a source skill. */
export interface SourceSkillEval {
  readonly cases: readonly SourceSkillEvalCase[];
  readonly relativePath: string;
}

export interface SourceSkillEvalCase {
  readonly expectedOutput: string;
  readonly expectations: readonly string[];
  readonly files: readonly string[];
  readonly id: number;
  readonly prompt: string;
  readonly targets: readonly TargetName[];
}

export interface SourceResource {
  readonly from: string;
  readonly kind: "directory" | "file";
  readonly sourcePath: string;
  readonly targetPath: string;
}

export interface SourcePluginDependency {
  readonly kind: "external" | "internal";
  readonly marketplace?: string;
  readonly name: string;
  readonly range?: string;
  readonly sourceLabel: string;
  readonly unversioned: boolean;
}

export interface SourcePlugin {
  readonly adaptiveHooks: readonly SourceAdaptiveHook[];
  /**
   * Workspace-relative root that owns this plugin's complete claude bundle.
   * When set, the bundle renders at this exact path with no implicit
   * `plugins/<id>` or provider segment.
   */
  readonly claudeBundlePath?: string;
  readonly configPath: string;
  readonly configuredDrafts?: readonly string[];
  readonly dependencies: readonly SourcePluginDependency[];
  /** Complete discovered inventory, including drafts excluded from projections. */
  readonly discoveredSkills?: readonly SourceSkill[];
  readonly features: readonly SourcePluginFeature[];
  readonly hookAttachments: readonly SourceHookAttachment[];
  readonly id: string;
  readonly metadata: JsonRecord;
  readonly path: string;
  readonly skills: readonly SourceSkill[];
  readonly sourceOrigin?: SourceOrigin;
  readonly targets: Readonly<Record<TargetName, ResolvedTarget>>;
}

export type SourcePluginFeatureKey = "app" | "bin" | "mcp";
export type SourcePluginFeatureOrigin = "conventional" | "explicit";

export interface SourcePluginFeature {
  readonly key: SourcePluginFeatureKey;
  readonly origin: SourcePluginFeatureOrigin;
  /** Parsed once by the resolver and shared by every MCP renderer. */
  readonly portableMcp?: PortableMcpModel;
  readonly sourcePath: string;
  readonly sourcePointer?: string;
  /** Canonical capability subjects discovered from structured feature source. */
  readonly subjects?: readonly string[];
  readonly targetPath: string;
}

export interface StandaloneSkill extends SourceSkill {}

export interface SourceRule {
  readonly body: string;
  /** Semantic body lines mapped to one-based authored document lines when anchors were removed. */
  readonly bodySourceLines?: readonly number[];
  readonly dialect?: SourceDialect;
  readonly frontmatter: JsonRecord;
  readonly id: string;
  readonly relativePath: string;
  /**
   * Directory the rule governs, from its position under `rules/`: `""` for a
   * top-level (unscoped) rule, otherwise the rule's directory with forward
   * slashes. `paths:` narrows files within this scope.
   */
  readonly scopeDir: string;
  /** `scopeDir` split into its literal directory names; empty when unscoped. */
  readonly scopeSegments: readonly string[];
  readonly segments?: readonly SourceRuleSegment[];
  /** Sorted concrete directory snapshot for a wildcard scope, resolved once per graph load. */
  readonly expandedScopes?: readonly string[];
  readonly rootFrontPage?: boolean;
  readonly sourceOrigin?: SourceOrigin;
  readonly sourcePath: string;
  readonly targets: Readonly<Record<TargetName, ResolvedTarget>>;
}

export interface SourceRuleSegment {
  readonly classification: "any-depth" | "literal" | "one-level";
  readonly value: string;
}

export interface SourceIslandFile {
  readonly plugin?: string;
  readonly relativePath: string;
  readonly sourcePath: string;
  readonly target: TargetName;
}

export interface SourceProjectAgent {
  readonly adaptiveHooks: readonly SourceAdaptiveHook[];
  readonly body: string;
  /** Semantic body lines mapped to one-based authored document lines when anchors were removed. */
  readonly bodySourceLines?: readonly number[];
  readonly filename: string;
  readonly frontmatter: JsonRecord;
  readonly hookAttachments: readonly SourceHookAttachment[];
  readonly name: string;
  readonly outputName: string;
  readonly relativePath: string;
  readonly sourcePath: string;
  readonly targets: Readonly<Record<TargetName, ResolvedTarget>>;
}

export interface OutputConfig {
  readonly plugins: Readonly<Record<TargetName, string>>;
  readonly skills: Readonly<Record<TargetName, string>>;
  readonly targetOutputs: Readonly<Record<TargetName, TargetOutputConfig>>;
}

export type OutputSelection = boolean | readonly string[];

export interface TargetOutputConfig {
  readonly plugins: OutputSelection;
  readonly skills: OutputSelection;
}

export interface StandardProjectionPlan {
  readonly adopted: readonly StandardProfileId[];
  readonly adoptionReceiptHashes: Readonly<
    Partial<Record<StandardProfileId, `sha256:${string}`>>
  >;
}

export interface BuildGraph {
  readonly nativeRootRuleSource?: NativeRootRuleSource;
  readonly adaptiveHooks: readonly SourceAdaptiveHook[];
  /** Build mode declared in source, before a command-specific override is applied. */
  readonly configuredBuildMode: CompileBuildMode;
  /** Repository-local compiler inputs resolved outside the canonical source root. */
  readonly externalInputPaths: readonly string[];
  /** Observes what each source unit reads while it renders; set only to collect lint facts. */
  readonly recordReference?: (sourcePath: string, reference: PreprocessReferenceObservation) => void;
  /** Complete discovered skill inventory, including drafts excluded from projections. */
  readonly discoveredSkills?: readonly SourceSkill[];
  readonly hookAttachments: readonly SourceHookAttachment[];
  /**
   * Marketplace selection and provider entries to render instead of the live
   * `skillset.lock`. `marketplace update` sets it so its resolved plan renders
   * through the ordinary build, which owns every catalog.
   */
  readonly marketplaceState?: MarketplaceLockState;
  /** The source subdirectory instructions were loaded from. */
  readonly rulesDir: string;
  readonly outputRoots: readonly string[];
  readonly pluginPlan?: WorkspacePluginPlan;
  readonly plugins: readonly SourcePlugin[];
  readonly projectAgents: readonly SourceProjectAgent[];
  readonly projectIslands: readonly SourceIslandFile[];
  readonly rules: readonly SourceRule[];
  readonly releaseState: ReleaseState;
  readonly root: RootConfig;
  readonly rootConfigPath: string;
  readonly rootManifestPath: string;
  readonly rootPath: string;
  readonly standaloneSkills: readonly StandaloneSkill[];
  /** Workspace state root, such as `.skillset` for ordinary repos or `.` for dedicated repos. */
  readonly sourceDir: string;
  readonly sourcePath: string;
  /** Authored source root, such as `.skillset` or `skillset`. */
  readonly sourceRoot: string;
  readonly sourceRootPath: string;
  /** Inherent adopted standards projections, separate from provider target identity. */
  readonly standardProjections: StandardProjectionPlan;
  /** Non-fatal source warnings surfaced by the CLI. */
  readonly warnings: readonly string[];
}

/** Live-lock-owned marketplace selection and resolved provider entries. */
export interface MarketplaceLockState {
  readonly activeCatalogs: JsonRecord;
  readonly entries: readonly JsonRecord[];
}

export interface WorkspacePluginPlan {
  readonly internalUse: ResolvedInternalUseSelection;
  readonly packagePaths: Readonly<
    Record<TargetName, Readonly<Record<string, string>>>
  >;
}

/** Ordinary generated files use 0644/0755; partially owned settings retain their existing mode. */
export type GeneratedFileMode = number;

export interface RenderedFile {
  /** Serving checks captured with the same file inventory as the release manifest. */
  readonly mcpDiagnostics?: readonly SkillsetDiagnostic[];
  readonly content: Uint8Array;
  /** UTF-8 offset after the authored BOM and frontmatter, known before Markdown expansion. */
  readonly markdownBodyOffset?: number;
  /** A lock this render wrote, as opposed to a lock-named file copied from source. */
  readonly isGeneratedLock?: true;
  /** Evidence captured with these bytes; scoped and mapped by result collection, never emitted into the file. */
  readonly renderResults?: readonly SkillsetRenderResult[];
  /** Normalized portable file mode applied to generated Unix outputs. */
  readonly mode: GeneratedFileMode;
  readonly path: string;
  /** A provider settings file is composed around field-level owned entries. */
  readonly partialOwnership?: "settings-entry";
  /** Distinct files on a case-sensitive volume during a settings root change. */
  readonly settingsCaseRole?: "current" | "retired";
  /** Digest of the provider settings bytes read before composing owned entries. */
  readonly partialSourceHash?: string;
  readonly sourcePath?: string;
}

export interface SettingsEntryOwnership {
  readonly commandHash: string;
  readonly file: string;
  readonly keyPath: string;
}

/**
 * One applied build-time dialect transform on a generated file: the intent
 * key from the transform registry and how many spans it lowered.
 */
export interface AppliedTransform {
  readonly count: number;
  readonly intent: string;
}

export interface SourceOrigin {
  readonly path: string;
  readonly ref?: string;
  readonly repo?: string;
}

export interface GeneratedEntry {
  /** Logical standards baseline and provider delta consumers, in render order. */
  readonly consumers?: readonly ProjectionConsumer[];
  readonly dependencies?: readonly string[];
  readonly draftOrigin?: "_drafts" | "config" | "status";
  readonly draftPolicy?: ProjectDraftPolicy;
  readonly effectiveName?: string;
  readonly feature?: string;
  readonly fileModes?: Readonly<Record<string, string>>;
  readonly files?: readonly string[];
  readonly origin?: string;
  readonly kind?: string;
  readonly outputHash?: string;
  readonly outputPath: string;
  readonly outputRoot: string;
  readonly ownedEntries?: readonly SettingsEntryOwnership[];
  /** Sole physical writer for this generated path. */
  readonly owner?: ProjectionOwner;
  readonly role?: ProjectionRole;
  readonly preprocessDependencies?: readonly string[];
  readonly renderInputsHash?: string;
  readonly skillReferences?: readonly ProjectAgentSkillProvenance[];
  readonly sourceHash?: string;
  readonly sourceOrigin?: SourceOrigin;
  readonly sourcePath: string;
  readonly sourcePointer?: string;
  readonly sourceUnit?: string;
  readonly selectionRule?: string;
  readonly shippedSibling?: string;
  readonly target: string;
  readonly targetState?: string;
  readonly transforms?: readonly AppliedTransform[];
  readonly validation?: string;
  readonly version?: string;
}

export interface ProjectAgentSkillProvenance {
  readonly authored: string;
  readonly ownership: "managed" | "provider-native";
  readonly rendered: string;
}

/**
 * Repair consults filesystem reality instead of trusting the lock alone, and
 * classifies every managed output against the three-way verdict table in
 * `output-repair.ts` before writing (SET-599).
 */
export interface SkillsetRepairOptions {
  /** Overwrite hand-edited managed output instead of preserving it. */
  readonly discardEdits?: boolean;
  /**
   * Narrow the verdict gate to these managed output paths. Omit to gate on
   * every managed path, which is the safe default.
   */
  readonly paths?: readonly string[];
}

export interface SkillsetOptions {
  readonly buildMode?: CompileBuildMode;
  readonly scopes?: readonly BuildScope[];
  readonly distDir?: string;
  /** Classify and repair generated-output drift rather than trusting the lock. */
  readonly repair?: SkillsetRepairOptions;
  /** Re-root every generated path under the logical `.skillset/cache/latest` mirror, leaving live outputs untouched. */
  readonly isolated?: boolean;
  readonly sourceDir?: string;
  readonly targetFilter?: readonly TargetName[];
  /** Internal/test harness override for XDG-backed operational paths. */
  readonly xdg?: SkillsetXdgOptions;
}

export interface CheckResult {
  readonly checkedFiles: number;
  readonly failures: readonly string[];
}

export interface LintIssue {
  readonly code: string;
  readonly featureId?: string;
  readonly message: string;
  readonly path: string;
  /** Errors fail lint/ci; warnings flow through reporting without failing. */
  readonly severity: "error" | "warn";
}

export interface LintResult {
  readonly checkedSkills: number;
  readonly issues: readonly LintIssue[];
}
