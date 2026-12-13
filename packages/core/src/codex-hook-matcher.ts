// An inline mode lasts until the enclosing group closes. A scoped one
// creates its own group, as does any ordinary opening parenthesis.
const openGroup = (
  pattern: string,
  index: number,
  extended: boolean,
  scopes: boolean[]
) => {
  const flags =
    /\(\?(?<on>[imsURux]*)(?:-(?<off>[imsURux]+))?(?<delimiter>[:)])/uy;
  flags.lastIndex = index;
  const fields = flags.exec(pattern)?.groups;
  if (fields?.delimiter !== ")") {
    scopes.push(extended);
  }
  if (!fields) {
    return { extended, index };
  }
  return {
    extended:
      !fields.off?.includes("x") &&
      (extended || fields.on?.includes("x") === true),
    index: flags.lastIndex - 1,
  };
};

// Codex compiles non-list matchers with Rust's regex crate. Check for its
// unsupported look-around operators without imposing JavaScript's grammar.
// https://github.com/openai/codex/blob/e238de1bcd1053af0d24da373a37391f5dd4df63/codex-rs/hooks/src/engine/matcher.rs#L12-L29
export const hasUnsupportedLookaround = (pattern: string): boolean => {
  if (!pattern.includes("(?")) {
    return false;
  }

  const lookaround = /\(\?<?[=!]/uy;
  const extendedScopes: boolean[] = [];
  let extended = false;
  let classDepth = 0;
  let classStart: "open" | "negated" | undefined;
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index];
    if (character === "\\") {
      classStart = undefined;
      index += 1;
      continue;
    }
    // Rust's extended mode also applies inside character classes.
    if (extended && character === "#") {
      index = pattern.indexOf("\n", index);
      if (index < 0) {
        return false;
      }
      continue;
    }
    if (extended && /\s/u.test(character ?? "")) {
      continue;
    }
    if (character === "[") {
      classDepth += 1;
      classStart = "open";
      continue;
    }
    if (classDepth > 0) {
      // Classes may nest, and ] is literal immediately after [ or [^.
      if (character === "]" && classStart === undefined) {
        classDepth -= 1;
      }
      classStart =
        character === "^" && classStart === "open" ? "negated" : undefined;
      continue;
    }

    if (character === ")") {
      extended = extendedScopes.pop() ?? extended;
    } else if (character === "(") {
      lookaround.lastIndex = index;
      if (lookaround.test(pattern)) {
        return true;
      }
      ({ extended, index } = openGroup(
        pattern,
        index,
        extended,
        extendedScopes
      ));
    }
  }
  return false;
};
