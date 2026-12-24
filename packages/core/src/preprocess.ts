import { markdownSpecialBlockLines } from "./markdown-block-lines";
import { markdownAutolinkCandidates } from "./markdown-autolinks";
import { markdownSectionDelimiters } from "./markdown-foreign-sections";
import { readdirSync, readFileSync, readdir, readFile, realpath, stat } from "./workspace-fs";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";

import { isMissingPathError, MISSING_PATH_ENOENT } from "./fs-existence";
import { InputValidationError } from "./input-validation-error";
import { isPathInside, PathContainmentError, resolveInside } from "./path";
import { classifyPreprocessVariable } from "./preprocess-variable";
import type { JsonRecord, JsonValue, TargetName } from "./types";

// Only deliberate rejections produced here receive source-error context.
class PreprocessInputError extends InputValidationError {}

export interface PreprocessContext {
  readonly frontmatter: JsonRecord;
  readonly partialBasePath?: string;
  readonly partialStack?: readonly string[];
  /** Active mixed inline/link path for bounded resource planning. */
  readonly includeChain?: readonly string[];
  readonly pluginPath?: string;
  readonly preprocessDependencies?: Set<string>;
  readonly rootPath: string;
  readonly sourcePath: string;
  readonly sourceRoot: string;
  readonly target?: TargetName;
  readonly promptArguments?: boolean;
  /** The content is an extract of the source file, such as one command in a hook file. */
  readonly isFragment?: boolean;
  /** Observes each inline or linked reference; it never changes the result. */
  readonly recordReference?: (observation: PreprocessReferenceObservation) => void;
  readonly renderPathReference?: (
    reference: ResolvedPreprocessPathReference
  ) => Promise<string> | string;
  readonly variables?: Readonly<Record<string, string>>;
  /**
   * Rewrites each partial's raw text before it is expanded and inlined, so a
   * caller can treat included text exactly like the including body (rule link
   * rebasing uses this).
   */
  readonly transformPartialContent?: (content: string) => string;
}

export interface ResolvedPreprocessPathReference {
  readonly includeChain?: readonly string[];
  readonly resolvedPath: string;
  readonly scheme?: "plugin" | "shared";
  readonly specifier: string;
}

/** One reference the compiler followed, or the reason it could not. */
export interface PreprocessReferenceObservation {
  /** Files on the active path, ending with the one that holds the token. */
  readonly chain: readonly string[];
  /** The compiler expanded only an extract of the file that holds the token. */
  readonly isFragment: boolean;
  readonly kind: "inline" | "link";
  readonly specifier: string;
  readonly to: { readonly path: string } | { readonly unresolved: string };
  readonly token: string;
  /**
   * Same tokens after this one in its file. Counting from the end finds the
   * authored occurrence even when frontmatter was removed before it.
   */
  readonly tokensAfter: number;
}

export interface PreprocessReferenceToken {
  readonly kind: "inline-named" | "inline-path" | "link";
  readonly specifier: string;
  readonly token: string;
}

export async function preprocessText(
  content: string,
  context: PreprocessContext
): Promise<string> {
  if (isPreprocessDisabled(context.frontmatter)) {
    return normalizeText(content);
  }

  const escapedTokens: string[] = [];
  const partials = await expandPartialsAtBoundary(normalizeText(content), { ...context, escapedTokens });
  const expanded = await expandVariables(partials, context);
  return restoreTripleBraceTokens(expanded, escapedTokens);
}

export async function resolveMarkedPathReferences(
  content: string,
  context: PreprocessContext
): Promise<string> {
  if (isPreprocessDisabled(context.frontmatter)) {
    return normalizeText(content);
  }

  const escapedTokens: string[] = [];
  const expanded = await expandPartialsAtBoundary(
    normalizeText(content),
    { ...context, escapedTokens },
    "references-only"
  );
  return restoreTripleBraceTokens(expanded, escapedTokens);
}

/** Replace explicit links in opaque text without interpreting other templates or normalizing bytes. */
export async function resolveOpaqueMarkedPathReferences(
  content: string,
  context: PreprocessContext,
  validate?: (offset: number) => void
): Promise<string> {
  if (isPreprocessDisabled(context.frontmatter)) return content;
  const pattern = /@\{\{\{([^}]*?)\}\}\}|@\{\{\s*([^}\s]+)\s*\}\}/g;
  let result = "";
  let cursor = 0;
  try {
    for (const match of content.matchAll(pattern)) {
      const [token, escaped, specifier] = match;
      result += content.slice(cursor, match.index);
      if (escaped !== undefined) {
        result += `@{{${escaped}}}`;
      } else if (specifier !== undefined) {
        assertCurrentLinkSpecifier(token, specifier, context);
        validate?.(match.index);
        result += `@${await renderPathReference(specifier, context, {
          token,
          rest: content.slice(match.index + token.length),
        })}`;
      }
      cursor = match.index + token.length;
    }
  } catch (error) {
    if (error instanceof PreprocessCallbackFailure) throw error.original;
    throw error;
  }
  return result + content.slice(cursor);
}

export async function rewritePreprocessReferences(
  content: string,
  context: PreprocessContext,
  rewrite: (
    reference: PreprocessReferenceToken
  ) => Promise<string> | string
): Promise<string> {
  if (isPreprocessDisabled(context.frontmatter)) {
    return normalizeText(content);
  }

  const escapedTokens: string[] = [];
  const normalized = escapeTripleBraceTokens(
    normalizeText(content),
    escapedTokens,
    context
  );
  const rewritten = await transformPreprocessReferences(
    normalized,
    context,
    rewrite
  );
  return restoreTripleBraceTokens(rewritten, escapedTokens);
}

export function formatPreprocessDependency(rootPath: string, dependency: string): string {
  if (isTreePreprocessDependency(dependency)) return dependency;
  return normalizePath(relative(rootPath, dependency));
}

export function readPreprocessDependencySync(rootPath: string, dependency: string): Buffer | string {
  const tree = parseTreePreprocessDependency(dependency);
  if (tree !== undefined) {
    return renderDirectoryTreeSync(join(rootPath, tree.path), tree.depth);
  }
  return readFileSync(join(rootPath, dependency));
}

export function isTreePreprocessDependency(dependency: string): boolean {
  return parseTreePreprocessDependency(dependency) !== undefined;
}

