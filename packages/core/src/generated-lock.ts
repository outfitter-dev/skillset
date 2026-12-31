import { posix } from "node:path";

import {
  STANDARD_PROFILE_IDS,
  type StandardProfileId,
} from "@skillset/provider-evidence";

import { hasValidLockProvenance, usesPerEntryProvenance } from "./lock-provenance";
import { sharedProviderTargets } from "./output-plan";
import { DEFAULT_PLUGIN_OUTPUT_ROOT } from "./plugin-output";
import { isSlug } from "./path";
import {
  parseRenderResult,
  RenderResultValidationError,
  type SkillsetRenderResult,
} from "./render-result";
import { isTargetName } from "./targets";
import type {
  CompileBuildMode,
  JsonRecord,
  JsonValue,
  ProjectionConsumer,
  ProjectionOwner,
  ProjectionRole,
  ProjectDraftPolicy,
  SettingsEntryOwnership,
  SourceOrigin,
  TargetName,
} from "./types";
import { isJsonRecord } from "./yaml";

export type GeneratedLockSchemaVersion = 1 | 2 | 3 | 4 | 5 | 6;

/** The writer chooses the header from the entries it actually retains. */
export function lockVersionForItems(items: readonly JsonValue[]): 5 | 6 {
  return items.some((item) => isJsonRecord(item) && item.minSchemaVersion === 6)
    ? 6
    : 5;
}
export type GeneratedLockHashSchema =
  | "skillset-output-v1"
  | "skillset-output-v2";

export type GeneratedLockStandardConsumer = Extract<
  ProjectionConsumer,
  { readonly standardProfile: StandardProfileId }
>;
export type GeneratedLockProviderConsumer = Extract<
  ProjectionConsumer,
  { readonly target: TargetName }
>;
export type GeneratedLockConsumer = ProjectionConsumer;
export type GeneratedLockOwner = ProjectionOwner;
export type GeneratedLockRole = ProjectionRole;

export interface ParsedGeneratedLockItem {
  readonly consumers: readonly GeneratedLockConsumer[];
  readonly dependencies?: readonly string[];
  readonly draftOrigin?: "_drafts" | "config" | "status";
  readonly draftPolicy?: ProjectDraftPolicy;
  readonly effectiveName?: string;
  readonly feature?: string;
  readonly fileModes?: Readonly<Record<string, string>>;
  readonly resourceDigests?: Readonly<Record<string, string>>;
  readonly files: readonly string[];
  readonly kind?: string;
  readonly name?: string;
  readonly origin?: string;
  readonly outputHash?: string;
  readonly outputPath?: string;
  readonly ownedEntries?: readonly SettingsEntryOwnership[];
  readonly owner?: GeneratedLockOwner;
  readonly role?: GeneratedLockRole;
  readonly plugin?: string;
  readonly preprocessDependencies?: readonly string[];
  readonly renderInputsHash?: string;
  readonly sourcePath?: string;
  readonly sourceHash?: string;
  readonly sourceOrigin?: SourceOrigin;
  readonly targetState?: string;
  readonly sourcePointer?: string;
  readonly sourceUnit?: string;
  readonly selectionRule?: string;
  readonly shippedSibling?: string;
  readonly transforms?: readonly Record<string, unknown>[];
  readonly validation?: string;
  readonly version?: string;
}

export interface ParsedGeneratedLockSourceUnit {
  readonly hash: string;
  readonly id: string;
  readonly kind: string;
  readonly sourcePath: string;
}

export interface ParsedGeneratedLockSourceInventory {
  readonly hashSchema: string;
  readonly units: readonly ParsedGeneratedLockSourceUnit[];
}

export interface ParsedGeneratedLock {
  readonly buildMode?: CompileBuildMode;
  readonly generatedBy: string;
  readonly hashSchema: GeneratedLockHashSchema;
  readonly items: readonly ParsedGeneratedLockItem[];
  readonly outputRoot: string;
  readonly renderResults: readonly SkillsetRenderResult[];
  readonly schemaVersion: GeneratedLockSchemaVersion;
  readonly standardProfileEvidence: Readonly<
    Partial<Record<StandardProfileId, string>>
  >;
  readonly selectedStandards: readonly StandardProfileId[];
  readonly selectedTargets: readonly TargetName[];
  readonly sourceInventory?: ParsedGeneratedLockSourceInventory;
  readonly target: TargetName | "workspace";
}

