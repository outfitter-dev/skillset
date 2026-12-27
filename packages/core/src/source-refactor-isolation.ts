/* eslint-disable func-style -- The compile is one function with two reads of the disposable workspace. */

import type { LintReport } from "@skillset/schema";

import { verifySkillsetResult } from "./build";
import { lintObserved, observeForLint } from "./lint-operation";
import { observeWorkspace, type WorkspaceObservation } from "./lint-facts";
import type { LintChanges } from "./lint-selection";
import { loadBuildGraph } from "./resolver";
import { isolationState, writtenFiles } from "./source-refactor-observe";
import type { RefactorLintPolicy } from "./source-refactor-lint";
import { SourceRefactorPlanError } from "./source-refactor-types";
import type { SourceRefactorIsolation } from "./source-refactor-types";
import { inspectSourceMutation, planSourceMutationGeneratedEffects } from "./source-rename-apply";
import type { SourceMutationOperation, SourceRenameGeneratedOperation } from "./source-rename-types";
import type { BuildGraph, RenderedFile } from "./types";

/** What compiling the change in a disposable workspace gave. `failure` is set when it did not compile. */
export interface IsolatedCompile {
  /** `lint` is missing when the policy can't be used. */
  readonly after?: { readonly graph: BuildGraph; readonly lint?: LintReport; readonly observation: WorkspaceObservation };
  readonly failure?: string;
  readonly generatedOperations: readonly SourceRenameGeneratedOperation[];
  readonly isolation?: SourceRefactorIsolation;
}

/**
 * The files the three states compare: whole files the build owns. A settings
 * file it shares with a person is composed on disk, and a lock is stamped by
 * the build, so neither is derived byte for byte. Verification covers both.
 */
const owned = (files: readonly RenderedFile[]): readonly RenderedFile[] =>
  files.filter(({ isGeneratedLock, partialOwnership }) => isGeneratedLock !== true && partialOwnership === undefined);

/**
 * Apply the source operations to a disposable copy of the workspace, observe
 * it before anything is rebuilt, build it, and read the build back: the
 * bytes and the permission bits of each file, from disk. The copy is removed
 * afterwards. The workspace itself is only read. `testHooks` is for
 * deterministic fault injection in tests.
 */
export async function compileInIsolation(
  rootPath: string,
  graph: BuildGraph,
  rendered: readonly RenderedFile[],
  operations: readonly SourceMutationOperation[],
  lintPolicy: RefactorLintPolicy,
  testHooks: { readonly afterBuild?: (shadowRoot: string) => Promise<void> } = {}
): Promise<IsolatedCompile> {
  let after: IsolatedCompile["after"];
  let shadow: string | undefined;
  let isolation: SourceRefactorIsolation | undefined;
  try {
    const generatedOperations = await planSourceMutationGeneratedEffects(
      { rootPath },
      { generatedOperations: [], operations, planHash: "", removeEmptyParents: true },
      (message) => new SourceRefactorPlanError(message),
      "refactoring",
      {
        afterBuild: async (shadowRoot) => {
          if (after === undefined || after.observation.render.state !== "observed") return;
          const derived = owned(after.observation.render.value);
          await testHooks.afterBuild?.(shadowRoot);
          const intermediate = isolationState("intermediate", after.graph, derived);
          const final = isolationState("final", after.graph, await writtenFiles(shadowRoot, derived));
          isolation = {
            proves: "reproduction only",
            rebuildIdentical: final.digest === intermediate.digest && (await verifySkillsetResult(shadowRoot)).ok,
            states: [isolationState("before", graph, owned(rendered)), intermediate, final],
          };
        },
        afterSource: async (shadowRoot) => {
          shadow = shadowRoot;
          const shadowGraph = await loadBuildGraph(shadowRoot);
          const observation = await observeWorkspace(shadowGraph);
          after = { graph: shadowGraph, observation };
          // Judged here, because lint reads files that are gone once the copy is removed.
          const lint = await lintShadow(lintPolicy, shadowGraph, observation, shadowRoot);
          if (lint !== undefined) after = { ...after, lint };
          return shadowGraph;
        },
        current: { graph, rendered },
      }
    );
    return { ...(after === undefined ? {} : { after }), generatedOperations, ...(isolation === undefined ? {} : { isolation }) };
  } catch (error) {
    return {
      ...(after === undefined ? {} : { after }),
      failure: `the change did not compile in a disposable workspace: ${withoutShadowRoot(error instanceof Error ? error.message : String(error), shadow)}`,
      generatedOperations: [],
    };
  }
}