function parseTreePreprocessDependency(
  dependency: string
): { readonly depth: number; readonly path: string } | undefined {
  if (!dependency.startsWith("tree:")) return undefined;
  const separator = dependency.lastIndexOf(":");
  if (separator <= "tree:".length) return undefined;
  const path = dependency.slice("tree:".length, separator);
  const depth = Number(dependency.slice(separator + 1));
  if (!Number.isInteger(depth) || depth < 0 || depth > 8) return undefined;
  return { depth, path };
}

export function isPreprocessDisabled(frontmatter: JsonRecord): boolean {
  const skillset = frontmatter.skillset;
  return (
    typeof skillset === "object" &&
    skillset !== null &&
    !Array.isArray(skillset) &&
    skillset.preprocess === false
  );
}

// Callback failures must cross every recursive partial context without being
// mistaken for source failures. Unwrap only when returning to the public caller.
class PreprocessCallbackFailure {
  constructor(readonly original: unknown) {}
}

// Keep triples from every nested partial opaque until the outer variable pass
// finishes. Restoring an inner escape early would activate its double braces.
interface PartialExpansionContext extends PreprocessContext {
  readonly escapedTokens: string[];
}

async function expandPartialsAtBoundary(
  content: string,
  context: PartialExpansionContext,
  mode: "all" | "references-only" = "all"
): Promise<string> {
  try {
    return await expandPartials(content, context, mode);
  } catch (error) {
    if (error instanceof PreprocessCallbackFailure) throw error.original;
    throw error;
  }
}

async function expandPartials(
  content: string,
  context: PartialExpansionContext,
  mode: "all" | "references-only" = "all"
): Promise<string> {
  const protectedContent = escapeTripleBraceTokens(content, context.escapedTokens, context);
  return transformPreprocessReferences(protectedContent, context, async (reference, end) => {
    const site = { rest: protectedContent.slice(end), token: reference.token };
    if (reference.kind === "link") {
      return `@${await renderPathReference(reference.specifier, context, site)}`;
    }
    if (mode === "references-only") {
      return reference.token;
    }
    return readPartial(
      reference.specifier,
      context,
      reference.kind === "inline-named" ? "named" : "path",
      site
    );
  });
}

async function transformPreprocessReferences(
  content: string,
  context: PreprocessContext,
  rewrite: (
    reference: PreprocessReferenceToken,
    end: number
  ) => Promise<string> | string
): Promise<string> {
  const partialPattern =
    /@\{\{\s*([^}\s]+)\s*\}\}|\{\{\s*>\s*([^}\s]+)\s*\}\}|\{\{\s*([^}\s]+)\s*\}\}/g;
  const markdown = isMarkdownSource(context.sourcePath);
  const codeRanges = markdown ? markdownCodeRanges(content) : [];
  const sectionDelimiters = markdown && /\{\{~?\s*[#^]/u.test(content)
    ? markdownSectionDelimiters(content, codeRanges)
    : undefined;
  let expanded = "";
  let cursor = 0;
  let codeRangeIndex = 0;

  for (const match of content.matchAll(partialPattern)) {
    const [token, linkSpecifier, inlineSpecifier, bareSpecifier] = match;
    expanded += content.slice(cursor, match.index);
    // Both matches and disjoint ranges are ordered, so earlier ranges stay behind us.
    let codeRange = codeRanges[codeRangeIndex];
    while (codeRange !== undefined && codeRange[1] <= match.index) {
      codeRange = codeRanges[++codeRangeIndex];
    }
    // The reference matcher includes a leading @. The section scanner
    // records the braces, so a literal @ before a paired tag belongs to text.
    const braceStart = linkSpecifier === undefined ? match.index : match.index + 1;
    if ((codeRange !== undefined && match.index >= codeRange[0]) || sectionDelimiters?.has(braceStart)) {
      expanded += token;
    } else if (linkSpecifier !== undefined) {
      assertCurrentLinkSpecifier(token, linkSpecifier, context);
      expanded += await rewrite({
        kind: "link",
        specifier: linkSpecifier,
        token,
      }, match.index + token.length);
    } else if (inlineSpecifier !== undefined) {
      assertCurrentInlineSpecifier(token, inlineSpecifier, context);
      expanded += await rewrite({
        kind: isInlineNamedPartialSpecifier(inlineSpecifier)
          ? "inline-named"
          : "inline-path",
        specifier: inlineSpecifier,
        token,
      }, match.index + token.length);
    } else if (
      bareSpecifier !== undefined &&
      (await isRetiredBareReferenceSpecifier(bareSpecifier, context))
    ) {
      throw unsupportedReferenceSyntax(token, context);
    } else {
      expanded += token;
    }
    cursor = match.index + token.length;
  }

  return `${expanded}${content.slice(cursor)}`;
}

function assertCurrentLinkSpecifier(
  token: string,
  specifier: string,
  context: PreprocessContext
): void {
  if (!isScopedPartialSpecifier(specifier)) {
    throw unsupportedReferenceSyntax(token, context);
  }
}

function assertCurrentInlineSpecifier(
  token: string,
  specifier: string,
  context: PreprocessContext
): void {
  if (specifier.startsWith("root:")) {
    throw unsupportedReferenceSyntax(token, context);
  }
  if (
    context.pluginPath !== undefined &&
    specifier.startsWith(`${basename(context.pluginPath)}.`)
  ) {
    throw unsupportedReferenceSyntax(token, context);
  }
}

function isScopedPartialSpecifier(specifier: string): boolean {
  return specifier.startsWith("shared:") || specifier.startsWith("plugin:");
}

function isInlineNamedPartialSpecifier(specifier: string): boolean {
  if (!specifier.startsWith("plugin:")) {
    return !specifier.startsWith("shared:");
  }
  const pluginSpecifier = specifier.slice("plugin:".length);
  const [firstSegment] = pluginSpecifier.split("/");
  if (
    firstSegment === "assets" ||
    firstSegment === "partials" ||
    firstSegment === "references" ||
    firstSegment === "scripts" ||
    firstSegment === "templates"
  ) {
    return false;
  }
  return !pluginSpecifier.includes(".");
}

async function isRetiredBareReferenceSpecifier(
  specifier: string,
  context: PreprocessContext
): Promise<boolean> {
  if (
    specifier.startsWith("shared:") ||
    specifier.startsWith("plugin:") ||
    specifier.startsWith("root:") ||
    specifier.startsWith("@") ||
    specifier.includes("/") ||
    specifier.includes("\\")
  ) {
    return true;
  }
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9._-]+$/u.test(specifier)) {
    return false;
  }
  if (classifyPreprocessVariable(specifier, context.variables)) return false;

  const basePath = dirname(context.partialBasePath ?? context.sourcePath);
  return isFile(resolveInsideScoped(basePath, specifier, specifier, context));
}

