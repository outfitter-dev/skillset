import { join, relative } from "node:path";

import { storedClaudeMarketplaceProviderEntry } from "./claude-marketplace";
import {
  isOutputSelected,
  mergeRecords,
  readRecord,
  readString,
} from "./config";
import {
  isEmptyV2GeneratedLock,
  parseCurrentLockOrCorrupt,
  parseLegacyLockOrCorrupt,
  readGeneratedLockJsonFromDisk,
} from "./generated-lock-read";
import { resolveLicense, type ResolvedLicense } from "./licenses";
import { hasValidLockProvenance } from "./lock-provenance";
import { marketplaceRequestedRefPolicy } from "./marketplace-ref-policy";
import { renderOpenAiMarketplacePlugin } from "./openai-marketplace";
import type { SkillsetRenderResult } from "./render-result";
import { compareStrings } from "./path";
import {
  claudeMarketplacePath,
  chatGptMarketplacePath,
  cursorMarketplacePath,
  pluginLockRootPath,
  pluginManifestPath,
  providerSourceForPlugin,
} from "./plugin-output";
import { parseRemoteRepositoryReference } from "./remote-repository-reference";
import { textFile, type LockRoot } from "./render-support";
import { renderClaudeAuthor, renderCursorAuthor } from "./source-author";
import { readListingString, readListingStringArray } from "./source-listing";
import { renderValidatedJson } from "./structured-output";
import { targetNames } from "./targets";
import type {
  BuildGraph,
  JsonRecord,
  JsonValue,
  MarketplaceCatalogConfig,
  MarketplaceLockState,
  MarketplacePluginEntryConfig,
  RenderedFile,
  SourcePlugin,
  TargetName,
} from "./types";
import { pluginVersion, rootVersion } from "./versioning";
import { isJsonRecord } from "./yaml";

export async function renderChatGptMarketplace(
  graph: BuildGraph
): Promise<readonly RenderedFile[]> {
  if (!graph.root.targets.codex.enabled) return [];
  const selected = selectChatGptMarketplaceCatalog(graph);
  const rootLicense = await resolveRootLicense(graph);
  const plugins: JsonRecord[] = [];
  const renderResults: SkillsetRenderResult[] = [];
  const entries =
    selected === undefined
      ? defaultChatGptSourcePlugins(graph).map(
          (plugin): MarketplacePluginEntryConfig => ({
            id: plugin.id,
            plugin: plugin.id,
            targets: ["codex"],
          })
        )
      : selected[1].plugins.filter((entry) =>
          (entry.targets ?? selected[1].targets).includes("codex")
        );

  for (const entry of entries) {
    const plugin = graph.plugins.find(
      (candidate) => candidate.id === entry.plugin
    );
    const nativeSource = entry.codex?.source;
    if (
      nativeSource?.source === "local" &&
      (plugin === undefined || !shouldRenderPlugin(graph, plugin, "codex"))
    ) {
      throw new Error(
        `skillset: ChatGPT marketplace entry ${entry.id} requires a materialized local plugin package`
      );
    }
    if (
      plugin === undefined &&
      entry.repo === undefined &&
      nativeSource === undefined
    ) {
      continue;
    }
    if (
      plugin !== undefined &&
      entry.repo === undefined &&
      nativeSource === undefined &&
      !shouldRenderPlugin(graph, plugin, "codex")
    ) {
      continue;
    }
    const pluginLicense =
      plugin === undefined
        ? undefined
        : await resolvePluginLicense(graph, plugin, rootLicense);
    const projection = renderOpenAiMarketplacePlugin({
      entry,
      graph,
      license: pluginLicense,
      plugin,
    });
    plugins.push(projection.entry);
    renderResults.push(...projection.renderResults);
  }
  if (plugins.length === 0) return [];

  const catalogName =
    selected?.[0] ??
    readString(graph.root.metadata, "id") ??
    readString(graph.root.metadata, "name") ??
    "skillset";
  const displayName =
    selected?.[1].title ??
    readListingString(graph.root.metadata, "display_name") ??
    readString(graph.root.metadata, "name") ??
    catalogName;
  return [
    {
      ...textFile(
        chatGptMarketplacePath(),
        renderValidatedJson(
          {
            name: catalogName,
            interface: { displayName },
            plugins,
          },
          "ChatGPT marketplace"
        )
      ),
      ...(renderResults.length === 0 ? {} : { renderResults }),
    },
  ];
}

