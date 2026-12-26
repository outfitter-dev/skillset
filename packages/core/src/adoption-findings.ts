import { mcpDependencyFindings, type McpDependencyFindingSource } from "./adoption-mcp-dependencies";
import { RUNTIME_REFERENCE_OMITTED_CODE, runtimeReferenceFindings, type RuntimeReferenceFindingSource } from "./adoption-runtime-references";
import { MANIFEST_SCOPE_CHANGED_CODE, manifestScopeFindings, type ManifestScopeFindingSource } from "./adoption-manifest-scope";
import { readFile } from "node:fs/promises";
import type { MigrationFlag, MigrationState } from "@skillset/schema";
import { importedFrontmatterFindings, type FrontmatterFindingSource } from "./adoption-frontmatter-findings";
import { annotateImportedBody } from "./adoption-body-findings";
import { nativeHookFindings, type NativeHookFindingSource } from "./adoption-native-findings";
import { inspectMigrationMarkers } from "./migration-markers";
import { assertMigrationState, planMigrationStateWrite, readMigrationState } from "./migration-state";
import { compareStrings } from "./path";
import { prepareRepositoryMutationPath } from "./repository-mutation";
import { applyWorkspaceTransaction, type WorkspaceTransactionOptions } from "./workspace-transaction";

export interface ImportedFindingSources {
  readonly frontmatter?: readonly FrontmatterFindingSource[];
  readonly bodyPaths?: readonly string[];
  readonly mcpDependencies?: readonly McpDependencyFindingSource[];
  readonly nativeHooks?: readonly NativeHookFindingSource[];
  readonly runtimeReferences?: readonly RuntimeReferenceFindingSource[];
  readonly manifestScopes?: readonly ManifestScopeFindingSource[];
}