function unsupportedReferenceSyntax(
  token: string,
  context: PreprocessContext
): Error {
  return new PreprocessInputError(
    `skillset: unsupported reference syntax ${token} in ${relative(context.rootPath, context.sourcePath)}; use {{> X}} to inline or @{{X}} to link`
  );
}

/** Where a reference sits: its token and the text that follows it in the file. */
interface ReferenceSite {
  readonly rest: string;
  readonly token: string;
}

function referenceRecorder(
  kind: PreprocessReferenceObservation["kind"],
  specifier: string,
  context: PreprocessContext,
  site: ReferenceSite
): (to: PreprocessReferenceObservation["to"]) => void {
  const record = context.recordReference;
  if (record === undefined) return () => {};
  let recorded = false;
  // A failure below a reference that already resolved belongs to a nested one.
  return (to) => {
    if (recorded) return;
    recorded = true;
    const chain = context.includeChain ?? [context.sourcePath, ...(context.partialStack ?? [])];
    record({
      chain,
      // A file included from a fragment is itself read whole.
      isFragment: context.isFragment === true && chain.length === 1,
      kind,
      specifier,
      to,
      token: site.token,
      tokensAfter: site.rest.split(site.token).length - 1,
    });
  };
}

async function renderPathReference(
  specifier: string,
  context: PreprocessContext,
  site: ReferenceSite
): Promise<string> {
  const source = relative(context.rootPath, context.sourcePath);
  const record = referenceRecorder("link", specifier, context, site);
  try {
    const resolvedPath = resolvePreprocessPathReference(
      specifier,
      context
    );
    if (!(await isFile(resolvedPath))) {
      throw missingScopedPathReference(specifier, resolvedPath, context);
    }
    const canonical = await assertCanonicalPartialContainment(resolvedPath, specifier, context, "path");
    const includeChain = advanceIncludeChain(canonical, context);
    record({ path: canonical });
    const [rawScheme] = splitSpecifier(specifier);
    const scheme =
      rawScheme === "root"
        ? "shared"
        : rawScheme === "plugin" || rawScheme === "shared"
          ? rawScheme
          : undefined;
    const reference: ResolvedPreprocessPathReference = {
      resolvedPath,
      ...(includeChain === undefined ? {} : { includeChain }),
      ...(scheme === undefined ? {} : { scheme }),
      specifier,
    };
    try {
      return await (context.renderPathReference?.(reference) ?? specifier);
    } catch (error) {
      throw new PreprocessCallbackFailure(error);
    }
  } catch (error) {
    if (!(error instanceof PreprocessInputError)) throw error;
    const message = error.message;
    record({ unresolved: message });
    throw new PreprocessInputError(
      `skillset: failed to resolve path reference ${specifier} in ${source}: ${message}`,
      { cause: error }
    );
  }
}

export function resolvePreprocessPathReference(
  specifier: string,
  context: PreprocessContext
): string {
  return resolvePartial(specifier, context);
}

export async function resolvePreprocessNamedPartialReference(
  specifier: string,
  context: PreprocessContext
): Promise<string> {
  return resolveNamedPartial(specifier, context);
}

async function readPartial(
  specifier: string,
  context: PartialExpansionContext,
  kind: "named" | "path",
  site: ReferenceSite
): Promise<string> {
  const source = relative(context.rootPath, context.sourcePath);
  const record = referenceRecorder("inline", specifier, context, site);
  try {
    const resolved =
      kind === "named"
        ? await resolveNamedPartial(specifier, context)
        : resolvePartial(specifier, context);
    if (kind === "path" && !(await isFile(resolved))) {
      throw missingScopedPathReference(specifier, resolved, context);
    }
    const canonical = await assertCanonicalPartialContainment(
      resolved,
      specifier,
      context,
      kind
    );
    const includeChain = advanceIncludeChain(canonical, context);
    assertNoPartialCycle(canonical, specifier, context);
    record({ path: canonical });
    const raw = normalizeText(await readFile(canonical, "utf8"));
    let content: string;
    try {
      content = context.transformPartialContent?.(raw) ?? raw;
    } catch (error) {
      throw new PreprocessCallbackFailure(error);
    }
    return await expandPartials(content, {
      ...context,
      partialBasePath: canonical,
      ...(includeChain === undefined ? {} : { includeChain }),
      partialStack: [...(context.partialStack ?? []), canonical],
    });
  } catch (error) {
    if (!(error instanceof PreprocessInputError)) throw error;
    const message = error.message;
    record({ unresolved: message });
    throw new PreprocessInputError(`skillset: failed to read partial ${specifier} in ${source}: ${message}`, { cause: error });
  }
}

async function assertCanonicalPartialContainment(
  resolved: string,
  specifier: string,
  context: PreprocessContext,
  kind: "named" | "path"
): Promise<string> {
  const [scheme] = splitSpecifier(specifier);
  let sharedRoot = join(context.rootPath, context.sourceRoot, "shared");
  if (scheme === "plugin") {
    if (context.pluginPath === undefined) {
      throw new PreprocessInputError(`skillset: partial ${specifier} requires a plugin-bound source`);
    }
    sharedRoot = join(context.pluginPath, "shared");
  }
  const partialRoot = kind === "named" ? join(sharedRoot, "partials") : sharedRoot;
  const [sourceRoot, ownerRoot, canonicalSharedRoot, canonicalRoot, canonical] = await Promise.all([
    realpath(join(context.rootPath, context.sourceRoot)),
    scheme === "plugin" && context.pluginPath !== undefined
      ? realpath(context.pluginPath)
      : realpath(join(context.rootPath, context.sourceRoot)),
    realpath(sharedRoot),
    realpath(partialRoot),
    realpath(resolved),
  ]);
  const outsideMessage = `skillset: partial ${specifier} in ${relative(context.rootPath, context.sourcePath)} resolves outside its partial root`;
  if (
    canonicalSharedRoot !== join(ownerRoot, "shared") ||
    (kind === "named" && canonicalRoot !== join(canonicalSharedRoot, "partials"))
  ) {
    throw new PreprocessInputError(outsideMessage);
  }
  try {
    if (scheme === "plugin") resolveInside(sourceRoot, ownerRoot);
    resolveInside(canonicalRoot, canonical);
  } catch (error) {
    if (!(error instanceof PathContainmentError)) throw error;
    throw new PreprocessInputError(outsideMessage, { cause: error });
  }
  return canonical;
}

