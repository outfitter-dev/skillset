import { worktrees } from "@skillset/legend/worktrees";

import type { CapabilityFact, PortableIntent } from "./capabilities";
import { TARGETS } from "./config/schema-types";
import type { Target } from "./config/schema-types";

type LegendTarget = Extract<Target, keyof typeof worktrees.providers>;

const INTENTS: readonly PortableIntent[] = [
  "setup",
  "teardown",
  "share.copy",
  "share.link",
];

const isLegendTarget = (target: Target): target is LegendTarget =>
  Object.hasOwn(worktrees.providers, target);

const LEGEND_TARGETS: readonly LegendTarget[] = TARGETS.filter(isLegendTarget);

const normalizeSurface = (surface: string | null): string | null =>
  surface === ".worktreeinclude" ? "worktreeinclude" : surface;

const resolveEvidence = (evidenceIds: readonly string[]): string => {
  const urls: string[] = [];
  for (const id of evidenceIds) {
    const entry = worktrees.evidence[id];
    if (entry === undefined) {
      continue;
    }
    for (const url of entry.urls) {
      if (!urls.includes(url)) {
        urls.push(url);
      }
    }
  }
  return urls.length > 0 ? urls.join(" and ") : evidenceIds.join(", ");
};

const legendRow = (
  target: LegendTarget,
  intent: PortableIntent
): CapabilityFact => {
  const provider = worktrees.providers[target];
  if (provider === undefined) {
    throw new Error(`missing worktrees legend provider: ${target}`);
  }
  const entry = provider.capabilities[intent];
  return {
    activatingSurface: normalizeSurface(entry.activatingSurface),
    caveat: entry.caveat,
    evidence: resolveEvidence(entry.evidenceIds),
    intent,
    lifecyclePath: entry.lifecyclePath,
    platformBoundary: entry.platformBoundary,
    support: entry.support,
    target,
  };
};

/**
 * Compiler-scoped capability overrides where @skillset/env intentionally
 * narrows or extends the provider's general legend row:
 * - claude/teardown: @skillset/env compiles Claude in native mode (no
 *   WorktreeCreate hook), so WorktreeRemove teardown is unavailable.
 * - codex/teardown: @skillset/env still emits the observed Desktop [cleanup]
 *   section in environment.toml for Climb parity.
 * - cursor/setup: @skillset/env emits setup-worktree-unix only, so Windows
 *   worktrees receive no compiled setup.
 * - t3code/setup & t3code/teardown: @skillset/env compiles POSIX commands via
 *   `sh` (macOS/Linux POSIX and Fish terminals, not Windows PowerShell/cmd)
 *   into `t3.json` project actions (`runOnWorktreeCreate` and `runOnSettle`).
 */
const cursorSetupLegend = legendRow("cursor", "setup");
const t3codeSetupLegend = legendRow("t3code", "setup");
const t3codeTeardownLegend = legendRow("t3code", "teardown");

const COMPILER_OVERRIDES: Partial<
  Record<`${LegendTarget}:${PortableIntent}`, CapabilityFact>
> = {
  "claude:teardown": {
    activatingSurface: null,
    caveat: "SessionEnd is session termination, not worktree removal.",
    evidence: resolveEvidence(["claude:hooks-sessionend"]),
    intent: "teardown",
    lifecyclePath: "none",
    platformBoundary: "all Claude paths",
    support: "unsupported",
    target: "claude",
  },
  "codex:teardown": {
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
  "cursor:setup": {
    ...cursorSetupLegend,
    caveat:
      `Compiled into setup-worktree-unix only, so Windows worktrees receive no compiled setup. ${cursorSetupLegend.caveat}`,
    platformBoundary: "Cursor-created local worktrees on macOS and Linux",
  },
  "t3code:setup": {
    ...t3codeSetupLegend,
    caveat:
      `Compiled into a POSIX sh invocation (supported in POSIX shells and Fish on macOS and Linux; Windows PowerShell/cmd shells are unsupported). ${t3codeSetupLegend.caveat}`,
    platformBoundary: "T3 Code-created local worktrees on macOS and Linux",
  },
  "t3code:teardown": {
    ...t3codeTeardownLegend,
    caveat:
      `Compiled into an imported t3.json runOnSettle action running via POSIX sh on macOS and Linux (Windows PowerShell/cmd shells are unsupported); runs on thread settlement even when the worktree stays, rather than via custom worktreeLayout.remove. ${t3codeTeardownLegend.caveat}`,
    lifecyclePath: "thread settlement (imported t3.json runOnSettle action)",
    platformBoundary: "T3 Code-created local worktrees on macOS and Linux",
  },
};

/** Local facts for bb, which has no public provider docs in @skillset/legend. */
const BB_ROWS: readonly CapabilityFact[] = [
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
];

/**
 * Static target capability evidence sourced from `@skillset/legend/worktrees`,
 * plus compiler-scoped overrides and local `bb` facts. Selecting a target
 * never proves which consumer path will create a particular workspace.
 */
export const CAPABILITY_ROWS: readonly CapabilityFact[] = [
  ...LEGEND_TARGETS.flatMap((target) =>
    INTENTS.map(
      (intent) =>
        COMPILER_OVERRIDES[`${target}:${intent}`] ?? legendRow(target, intent)
    )
  ),
  ...BB_ROWS,
];