function selectChatGptMarketplaceCatalog(
  graph: BuildGraph
): readonly [string, MarketplaceCatalogConfig] | undefined {
  const catalogs = Object.entries(graph.root.marketplaces).filter(
    ([, catalog]) => catalog.targets.includes("codex")
  );
  if (catalogs.length > 1) {
    throw new Error(
      `skillset: ChatGPT marketplace output requires exactly one catalog targeting codex; found ${catalogs
        .map(([name]) => name)
        .join(", ")}`
    );
  }
  return catalogs[0];
}

function defaultChatGptSourcePlugins(
  graph: BuildGraph
): readonly SourcePlugin[] {
  return graph.plugins.filter((plugin) =>
    shouldRenderPlugin(graph, plugin, "codex")
  );
}

export async function renderClaudeMarketplace(
  graph: BuildGraph
): Promise<readonly RenderedFile[]> {
  const projection = await projectClaudeMarketplace(graph);
  return projection === undefined
    ? []
    : [
        textFile(
          claudeMarketplacePath(graph.root.outputs.plugins.claude),
          renderValidatedJson(projection.document, "Claude marketplace")
        ),
      ];
}

/**
 * A source plugin projected into the generated Claude marketplace, paired with
 * the author its emitted entry actually carries. The effective author travels
 * with the plugin because a `claude.marketplace` override can keep an entry's
 * identity while replacing its author, and the source author alone would then
 * describe metadata the destination never received.
 */
export interface ClaudeMarketplacePluginProjection {
  readonly author: JsonValue | undefined;
  /** The effective marketplace entry, after overrides, as the destination receives it. */
  readonly entry: JsonRecord;
  readonly plugin: SourcePlugin;
}

/**
 * Source plugins whose metadata is projected into the generated Claude
 * marketplace, in the order rendering visits them, each with the author its
 * emitted entry carries. Marketplace entries may rename themselves through the
 * supported `claude.marketplace.name` override, so consumers that need the
 * source plugin behind an entry must take identity from this projection
 * instead of reading it back out of the generated provider-native entry names.
 */
export async function claudeMarketplaceSourcePlugins(
  graph: BuildGraph
): Promise<readonly ClaudeMarketplacePluginProjection[]> {
  return (await projectClaudeMarketplace(graph))?.sourcePlugins ?? [];
}

interface ClaudeMarketplaceProjection {
  readonly document: JsonRecord;
  readonly sourcePlugins: readonly ClaudeMarketplacePluginProjection[];
}

/**
 * Renders the Claude marketplace document together with the source plugins it
 * actually projects. Both facts come from one pass because a root
 * `claude.marketplace.plugins` override replaces the generated plugin array
 * wholesale; deriving the projected plugins separately would report source
 * plugins the override removed.
 */