function missingScopedPathReference(
  specifier: string,
  resolved: string,
  context: PreprocessContext
): Error {
  const [scheme] = splitSpecifier(specifier);
  const scope = scheme === "plugin" ? "plugin" : "workspace";
  return new PreprocessInputError(
    `skillset: ${scope} path reference ${specifier} in ${relative(context.rootPath, context.sourcePath)} was not found at ${normalizePath(relative(context.rootPath, resolved))}`
  );
}

async function expandVariables(content: string, context: PreprocessContext): Promise<string> {
  const variablePattern = /\{\{\s*([^{}]*?)\s*\}\}/g;
  let expanded = "";
  let cursor = 0;
  const markdown = isMarkdownSource(context.sourcePath);
  let containerFences: ReturnType<typeof markdownSpecialBlockLines>["containers"] | undefined;
  let containerIndex = 0;
  let line = 0;
  let nextLine = content.indexOf("\n");

  for (const match of content.matchAll(variablePattern)) {
    const [token, key] = match;
    if (key === undefined) continue;
    containerFences ??= markdown ? markdownSpecialBlockLines(content).containers : [];
    while (nextLine !== -1 && nextLine < match.index) {
      line++;
      nextLine = content.indexOf("\n", nextLine + 1);
    }
    while (containerFences[containerIndex] !== undefined && containerFences[containerIndex]!.endLine <= line) containerIndex++;
    const candidate = containerFences[containerIndex];
    const container = candidate !== undefined && candidate.startLine <= line ? candidate : undefined;
    expanded += content.slice(cursor, match.index);
    expanded += await resolveVariable(token, key.trim(), context, {
      inMarkdownCodeBlock: markdown && (container !== undefined || isInsideFencedCodeBlock(content, match.index, containerFences)),
      markdown,
      ...(container === undefined ? {} : { continuationPrefix: container.continuationPrefix }),
    });
    cursor = match.index + token.length;
  }

  return `${expanded}${content.slice(cursor)}`;
}

interface VariableRenderContext {
  readonly continuationPrefix?: string;
  readonly inMarkdownCodeBlock: boolean;
  readonly markdown: boolean;
}

async function resolveVariable(
  token: string,
  key: string,
  context: PreprocessContext,
  renderContext: VariableRenderContext
): Promise<string> {
  const variable = classifyPreprocessVariable(key, context.variables);
  if (variable?.kind === "this") {
    const field = key.slice("this.".length);
    const value = readPathValue(context.frontmatter, field);
    if (value === undefined) {
      throw new PreprocessInputError(
        `skillset: missing this.${field} reference in ${relative(context.rootPath, context.sourcePath)} for ${token}. Define the frontmatter field or use triple braces for literal text.`
      );
    }
    return stringifyPreprocessValue(value, `this.${field}`, context, renderContext);
  }

  if (variable?.kind === "explicit") return variable.value;

  if (variable?.kind === "skillset") {
    const value = skillsetVariable(key, context);
    if (value !== undefined) return value;
    throw unknownPreprocessVariable(token, context);
  }

  if (variable?.kind === "parent") {
    const value = await parentVariable(key, context);
    if (value !== undefined) return value;
    throw unknownPreprocessVariable(token, context);
  }

  if (variable?.kind === "arguments") {
    return promptArgumentsVariable(token, key, context);
  }

  // Markdown commonly embeds other double-brace syntaxes, including JSX
  // object literals. Only Skillset's reserved variable namespaces are strict;
  // unrelated expressions remain author-owned prose.
  if (renderContext.markdown) return token;

  throw unknownPreprocessVariable(token, context);
}

function unknownPreprocessVariable(
  token: string,
  context: PreprocessContext
): Error {
  return new PreprocessInputError(
    `skillset: unknown preprocess variable ${token} in ${relative(context.rootPath, context.sourcePath)}`
  );
}

function promptArgumentsVariable(
  token: string,
  key: string,
  context: PreprocessContext
): string {
  if (!isPromptArgumentsVariable(key)) {
    throw new PreprocessInputError(
      `skillset: invalid prompt arguments variable ${token} in ${relative(context.rootPath, context.sourcePath)}`
    );
  }
  if (context.promptArguments === false) {
    throw new PreprocessInputError(
      `skillset: prompt arguments variable ${token} in ${relative(context.rootPath, context.sourcePath)} requires compile.features.promptArguments`
    );
  }
  if (context.target === "claude") {
    if (key.startsWith("$ARGUMENTS.")) {
      throw new Error(
        `skillset: named prompt argument ${token} in ${relative(context.rootPath, context.sourcePath)} has no supported Claude representation; use an explicit positional {{$ARGUMENTS[N]}} binding or author provider-native arguments instead`
      );
    }
    return key;
  }
  return `{{${key}}}`;
}

const PROMPT_ARGUMENTS_MARKER =
  /\{\{\$ARGUMENTS(?:\}\}|\[[0-9]+\]\}\}|\.[A-Za-z_][A-Za-z0-9_-]*\}\})/u;

/**
 * Guidance for consumers without native prompt-argument substitution. The
 * Agent Skills baseline carries it, so Codex reuses the same bytes.
 */
export function renderPromptArgumentsNotice(body: string): string | undefined {
  if (!PROMPT_ARGUMENTS_MARKER.test(body)) return undefined;
  return "Before using commands, replace `{{$ARGUMENTS...}}` placeholders with the user's supplied arguments.";
}

function isPromptArgumentsVariable(key: string): boolean {
  return /^\$ARGUMENTS(?:\b|\[[0-9]+\]|\.[A-Za-z_][A-Za-z0-9_-]*)$/u.test(key);
}

