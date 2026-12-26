import picomatch from "picomatch";

const descendingCharacterRange = (pattern: string): string | null => {
  for (let index = 0; index < pattern.length; index += 1) {
    if (pattern[index] !== "[") {
      continue;
    }
    let end = index + 1;
    if (pattern[end] === "!" || pattern[end] === "^") {
      end += 1;
    }
    if (pattern[end] === "]") {
      end += 1;
    }
    while (end < pattern.length && pattern[end] !== "]") {
      if (pattern[end] === "[" && pattern[end + 1] === ":") {
        const namedClassEnd = pattern.indexOf(":]", end + 2);
        if (namedClassEnd !== -1) {
          end = namedClassEnd + 2;
          continue;
        }
      }
      end += 1;
    }
    const body = pattern.slice(index + 1, end);
    for (let range = 1; range < body.length - 1; range += 1) {
      const start = body[range - 1] ?? "";
      const finish = body[range + 1] ?? "";
      if (
        body[range] === "-" &&
        /^[A-Za-z0-9]$/u.test(start) &&
        /^[A-Za-z0-9]$/u.test(finish) &&
        start > finish
      ) {
        return `${start}-${finish}`;
      }
    }
    index = end;
  }
  return null;
};

/**
 * Gitignore-style copy patterns get a lighter validation than literal paths:
 * glob characters and `!` negation are legal, traversal and absolutes are not.
 */
export const validateCopyPattern = (raw: string): readonly string[] => {
  const problems: string[] = [];
  const body = raw.startsWith("!") ? raw.slice(1) : raw;
  if (body.length === 0) {
    problems.push(`[share] copy pattern is empty: ${JSON.stringify(raw)}`);
  }
  // oxlint-disable-next-line no-control-regex -- reject unsafe authored characters
  if (/[\u0000-\u001F\u007F]/u.test(raw)) {
    problems.push(
      `[share] copy pattern contains control characters: ${JSON.stringify(raw)}`
    );
  }
  if (raw.includes("\\")) {
    problems.push(
      `[share] copy pattern ${JSON.stringify(raw)} uses backslashes; use forward slashes`
    );
  }
  if (body.startsWith("./")) {
    const corrected = `${raw.slice(0, -body.length)}${body.slice(1)}`;
    problems.push(
      `[share] copy pattern ${JSON.stringify(raw)} starts with "./", which never matches in gitignore syntax; use ${JSON.stringify(corrected)} to match from the repository root`
    );
  }
  if (raw.endsWith(" ")) {
    problems.push(
      `[share] copy pattern ${JSON.stringify(raw)} has trailing spaces, which gitignore would silently strip`
    );
  }
  if (raw.startsWith("#")) {
    problems.push(
      `[share] copy pattern ${JSON.stringify(raw)} is a gitignore comment, not a copy pattern`
    );
  }
  const descendingRange = descendingCharacterRange(raw);
  if (descendingRange !== null) {
    problems.push(
      `[share] copy pattern ${JSON.stringify(raw)} uses descending character range ${descendingRange}, whose gitignore behavior is not portable`
    );
  }
  if (/^\/?[A-Za-z]:/u.test(body)) {
    problems.push(`[share] copy pattern must be repo-relative: ${raw}`);
  }
  const segments = body.split("/");
  if (segments.some((s) => s === "..")) {
    problems.push(`[share] copy pattern must not traverse upward: ${raw}`);
  }
  if (segments.some((s) => s.toLowerCase() === ".git")) {
    problems.push(`[share] copy pattern must not reach into .git: ${raw}`);
  }
  return problems;
};

/**
 * Canonical form for copy/link overlap comparison. Glob and negated patterns
 * return null (no meaningful literal path to compare).
 */
export const literalPathKey = (path: string): string => {
  let p = path.normalize("NFC");
  if (p.startsWith("./")) {
    p = p.slice(2);
  }
  if (p.startsWith("/")) {
    p = p.slice(1);
  }
  if (p.endsWith("/")) {
    p = p.slice(0, -1);
  }
  return p.toLowerCase();
};

export const overlapKey = (pattern: string): string | null => {
  if (pattern.startsWith("!") || /[*?[]/u.test(pattern)) {
    return null;
  }
  return literalPathKey(pattern);
};

const globSegmentMatches = (pattern: string, value: string): boolean => {
  // Git uses `!` for character-class negation; picomatch uses regex-style `^`.
  const normalized = pattern.replaceAll("[!", "[^");
  return picomatch.isMatch(value, normalized, {
    dot: true,
    nobrace: true,
    nocase: true,
    noext: true,
    nonegate: true,
  });
};

/** Whether a gitignore-style copy pattern can select the link or its subtree. */
export const globOverlapsPathTree = (
  pattern: string,
  path: string
): boolean => {
  if (pattern.startsWith("!")) {
    return false;
  }
  const normalized = pattern.normalize("NFC").replace(/^\.\//u, "");
  const rootAnchored = normalized.startsWith("/");
  const body = normalized.replace(/^\//u, "").replace(/\/$/u, "");
  const patternSegments = body.toLowerCase().split("/").filter(Boolean);

  // A slashless, unanchored gitignore pattern matches the basename at every
  // depth, so every linked subtree can contain a matching entry.
  if (!rootAnchored && patternSegments.length === 1) {
    return true;
  }

  const pathSegments = path.toLowerCase().split("/").filter(Boolean);
  const memo = new Map<string, boolean>();
  const visit = (patternIndex: number, pathIndex: number): boolean => {
    const key = `${patternIndex}:${pathIndex}`;
    const cached = memo.get(key);
    if (cached !== undefined) {
      return cached;
    }

    // The copy pattern can match the link itself, an ancestor of it, or a
    // descendant that supplies any remaining pattern segments.
    if (
      patternIndex === patternSegments.length ||
      pathIndex === pathSegments.length
    ) {
      memo.set(key, true);
      return true;
    }

    const segment = patternSegments[patternIndex] ?? "";
    const matches =
      segment === "**"
        ? visit(patternIndex + 1, pathIndex) ||
          visit(patternIndex, pathIndex + 1)
        : globSegmentMatches(segment, pathSegments[pathIndex] ?? "") &&
          visit(patternIndex + 1, pathIndex + 1);
    memo.set(key, matches);
    return matches;
  };

  return visit(0, 0);
};

export const pathTreesOverlap = (a: string, b: string): boolean =>
  a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