async function projectClaudeMarketplace(
  graph: BuildGraph
): Promise<ClaudeMarketplaceProjection | undefined> {
  const existingState = await marketplaceStateFor(graph);
  const declaredCatalog = selectClaudeMarketplaceCatalog(graph, existingState);
  const rootLicense = await resolveRootLicense(graph);
  if (declaredCatalog !== undefined) {
    const [catalogName, catalog] = declaredCatalog;
    const plugins: JsonRecord[] = [];
    for (const entry of catalog.plugins) {
      if (!(entry.targets ?? catalog.targets).includes("claude")) continue;
      if (entry.repo === undefined) continue;
      const providerEntry = lockedClaudeProviderEntry(
        existingState.entries,
        catalogName,
        entry
      );
      if (providerEntry !== undefined) plugins.push(providerEntry);
    }
    const sourcePlugins: ClaudeMarketplacePluginProjection[] = [];
    for (const plugin of catalogClaudeSourcePlugins(graph, catalog)) {
      const entry = await renderClaudeMarketplacePlugin(
        graph,
        plugin,
        rootLicense
      );
      plugins.push(entry);
      sourcePlugins.push({ author: entry.author, entry, plugin });
    }
    return {
      document: renderClaudeMarketplaceDocument(
        graph,
        catalogName,
        catalog,
        plugins
      ),
      sourcePlugins,
    };
  }

  const entries: [SourcePlugin, JsonRecord][] = [];
  for (const plugin of defaultClaudeSourcePlugins(graph)) {
    entries.push([
      plugin,
      await renderClaudeMarketplacePlugin(graph, plugin, rootLicense),
    ]);
  }

  if (entries.length === 0) return undefined;

  const root = graph.root.metadata;
  const owner = renderClaudeAuthor(root.owner) ??
    renderClaudeAuthor(root.author) ?? {
      name: readString(root, "name") ?? "skillset",
    };
  const portableMarketplace = readRecord(root, "marketplace") ?? {};
  const marketplaceOverride =
    readRecord(graph.root.targets.claude.options, "marketplace") ?? {};
  const document = mergeRecords(
    {
      name:
        readString(portableMarketplace, "name") ??
        readString(root, "name") ??
        readString(root, "id") ??
        "skillset",
      owner,
      metadata: {
        description:
          readListingString(root, "summary") ??
          readListingString(root, "description") ??
          readString(root, "description") ??
          "Source-first Skillset plugins",
        ...(Array.isArray(marketplaceOverride.plugins)
          ? { pluginRoot: "./plugins" }
          : {}),
        version: rootVersion(graph),
      },
      plugins: entries.map(([, entry]) => entry),
    },
    marketplaceOverride
  );

  return { document, sourcePlugins: projectedSourcePlugins(entries, document) };
}

/**
 * Keeps the source plugins whose rendered entry survives into the effective
 * marketplace. `mergeRecords` replaces the generated `plugins` array when the
 * root `claude.marketplace` override supplies one, so entries the override
 * dropped never carry their plugin's author to the destination. Membership is
 * decided by the identity each source plugin rendered — the name, which the
 * supported `claude.marketplace.name` override may have changed, together with
 * the source it resolves to. The surviving entry is kept, not just its
 * identity, because an override may hold that identity while replacing the
 * author, and the effective author is what the destination receives.
 */
function projectedSourcePlugins(
  entries: readonly (readonly [SourcePlugin, JsonRecord])[],
  document: JsonRecord
): readonly ClaudeMarketplacePluginProjection[] {
  const projected = new Map<string, JsonRecord>();
  for (const entry of Array.isArray(document.plugins) ? document.plugins : []) {
    if (!isJsonRecord(entry)) continue;
    const identity = marketplaceEntryIdentity(entry);
    if (identity === undefined || projected.has(identity)) continue;
    projected.set(identity, entry);
  }
  return entries.flatMap(([plugin, entry]) => {
    const identity = marketplaceEntryIdentity(entry);
    const effective =
      identity === undefined ? undefined : projected.get(identity);
    return effective === undefined
      ? []
      : [{ author: effective.author, entry: effective, plugin }];
  });
}

/**
 * Stable identity of a marketplace plugin entry: the published name plus the
 * source it resolves to. Name alone would treat an override entry that reuses
 * a local plugin's name while pointing at an unrelated source as that plugin's
 * projection, and report the plugin's metadata as reaching a destination none
 * of it appears in. Returns `undefined` for entries without a string name,
 * which cannot identify a plugin at all.
 */
function marketplaceEntryIdentity(entry: JsonRecord): string | undefined {
  return typeof entry.name === "string"
    ? stableJson([entry.name, entry.source ?? null])
    : undefined;
}

function stableJson(value: JsonValue): string {
  return JSON.stringify(value, (_key, nested: JsonValue) =>
    isJsonRecord(nested)
      ? Object.fromEntries(
          Object.entries(nested).sort(([left], [right]) =>
            compareStrings(left, right)
          )
        )
      : nested
  );
}