function readPathValue(record: JsonRecord, path: string): JsonValue | undefined {
  let current: JsonValue | undefined = record;
  for (const segment of path.split(".")) {
    if (segment.length === 0) return undefined;
    if (!isJsonRecord(current) || !Object.hasOwn(current, segment)) return undefined;
    current = current[segment];
  }
  return current;
}

function stringifyPreprocessValue(
  value: JsonValue,
  key: string,
  context: PreprocessContext,
  renderContext: VariableRenderContext
): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value === null) return "null";
  try {
    const json = JSON.stringify(value);
    if (isJsonRecord(value) || Array.isArray(value)) {
      return renderJsonValue(json, JSON.stringify(value, null, 2), renderContext);
    }
    return json;
  } catch (error) {
    // Programmatic values may throw from getters or toJSON; this is not proof
    // of malformed source, even when JSON.stringify throws a TypeError.
    throw new Error(
      `skillset: cannot stringify ${key} reference in ${relative(context.rootPath, context.sourcePath)}`,
      { cause: error }
    );
  }
}

function renderJsonValue(
  compactJson: string,
  prettyJson: string,
  renderContext: VariableRenderContext
): string {
  if (!renderContext.markdown) return compactJson;
  if (renderContext.inMarkdownCodeBlock) {
    return prettyJson.replaceAll("\n", `\n${renderContext.continuationPrefix ?? ""}`);
  }
  return `\`\`\`json\n${prettyJson}\n\`\`\``;
}

function skillsetVariable(key: string, context: PreprocessContext): string | undefined {
  if (key === "skillset.source_path") {
    return normalizePath(relative(context.rootPath, context.sourcePath));
  }
  if (key === "skillset.source_dir") {
    return normalizePath(relative(context.rootPath, dirname(context.sourcePath)));
  }
  if (key === "skillset.source_root") return normalizePath(context.sourceRoot);
  return undefined;
}

async function parentVariable(key: string, context: PreprocessContext): Promise<string | undefined> {
  const parentDir = dirname(context.sourcePath);
  if (key === "parent.dir") return normalizePath(relative(context.rootPath, parentDir));
  if (key === "parent.name") return basename(parentDir);
  if (key === "parent.tree") return renderParentTree(parentDir, 2, context);
  const parsed = parsePreprocessInvocation(key);
  if (parsed.name === "parent.tree") {
    return renderParentTree(parentDir, parseParentTreeDepth(parsed, context), context);
  }
  return undefined;
}

interface PreprocessInvocation {
  readonly args: ReadonlyMap<string, string>;
  readonly duplicateArgs: ReadonlySet<string>;
  readonly name: string;
}

function parsePreprocessInvocation(key: string): PreprocessInvocation {
  const [name = "", ...rawArgs] = key.trim().split(/\s+/);
  const args = new Map<string, string>();
  const duplicateArgs = new Set<string>();
  for (const rawArg of rawArgs) {
    const separator = rawArg.indexOf(":");
    if (separator <= 0) {
      args.set(rawArg, "");
      continue;
    }
    const argName = rawArg.slice(0, separator);
    if (args.has(argName)) duplicateArgs.add(argName);
    args.set(argName, rawArg.slice(separator + 1));
  }
  return { args, duplicateArgs, name };
}

function parseParentTreeDepth(
  invocation: PreprocessInvocation,
  context: PreprocessContext
): number {
  const depth = invocation.args.get("depth");
  if (
    invocation.args.size !== 1 ||
    invocation.duplicateArgs.size > 0 ||
    depth === undefined ||
    depth.length === 0
  ) {
    throw new PreprocessInputError(
      `skillset: parent.tree in ${relative(context.rootPath, context.sourcePath)} supports only depth:<0-8>`
    );
  }
  const rawDepth = Number(depth);
  if (!Number.isInteger(rawDepth) || rawDepth < 0 || rawDepth > 8) {
    throw new PreprocessInputError(
      `skillset: parent.tree depth in ${relative(context.rootPath, context.sourcePath)} must be between 0 and 8`
    );
  }
  return rawDepth;
}

async function renderParentTree(
  parentDir: string,
  depth: number,
  context: PreprocessContext
): Promise<string> {
  context.preprocessDependencies?.add(
    `tree:${normalizePath(relative(context.rootPath, parentDir))}:${depth}`
  );
  return renderDirectoryTree(parentDir, depth);
}

async function renderDirectoryTree(root: string, depth: number): Promise<string> {
  const lines = ["."];
  if (depth > 0) {
    lines.push(...await directoryTreeLines(root, depth, ""));
  }
  return lines.join("\n");
}

async function directoryTreeLines(root: string, depth: number, indent: string): Promise<string[]> {
  if (depth <= 0) return [];
  const entries = (await readdir(root, { withFileTypes: true }))
    .filter((entry) => entry.name !== ".DS_Store")
    .sort((left, right) => {
      if (left.name < right.name) return -1;
      if (left.name > right.name) return 1;
      return 0;
    });
  const lines: string[] = [];
  for (const entry of entries) {
    const isDirectory = entry.isDirectory();
    lines.push(`${indent}- ${entry.name}${isDirectory ? "/" : ""}`);
    if (isDirectory) {
      lines.push(
        ...(await directoryTreeLines(join(root, entry.name), depth - 1, `${indent}  `))
      );
    }
  }
  return lines;
}

function renderDirectoryTreeSync(root: string, depth: number): string {
  const lines = ["."];
  if (depth > 0) {
    lines.push(...directoryTreeLinesSync(root, depth, ""));
  }
  return lines.join("\n");
}

function directoryTreeLinesSync(root: string, depth: number, indent: string): string[] {
  if (depth <= 0) return [];
  const entries = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.name !== ".DS_Store")
    .sort((left, right) => {
      if (left.name < right.name) return -1;
      if (left.name > right.name) return 1;
      return 0;
    });
  const lines: string[] = [];
  for (const entry of entries) {
    const isDirectory = entry.isDirectory();
    lines.push(`${indent}- ${entry.name}${isDirectory ? "/" : ""}`);
    if (isDirectory) {
      lines.push(...directoryTreeLinesSync(join(root, entry.name), depth - 1, `${indent}  `));
    }
  }
  return lines;
}

