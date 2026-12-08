/**
 * Name/path validation — applied everywhere biner accepts a path or emits one.
 *
 * Spec: Unicode normalization, separator handling, case-insensitive collision
 * checks (macOS/Windows), repository containment after symlink resolution,
 * no output beneath `.git`, no replacement of unmanaged files.
 */

import { lstatSync, realpathSync } from "node:fs";
import nodePath from "node:path";

import { err, ok } from "./result";
import type { Result } from "./result";

/** Control characters plus DEL — never valid in a declared path. */
const { join, resolve, sep } = nodePath;

// oxlint-disable-next-line no-control-regex -- reject control bytes at the path boundary
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/u;

/**
 * Validate and normalize one declared repo-relative path (NFC, forward
 * slashes, no traversal, no `.git` segment anywhere). Returns the
 * normalized form.
 */
export const normalizeDeclaredPath = (raw: string): Result<string> => {
  if (raw.length === 0) {
    return err("path must not be empty");
  }
  if (CONTROL_CHARS.test(raw)) {
    return err(`path contains control characters: ${JSON.stringify(raw)}`);
  }
  if (raw.includes("\\")) {
    return err(
      `path ${JSON.stringify(raw)} uses backslash separators; declare paths with forward slashes`
    );
  }
  const nfc = raw.normalize("NFC");
  if (nfc.startsWith("/") || /^[A-Za-z]:/u.test(nfc)) {
    return err(`path must be repo-relative, got absolute: ${nfc}`);
  }
  // Strip a single trailing slash (directory spelling) before segment checks.
  const trimmed = nfc.endsWith("/") ? nfc.slice(0, -1) : nfc;
  if (trimmed.length === 0) {
    return err("path must not be empty");
  }
  const segments = trimmed.split("/");
  if (segments.some((s) => s === "")) {
    return err(`path contains empty segments: ${nfc}`);
  }
  if (segments.some((s) => s === "..")) {
    return err(`path must not traverse upward ("..") : ${nfc}`);
  }
  const withoutDot = segments.filter((s) => s !== ".");
  if (withoutDot.length === 0) {
    return err("path must not be empty");
  }
  if (withoutDot.some((s) => s.toLowerCase() === ".git")) {
    return err(`path must not contain a .git segment: ${nfc}`);
  }
  // Windows strips trailing dots and spaces from names, so "foo." and "foo "
  // silently alias "foo" there — reject the ambiguity everywhere.
  if (
    withoutDot.some(
      (s) => s.endsWith(".") || s.endsWith(" ") || s.startsWith(" ")
    )
  ) {
    return err(
      `path segment has leading/trailing space or trailing dot (Windows-ambiguous): ${nfc}`
    );
  }
  return ok(withoutDot.join("/"));
};

/**
 * Case-insensitive (and Unicode-normalized) collision check across a set of
 * declared paths — two entries that collapse to the same name on a
 * case-insensitive filesystem (macOS/Windows) are an error.
 */
export const findCaseCollisions = (
  paths: readonly string[]
): readonly string[] => {
  const seen = new Map<string, string>();
  const collisions: string[] = [];
  for (const p of paths) {
    const key = p.normalize("NFC").toLowerCase();
    const prior = seen.get(key);
    if (prior !== undefined && prior !== p) {
      collisions.push(`${prior} <-> ${p}`);
    } else {
      seen.set(key, p);
    }
  }
  return collisions;
};

/**
 * Resolve a declared repo-relative path against the repo root and prove the
 * result stays inside the repository after symlink resolution. Every
 * existing component is lstat-checked, so a DANGLING symlink (target does
 * not exist yet) is rejected rather than trusted — a write through it could
 * otherwise land outside the repo once the target appears.
 */
/** True when a contained path lands beneath a `.git` directory once resolved. */
const insideGitDir = (rootReal: string, resolved: string): boolean =>
  resolved !== rootReal &&
  resolved
    .slice(rootReal.length + 1)
    .split(sep)
    .some((segment) => segment.toLowerCase() === ".git");

const refuseGitDir = (
  declared: string,
  rootReal: string,
  resolved: string
): Result<string> =>
  insideGitDir(rootReal, resolved)
    ? err(`path ${declared} resolves into Git metadata (${resolved}) — refusing`)
    : ok(resolved);

export const resolveContained = (
  repoRoot: string,
  declared: string
): Result<string> => {
  const normalized = normalizeDeclaredPath(declared);
  if (!normalized.ok) {
    return normalized;
  }

  const rootReal = realpathSync(repoRoot);
  const segments = normalized.value.split("/");
  let current = rootReal;

  for (let i = 0; i < segments.length; i += 1) {
    const candidate = join(current, segments[i] ?? "");
    let isSymlink: boolean;
    try {
      isSymlink = lstatSync(candidate).isSymbolicLink();
    } catch {
      // Nothing exists at this component; the remaining tail cannot contain
      // symlinks, so containment follows from the resolved string prefix.
      const resolved = resolve(current, segments.slice(i).join(sep));
      if (resolved !== rootReal && !resolved.startsWith(rootReal + sep)) {
        return err(`path ${declared} escapes the repository (${resolved})`);
      }
      return refuseGitDir(declared, rootReal, resolved);
    }
    if (isSymlink) {
      let real: string;
      try {
        real = realpathSync(candidate);
      } catch {
        return err(
          `path ${declared} passes through a dangling symlink (${candidate}) — refusing`
        );
      }
      if (real !== rootReal && !real.startsWith(rootReal + sep)) {
        return err(
          `path ${declared} escapes the repository after symlink resolution (${real})`
        );
      }
      current = real;
    } else {
      current = candidate;
    }
  }
  return refuseGitDir(declared, rootReal, current);
};