function defaultClaudeSourcePlugins(
  graph: BuildGraph
): readonly SourcePlugin[] {
  return graph.plugins.filter((plugin) =>
    shouldRenderPlugin(graph, plugin, "claude")
  );
}

function catalogClaudeSourcePlugins(
  graph: BuildGraph,
  catalog: MarketplaceCatalogConfig
): readonly SourcePlugin[] {
  return catalog.plugins.flatMap((entry) => {
    if (entry.repo !== undefined) return [];
    if (!(entry.targets ?? catalog.targets).includes("claude")) return [];
    const plugin = graph.plugins.find(
      (candidate) => candidate.id === entry.plugin
    );
    return plugin === undefined || !shouldRenderPlugin(graph, plugin, "claude")
      ? []
      : [plugin];
  });
}

async function renderClaudeMarketplacePlugin(
  graph: BuildGraph,
  plugin: SourcePlugin,
  rootLicense: ResolvedLicense | undefined
): Promise<JsonRecord> {
  const metadata = plugin.metadata;
  const pluginLicense = await resolvePluginLicense(graph, plugin, rootLicense);
  return mergeRecords(
    {
      name: plugin.id,
      source: providerSourceForPlugin(
        graph.root.outputs.plugins.claude,
        "claude",
        plugin
      ),
      description:
        readListingString(metadata, "summary") ??
        readListingString(metadata, "description") ??
        readString(metadata, "description") ??
        plugin.id,
      version: pluginVersion(graph, plugin),
      author:
        renderClaudeAuthor(metadata.author) ??
        renderClaudeAuthor(graph.root.metadata.author),
      repository: metadata.repository,
      license: pluginLicense?.manifestValue,
      keywords: copyOptionalStrings(
        readListingStringArray(metadata, "keywords") ??
          (Array.isArray(metadata.keywords)
            ? metadata.keywords.filter(
                (value): value is string => typeof value === "string"
              )
            : undefined)
      ),
      category: readListingString(metadata, "category"),
      strict: metadata.strict,
    },
    readRecord(plugin.targets.claude.options, "marketplace") ?? {}
  );
}

function copyOptionalStrings(
  value: readonly string[] | undefined
): string[] | undefined {
  return value === undefined ? undefined : [...value];
}

function renderClaudeMarketplaceDocument(
  graph: BuildGraph,
  catalogName: string,
  catalog: MarketplaceCatalogConfig,
  plugins: readonly JsonRecord[]
): JsonRecord {
  const root = graph.root.metadata;
  const owner = renderClaudeAuthor(root.owner) ??
    renderClaudeAuthor(root.author) ?? {
      name: readString(root, "name") ?? catalogName,
    };
  return {
    name: catalogName,
    owner,
    ...(catalog.description === undefined
      ? {}
      : { description: catalog.description }),
    metadata: {
      description:
        catalog.description ??
        readListingString(root, "summary") ??
        readListingString(root, "description") ??
        readString(root, "description") ??
        "Source-first Skillset plugins",
      version: rootVersion(graph),
    },
    plugins: [...plugins].sort((left, right) =>
      compareStrings(String(left.name), String(right.name))
    ),
  };
}

function selectClaudeMarketplaceCatalog(
  graph: BuildGraph,
  existingState: ExistingMarketplaceState
): readonly [string, MarketplaceCatalogConfig] | undefined {
  const catalogs = Object.entries(graph.root.marketplaces)
    .filter(([, catalog]) =>
      catalog.plugins.some((entry) =>
        (entry.targets ?? catalog.targets).includes("claude")
      )
    )
    .sort(([left], [right]) => compareStrings(left, right));
  const activeCatalog = optionalString(existingState.activeCatalogs.claude);
  if (activeCatalog !== undefined) {
    const selected = catalogs.find(([name]) => name === activeCatalog);
    if (selected !== undefined) return selected;
  }
  const onlyCatalog = catalogs[0];
  if (catalogs.length === 1 && onlyCatalog !== undefined) return onlyCatalog;
  return undefined;
}