function isJsonRecord(value: JsonValue | undefined): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function escapeTripleBraceTokens(
  content: string,
  escapedTokens: string[],
  context: PreprocessContext
): string {
  return content.replaceAll(/\{\{\{\s*(?<key>[^{}]+?)\s*\}\}\}/gu, (token, key: string) => {
    const marker = `\u0000skillset-escaped-${escapedTokens.length}\u0000`;
    escapedTokens.push(isSkillsetTripleBraceEscape(key, context) ? `{{${key.trim()}}}` : token);
    return marker;
  });
}

function isSkillsetTripleBraceEscape(
  rawKey: string,
  context: PreprocessContext
): boolean {
  const key = rawKey.trim();
  return (
    key.startsWith(">") ||
    key.startsWith("shared:") ||
    key.startsWith("plugin:") ||
    classifyPreprocessVariable(key, context.variables) !== undefined
  );
}

function restoreTripleBraceTokens(content: string, escapedTokens: readonly string[]): string {
  let restored = content;
  for (const [index, value] of escapedTokens.entries()) {
    // A literal template may contain replacement patterns such as $&.
    restored = restored.replaceAll(`\u0000skillset-escaped-${index}\u0000`, () => value);
  }
  return restored;
}

function resolvePartial(specifier: string, context: PreprocessContext): string {
  const [scheme, path] = splitSpecifier(specifier);
  validatePartialPath(path, specifier, context);
  if (scheme === "root") {
    throw new PreprocessInputError(
      `skillset: ${specifier} in ${relative(context.rootPath, context.sourcePath)} uses retired root: reference syntax; use shared:${path}`
    );
  }
  if (scheme === "shared") {
    const resolved = resolveInsideScoped(
      resolveInside(context.rootPath, join(context.sourceRoot, "shared")),
      path,
      specifier,
      context
    );
    context.preprocessDependencies?.add(resolved);
    return resolved;
  }
  if (scheme === "plugin") {
    if (context.pluginPath === undefined) {
      throw new PreprocessInputError(
        `skillset: ${specifier} partial in ${relative(context.rootPath, context.sourcePath)} requires a plugin-bound source`
      );
    }
    const resolved = resolveInsideScoped(join(context.pluginPath, "shared"), path, specifier, context);
    context.preprocessDependencies?.add(resolved);
    return resolved;
  }

  const resolved = resolveInsideScoped(
    dirname(context.partialBasePath ?? context.sourcePath),
    specifier,
    specifier,
    context
  );
  context.preprocessDependencies?.add(resolved);
  return resolved;
}

async function resolveNamedPartial(
  specifier: string,
  context: PreprocessContext
): Promise<string> {
  const pluginScoped = specifier.startsWith("plugin:");
  const name = pluginScoped ? specifier.slice("plugin:".length) : specifier;
  validateNamedPartialSpecifier(name, specifier, context);

  const scope = pluginScoped ? "plugin" : "workspace";
  let root: string;
  if (pluginScoped) {
    const pluginPath = context.pluginPath;
    if (pluginPath === undefined) {
      throw new PreprocessInputError(
        `skillset: plugin named partial ${specifier} in ${relative(context.rootPath, context.sourcePath)} requires a plugin-bound source`
      );
    }
    root = join(pluginPath, "shared", "partials");
  } else {
    root = resolveInside(
      context.rootPath,
      join(context.sourceRoot, "shared", "partials")
    );
  }
  const resolved = resolveInsideScoped(root, `${name}.md`, specifier, context);
  if (!(await isFile(resolved))) {
    throw new PreprocessInputError(
      `skillset: ${scope} named partial ${specifier} in ${relative(context.rootPath, context.sourcePath)} was not found at ${normalizePath(relative(context.rootPath, resolved))}`
    );
  }
  context.preprocessDependencies?.add(resolved);
  return resolved;
}

function advanceIncludeChain(
  canonical: string,
  context: PreprocessContext
): readonly string[] | undefined {
  if (context.includeChain === undefined) return undefined;
  const chain = [...context.includeChain, canonical];
  const display = chain.map((file) => normalizePath(relative(context.rootPath, file))).join(" -> ");
  if (context.includeChain.includes(canonical)) {
    throw new PreprocessInputError(`skillset: include graph creates a cycle: ${display}`);
  }
  if (chain.length > 5) {
    throw new PreprocessInputError(`skillset: include graph exceeds the four-hop limit: ${display}`);
  }
  return chain;
}

function assertNoPartialCycle(
  resolved: string,
  specifier: string,
  context: PreprocessContext
): void {
  const stack = context.partialStack ?? [];
  if (!stack.includes(resolved)) return;
  const cycle = [...stack.slice(stack.indexOf(resolved)), resolved]
    .map((path) => normalizePath(relative(context.rootPath, path)))
    .join(" -> ");
  throw new PreprocessInputError(
    `skillset: partial ${specifier} in ${relative(context.rootPath, context.sourcePath)} creates a cycle: ${cycle}`
  );
}

function splitSpecifier(specifier: string): readonly [string | undefined, string] {
  const index = specifier.indexOf(":");
  if (index === -1) return [undefined, specifier];
  return [specifier.slice(0, index), specifier.slice(index + 1)];
}

function normalizeText(content: string): string {
  return content.replaceAll(/\r\n?/g, "\n");
}

function normalizePath(path: string): string {
  return path.replaceAll("\\", "/") || ".";
}

export const isMarkdownSource = (path: string): boolean => /\.mdc?$/.test(path);

type CodeRange = readonly [start: number, end: number];

interface BacktickRun {
  readonly autolinkStart?: number;
  readonly escaped: boolean;
  readonly length: number;
  readonly start: number;
}

/** How a non-fence line affects pending code-span delimiters. */
type MarkdownLineBlock = "blank" | "continuation" | "row" | "single" | "start";

/** Block context carried from one line to the next while pairing code spans. */
interface MarkdownBlockState {
  inParagraph: boolean;
  inTable: boolean;
  /** Content columns of the open list items, innermost last. */
  readonly listIndents: number[];
}

interface MarkdownFence {
  readonly char: string;
  readonly length: number;
}

interface ListItemStart {
  /** Column of the item's content. */
  readonly contentIndent: number;
  /** Whether the item may interrupt a paragraph: it has content and is a bullet or starts at 1. */
  readonly canInterruptParagraph: boolean;
}

