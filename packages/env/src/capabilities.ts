import { CAPABILITY_ROWS } from "./capability-facts";
import type { BinerConfig, Target } from "./config/schema";

export type PortableIntent = "setup" | "teardown" | "share.copy" | "share.link";
export type SupportLevel = "supported" | "limited" | "observed" | "unsupported";

export interface CapabilityFact {
  readonly target: Target;
  readonly intent: PortableIntent;
  readonly activatingSurface: string | null;
  readonly lifecyclePath: string;
  readonly platformBoundary: string;
  readonly support: SupportLevel;
  readonly caveat: string;
  readonly evidence: string;
}

/** Global facts are immutable at runtime as well as through TypeScript. */
export const CAPABILITY_FACTS: readonly CapabilityFact[] = Object.freeze(
  CAPABILITY_ROWS.map((fact) => Object.freeze(fact))
);

export const capability = (
  target: Target,
  intent: PortableIntent
): CapabilityFact => {
  const fact = CAPABILITY_FACTS.find(
    (candidate) => candidate.target === target && candidate.intent === intent
  );
  if (fact === undefined) {
    throw new Error(`missing capability fact: ${target}/${intent}`);
  }
  return fact;
};

export const PORTABLE_INTENTS: readonly PortableIntent[] = [
  "setup",
  "teardown",
  "share.copy",
  "share.link",
];

export type IntentCoverage = "represented" | "partial" | "unrepresented";

export const resolveIntentCoverage = (
  targets: readonly Target[],
  intent: PortableIntent
): IntentCoverage => {
  const represented = targets.filter(
    (target) => capability(target, intent).support !== "unsupported"
  ).length;
  if (represented === 0) {
    return "unrepresented";
  }
  return represented === targets.length ? "represented" : "partial";
};

/** One selected consumer's capability facts for one portable intent. */
export interface ConsumerIntentCoverage {
  readonly target: Target;
  readonly support: SupportLevel;
  readonly lifecyclePath: string;
  readonly platformBoundary: string;
  readonly caveat: string;
  readonly activatingSurface: string | null;
}

/**
 * Compiled coverage for one portable intent: which selected consumers can
 * faithfully represent it, on which lifecycle path, within which platform
 * boundary. Coverage is a compile-time fact about representation — it is
 * NEVER runtime evidence that setup ran or shared state arrived.
 */
export interface IntentCoverageReport {
  readonly intent: PortableIntent;
  /** True when biner.toml declares this intent. */
  readonly declared: boolean;
  readonly coverage: IntentCoverage;
  readonly consumers: readonly ConsumerIntentCoverage[];
  /**
   * Present when the coverage verdict comes from the CONFIGURATION rather
   * than the per-consumer facts (e.g. `[setup.windows]` makes setup
   * unrepresentable as configured even though consumers support POSIX
   * setup) — renderers must show this instead of implying the consumers
   * themselves are the gap.
   */
  readonly note?: string;
}

/** Which portable intents this config declares (per-OS setup included). */
export const declaredIntents = (
  config: BinerConfig
): Record<PortableIntent, boolean> => ({
  // A [setup.windows] table counts as declared even when empty: the
  // composer refuses its presence, so readiness and coverage must not
  // report "not required" for a config the compiler rejects.
  setup:
    config.setup.run.length > 0 ||
    config.setup.macos !== undefined ||
    config.setup.linux !== undefined ||
    config.setup.windows !== undefined,
  "share.copy": config.share.copy.length > 0,
  "share.link": config.share.link.length > 0,
  teardown: config.teardown.run.length > 0,
});

/** Resolve every portable intent independently across selected consumers. */
export const resolveConfiguredCoverage = (
  config: BinerConfig
): readonly IntentCoverageReport[] => {
  const declared = declaredIntents(config);
  // [setup.windows] has no verified native representation on any current
  // target — the POSIX composer refuses the whole setup — so its presence
  // makes setup unrepresented AS CONFIGURED, whatever the per-target facts
  // say about POSIX setup.
  const windowsSetup = config.setup.windows !== undefined;
  return PORTABLE_INTENTS.map((intent) => ({
    consumers: config.targets.map((target) => {
      const fact = capability(target, intent);
      return {
        activatingSurface: fact.activatingSurface,
        caveat: fact.caveat,
        lifecyclePath: fact.lifecyclePath,
        platformBoundary: fact.platformBoundary,
        support: fact.support,
        target,
      };
    }),
    coverage:
      intent === "setup" && windowsSetup
        ? "unrepresented"
        : resolveIntentCoverage(config.targets, intent),
    declared: declared[intent],
    intent,
    ...(intent === "setup" && windowsSetup
      ? {
          note:
            "[setup.windows] has no verified native representation on any " +
            "current target, so setup cannot be represented as configured — " +
            "remove the [setup.windows] table.",
        }
      : {}),
  }));
};

export const activatingSurfaces = (target: Target): readonly string[] => [
  ...new Set(
    CAPABILITY_FACTS.filter(
      (fact) => fact.target === target && fact.activatingSurface !== null
    )
      .flatMap((fact) =>
        fact.activatingSurface === null ? [] : [fact.activatingSurface]
      )
      .filter((surface) => surface === "worktreeinclude")
  ),
];
