#!/usr/bin/env bash
#
# bootstrap.sh - cold-start helper for Skillset repo lifecycle commands.
#
# Usage:
#   ./scripts/bootstrap.sh [repo|agent|codex|claude|cursor|t3code|doctor|teardown] [--force] [--update]
#   ./scripts/bootstrap.sh exec [--] <command> [args...]
#   ./scripts/bootstrap.sh sweep     # legacy alias for teardown
#   ./scripts/bootstrap.sh --force   # legacy alias for repo --force
#   ./scripts/bootstrap.sh --update  # legacy alias for repo --update

set -euo pipefail

# Agents may launch this with a constrained PATH, such as their shims plus
# /bin. Append the standard command directories so `dirname`, `tr`, `uname`,
# `mktemp`, and `curl` still resolve, without shadowing anything the caller
# put first.
export PATH="${PATH:+$PATH:}/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"
BUN_VERSION_FILE="$REPO_ROOT/.bun-version"

usage() {
  printf '%s\n' 'Usage: ./scripts/bootstrap.sh [repo|agent|codex|claude|cursor|t3code|doctor|teardown] [--force] [--update]

Commands:
  repo     Make this checkout runnable (default)
  agent    Repo bootstrap plus agent lifecycle diagnostics
  codex    Codex agent bootstrap with provider-specific root detection
  claude   Claude agent bootstrap with provider-specific root detection
  cursor   Cursor agent bootstrap with provider-specific root detection
  t3code   T3 Code workspace bootstrap with worktree-aware root detection
  doctor   Diagnostics only; no install, cleanup, or mutation
  teardown Conservative cleanup of configured local artifacts only
  exec     Run a command with the pinned cached Bun first on PATH

Compatibility:
  ./scripts/bootstrap.sh --force
  ./scripts/bootstrap.sh --update
  ./scripts/bootstrap.sh sweep'
}

SUBCOMMAND="${1:-repo}"
case "$SUBCOMMAND" in
  repo|agent|codex|claude|cursor|t3code|doctor|sweep|teardown|exec)
    ;;
  --force|--update)
    SUBCOMMAND="repo"
    ;;
  -h|--help)
    usage
    exit 0
    ;;
  -*)
    ;;
  *)
    echo "Unknown bootstrap subcommand: $SUBCOMMAND" >&2
    usage >&2
    exit 2
    ;;
esac

# Bun writes its runtime transpiler cache to BUN_RUNTIME_TRANSPILER_CACHE_PATH,
# resolved relative to the current working directory. An inherited relative
# value therefore drops `<cwd>/bun/*.pile` into whatever directory bun runs in,
# including a clean repository checkout. Only two values are safe to honour: an
# absolute path, and `0`, bun's documented disable switch that
# scripts/test-sandbox.ts relies on. Anything else is replaced, because a
# `${VAR:-default}` fallback would not help here — the failure mode is a value
# that is set, just set to something relative.
case "${BUN_RUNTIME_TRANSPILER_CACHE_PATH:-}" in
  /*|0) ;;
  *) export BUN_RUNTIME_TRANSPILER_CACHE_PATH="${XDG_CACHE_HOME:-$HOME/.cache}/bun/transpiler" ;;
esac
# The shared global installation may be read as a bootstrap seed, but this
# repository must never install over it. The session interpreter is resolved
# into the version-scoped cache before any lifecycle command runs.
export PATH="${BUN_INSTALL:-$HOME/.bun}/bin:$PATH"
hash -r 2>/dev/null || true

cd "$REPO_ROOT"

if [[ ! -f "$BUN_VERSION_FILE" ]]; then
  echo "Error: Missing .bun-version at $BUN_VERSION_FILE" >&2
  exit 1
fi

read_pinned_bun_version() {
  tr -d '[:space:]' < "$BUN_VERSION_FILE"
}

pinned_version="$(read_pinned_bun_version)"
if [[ ! "$pinned_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Error: .bun-version must hold a three-part version" >&2
  exit 1
fi

# Mirrors pinnedBunRoot() and pinnedBunExecutableName() in
# scripts/pinned-bun.ts; scripts/__tests__/bootstrap-layout.test.ts holds the
# two layouts equal. Git Bash, MSYS, and Cygwin report MINGW*/MSYS*/CYGWIN*,
# where the resolver publishes `win32-<arch>/<version>/bin/bun.exe` under
# os.homedir(). On win32 that is USERPROFILE, not the shell's $HOME, which
# Cygwin sets to /home/<user>; map USERPROFILE with cygpath when both exist.
cached_pinned_bun() {
  local platform arch executable home version_root candidate
  platform="$(uname -s | tr '[:upper:]' '[:lower:]')"
  arch="$(uname -m)"
  executable="bun"
  home="$HOME"
  case "$platform" in
    darwin|linux) ;;
    mingw*|msys*|cygwin*)
      platform="win32"
      executable="bun.exe"
      if [[ -n "${USERPROFILE:-}" ]] && command -v cygpath >/dev/null 2>&1; then
        home="$(cygpath -u "$USERPROFILE" 2>/dev/null || true)"
        [[ -n "$home" ]] || home="$HOME"
      fi
      ;;
    *) return 1 ;;
  esac
  case "$arch" in
    arm64|aarch64) arch="arm64" ;;
    x86_64|amd64) arch="x64" ;;
    *) return 1 ;;
  esac
  version_root="$home/.cache/skillset/bun/$platform-$arch/$pinned_version"
  candidate="$version_root/bin/$executable"
  # Like pinnedBunRootState(): a symlinked version root, bin/, or interpreter
  # is not the owned cache, so never exec through it.
  if [[ ! -L "$version_root" ]] && [[ ! -L "$version_root/bin" ]] &&
    [[ -x "$candidate" ]] && [[ ! -L "$candidate" ]] &&
    [[ "$("$candidate" --version 2>/dev/null || true)" == "$pinned_version" ]]; then
    printf '%s\n' "$candidate"
  else
    return 1
  fi
}