export type ParsedCurrentGeneratedLock = Omit<
  ParsedGeneratedLock,
  "schemaVersion"
> & {
  readonly schemaVersion: 4 | 5 | 6;
};

export interface ParseGeneratedLockOptions {
  /**
   * Parse structural evidence without accepting the lock as authoritative.
   * This is reserved for recovery paths that classify or discard invalid
   * provenance instead of consuming it.
   */
  readonly provenance?: "inspect" | "require";
}

/**
 * Parse the generated-lock facts shared by status, diff, explain, reconcile,
 * and cleanup readers. The parser keeps the output-hash generation explicit:
 * v1 excludes file modes, while v2 and v3 use the v2 hash domain and require
 * complete mode evidence.
 */
export function parseGeneratedLock(
  value: unknown,
  label = "generated lock",
  options: ParseGeneratedLockOptions = {}
): ParsedGeneratedLock {
  if (!isJsonRecord(value)) throw invalidLock(label, "must be an object");

  const headerVersion = parseSchemaVersion(value.schemaVersion, label);
  if (options.provenance !== "inspect") {
    validateProvenance(value, headerVersion, label);
  }
  if (!Array.isArray(value.items)) {
    throw invalidLock(label, "items must be an array");
  }
  // A clean Git merge can combine a downgrade on one branch with a new
  // shared skill on the other. Its version travels with the hashed item.
  const schemaVersion = headerVersion === 5 && lockVersionForItems(value.items) === 6 &&
    (options.provenance !== "inspect" || hasValidLockProvenance(value)) ? 6 : headerVersion;
  const generatedBy = requiredString(value.generatedBy, label, "generatedBy");
  if (!generatedBy.startsWith("skillset@")) {
    throw invalidLock(label, "generatedBy must identify skillset");
  }
  const outputRoot = requiredString(value.outputRoot, label, "outputRoot");
  assertOutputRoot(outputRoot, `${label}.outputRoot`);
  const target = parseLockTarget(value.target, label);
  const selectedTargets =
    schemaVersion === 1 && value.selectedTargets === undefined
      ? []
      : parseTargets(value.selectedTargets, label);
  const selectedStandards =
    schemaVersion >= 3 ? parseStandards(value.selectedStandards, label) : [];
  const standardProfileEvidence =
    schemaVersion >= 3
      ? parseStandardProfileEvidence(
          value.standardProfileEvidence,
          selectedStandards,
          label
        )
      : {};
  const buildMode = parseBuildMode(value.buildMode, label);
  const sourceInventory = parseSourceInventory(value.sourceInventory, label);

  const items = value.items.map((item, index) =>
    parseGeneratedLockItem(item, schemaVersion, `${label}.items[${index}]`)
  );
  if (schemaVersion === 6) {
    if (target !== "workspace" || outputRoot !== DEFAULT_PLUGIN_OUTPUT_ROOT) {
      throw invalidLock(label, "schema v6 is limited to the shared plugin lock");
    }
    validateProviderBundles(items, selectedTargets, label);
  }

  const rawRenderResults = value.renderResults;
  if (rawRenderResults !== undefined && !Array.isArray(rawRenderResults)) {
    throw invalidLock(label, "renderResults must be an array when present");
  }
  const renderResults = (rawRenderResults ?? []).map((result, index) => {
    try {
      return parseRenderResult(result);
    } catch (error) {
      if (!(error instanceof RenderResultValidationError)) throw error;
      throw invalidLock(
        label,
        `renderResults[${index}] is invalid: ${error.message}`,
        error
      );
    }
  });

  return {
    ...(buildMode === undefined ? {} : { buildMode }),
    generatedBy,
    hashSchema:
      schemaVersion === 1 ? "skillset-output-v1" : "skillset-output-v2",
    items,
    outputRoot,
    renderResults,
    schemaVersion,
    standardProfileEvidence,
    selectedStandards,
    selectedTargets,
    ...(sourceInventory === undefined ? {} : { sourceInventory }),
    target,
  };
}

