import { findCaseCollisions, normalizeDeclaredPath } from "./paths";
import {
  globOverlapsPathTree,
  literalPathKey,
  overlapKey,
  pathTreesOverlap,
} from "./schema-patterns";

export const validateSharedPaths = (
  copy: readonly string[],
  declaredLink: readonly string[],
  errors: string[]
): string[] => {
  const link: string[] = [];
  for (const declared of declaredLink) {
    const normalized = normalizeDeclaredPath(declared);
    if (normalized.ok) {
      link.push(normalized.value);
    } else {
      errors.push(...normalized.errors.map((e) => `[share] link: ${e}`));
    }
  }

  errors.push(
    ...findCaseCollisions(link).map(
      (c) => `[share] link: case-insensitive collision: ${c}`
    )
  );
  const linkSeen = new Set<string>();
  for (const l of link) {
    if (linkSeen.has(l)) {
      errors.push(`[share] link: duplicate entry: ${l}`);
    }
    linkSeen.add(l);
  }
  for (let i = 0; i < link.length; i += 1) {
    for (let j = i + 1; j < link.length; j += 1) {
      const left = literalPathKey(link[i] ?? "");
      const right = literalPathKey(link[j] ?? "");
      if (pathTreesOverlap(left, right)) {
        errors.push(
          `[share] link: ${link[i]} overlaps ${link[j]} — nested link destinations are not allowed`
        );
      }
    }
  }
  const copyKeys = copy
    .map(overlapKey)
    .filter((key): key is string => key !== null);
  for (const l of link) {
    const key = literalPathKey(l);
    const overlappingCopy = copyKeys.find(
      (copyKey) =>
        copyKey === key ||
        copyKey.startsWith(`${key}/`) ||
        key.startsWith(`${copyKey}/`)
    );
    if (overlappingCopy !== undefined) {
      errors.push(
        `[share]: ${l} overlaps ${overlappingCopy} across both copy and link — pick one ownership mode for the path tree`
      );
    }
    const overlappingPattern =
      overlappingCopy === undefined
        ? copy.find((pattern) => globOverlapsPathTree(pattern, key))
        : undefined;
    if (overlappingPattern !== undefined) {
      errors.push(
        `[share]: ${l} overlaps copy pattern ${overlappingPattern} — pick one ownership mode for the path tree`
      );
    }
  }

  return link;
};