function lockedClaudeProviderEntry(
  existingEntries: readonly JsonRecord[],
  catalogName: string,
  entry: MarketplacePluginEntryConfig
): JsonRecord | undefined {
  if (entry.repo === undefined) return undefined;
  const requested = marketplaceRequestedRefPolicy(
    entry
  ) as unknown as JsonRecord;
  const locked = existingEntries.find(
    (candidate) =>
      candidate.catalog === catalogName &&
      candidate.entryId === entry.id &&
      candidate.plugin === entry.plugin &&
      candidate.repo === entry.repo &&
      candidate.requestedTarget === "claude" &&
      candidate.readiness === "marketplace-ready" &&
      isJsonRecord(candidate.requested) &&
      marketplaceRequestedPoliciesEqual(candidate.requested, requested)
  );
  return locked === undefined
    ? undefined
    : storedClaudeMarketplaceProviderEntry(locked);
}

/**
 * Effective marketplace owner a rendered Cursor marketplace carries.
 *
 * `renderCursorMarketplace` merges `cursor.marketplace` over the generated
 * document, so a `cursor.marketplace.owner` override extends or replaces the
 * canonical owner projection field by field. Callers that need to know which
 * canonical owner fields survive must compare this value, not the authored
 * owner.
 */
export function cursorMarketplaceOwner(
  graph: BuildGraph
): JsonValue | undefined {
  const root = graph.root.metadata;
  const generated =
    renderCursorAuthor(root.owner) ?? renderCursorAuthor(root.author);
  const override = (
    readRecord(graph.root.targets.cursor.options, "marketplace") ?? {}
  ).owner;
  if (override === undefined) return generated;
  return generated !== undefined && isJsonRecord(override)
    ? mergeRecords(generated, override)
    : override;
}