/**
 * Read generated state that may authorize current compiler behavior.
 *
 * Pre-v4 locks remain structurally recognizable for bounded diagnostics, but
 * they are rebuild-only and must never supply ownership or cleanup authority.
 */
export function parseCurrentGeneratedLock(
  value: unknown,
  label = "generated lock",
  options: ParseGeneratedLockOptions = {}
): ParsedCurrentGeneratedLock {
  if (
    isJsonRecord(value) &&
    (value.schemaVersion === 1 ||
      value.schemaVersion === 2 ||
      value.schemaVersion === 3)
  ) {
    throw invalidLock(
      label,
      `uses pre-v4 schema ${value.schemaVersion}; this generated state is rebuild-only. Preserve canonical source and user edits, move only owner-reviewed generated output to a recoverable backup, then run skillset build --yes with the current Skillset release. The old lock cannot authorize cleanup`
    );
  }
  return parseGeneratedLock(value, label, options) as ParsedCurrentGeneratedLock;
}

function parseSourceInventory(
  value: unknown,
  label: string
): ParsedGeneratedLockSourceInventory | undefined {
  if (value === undefined) return undefined;
  if (!isJsonRecord(value)) {
    throw invalidLock(label, "sourceInventory must be an object");
  }
  const hashSchema = requiredString(
    value.hashSchema,
    label,
    "sourceInventory.hashSchema"
  );
  if (!Array.isArray(value.units)) {
    throw invalidLock(label, "sourceInventory.units must be an array");
  }
  const units = value.units.map((unit, index) => {
    const unitLabel = `${label}.sourceInventory.units[${index}]`;
    if (!isJsonRecord(unit)) {
      throw invalidLock(unitLabel, "must be an object");
    }
    const hash = requiredString(unit.hash, unitLabel, "hash");
    const id = requiredString(unit.id, unitLabel, "id");
    const kind = requiredString(unit.kind, unitLabel, "kind");
    const sourcePath = requiredString(unit.sourcePath, unitLabel, "sourcePath");
    assertManagedRelativePath(sourcePath, `${unitLabel}.sourcePath`);
    return { hash, id, kind, sourcePath };
  });
  return { hashSchema, units };
}

/** Invalid persisted lock data, distinct from an unexpected parser failure. */
export class GeneratedLockValidationError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, { cause });
    this.name = "GeneratedLockValidationError";
  }
}

function invalidLock(label: string, detail: string, cause?: unknown): Error {
  return new GeneratedLockValidationError(
    `skillset: ${label} ${detail}`,
    cause
  );
}

const parseResourceDigests = (
  value: unknown,
  kind: string | undefined,
  files: readonly string[],
  label: string
): Pick<ParsedGeneratedLockItem, "resourceDigests"> => {
  if (kind !== "mcp-skill") {
    if (value !== undefined) {
      throw invalidLock(label, "only MCP skill items carry resourceDigests");
    }
    return {};
  }
  if (!isJsonRecord(value) || files.length === 0 || Object.keys(value).length !== files.length) {
    throw invalidLock(label, "resourceDigests must cover every MCP skill file");
  }
  const digests: Record<string, string> = Object.create(null);
  for (const file of files) {
    const hash = value[file];
    if (!Object.hasOwn(value, file) || typeof hash !== "string" || !/^sha256:[a-f0-9]{64}$/u.test(hash) || Object.hasOwn(digests, file)) {
      throw invalidLock(label, `invalid or duplicate MCP resource digest for ${file}`);
    }
    digests[file] = hash;
  }
  return { resourceDigests: digests };
};