/** Add new-source findings together; existing decisions require a complete lifecycle scan. */
export async function recordImportedFindings(
  rootPath: string,
  sources: ImportedFindingSources,
  transactionOptions: WorkspaceTransactionOptions = {}
): Promise<{ readonly flags: readonly MigrationFlag[]; readonly writtenPaths: readonly string[] }> {
  const frontmatter = new Map<string, FrontmatterFindingSource[]>();
  for (const source of sources.frontmatter ?? []) {
    frontmatter.set(source.path, [...(frontmatter.get(source.path) ?? []), source]);
  }
  const inputs: ({ readonly kind: "body"; readonly path: string } | (McpDependencyFindingSource & { readonly kind: "mcp-dependencies" }) | (NativeHookFindingSource & { readonly kind: "native-hooks" }) | (RuntimeReferenceFindingSource & { readonly kind: "runtime-references" }) | (ManifestScopeFindingSource & { readonly kind: "manifest-scope" }))[] = [
    ...[...new Set([...(sources.bodyPaths ?? []), ...frontmatter.keys()])].map((path) => ({ kind: "body" as const, path })),
    ...(sources.mcpDependencies ?? []).map((source) => ({ ...source, kind: "mcp-dependencies" as const })),
    ...(sources.nativeHooks ?? []).map((source) => ({ ...source, kind: "native-hooks" as const })),
  ].sort((left, right) => compareStrings(left.path, right.path));
  const ownedPaths = new Set(inputs.map((input) => input.path));
  for (const source of sources.runtimeReferences ?? []) {
    if (!ownedPaths.has(source.path)) inputs.push({ ...source, kind: "runtime-references" as const });
  }
  for (const source of sources.manifestScopes ?? []) {
    if (inputs.some((input) => input.path === source.path)) {
      throw new Error(`skillset: ${source.path} has two imported finding owners; manifest scope findings need their own source.`);
    }
    inputs.push({ ...source, kind: "manifest-scope" as const });
  }
  inputs.sort((left, right) => compareStrings(left.path, right.path));
  if (inputs.length === 0) return { flags: [], writtenPaths: [] };
  if (new Set(inputs.map((input) => input.path)).size !== inputs.length) {
    throw new Error("skillset: imported finding sources must have one owner per path.");
  }
  const runtimeReferences = new Map((sources.runtimeReferences ?? []).map((source) => [source.path, source]));
  if (runtimeReferences.size !== (sources.runtimeReferences ?? []).length) {
    throw new Error("skillset: runtime reference sources must have one owner per path.");
  }
  const previous = await readMigrationState(rootPath);
  const documents: (ReturnType<typeof annotateImportedBody> & { readonly kind: "body" | "native-hooks" | "mcp-dependencies" | "runtime-references" | "manifest-scope" })[] = [];
  for (const input of inputs) {
    const { path } = input;
    const existing = previous.state.flags.filter((flag) => flag.source.path === path);
    // A runtime reference finding is sidecar evidence about other files, so it
    // may join records an earlier adoption phase left on the same source; a
    // repeated adoption still meets the existing runtime reference records.
    const joinsExisting = (input.kind === "runtime-references" && !existing.some((flag) => flag.code === RUNTIME_REFERENCE_OMITTED_CODE))
      || (input.kind === "manifest-scope" && !existing.some((flag) => flag.code === MANIFEST_SCOPE_CHANGED_CODE));
    if (existing.length > 0 && !joinsExisting) {
      throw new Error(`skillset: ${path} already has migration records; review them before adding findings for this source.`);
    }
    const prepared = await prepareRepositoryMutationPath(rootPath, path, { createParents: false });
    const content = await readFile(prepared.path, "utf8");
    if (input.kind === "manifest-scope") {
      documents.push({ kind: input.kind, path, before: content, content, flags: [...manifestScopeFindings(input, content), ...runtimeReferenceFlags(runtimeReferences.get(path), content)] });
      continue;
    }
    const runtime = input.kind === "runtime-references" ? [] : runtimeReferenceFlags(runtimeReferences.get(path), content);
    if (input.kind === "runtime-references") {
      documents.push({ kind: input.kind, path, before: content, content, flags: runtimeReferenceFindings(input, content) });
      continue;
    }
    if (input.kind === "mcp-dependencies") {
      // The MCP check already judges its own literal script candidates.
      const mcpCandidates = new Set(input.candidates.flatMap((candidate) => candidate.path === undefined ? [] : [candidate.path]));
      const reference = runtimeReferences.get(path);
      const remaining = reference === undefined ? undefined : { ...reference, omittedPaths: reference.omittedPaths.filter((omitted) => !mcpCandidates.has(omitted)) };
      documents.push({ kind: input.kind, path, before: content, content, flags: [...mcpDependencyFindings(input, content), ...runtimeReferenceFlags(remaining, content)] });
      continue;
    }
    if (input.kind === "native-hooks") {
      documents.push({ kind: input.kind, path, before: content, content, flags: [...nativeHookFindings(input, content), ...runtime] });
      continue;
    }
    const inspected = inspectMigrationMarkers({ content, path, state: previous.state });
    if (inspected.diagnostics.length > 0) {
      throw new Error(`skillset: ${path}: ${inspected.diagnostics.map((item) => item.message).join("; ")}`);
    }
    const document = annotateImportedBody(path, content);
    const fields = frontmatter.get(path);
    documents.push({ ...document, flags: [...document.flags, ...(fields === undefined ? [] : fields.flatMap((source) => importedFrontmatterFindings(source, document.content)))], kind: input.kind });
  }
  const flags = documents.flatMap((document) => document.flags);
  if (flags.length === 0) return { flags: [], writtenPaths: [] };
  const next: MigrationState = { ...previous.state, flags: [...previous.state.flags, ...flags] };
  assertMigrationState(next);
  for (const document of documents.filter((document) => document.kind === "body")) {
    const inspected = inspectMigrationMarkers({ content: document.content, path: document.path, state: next });
    if (inspected.diagnostics.length > 0 || inspected.content !== document.before) {
      throw new Error(`skillset: ${document.path}: migration locators do not preserve the imported source.`);
    }
  }
  const writes = [
    ...documents.filter((document) => document.content !== document.before).map((document) => ({
      path: document.path, content: document.content, expectedContent: document.before,
    })),
    planMigrationStateWrite(previous, next),
  ];
  await applyWorkspaceTransaction(rootPath, {
    writes,
    readOnlyInputs: documents.filter((document) => document.content === document.before).map((document) => ({
      path: document.path, content: document.before,
    })),
  }, transactionOptions);
  return { flags, writtenPaths: writes.map((write) => write.path) };
}

function runtimeReferenceFlags(source: RuntimeReferenceFindingSource | undefined, content: string): readonly MigrationFlag[] {
  return source === undefined ? [] : runtimeReferenceFindings(source, content);
}
