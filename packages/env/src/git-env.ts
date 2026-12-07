import path from "node:path";

/**
 * Variables that point Git at another repository, object store, config or trace target.
 *
 * This is a superset of the keys `gitSafeEnv` in `@skillset/core` strips; a
 * test in `scripts/__tests__/git-env-guard.test.ts` holds it to that. The
 * standalone env package cannot import the compiler's helper, so it keeps its
 * own copy. It also strips `GIT_CONFIG*`, because the engine must not run with
 * config a caller injected through the environment.
 */
const REDIRECT =
  /^GIT_(?:DIR|WORK_TREE|IMPLICIT_WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT.*|GRAFT_FILE|NO_REPLACE_OBJECTS|REPLACE_REF_BASE|SHALLOW_FILE|NAMESPACE|PREFIX|CEILING_DIRECTORIES|DISCOVERY_ACROSS_FILESYSTEM|QUARANTINE_PATH|CONFIG|CONFIG_PARAMETERS|CONFIG_COUNT|CONFIG_KEY_.*|CONFIG_VALUE_.*|TRACE.*)$/u;

/** Clear inherited Git checkout redirection and relative PATH entries before running Git. */
export const isolatedGitEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(Object.entries(env).filter(([name]) => !REDIRECT.test(name))),
  PATH: (env["PATH"] ?? "")
    .split(path.delimiter)
    .filter((entry) => path.isAbsolute(entry))
    .join(path.delimiter),
});