export async function renderCursorMarketplace(
  graph: BuildGraph
): Promise<readonly RenderedFile[]> {
  const plugins = [];
  for (const plugin of graph.plugins.filter((candidate) =>
    shouldRenderPlugin(graph, candidate, "cursor")
  )) {
    const metadata = plugin.metadata;
    plugins.push(
      mergeRecords(
        {
          name: plugin.id,
          source: providerSourceForPlugin(
            graph.root.outputs.plugins.cursor,
            "cursor",
            plugin
          ).replace(/^\.\//, ""),
          description:
            readListingString(metadata, "summary") ??
            readListingString(metadata, "description") ??
            readString(metadata, "description") ??
            plugin.id,
        },
        readRecord(plugin.targets.cursor.options, "marketplace") ?? {}
      )
    );
  }

  if (plugins.length === 0) return [];

  const root = graph.root.metadata;
  const owner = cursorMarketplaceOwner(graph);
  const portableMarketplace = readRecord(root, "marketplace") ?? {};
  const marketplace = mergeRecords(
    {
      name:
        readString(portableMarketplace, "name") ??
        readString(root, "name") ??
        readString(root, "id") ??
        "skillset",
      ...(owner === undefined ? {} : { owner }),
      metadata: {
        description:
          readListingString(root, "summary") ??
          readListingString(root, "description") ??
          readString(root, "description") ??
          "Source-first Skillset plugins",
      },
      plugins,
    },
    readRecord(graph.root.targets.cursor.options, "marketplace") ?? {}
  );

  return [
    textFile(
      cursorMarketplacePath(graph.root.outputs.plugins.cursor),
      renderValidatedJson(marketplace, "Cursor marketplace")
    ),
  ];
}

export function marketplaceLockProvenance(
  graph: BuildGraph,
  lockRoots: ReadonlyMap<string, LockRoot>,
  existingState: ExistingMarketplaceState
): JsonRecord {
  const entries: JsonRecord[] = [];
  for (const [catalogName, catalog] of Object.entries(
    graph.root.marketplaces
  ).sort(([left], [right]) => compareStrings(left, right))) {
    for (const entry of catalog.plugins) {
      const requested = marketplaceRequestedRefPolicy(
        entry
      ) as unknown as JsonRecord;
      const plugin =
        entry.repo === undefined
          ? graph.plugins.find((candidate) => candidate.id === entry.plugin)
          : undefined;
      for (const target of entry.targets ?? catalog.targets) {
        if (entry.repo !== undefined) {
          const preserved = preserveExternalMarketplaceEntry(
            existingState.entries,
            catalogName,
            entry.id,
            entry.plugin,
            entry.repo,
            requested,
            target
          );
          if (preserved !== undefined) {
            entries.push(preserved);
            continue;
          }
        }
        const generatedPath =
          plugin === undefined
            ? undefined
            : marketplacePluginManifestPath(graph, plugin, target);
        const renderable =
          plugin !== undefined &&
          plugin.targets[target].enabled &&
          isOutputSelected(
            graph.root.outputs.targetOutputs[target].plugins,
            plugin.id
          );
        const generatedPaths = renderable
          ? marketplaceGeneratedPaths(
              lockRoots,
              pluginLockRootPath(
                graph.root.outputs.plugins[target],
                target,
                plugin
              ),
              target,
              entry.plugin
            )
          : [];
        const provider =
          plugin === undefined
            ? ""
            : providerSourceForPlugin(
                graph.root.outputs.plugins[target],
                target,
                plugin
              );
        entries.push(
          stripUndefinedJsonRecord({
            catalog: catalogName,
            entryId: entry.id,
            generatedPath,
            generatedPaths: [...generatedPaths],
            plugin: entry.plugin,
            providerSource: provider,
            readiness: renderable ? "marketplace-ready" : "not-ready",
            repo: entry.repo,
            requested,
            requestedTarget: target,
            resolved: stripUndefinedJsonRecord({
              generatedPath,
              generatedPaths: [...generatedPaths],
              pluginVersion:
                plugin === undefined ? undefined : pluginVersion(graph, plugin),
              providerSource: provider,
              repository:
                entry.repo === undefined
                  ? undefined
                  : parseRemoteRepositoryReference(entry.repo).canonical,
              sourceKind: entry.repo === undefined ? "current" : "unresolved",
            }),
          })
        );
      }
    }
  }
  return entries.length === 0
    ? {}
    : {
        marketplaces: {
          activeCatalogs: activeMarketplaceCatalogs(
            graph,
            existingState.activeCatalogs
          ),
          entries: entries.sort((left, right) =>
            compareStrings(
              `${left.catalog}\0${left.entryId}\0${left.requestedTarget}`,
              `${right.catalog}\0${right.entryId}\0${right.requestedTarget}`
            )
          ),
        },
      };
}

type ExistingMarketplaceState = MarketplaceLockState;

const EMPTY_MARKETPLACE_STATE: ExistingMarketplaceState = {
  activeCatalogs: {},
  entries: [],
};

/**
 * Marketplace selection and external provider entries are live-lock-owned
 * data: `marketplace update` writes them only into the live workspace lock.
 * Isolated builds read them here too, never from the mirror lock, which
 * never receives them.
 */
/** The marketplace state a render uses: the graph's override, else the live lock. */
export async function marketplaceStateFor(
  graph: BuildGraph
): Promise<ExistingMarketplaceState> {
  return graph.marketplaceState ?? readExistingMarketplaceState(graph.rootPath);
}

export async function readExistingMarketplaceState(
  rootPath: string
): Promise<ExistingMarketplaceState> {
  const json = await readGeneratedLockJsonFromDisk(
    join(rootPath, "skillset.lock"),
    { logicalPath: "skillset.lock", missing: "absent" }
  );
  if (json.kind === "absent") return EMPTY_MARKETPLACE_STATE;
  const parsed = json.value;
  if (isEmptyV2GeneratedLock(parsed)) {
    // An empty v2 lock carries no ownership or cleanup authority, so it can
    // safely preserve marketplace selection while the build migrates it.
    parseLegacyLockOrCorrupt(parsed, {
      logicalPath: "skillset.lock",
      provenance: "inspect",
    });
  } else {
    parseCurrentLockOrCorrupt(parsed, {
      logicalPath: "skillset.lock",
      provenance: "inspect",
    });
    // Marketplace extras are not ownership authority. Invalid provenance keeps
    // the inspectable lock from granting catalog state, but does not hide the
    // file: the current-lock parse already accepted its shape.
    if (!isJsonRecord(parsed) || !hasValidLockProvenance(parsed)) {
      return EMPTY_MARKETPLACE_STATE;
    }
  }
  if (!isJsonRecord(parsed)) return EMPTY_MARKETPLACE_STATE;
  const marketplaces = parsed.marketplaces;
  if (!isJsonRecord(marketplaces)) return EMPTY_MARKETPLACE_STATE;
  return {
    activeCatalogs: isJsonRecord(marketplaces.activeCatalogs)
      ? marketplaces.activeCatalogs
      : {},
    entries: Array.isArray(marketplaces.entries)
      ? marketplaces.entries.filter(isJsonRecord)
      : [],
  };
}

function activeMarketplaceCatalogs(
  graph: BuildGraph,
  existing: JsonRecord
): JsonRecord {
  const active: Record<string, JsonValue> = {};
  for (const target of targetNames()) {
    const catalogs = Object.entries(graph.root.marketplaces)
      .filter(([, catalog]) =>
        catalog.plugins.some((entry) =>
          (entry.targets ?? catalog.targets).includes(target)
        )
      )
      .sort(([left], [right]) => compareStrings(left, right));
    const requested = optionalString(existing[target]);
    const selected =
      requested === undefined
        ? undefined
        : catalogs.find(([name]) => name === requested);
    if (selected !== undefined) {
      active[target] = selected[0];
      continue;
    }
    const onlyCatalog = catalogs[0];
    if (catalogs.length === 1 && onlyCatalog !== undefined)
      active[target] = onlyCatalog[0];
  }
  return active;
}

function preserveExternalMarketplaceEntry(
  existingEntries: readonly JsonRecord[],
  catalog: string,
  entryId: string,
  plugin: string,
  repo: string,
  requested: JsonRecord,
  target: TargetName
): JsonRecord | undefined {
  const existing = existingEntries.find(
    (candidate) =>
      candidate.catalog === catalog &&
      candidate.entryId === entryId &&
      candidate.plugin === plugin &&
      candidate.repo === repo &&
      candidate.requestedTarget === target &&
      isJsonRecord(candidate.requested) &&
      marketplaceRequestedPoliciesEqual(candidate.requested, requested)
  );
  if (
    existing === undefined ||
    existing.readiness !== "marketplace-ready" ||
    !isJsonRecord(existing.resolved)
  ) {
    return undefined;
  }
  const resolved = existing.resolved;
  if (
    !isStringArray(existing.generatedPaths) ||
    !isStringArray(resolved.generatedPaths)
  )
    return undefined;
  const providerEntry =
    target === "claude"
      ? storedClaudeMarketplaceProviderEntry(existing)
      : undefined;
  if (target === "claude" && providerEntry === undefined) return undefined;
  if (
    typeof existing.providerSource !== "string" ||
    typeof resolved.providerSource !== "string"
  )
    return undefined;
  if (typeof resolved.sha !== "string" || !/^[0-9a-f]{40}$/u.test(resolved.sha))
    return undefined;
  const generatedPath = optionalString(existing.generatedPath);
  const resolvedGeneratedPath = optionalString(resolved.generatedPath);
  if (generatedPath !== undefined && !isPortableMarketplacePath(generatedPath))
    return undefined;
  if (
    resolvedGeneratedPath !== undefined &&
    !isPortableMarketplacePath(resolvedGeneratedPath)
  )
    return undefined;
  if (!existing.generatedPaths.every(isPortableMarketplacePath))
    return undefined;
  if (!resolved.generatedPaths.every(isPortableMarketplacePath))
    return undefined;
  if (
    !isPortableMarketplacePath(existing.providerSource) ||
    !isPortableMarketplacePath(resolved.providerSource)
  ) {
    return undefined;
  }

  return stripUndefinedJsonRecord({
    catalog,
    entryId,
    generatedPath,
    generatedPaths: [...existing.generatedPaths],
    plugin,
    ...(providerEntry === undefined ? {} : { providerEntry }),
    providerSource: existing.providerSource,
    readiness: "marketplace-ready",
    repo,
    requested,
    requestedTarget: target,
    resolved: stripUndefinedJsonRecord({
      generatedPath: resolvedGeneratedPath,
      generatedPaths: [...resolved.generatedPaths],
      pluginVersion: optionalString(resolved.pluginVersion),
      providerSource: resolved.providerSource,
      ref: optionalString(resolved.ref),
      repository: parseRemoteRepositoryReference(repo).canonical,
      sha: resolved.sha,
      sourceKind: "external",
    }),
  });
}

function marketplaceRequestedPoliciesEqual(
  left: JsonRecord,
  right: JsonRecord
): boolean {
  return (
    left.kind === right.kind &&
    left.channel === right.channel &&
    left.ref === right.ref &&
    left.sha === right.sha &&
    left.version === right.version
  );
}

function isStringArray(value: JsonValue | undefined): value is string[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === "string")
  );
}