/** The lint report of a disposable workspace. A message that names the copy would change the digest on every run. */
async function lintShadow(lintPolicy: RefactorLintPolicy, graph: BuildGraph, observation: WorkspaceObservation, shadowRoot: string, access?: LintChanges["access"]): Promise<LintReport | undefined> {
  const lint = await lintUnder(lintPolicy, graph, observation, access);
  if (lint === undefined) return undefined;
  const said = <T extends { readonly message: string }>(problem: T): T => ({ ...problem, message: withoutShadowRoot(problem.message, shadowRoot) });
  return { ...lint, findings: lint.findings.map(said), unrecognized: lint.unrecognized.map(said) };
}

/**
 * Lint the source with some operations applied, in a disposable copy that is
 * not built. `failure` says why the changed source does not load or render.
 * Lint still reports what it found when only the render failed. `access` is
 * what each unit can do now, so that a rule about wider access can compare.
 */
export async function lintInIsolation(
  rootPath: string,
  graph: BuildGraph,
  rendered: readonly RenderedFile[],
  operations: readonly SourceMutationOperation[],
  lintPolicy: RefactorLintPolicy,
  access: LintChanges["access"]
): Promise<{ readonly failure?: string; readonly lint?: LintReport }> {
  let shadow: string | undefined;
  try {
    return await inspectSourceMutation(rootPath, graph, rendered, operations, async (shadowRoot) => {
      shadow = shadowRoot;
      const shadowGraph = await loadBuildGraph(shadowRoot);
      const observation = await observeWorkspace(shadowGraph);
      const lint = await lintShadow(lintPolicy, shadowGraph, observation, shadowRoot, access);
      return {
        ...(observation.render.state === "observed" ? {} : { failure: withoutShadowRoot(observation.render.reason, shadowRoot) }),
        ...(lint === undefined ? {} : { lint }),
      };
    });
  } catch (error) {
    return { failure: withoutShadowRoot(error instanceof Error ? error.message : String(error), shadow) };
  }
}

/** The lint report of a workspace that is already rendered, unless its policy can't be used. */
export async function lintUnder(lintPolicy: RefactorLintPolicy, graph: BuildGraph, observation: WorkspaceObservation, access?: LintChanges["access"]): Promise<LintReport | undefined> {
  if (lintPolicy.state === "unavailable") return undefined;
  const { policy } = lintPolicy;
  return (await lintObserved(graph, await observeForLint(graph, observation), { ...(access === undefined ? {} : { access }), ...(policy === undefined ? {} : { policy }) })).report;
}

/**
 * The disposable workspace has a random name. A message that carried it would
 * give every plan of the same workspace another digest, so a path inside it
 * is shown from the workspace root, as every other path of a plan is.
 */
const SHADOW_NAME = String.raw`(?:[^\s"'\x60]*[\\/])?skillset-source-rename-[\w-]+`;
const escaped = (text: string): string => text.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);

function withoutShadowRoot(message: string, shadowRoot: string | undefined): string {
  const strip = (text: string, root: string): string =>
    text.replaceAll(new RegExp(String.raw`${root}(?:[\\/]+(?=\S))?`, "gu"), (found) => (/[\\/]$/u.test(found) ? "" : "the disposable workspace"));
  return strip(shadowRoot === undefined ? message : strip(message, escaped(shadowRoot)), SHADOW_NAME);
}