# Fallback seed source for hosts that cannot reach the official installer.
# Writes `<seed>/bin/bun` from the npm package matching this host.
seed_bun_from_npm() {
  local seed="$1" package pack_dir tarball
  command -v npm >/dev/null 2>&1 || return 1
  package="$(bash "$SCRIPT_DIR/bootstrap/bun-npm-package.sh")" || return 1
  pack_dir="$seed/npm-pack"
  mkdir -p "$pack_dir" "$seed/bin"
  tarball="$(cd "$pack_dir" && npm pack --silent "$package@$pinned_version" 2>/dev/null | tail -n 1)" || return 1
  [[ -n "$tarball" && -f "$pack_dir/$tarball" ]] || return 1
  tar -xzf "$pack_dir/$tarball" -C "$pack_dir" package/bin/bun || return 1
  mv "$pack_dir/package/bin/bun" "$seed/bin/bun"
  chmod 0755 "$seed/bin/bun"
  rm -rf -- "$pack_dir"
}

bootstrap_bun="$(cached_pinned_bun || command -v bun || true)"
bootstrap_version=""
if [[ -n "$bootstrap_bun" ]]; then
  bootstrap_version="$("$bootstrap_bun" --version 2>/dev/null || true)"
fi

case "$SUBCOMMAND" in
  doctor|sweep|teardown)
    if [[ -z "$bootstrap_version" ]]; then
      echo "Error: Bun is required for '$SUBCOMMAND' and will not be installed by that command." >&2
      exit 1
    fi
    # These paths never provision Bun, but their child checks still resolve
    # `bun` by PATH. A previously cached pin must remain usable without a
    # global install.
    PATH="$(dirname "$bootstrap_bun"):$PATH"
    exec "$bootstrap_bun" "$SCRIPT_DIR/bootstrap/main.ts" "$@"
    ;;
esac

# An ambient Bun from another repository might be too old to parse the
# resolver itself. Bootstrap under the exact pin before asking it to load TS.
if [[ "$bootstrap_version" != "$pinned_version" ]]; then
  bootstrap_seed="$(mktemp -d "${TMPDIR:-/tmp}/skillset-bootstrap-bun.XXXXXX")"
  trap 'rm -rf -- "$bootstrap_seed"' EXIT
  echo "Installing Bun $pinned_version into a temporary Skillset bootstrap seed..." >&2
  # With no Bun on PATH, the upstream installer otherwise offers to append
  # PATH setup to a writable shell profile. This bootstrap owns neither it
  # nor the contributor's global install.
  if ! curl -fsSL https://bun.sh/install | BUN_INSTALL="$bootstrap_seed" SHELL=/bin/sh bash -s -- "bun-v$pinned_version"; then
    # Egress-restricted hosts, such as Claude Code cloud sandboxes, can deny
    # bun.sh and GitHub release downloads while still allowing the npm
    # registry. Bun publishes the same native interpreter there as
    # @oven/bun-<os>-<arch>, and `npm pack` verifies the registry integrity.
    echo "Bun installer unreachable; trying the npm registry package instead..." >&2
    if ! seed_bun_from_npm "$bootstrap_seed"; then
      echo "Error: could not download Bun $pinned_version from bun.sh or the npm registry" >&2
      exit 1
    fi
  fi
  bootstrap_bun="$bootstrap_seed/bin/bun"
  if [[ ! -x "$bootstrap_bun" ]]; then
    echo "Error: Bun installer produced no usable bootstrap interpreter" >&2
    exit 1
  fi
fi

pinned_bun="$("$bootstrap_bun" "$SCRIPT_DIR/bootstrap/resolve-runtime.ts")"
# Native Bun returns a Windows path even when invoked from Git Bash. Convert
# it before testing the executable or adding a drive colon to the shell PATH.
case "$pinned_bun" in
  [a-zA-Z]:[/\\]*|\\\\*)
    if ! pinned_bun="$(cygpath -u "$pinned_bun" 2>/dev/null)" || [[ "$pinned_bun" != /* ]]; then
      echo "Error: cygpath could not convert the pinned Bun path for this shell" >&2
      exit 1
    fi
    ;;
esac
if [[ ! -x "$pinned_bun" ]] || [[ "$("$pinned_bun" --version)" != "$pinned_version" ]]; then
  echo "Error: Skillset could not resolve pinned Bun $pinned_version" >&2
  exit 1
fi
PATH="$(dirname "$pinned_bun"):$PATH"
hash -r 2>/dev/null || true

# The temporary seed exists only for cold starts. The resolver has copied or
# installed the pinned interpreter into its durable cache before this exec.
if [[ -n "${bootstrap_seed:-}" ]]; then
  rm -rf -- "$bootstrap_seed"
  trap - EXIT
fi
if [[ "$SUBCOMMAND" == "exec" ]]; then
  shift
  if [[ "${1:-}" == "--" ]]; then
    shift
  fi
  if [[ "$#" -eq 0 ]]; then
    echo "Usage: ./scripts/bootstrap.sh exec [--] <command> [args...]" >&2
    exit 2
  fi
  exec "$@"
fi
exec "$pinned_bun" "$SCRIPT_DIR/bootstrap/main.ts" "$@"