/**
 * Fenced blocks and inline code spans as ordered, disjoint half-open ranges. A span opens
 * at a backtick run and closes at the next run of exactly the same length in the
 * same block, so spans may cross line breaks within a paragraph or list item but
 * never an HTML block, blank line, fence, heading, setext underline, list-item start, GFM table
 * row, thematic break, or indented-code line; unmatched runs stay literal.
 */
export function markdownCodeRanges(content: string): CodeRange[] {
  const ranges: CodeRange[] = [];
  let runs: BacktickRun[] = [];
  const flush = (): void => {
    pushCodeSpans(runs, ranges);
    runs = [];
  };
  let fence: MarkdownFence | undefined;
  let fenceStart = 0;
  const state: MarkdownBlockState = { inParagraph: false, inTable: false, listIndents: [] };
  const lines = content.split(/\r\n?|\n/u);
  const { html: htmlBlocks, fences: containerFences } = markdownSpecialBlockLines(content);
  let containerFenceIndex = 0;
  let containerFenceStart = 0;
  let htmlBlockIndex = 0;
  let inHtmlBlock = false;
  let lineStart = 0;
  for (const [index, line] of lines.entries()) {
    const lineEnd = lineStart + line.length;
    const nextLineStart = lineEnd + (content.startsWith("\r\n", lineEnd) ? 2 : 1);
    while (containerFences[containerFenceIndex] !== undefined && containerFences[containerFenceIndex]![1] <= index) containerFenceIndex++;
    const containerFence = containerFences[containerFenceIndex];
    if (containerFence !== undefined && index >= containerFence[0]) {
      if (index === containerFence[0]) {
        flush();
        trackListItems(line, markdownLineBlock(line, lines[index + 1], state), state);
        containerFenceStart = lineStart;
      }
      if (index === containerFence[1] - 1) ranges.push([containerFenceStart, lineEnd]);
      state.inParagraph = false;
      state.inTable = false;
      lineStart = nextLineStart;
      continue;
    }
    while (htmlBlocks[htmlBlockIndex] !== undefined && htmlBlocks[htmlBlockIndex]![1] <= index) htmlBlockIndex++;
    const htmlBlock = htmlBlocks[htmlBlockIndex];
    if (fence === undefined && htmlBlock !== undefined && index >= htmlBlock[0]) {
      if (!inHtmlBlock) {
        flush();
        // Retain a list container opened on the HTML block's first line.
        trackListItems(line, markdownLineBlock(line, lines[index + 1], state), state);
      }
      inHtmlBlock = true;
      state.inParagraph = false;
      state.inTable = false;
      lineStart = nextLineStart;
      continue;
    }
    if (inHtmlBlock) {
      flush();
      inHtmlBlock = false;
    }
    const next = nextFence(line, fence);
    if (fence === undefined && next !== undefined) {
      flush();
      fenceStart = lineStart;
    } else if (fence !== undefined && next === undefined) {
      ranges.push([fenceStart, lineEnd]);
    }
    if (fence !== undefined || next !== undefined) {
      state.inParagraph = false;
      state.inTable = false;
    } else {
      const block = markdownLineBlock(line, lines[index + 1], state);
      if (block !== "continuation") flush();
      if (block !== "blank") {
        // A single authored line can exceed the runtime's function argument limit.
        for (const run of backtickRuns(line, lineStart)) runs.push(run);
      }
      if (block === "row" || block === "single") flush();
      trackListItems(line, block, state);
      state.inParagraph = block === "continuation" || block === "start";
      state.inTable = block === "row";
    }
    fence = next;
    lineStart = nextLineStart;
  }
  if (fence !== undefined) ranges.push([fenceStart, content.length]);
  flush();
  return ranges;
}

/**
 * Single-line blocks (ATX headings, setext underlines, thematic breaks, and
 * indented code outside a paragraph) keep spans on their own line, as do GFM
 * table rows. List items start a new block that later lines may continue.
 * Block syntax is read from the line's container column, so inside a list item
 * the usual up-to-three-space indent is counted from the item's content.
 */
function markdownLineBlock(
  line: string,
  nextLine: string | undefined,
  state: MarkdownBlockState
): MarkdownLineBlock {
  if (/^[ \t]*$/.test(line)) return "blank";
  const column = containerColumn(line, state);
  const inner = line.slice(column);
  // A line left of the open paragraph's item is lazy continuation at most, so
  // it can neither underline that paragraph nor be refused as an interruption.
  const inParagraphContainer =
    state.inParagraph && column === (state.listIndents.at(-1) ?? 0);
  if (
    (inParagraphContainer && /^ {0,3}(?:=+|-+)[ \t]*$/.test(inner)) ||
    /^ {0,3}(?:#{1,6}(?:[ \t]|$)|([-*_])(?:[ \t]*\1){2,}[ \t]*$)/.test(inner)
  ) {
    return "single";
  }
  const item = listItemStart(inner, column);
  if (item !== undefined && (item.canInterruptParagraph || !inParagraphContainer)) {
    return "start";
  }
  if (state.inTable) return "row";
  if (!state.inParagraph && /^(?: {4}|\t)/.test(inner)) return "single";
  if (isTableHeader(line, nextLine)) return "row";
  return "continuation";
}

/**
 * Content column of the innermost open list item that still contains the line,
 * or 0 outside lists.
 */
function containerColumn(line: string, state: MarkdownBlockState): number {
  const indent = line.match(/^[ \t]*/)?.[0].length ?? 0;
  return state.listIndents.findLast((column) => column <= indent) ?? 0;
}

/**
 * Keeps the content columns of open list items: a non-blank line that is not
 * paragraph continuation closes every item whose content sits right of it, and
 * a list-item start opens a new item.
 */
function trackListItems(line: string, block: MarkdownLineBlock, state: MarkdownBlockState): void {
  if (block === "blank" || (block === "continuation" && state.inParagraph)) return;
  const column = containerColumn(line, state);
  while ((state.listIndents.at(-1) ?? 0) > column) state.listIndents.pop();
  const item = block === "start" ? listItemStart(line.slice(column), column) : undefined;
  if (item !== undefined) state.listIndents.push(item.contentIndent);
}

/**
 * Parses a bullet or ordered list marker in `inner`, the part of a line after
 * its container column; tabs count as one column.
 */
function listItemStart(inner: string, column: number): ListItemStart | undefined {
  const match = inner.match(/^( {0,3})([-+*]|(\d{1,9})[.)])([ \t]*)(.*)$/);
  if (match === null) return undefined;
  const [, indent = "", marker = "", start, spacing = "", text = ""] = match;
  if (spacing === "" && text !== "") return undefined;
  const markerEnd = column + indent.length + marker.length;
  return {
    contentIndent: markerEnd + (text !== "" && spacing.length <= 4 ? spacing.length : 1),
    canInterruptParagraph:
      text !== "" && (start === undefined || Number.parseInt(start, 10) === 1),
  };
}

