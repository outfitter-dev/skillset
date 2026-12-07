import type { CapabilityFact } from "./capabilities";

/**
 * Static target capability evidence. This is deliberately a small table, not
 * runtime detection: selecting a target never proves which consumer path will
 * create a particular workspace.
 */
export const CAPABILITY_ROWS: readonly CapabilityFact[] = [
  {
    activatingSurface: ".claude/settings.json",
    caveat:
      "Best-effort startup only; failures do not block startup and commands must be idempotent.",
    evidence: "Claude Code SessionStart contract and Biner native-mode fixture",
    intent: "setup",
    lifecyclePath: "startup-scoped SessionStart",
    platformBoundary: "Claude-created local worktrees",
    support: "limited",
    target: "claude",
  },
  {
    activatingSurface: null,
    caveat: "SessionEnd is session termination, not worktree removal.",
    evidence: "Claude Code SessionEnd contract",
    intent: "teardown",
    lifecyclePath: "none",
    platformBoundary: "all Claude paths",
    support: "unsupported",
    target: "claude",
  },
  {
    activatingSurface: "worktreeinclude",
    caveat:
      "A custom WorktreeCreate hook disables native .worktreeinclude processing.",
    evidence: "Claude Code .worktreeinclude contract",
    intent: "share.copy",
    lifecyclePath: "Claude worktree creation",
    platformBoundary: "Claude-created local worktrees",
    support: "supported",
    target: "claude",
  },
  {
    activatingSurface: ".claude/settings.json",
    caveat: "Claude owns link creation and removal.",
    evidence: "Claude Code worktree.symlinkDirectories contract",
    intent: "share.link",
    lifecyclePath: "worktree.symlinkDirectories",
    platformBoundary: "Claude-created local worktrees",
    support: "supported",
    target: "claude",
  },
  {
    activatingSurface: ".codex/environments/environment.toml",
    caveat:
      "Not ordinary Local, CLI/manual/external worktrees, or remote/cloud environments.",
    evidence: "https://learn.chatgpt.com/docs/environments/local-environment",
    intent: "setup",
    lifecyclePath: "selected Desktop local-environment setup",
    platformBoundary: "ChatGPT Desktop-managed local environments only",
    support: "limited",
    target: "codex",
  },
  {
    activatingSurface: ".codex/environments/environment.toml",
    caveat:
      "The current [cleanup] fixture is observed, not a preservation guarantee.",
    evidence:
      "Current ChatGPT Desktop environment.toml fixtures (26.727.51351 build 6119)",
    intent: "teardown",
    lifecyclePath: "selected Desktop local-environment cleanup",
    platformBoundary: "ChatGPT Desktop-managed local environments only",
    support: "observed",
    target: "codex",
  },
  {
    activatingSurface: "worktreeinclude",
    caveat:
      "Copies ignored matches only; source symlinks are skipped, occupied destinations are preserved, and ordering relative to setup is unknown pending the live probe.",
    evidence:
      "https://learn.chatgpt.com/docs/environments/git-worktrees#copy-ignored-local-files-into-managed-worktrees and https://github.com/openai/codex/blob/main/.worktreeinclude",
    intent: "share.copy",
    lifecyclePath: "ChatGPT Desktop app-managed local worktree creation",
    platformBoundary: "ChatGPT Desktop app-managed local worktrees only",
    support: "limited",
    target: "codex",
  },
  {
    activatingSurface: null,
    caveat: "Codex exposes no verified native share-by-link surface.",
    evidence: "https://learn.chatgpt.com/docs/environments/local-environment",
    intent: "share.link",
    lifecyclePath: "none",
    platformBoundary: "all Codex paths",
    support: "unsupported",
    target: "codex",
  },
  {
    activatingSurface: ".bb-env-setup.sh",
    caveat: "The setup hook is POSIX-only; native Windows refuses.",
    evidence: "bb managed-worktree setup contract",
    intent: "setup",
    lifecyclePath: "managed-worktree provisioning",
    platformBoundary: "bb-managed macOS, Linux, and WSL2 worktrees",
    support: "supported",
    target: "bb",
  },
  {
    activatingSurface: null,
    caveat: "bb owns worktree cleanup and exposes no teardown-script contract.",
    evidence: "bb managed-worktree contract",
    intent: "teardown",
    lifecyclePath: "none",
    platformBoundary: "all bb paths",
    support: "unsupported",
    target: "bb",
  },
  {
    activatingSurface: "worktreeinclude",
    caveat: "No live bb proof is claimed by BNR-31.",
    evidence: "bb managed-worktree contract",
    intent: "share.copy",
    lifecyclePath: "managed-worktree provisioning before setup",
    platformBoundary: "bb-managed worktrees",
    support: "supported",
    target: "bb",
  },
  {
    activatingSurface: null,
    caveat: "bb exposes no verified native share-by-link surface.",
    evidence: "bb managed-worktree contract",
    intent: "share.link",
    lifecyclePath: "none",
    platformBoundary: "all bb paths",
    support: "unsupported",
    target: "bb",
  },
  {
    activatingSurface: ".cursor/worktrees.json",
    caveat:
      "Compiled into setup-worktree-unix, so Windows worktrees receive no setup; commands must " +
      "be idempotent, and a gitignored .cursor directory is not copied into new worktrees, so " +
      "the file must stay tracked.",
    evidence: "https://cursor.com/docs/configuration/worktrees",
    intent: "setup",
    lifecyclePath:
      "Cursor worktree creation (Agents window, /worktree, /best-of-n, Cursor CLI)",
    platformBoundary: "Cursor-created local worktrees on macOS and Linux",
    support: "supported",
    target: "cursor",
  },
  {
    activatingSurface: null,
    caveat:
      "Cursor's worktree cleanup is machine-scoped garbage collection, not a per-worktree teardown script.",
    evidence: "https://cursor.com/docs/configuration/worktrees",
    intent: "teardown",
    lifecyclePath: "none",
    platformBoundary: "all Cursor paths",
    support: "unsupported",
    target: "cursor",
  },
  {
    activatingSurface: null,
    caveat:
      "Cursor exposes no native ignored-file copy surface; .worktreeinclude support is an open Cursor feature request.",
    evidence:
      "https://forum.cursor.com/t/support-for-a-worktreeinclude-file/169513",
    intent: "share.copy",
    lifecyclePath: "none",
    platformBoundary: "all Cursor paths",
    support: "unsupported",
    target: "cursor",
  },
  {
    activatingSurface: null,
    caveat: "Cursor exposes no verified native share-by-link surface.",
    evidence: "https://cursor.com/docs/configuration/worktrees",
    intent: "share.link",
    lifecyclePath: "none",
    platformBoundary: "all Cursor paths",
    support: "unsupported",
    target: "cursor",
  },
];