function parseGeneratedLockItem(
  value: unknown,
  schemaVersion: GeneratedLockSchemaVersion,
  label: string
): ParsedGeneratedLockItem {
  if (!isJsonRecord(value)) throw invalidLock(label, "must be an object");
  if (!Array.isArray(value.files)) {
    throw invalidLock(label, "files must be an array");
  }
  const files = value.files.map((file, index) => {
    if (typeof file !== "string" || file.trim().length === 0) {
      throw invalidLock(label, `files[${index}] must be a non-empty string`);
    }
    assertManagedRelativePath(file, `${label}.files[${index}]`);
    return file;
  });
  const kind = optionalString(value.kind, label, "kind");
  const fileModes = parseFileModes(
    value.fileModes,
    files,
    schemaVersion,
    label,
    // Settings files keep their live mode, and it is what their output hash covers.
    kind === "settings-entry" || kind === "island"
  );
  const outputHash = optionalString(value.outputHash, label, "outputHash");
  const name = optionalString(value.name, label, "name");
  const origin = optionalString(value.origin, label, "origin");
  const outputPath = optionalString(value.outputPath, label, "outputPath");
  if (outputPath !== undefined) {
    assertManagedRelativePath(outputPath, `${label}.outputPath`);
  }
  const sourcePath = optionalString(value.sourcePath, label, "sourcePath");
  const ownedEntries = parseOwnedEntries(value.ownedEntries, label);
  const dependencies = optionalStringArray(
    value.dependencies,
    label,
    "dependencies"
  );
  const draftOrigin = parseDraftOrigin(value.draftOrigin, label);
  const draftPolicy = parseDraftPolicy(value.draftPolicy, label);
  const feature = optionalString(value.feature, label, "feature");
  const effectiveName = optionalString(value.effectiveName, label, "effectiveName");
  const plugin = optionalString(value.plugin, label, "plugin");
  const preprocessDependencies = optionalStringArray(
    value.preprocessDependencies,
    label,
    "preprocessDependencies"
  );
  const renderInputsHash = optionalString(
    value.renderInputsHash,
    label,
    "renderInputsHash"
  );
  const sourceHash = optionalString(value.sourceHash, label, "sourceHash");
  const sourceOrigin = parseSourceOrigin(value.sourceOrigin, label);
  const sourcePointer = optionalString(
    value.sourcePointer,
    label,
    "sourcePointer"
  );
  const sourceUnit = optionalString(value.sourceUnit, label, "sourceUnit");
  const selectionRule = optionalString(value.selectionRule, label, "selectionRule");
  const shippedSibling = optionalString(value.shippedSibling, label, "shippedSibling");
  const targetState = optionalString(value.targetState, label, "targetState");
  const transforms = optionalRecordArray(value.transforms, label, "transforms");
  const validation = optionalString(value.validation, label, "validation");
  const version = optionalString(value.version, label, "version");

  if (
    schemaVersion < 3 &&
    (value.consumers !== undefined || value.owner !== undefined)
  ) {
    throw invalidLock(label, "legacy items cannot declare consumers or owner");
  }
  const consumers =
    schemaVersion >= 3 ? parseConsumers(value.consumers, label) : [];
  const owner =
    schemaVersion >= 3 ? parseOwner(value.owner, label) : undefined;
  if (schemaVersion < 4 && value.role !== undefined) {
    throw invalidLock(label, "pre-v4 items cannot declare role");
  }
  const role = schemaVersion >= 4 ? parseRole(value.role, label) : undefined;
  validateOwnerConsumerRelationship(consumers, owner, schemaVersion, label);
  const minimum = schemaVersion === 6 && sharedProviderTargets(consumers) ? 6 : undefined;
  if (value.minSchemaVersion !== minimum) {
    throw invalidLock(label, "only shared provider bundles require minSchemaVersion 6");
  }
  if (role !== undefined) validateRoleOwnership(role, owner, label);
  if (kind === "settings-entry" && (ownedEntries === undefined || ownedEntries.length === 0)) {
    throw invalidLock(label, "settings-entry items require ownedEntries");
  }
  if (kind !== "settings-entry" && ownedEntries !== undefined) {
    throw invalidLock(label, "ownedEntries are only valid for settings-entry items");
  }

  return {
    consumers,
    ...(dependencies === undefined ? {} : { dependencies }),
    ...(draftOrigin === undefined ? {} : { draftOrigin }),
    ...(draftPolicy === undefined ? {} : { draftPolicy }),
    ...(effectiveName === undefined ? {} : { effectiveName }),
    ...(feature === undefined ? {} : { feature }),
    ...(fileModes === undefined ? {} : { fileModes }),
    ...parseResourceDigests(value.resourceDigests, kind, files, label),
    files,
    ...(kind === undefined ? {} : { kind }),
    ...(name === undefined ? {} : { name }),
    ...(origin === undefined ? {} : { origin }),
    ...(outputHash === undefined ? {} : { outputHash }),
    ...(outputPath === undefined ? {} : { outputPath }),
    ...(ownedEntries === undefined ? {} : { ownedEntries }),
    ...(owner === undefined ? {} : { owner }),
    ...(role === undefined ? {} : { role }),
    ...(plugin === undefined ? {} : { plugin }),
    ...(preprocessDependencies === undefined ? {} : { preprocessDependencies }),
    ...(renderInputsHash === undefined ? {} : { renderInputsHash }),
    ...(sourcePath === undefined ? {} : { sourcePath }),
    ...(sourceHash === undefined ? {} : { sourceHash }),
    ...(sourceOrigin === undefined ? {} : { sourceOrigin }),
    ...(sourcePointer === undefined ? {} : { sourcePointer }),
    ...(sourceUnit === undefined ? {} : { sourceUnit }),
    ...(selectionRule === undefined ? {} : { selectionRule }),
    ...(shippedSibling === undefined ? {} : { shippedSibling }),
    ...(targetState === undefined ? {} : { targetState }),
    ...(transforms === undefined ? {} : { transforms }),
    ...(validation === undefined ? {} : { validation }),
    ...(version === undefined ? {} : { version }),
  };
}