function optionalString(value: JsonValue | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function isPortableMarketplacePath(value: string): boolean {
  return (
    !value.startsWith("/") &&
    !value.startsWith("~") &&
    !/^[A-Za-z]:[\\/]/u.test(value) &&
    !value.split(/[\\/]+/u).includes("..")
  );
}

function marketplaceGeneratedPaths(
  lockRoots: ReadonlyMap<string, LockRoot>,
  _outputRoot: string,
  target: TargetName,
  pluginId: string
): readonly string[] {
  const paths = new Set<string>();
  for (const [lockRoot, lock] of lockRoots) {
    for (const item of lock.items) {
      if (
        item.plugin !== pluginId &&
        !(item.kind === "plugin" && item.name === pluginId)
      )
        continue;
      const targetConsumer = item.consumers?.some(
        (consumer) => "target" in consumer && consumer.target === target
      );
      if (!targetConsumer) continue;
      for (const file of item.files) {
        paths.add(join(lockRoot, file).replaceAll("\\", "/"));
      }
    }
  }
  return [...paths].sort(compareStrings);
}

function marketplacePluginManifestPath(
  graph: BuildGraph,
  plugin: SourcePlugin,
  target: TargetName
): string {
  return pluginManifestPath(graph.root.outputs.plugins[target], target, plugin);
}

function stripUndefinedJsonRecord(
  record: Record<string, JsonValue | undefined>
): JsonRecord {
  return Object.fromEntries(
    Object.entries(record).filter(([, value]) => value !== undefined)
  ) as JsonRecord;
}

function shouldRenderPlugin(
  graph: BuildGraph,
  plugin: SourcePlugin,
  target: TargetName
): boolean {
  return (
    plugin.targets[target].enabled &&
    isOutputSelected(
      graph.root.outputs.targetOutputs[target].plugins,
      plugin.id
    )
  );
}

function resolveRootLicense(
  graph: BuildGraph
): Promise<ResolvedLicense | undefined> {
  return resolveLicense({
    graph,
    label: relative(graph.rootPath, graph.rootManifestPath),
    metadata: graph.root.metadata,
    scopePath: graph.sourceRootPath,
    sourcePath: graph.rootManifestPath,
  });
}

function resolvePluginLicense(
  graph: BuildGraph,
  plugin: SourcePlugin,
  rootLicense: ResolvedLicense | undefined
): Promise<ResolvedLicense | undefined> {
  return resolveLicense({
    graph,
    label: relative(graph.rootPath, plugin.configPath),
    metadata: plugin.metadata,
    ...(rootLicense === undefined ? {} : { parent: rootLicense }),
    scopePath: plugin.path,
    sourcePath: plugin.configPath,
  });
}
