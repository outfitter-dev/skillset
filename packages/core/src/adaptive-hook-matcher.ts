import type { TargetName } from "./types";

interface LiteralRegexAlternative {
  readonly anchoredEnd: boolean;
  readonly anchoredStart: boolean;
  readonly literal: string;
}

const endsWithUnescapedDollar = (pattern: string): boolean => {
  if (!pattern.endsWith("$")) {
    return false;
  }
  let backslashes = 0;
  for (
    let index = pattern.length - 2;
    index >= 0 && pattern[index] === "\\";
    index -= 1
  ) {
    backslashes += 1;
  }
  return backslashes % 2 === 0;
};

const unwrapWholeGroup = (pattern: string): string | null => {
  if (!pattern.startsWith("(")) {
    return pattern;
  }
  let offset = 1;
  if (pattern.startsWith("(?:")) {
    offset = 3;
  } else if (pattern.startsWith("(?")) {
    return null;
  }
  let depth = 0;
  let escaped = false;
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === "\\") {
      escaped = true;
      continue;
    }
    if (character === "[") {
      return null;
    }
    if (character === "(") {
      depth += 1;
    }
    if (character !== ")") {
      continue;
    }
    depth -= 1;
    if (depth < 0) {
      return null;
    }
    if (depth === 0) {
      return index === pattern.length - 1 ? pattern.slice(offset, -1) : pattern;
    }
  }
  return null;
};

const splitTopLevelAlternatives = (
  pattern: string
): readonly string[] | undefined => {
  const parts: string[] = [];
  let start = 0;
  let depth = 0;
  let escaped = false;
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === "\\") {
      escaped = true;
      continue;
    }
    if (character === "[") {
      return undefined;
    }
    if (character === "(") {
      depth += 1;
    } else if (character === ")") {
      depth -= 1;
      if (depth < 0) {
        return undefined;
      }
    } else if (character === "|" && depth === 0) {
      parts.push(pattern.slice(start, index));
      start = index + 1;
    }
  }
  if (escaped || depth !== 0) {
    return undefined;
  }
  parts.push(pattern.slice(start));
  return parts;
};

const decodeRegexLiteral = (pattern: string): string | undefined => {
  let literal = "";
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index] ?? "";
    if (character === "\\") {
      const escaped = pattern[index + 1];
      if (escaped === undefined || !"^$\\.*+?()[]{}|/".includes(escaped)) {
        return undefined;
      }
      literal += escaped;
      index += 1;
      continue;
    }
    if ("^$.*+?()[]{}".includes(character)) {
      return undefined;
    }
    literal += character;
  }
  return literal;
};

const literalRegexMatches = (
  alternative: LiteralRegexAlternative,
  value: string
): boolean => {
  if (alternative.anchoredStart && alternative.anchoredEnd) {
    return value === alternative.literal;
  }
  if (alternative.anchoredStart) {
    return value.startsWith(alternative.literal);
  }
  if (alternative.anchoredEnd) {
    return value.endsWith(alternative.literal);
  }
  return value.includes(alternative.literal);
};

const literalRegexAlternatives = (
  pattern: string,
  inherited: {
    readonly anchoredEnd?: boolean;
    readonly anchoredStart?: boolean;
  } = {}
): readonly LiteralRegexAlternative[] | undefined => {
  const branches = splitTopLevelAlternatives(pattern);
  if (branches === undefined) {
    return undefined;
  }
  if (branches.length > 1) {
    const parsed = branches.map((branch) =>
      literalRegexAlternatives(branch, inherited)
    );
    return parsed.some((branch) => branch === undefined)
      ? undefined
      : parsed.flatMap((branch) => branch ?? []);
  }

  let body = pattern;
  let anchoredStart = inherited.anchoredStart === true;
  let anchoredEnd = inherited.anchoredEnd === true;
  if (body.startsWith("^")) {
    anchoredStart = true;
    body = body.slice(1);
  }
  if (endsWithUnescapedDollar(body)) {
    anchoredEnd = true;
    body = body.slice(0, -1);
  }

  const unwrapped = unwrapWholeGroup(body);
  if (unwrapped === null) {
    return undefined;
  }
  if (unwrapped !== body) {
    return literalRegexAlternatives(unwrapped, { anchoredEnd, anchoredStart });
  }

  const literal = decodeRegexLiteral(body);
  return literal === undefined
    ? undefined
    : [{ anchoredEnd, anchoredStart, literal }];
};

/**
 * Returns false only when provider syntax proves that a matcher cannot reach
 * any documented value. Unknown regex constructs stay unknown instead of
 * being executed or reinterpreted by the compiler.
 */
export const adaptiveHookMatcherCanReachValue = (
  matcher: unknown,
  target: TargetName,
  event: string,
  values: readonly string[]
): boolean | undefined => {
  if (typeof matcher !== "string" || values.length === 0) {
    return undefined;
  }
  if (
    matcher === "" ||
    matcher === "*" ||
    matcher === ".*" ||
    matcher === "^.*$" ||
    matcher === ".+" ||
    matcher === "^.+$"
  ) {
    return true;
  }

  // Codex chooses exact matching for the entire plain list, including a
  // single word. A group or anchor switches the entire expression to regex.
  // https://github.com/openai/codex/blob/e238de1bcd1053af0d24da373a37391f5dd4df63/codex-rs/hooks/src/engine/matcher.rs#L12-L29
  if (target === "codex" && /^[A-Za-z0-9_|]+$/u.test(matcher)) {
    return matcher.split("|").some((candidate) => values.includes(candidate));
  }

  const narrowClaudeExactSyntax =
    event === "FileChanged" || event === "StopFailure";
  const claudeExactMatcher = narrowClaudeExactSyntax
    ? /^[A-Za-z0-9_|]+$/u
    : /^[A-Za-z0-9_\- ,|]+$/u;
  if (target === "claude" && claudeExactMatcher.test(matcher)) {
    const alternatives = matcher
      .split(narrowClaudeExactSyntax ? /\|/u : /[|,]/u)
      .map((value) => value.trim());
    if (alternatives.some((value) => value.length === 0)) {
      return undefined;
    }
    return alternatives.some((alternative) => values.includes(alternative));
  }

  const alternatives = literalRegexAlternatives(matcher);
  if (alternatives === undefined) {
    return undefined;
  }
  return values.some((value) =>
    alternatives.some((alternative) => literalRegexMatches(alternative, value))
  );
};