function parseDraftPolicy(
  value: unknown,
  label: string
): ProjectDraftPolicy | undefined {
  if (value === undefined) return undefined;
  if (value === "only" || value === "override") return value;
  throw invalidLock(label, "draftPolicy must be only or override");
}

function parseDraftOrigin(
  value: unknown,
  label: string
): "_drafts" | "config" | "status" | undefined {
  if (value === undefined) return undefined;
  if (value === "_drafts" || value === "config" || value === "status") {
    return value;
  }
  throw invalidLock(label, "draftOrigin must be _drafts, config, or status");
}

function parseOwnedEntries(
  value: unknown,
  label: string
): readonly SettingsEntryOwnership[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw invalidLock(label, "ownedEntries must be an array");
  return value.map((entry, index) => {
    const entryLabel = `${label}.ownedEntries[${index}]`;
    if (!isJsonRecord(entry)) throw invalidLock(entryLabel, "must be an object");
    const file = requiredString(entry.file, entryLabel, "file");
    assertManagedRelativePath(file, `${entryLabel}.file`);
    const keyPath = requiredString(entry.keyPath, entryLabel, "keyPath");
    const commandHash = requiredString(entry.commandHash, entryLabel, "commandHash");
    return { commandHash, file, keyPath };
  });
}

function parseSourceOrigin(
  value: unknown,
  label: string
): SourceOrigin | undefined {
  if (value === undefined) return undefined;
  if (!isJsonRecord(value)) {
    throw invalidLock(label, "sourceOrigin must be an object");
  }
  const path = requiredString(value.path, label, "sourceOrigin.path");
  const ref = optionalString(value.ref, label, "sourceOrigin.ref");
  const repo = optionalString(value.repo, label, "sourceOrigin.repo");
  return {
    path,
    ...(ref === undefined ? {} : { ref }),
    ...(repo === undefined ? {} : { repo }),
  };
}

