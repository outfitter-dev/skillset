import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync } from "node:fs";
import path from "node:path";

import { gatherRepoIdentity, stateKey } from "../../src/ownership/identity";
import { stateDir } from "../../src/ownership/state";
import { apply, check } from "../../src/pipeline";
import type { Env, SourceInput } from "../../src/pipeline";

/** Climb already isolates its state directory by checkout before key migration. */
export const checkoutEnv = (root: string, env: Env): Env => ({
  ...env,
  CLIMB_ENVIRONMENT_STATE_HOME: path.join(
    env["HOME"] ?? root,
    "climb-state",
    createHash("sha256").update(root).digest("hex").slice(0, 16)
  ),
});

export const input = (value: unknown): SourceInput => ({
  source: JSON.stringify(value),
  value,
});

export const applyValue = (root: string, env: Env, value: unknown) => {
  const result = apply(root, env, input(value));
  if (!result.ok) {
    throw new Error(result.errors.join("\n"));
  }
  return result.value;
};

export const checkValue = (root: string, env: Env, value: unknown) => {
  const result = check(root, env, input(value));
  if (!result.ok) {
    throw new Error(result.errors.join("\n"));
  }
  return result.value;
};

/** Compute the old algorithm independently of the production migration helper. */
export const oldHistory = (root: string, env: Env) => {
  const identity = gatherRepoIdentity(root, env);
  if (identity.remote !== null || !/^[a-z0-9-]{1,40}$/u.test(identity.name)) {
    throw new Error(
      "upgrade fixtures require local repositories with simple names"
    );
  }
  const hash = createHash("sha256")
    .update(`local\u0000${identity.gitCommonDir}`)
    .digest("hex")
    .slice(0, 12);
  const previousKey = `${identity.name}-${hash}`;
  const currentKey = stateKey(identity);
  const current = path.join(stateDir(currentKey, env), "state.json");
  const previous = path.join(stateDir(previousKey, env), "state.json");
  if (current !== previous) {
    mkdirSync(path.dirname(previous), { recursive: true });
    renameSync(current, previous);
  }
  return {
    current,
    currentKey,
    previous,
    previousKey,
    text: readFileSync(previous, "utf-8"),
  };
};
