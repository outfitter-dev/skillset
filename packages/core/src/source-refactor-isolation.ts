/* eslint-disable func-style -- The compile is one function with two reads of the disposable workspace. */

import { verifySkillsetResult } from "./build";
import { observeWorkspace, type WorkspaceObservation } from "./lint-facts";
import { loadBuildGraph } from "./resolver";
import { isolationState, writtenFiles } from "./source-refactor-observe";
import { SourceRefactorPlanError } from "./source-refactor-types";
import type { SourceRefactorIsolation } from "./source-refactor-types";
import { planSourceMutationGeneratedEffects } from "./source-rename-apply";
import type { SourceMutationOperation, SourceRenameGeneratedOperation } from "./source-rename-types";
import type { BuildGraph, RenderedFile } from "./types";

/** What compiling the change in a disposable workspace gave. `failure` is set when it did not compile. */
export interface IsolatedCompile {
  readonly after?: { readonly graph: BuildGraph; readonly observation: WorkspaceObservation };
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
          after = { graph: shadowGraph, observation: await observeWorkspace(shadowGraph) };
        },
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