function parseFileModes(
  value: unknown,
  files: readonly string[],
  schemaVersion: GeneratedLockSchemaVersion,
  label: string,
  preserveSettingsMode: boolean
): Readonly<Record<string, string>> | undefined {
  if (value === undefined && schemaVersion === 1) return undefined;
  if (!isJsonRecord(value)) {
    throw invalidLock(label, "versioned items require a fileModes object");
  }
  const modes: Record<string, string> = {};
  for (const [file, mode] of Object.entries(value)) {
    if (typeof mode !== "string" || (preserveSettingsMode
      ? !/^0[0-7]{3}$/.test(mode)
      : mode !== "0644" && mode !== "0755")) {
      throw invalidLock(label, `fileModes.${file} must be ${preserveSettingsMode ? "a four-digit octal mode" : "0644 or 0755"}`);
    }
    modes[file] = mode;
  }
  if (files.some((file) => modes[file] === undefined)) {
    throw invalidLock(label, "fileModes must cover every tracked file");
  }
  return modes;
}

function parseConsumers(
  value: unknown,
  label: string
): readonly GeneratedLockConsumer[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw invalidLock(label, "consumers must be an array");
  }
  return value.map((consumer, index) => {
    const consumerLabel = `${label}.consumers[${index}]`;
    if (!isJsonRecord(consumer)) {
      throw invalidLock(consumerLabel, "must be an object");
    }
    if (consumer.phase === "baseline") {
      if (consumer.target !== undefined) {
        throw invalidLock(
          consumerLabel,
          "baseline consumer cannot name a target"
        );
      }
      return {
        phase: "baseline",
        standardProfile: parseStandardProfile(
          consumer.standardProfile,
          consumerLabel
        ),
      };
    }
    if (consumer.phase === "delta") {
      if (consumer.standardProfile !== undefined) {
        throw invalidLock(
          consumerLabel,
          "delta consumer cannot name a standardProfile"
        );
      }
      return {
        phase: "delta",
        target: parseProviderTarget(consumer.target, consumerLabel),
      };
    }
    throw invalidLock(consumerLabel, "phase must be baseline or delta");
  });
}

function parseOwner(
  value: unknown,
  label: string
): GeneratedLockOwner | undefined {
  if (value === undefined) return undefined;
  if (!isJsonRecord(value)) throw invalidLock(label, "owner must be an object");
  const hasStandardProfile = value.standardProfile !== undefined;
  const hasTarget = value.target !== undefined;
  if (hasStandardProfile === hasTarget) {
    throw invalidLock(
      label,
      "owner must name exactly one target or standardProfile"
    );
  }
  return hasStandardProfile
    ? {
        standardProfile: parseStandardProfile(
          value.standardProfile,
          `${label}.owner`
        ),
      }
    : { target: parseProviderTarget(value.target, `${label}.owner`) };
}

function parseRole(value: unknown, label: string): GeneratedLockRole {
  if (value === "bundle" || value === "project-use" || value === "standard") {
    return value;
  }
  throw invalidLock(
    label,
    "role must be bundle, project-use, or standard"
  );
}

/** v6 adds one ownership shape. Only the skill's own files can share its writer. */
function validateProviderBundles(
  items: readonly ParsedGeneratedLockItem[],
  selectedTargets: readonly TargetName[],
  label: string
): void {
  for (const [index, item] of items.entries()) {
    const targets = sharedProviderTargets(item.consumers);
    if (!targets) continue;
    const entry = `${label}.items[${index}]`;
    const directory = `${item.plugin}/skills/${item.name}/`;
    if (
      item.kind !== "plugin-skill" || item.role !== "bundle" ||
      !isSlug(item.plugin ?? "") || !isSlug(item.name ?? "") ||
      item.outputPath !== `${directory}SKILL.md` || !item.files.includes(item.outputPath) ||
      item.files.some((path) => !path.startsWith(directory))
    ) {
      throw invalidLock(entry, "shared provider consumers require a plugin skill bundle");
    }
    if (targets.some((target) => !selectedTargets.includes(target))) {
      throw invalidLock(entry, "shared skill consumers must be selected targets");
    }
    if (
      !item.owner || !("target" in item.owner) || item.owner.target !== targets[0] ||
      item.consumers.some((consumer, i) => consumer.phase !== "delta" || consumer.target !== targets[i])
    ) {
      throw invalidLock(entry, "provider bundles require registry order and the first provider as owner");
    }
  }
}