/**
 * A GFM table starts at a header row followed by a delimiter row with the same
 * number of cells; a leading pipe alone does not make a line a table row. The
 * delimiter pattern gives each whitespace run one owner so it stays linear.
 */
function isTableHeader(line: string, nextLine: string | undefined): boolean {
  return (
    nextLine !== undefined &&
    nextLine.includes("|") &&
    /^ {0,3}\|?[ \t]*:?-+:?(?:[ \t]*\|[ \t]*:?-+:?)*[ \t]*(?:\|[ \t]*)?$/.test(nextLine) &&
    tableCellCount(line) === tableCellCount(nextLine)
  );
}

function tableCellCount(row: string): number {
  return row
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/).length;
}

function backtickRuns(line: string, lineStart: number): BacktickRun[] {
  if (!line.includes("`")) return [];
  const autolinks = markdownAutolinkCandidates(line);
  let autolinkIndex = 0;
  return Array.from(line.matchAll(/`+/g), (run) => {
    while (autolinks[autolinkIndex] !== undefined && autolinks[autolinkIndex]!.end <= run.index) autolinkIndex++;
    const autolink = autolinks[autolinkIndex];
    let backslashes = 0;
    while (line[run.index - backslashes - 1] === "\\") backslashes += 1;
    return {
      ...(autolink !== undefined && autolink.start < run.index ? { autolinkStart: lineStart + autolink.start } : {}),
      escaped: backslashes % 2 === 1,
      length: run[0].length,
      start: lineStart + run.index,
    };
  });
}

/**
 * Pairs runs into spans. A backslash escapes only the first backtick of an
 * opening run; closing runs match at full length because backslashes are
 * literal inside a code span.
 */
function pushCodeSpans(runs: readonly BacktickRun[], ranges: CodeRange[]): void {
  let resumeAt = 0;
  let consumedUntil = 0;
  for (const [index, run] of runs.entries()) {
    if (index < resumeAt) continue;
    // Autolinks consume their own ticks, unless an earlier span consumed '<'.
    // Such ticks can still close an already open span; only openers are skipped.
    if (run.autolinkStart !== undefined && run.autolinkStart >= consumedUntil) continue;
    const openLength = run.escaped ? run.length - 1 : run.length;
    if (openLength === 0) continue;
    let close = index + 1;
    while (close < runs.length && runs[close]?.length !== openLength) close += 1;
    const closer = runs[close];
    if (closer === undefined) continue;
    ranges.push([run.start + run.length - openLength, closer.start + closer.length]);
    resumeAt = close + 1;
    consumedUntil = closer.start + closer.length;
  }
}

/** Returns the fence state after `line`: opened, closed, or unchanged. */
function nextFence(line: string, fence: MarkdownFence | undefined): MarkdownFence | undefined {
  const match = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
  const marker = match?.[1];
  if (marker === undefined) return fence;
  if (fence === undefined) {
    if (marker.charAt(0) === "`" && match?.[2]?.includes("`")) return undefined;
    return { char: marker.charAt(0), length: marker.length };
  }
  const closes =
    marker.charAt(0) === fence.char &&
    marker.length >= fence.length &&
    /^[ \t]*$/.test(match?.[2] ?? "");
  return closes ? undefined : fence;
}

function isInsideFencedCodeBlock(
  content: string,
  index: number,
  containers: ReturnType<typeof markdownSpecialBlockLines>["containers"]
): boolean {
  let fence: MarkdownFence | undefined;
  let containerIndex = 0;
  const prefixLines = content.slice(0, index).split("\n");
  for (const [lineIndex, line] of prefixLines.entries()) {
    while (containers[containerIndex] !== undefined && containers[containerIndex]!.fenceLines[1] <= lineIndex) containerIndex++;
    const container = containers[containerIndex];
    // A short-indented list fence can look like a root fence, but its state must
    // end with its parser-confirmed container rather than leak into later prose.
    if (container !== undefined && container.fenceLines[0] <= lineIndex) {
      // Opener-info interpolation is outside the body-only correction.
      if (lineIndex === container.fenceLines[0] && lineIndex === prefixLines.length - 1) fence = nextFence(line, fence);
      continue;
    }
    fence = nextFence(line, fence);
  }
  return fence !== undefined;
}

function resolveInsideScoped(
  root: string,
  candidate: string,
  specifier: string,
  context: PreprocessContext
): string {
  const resolvedRoot = resolve(root);
  const resolved = resolve(resolvedRoot, candidate);
  if (!isPathInside(resolvedRoot, resolved)) {
    throw new PreprocessInputError(
      `skillset: partial ${specifier} in ${relative(context.rootPath, context.sourcePath)} must stay inside its partial root`
    );
  }
  return resolved;
}

function validatePartialPath(
  path: string,
  specifier: string,
  context: PreprocessContext
): void {
  const source = relative(context.rootPath, context.sourcePath);
  if (path.length === 0 || isAbsolute(path)) {
    throw new PreprocessInputError(`skillset: partial ${specifier} in ${source} must be a relative path`);
  }
  for (const segment of path.replaceAll("\\", "/").split("/")) {
    if (segment === "" || segment === "." || segment === "..") {
      throw new PreprocessInputError(
        `skillset: partial ${specifier} in ${source} must not contain empty, dot, or parent segments`
      );
    }
  }
}

function validateNamedPartialSpecifier(
  name: string,
  specifier: string,
  context: PreprocessContext
): void {
  const source = relative(context.rootPath, context.sourcePath);
  if (!/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/u.test(name)) {
    throw new PreprocessInputError(
      `skillset: named partial ${specifier} in ${source} must use slash-separated name segments`
    );
  }
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch (error) {
    // ENOTDIR is not absence here: a partial path through a file is invalid
    // source, not a missing include.
    if (isMissingPathError(error, MISSING_PATH_ENOENT)) return false;
    throw error;
  }
}
