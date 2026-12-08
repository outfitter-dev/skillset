import { ok } from "../config/result";
import type { Result } from "../config/result";
import { applyJsonOpsDetailed } from "./json-merge";
import type { ResolvedWrite } from "./project";
import type { PlannedSurface } from "./types";

/** Validate foreign shared content before calculating its surgical edits. */
export const planJsonWrite = (
  surface: Extract<PlannedSurface, { kind: "json-fields" }>,
  existing: string | null
): Result<ResolvedWrite | null> => {
  if (existing !== null && surface.validateExisting !== undefined) {
    const valid = surface.validateExisting(existing);
    if (!valid.ok) {
      return valid;
    }
  }
  const merged = applyJsonOpsDetailed(existing, surface.path, surface.ops);
  if (!merged.ok) {
    return merged;
  }
  if (
    existing === null &&
    surface.ops.every(
      (op) => op.kind === "remove" || op.kind === "remove-entry"
    )
  ) {
    return ok(null);
  }
  return ok({
    changed: existing !== merged.value.content,
    content: merged.value.content,
    existing,
    kind: surface.kind,
    path: surface.path,
    requiresOwnershipProof: merged.value.requiresOwnershipProof,
    ...(surface.claudeLinks === undefined
      ? {}
      : { claudeLinks: surface.claudeLinks }),
    ...(surface.hasManagedProvenance
      ? { hasManagedProvenance: surface.hasManagedProvenance }
      : {}),
    ...(surface.retirement ? { retirement: true } : {}),
  });
};