function validateOwnerConsumerRelationship(
  consumers: readonly GeneratedLockConsumer[],
  owner: GeneratedLockOwner | undefined,
  schemaVersion: GeneratedLockSchemaVersion,
  label: string
): void {
  if (consumers.length === 0 && owner === undefined) return;
  if (consumers.length === 0 || owner === undefined) {
    throw invalidLock(label, "owner and consumers must be declared together");
  }
  const keys = consumers.map(identityKey);
  if (new Set(keys).size !== keys.length) {
    throw invalidLock(label, "consumers must have unique identities");
  }
  const baselineIndexes = consumers.flatMap((consumer, index) =>
    "standardProfile" in consumer ? [index] : []
  );
  if (baselineIndexes.length > 1) {
    throw invalidLock(
      label,
      "consumers may name at most one standards baseline"
    );
  }
  if (baselineIndexes.some((index) => index !== 0)) {
    throw invalidLock(
      label,
      "standards baseline consumer must precede provider deltas"
    );
  }
  if (schemaVersion < 6 && consumers.length > 1 && baselineIndexes.length === 0) {
    throw invalidLock(label, "shared consumers require a standards baseline");
  }
  const ownerKey = identityKey(owner);
  if (!consumers.some((consumer) => identityKey(consumer) === ownerKey)) {
    throw invalidLock(label, "owner must match a logical consumer");
  }
}

function validateRoleOwnership(
  role: GeneratedLockRole,
  owner: GeneratedLockOwner | undefined,
  label: string
): void {
  if (role === "standard") {
    if (owner === undefined || !("standardProfile" in owner)) {
      throw invalidLock(label, "standard role requires a standardProfile owner");
    }
    return;
  }
  if (owner !== undefined && "standardProfile" in owner) {
    throw invalidLock(
      label,
      `${role} role cannot use a standardProfile owner`
    );
  }
  if (role === "project-use" && owner === undefined) {
    throw invalidLock(label, "project-use role requires a target owner");
  }
}

function identityKey(
  value: GeneratedLockConsumer | GeneratedLockOwner
): string {
  return "standardProfile" in value
    ? `standard:${value.standardProfile}`
    : `target:${value.target}`;
}

function parseSchemaVersion(
  value: unknown,
  label: string
): GeneratedLockSchemaVersion {
  if (value === 1 || value === 2 || value === 3 || value === 4 || value === 5 || value === 6) {
    return value;
  }
  throw invalidLock(label, `unsupported schemaVersion ${String(value)}`);
}

function parseLockTarget(
  value: unknown,
  label: string
): TargetName | "workspace" {
  if (value === "workspace") return value;
  return parseProviderTarget(value, label);
}

function parseTargets(value: unknown, label: string): readonly TargetName[] {
  if (!Array.isArray(value)) {
    throw invalidLock(label, "selectedTargets must be an array");
  }
  return value.map((target, index) =>
    parseProviderTarget(target, `${label}.selectedTargets[${index}]`)
  );
}

function parseStandards(
  value: unknown,
  label: string
): readonly StandardProfileId[] {
  if (!Array.isArray(value)) {
    throw invalidLock(label, "current selectedStandards must be an array");
  }
  return value.map((profile, index) =>
    parseStandardProfile(profile, `${label}.selectedStandards[${index}]`)
  );
}

function parseStandardProfileEvidence(
  value: unknown,
  selectedStandards: readonly StandardProfileId[],
  label: string
): Readonly<Partial<Record<StandardProfileId, string>>> {
  // Early v3 locks predate receipt provenance. Preserve them only when they
  // never claimed a selected standard; any standards-bearing current lock must
  // carry the complete receipt key set.
  if (value === undefined && selectedStandards.length === 0) return {};
  if (!isJsonRecord(value)) {
    throw invalidLock(
      label,
      "current standardProfileEvidence must be an object"
    );
  }

  const evidence = Object.fromEntries(
    Object.entries(value)
      .map(([profile, contentHash]) => {
        const profileId = parseStandardProfile(
          profile,
          `${label}.standardProfileEvidence key`
        );
        if (
          typeof contentHash !== "string" ||
          !/^sha256:[a-f0-9]{64}$/u.test(contentHash)
        ) {
          throw invalidLock(
            label,
            `standardProfileEvidence.${profile} must be a sha256 content hash`
          );
        }
        return [profileId, contentHash] as const;
      })
      .sort(([left], [right]) => left.localeCompare(right))
  ) as Partial<Record<StandardProfileId, string>>;

  const evidenceProfiles = Object.keys(evidence).sort();
  const selectedProfiles = [...selectedStandards].sort();
  if (
    evidenceProfiles.length !== selectedProfiles.length ||
    evidenceProfiles.some(
      (profile, index) => profile !== selectedProfiles[index]
    )
  ) {
    throw invalidLock(
      label,
      "standardProfileEvidence must contain exactly the selectedStandards profiles"
    );
  }
  return evidence;
}

function parseProviderTarget(value: unknown, label: string): TargetName {
  if (typeof value !== "string" || !isTargetName(value)) {
    throw invalidLock(label, "target must be a provider target");
  }
  return value;
}

function parseStandardProfile(
  value: unknown,
  label: string
): StandardProfileId {
  if (
    typeof value !== "string" ||
    !(STANDARD_PROFILE_IDS as readonly string[]).includes(value)
  ) {
    throw invalidLock(label, "standardProfile must be a standard profile id");
  }
  return value as StandardProfileId;
}

function parseBuildMode(
  value: unknown,
  label: string
): CompileBuildMode | undefined {
  if (value === undefined) return undefined;
  if (value === "all" || value === "updated") return value;
  throw invalidLock(label, "buildMode must be all or updated");
}

function validateProvenance(
  value: JsonRecord,
  schemaVersion: GeneratedLockSchemaVersion,
  label: string
): void {
  if (usesPerEntryProvenance(value)) {
    if (value.headerHash === undefined) {
      throw invalidLock(label, `schema v${schemaVersion} requires headerHash`);
    }
    if (!hasValidLockProvenance(value)) {
      throw invalidLock(
        label,
        "has invalid provenanceHash: the headerHash and every item provenanceHash must verify"
      );
    }
    return;
  }
  if (value.provenanceHash === undefined) {
    if (schemaVersion >= 3) {
      throw invalidLock(label, `schema v${schemaVersion} requires provenanceHash`);
    }
    return;
  }
  if (!hasValidLockProvenance(value)) {
    throw invalidLock(label, "has invalid provenanceHash");
  }
}

function assertManagedRelativePath(value: string, label: string): void {
  const slashPath = value.replaceAll("\\", "/");
  const normalized = posix.normalize(slashPath);
  if (
    value !== slashPath ||
    value !== normalized ||
    posix.isAbsolute(slashPath) ||
    /^[A-Za-z]:[\\/]/u.test(value) ||
    value.startsWith("\\\\") ||
    slashPath.split("/").includes("..") ||
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../")
  ) {
    throw invalidLock(label, "must stay inside its output root");
  }
}

function assertOutputRoot(value: string, label: string): void {
  if (value === ".") return;
  assertManagedRelativePath(value.startsWith("./") ? value.slice(2) : value, label);
}

function optionalStringArray(
  value: unknown,
  label: string,
  field: string
): readonly string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw invalidLock(label, `${field} must be an array`);
  }
  return value.map((entry, index) =>
    requiredString(entry, label, `${field}[${index}]`)
  );
}

function optionalRecordArray(
  value: unknown,
  label: string,
  field: string
): readonly Record<string, unknown>[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((entry) => !isJsonRecord(entry))) {
    throw invalidLock(label, `${field} must be an array of objects`);
  }
  return value;
}

function requiredString(value: unknown, label: string, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw invalidLock(label, `${field} must be a non-empty string`);
  }
  return value;
}

function optionalString(
  value: unknown,
  label: string,
  field: string
): string | undefined {
  if (value === undefined) return undefined;
  return requiredString(value, label, field);
}
