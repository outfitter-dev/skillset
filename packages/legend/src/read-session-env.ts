/**
 * Reads a process environment against the sessions legend.
 *
 * The reader takes the environment and the legend as arguments, so this module
 * has no imports and reads no ambient state. The published
 * `@skillset/legend/sessions` entry binds it to the legend shipped beside it.
 */

export type SessionEnvEvidence = "documented" | "source" | "unverified";

/** The part of the sessions legend the reader uses. */
export interface SessionsLegendInput {
  readonly targets: readonly string[];
  readonly providers: Readonly<
    Record<
      string,
      {
        readonly envVars: Readonly<
          Record<
            string,
            | {
                readonly role: string;
                readonly status: SessionEnvEvidence;
                readonly setIn?: string;
                readonly value?: string;
                readonly hookField?: string;
              }
            | undefined
          >
        >;
      }
    >
  >;
}

export interface ReadSessionEnvOptions {
  /**
   * Return personal data such as the signed-in user's email. Off by default, so
   * a caller that only wants identifiers never holds it.
   */
  readonly personal?: boolean;
}

interface SessionEnvFact {
  readonly role: string;
  /** How well the legend knows this variable. `unverified` has no reviewed source. */
  readonly evidence: SessionEnvEvidence;
  /** Other providers whose legend lists the same name. The name alone does not tell them apart. */
  readonly sharedWith: readonly string[];
  /** The hook payload field the legend says carries the same value. */
  readonly hookField?: string;
}

/**
 * What the reader found for one variable that is set.
 *
 * - `read`: the value is a single line. `matchesRecordedValue` is present when
 *   the legend records the value the provider sets.
 * - `invalid`: the value is empty, too long, or has a line break or control
 *   character. It is not returned.
 * - `withheld`: the variable holds personal data and `personal` was not
 *   requested.
 */
export type SessionEnvReading = SessionEnvFact &
  (
    | {
        readonly status: "read";
        readonly value: string;
        readonly matchesRecordedValue?: boolean;
      }
    | { readonly status: "invalid" | "withheld" }
  );

export interface SessionEnvProviderReading {
  /** Variables the legend lists for this provider that are set, by name. */
  readonly vars: Readonly<Record<string, SessionEnvReading>>;
  /**
   * True when a variable was read that only this provider's legend lists, that
   * the legend says the provider sets for the processes it starts, and that is
   * not `unverified`. An inherited environment can carry another process's
   * variables, so this is a hint about where the process was started, not proof.
   */
  readonly distinctive: boolean;
}

export interface SessionEnvResult {
  readonly providers: Readonly<Record<string, SessionEnvProviderReading>>;
}

const MAX_VALUE = 4096;
const PERSONAL_ROLES: readonly string[] = ["user-email"];
// Control characters, plus the two Unicode line separators.
const CONTROL_OR_LINE_BREAK = /[\p{Cc}\u2028\u2029]/u;

const isSingleLine = (value: string): boolean =>
  value.length > 0 &&
  value.length <= MAX_VALUE &&
  !CONTROL_OR_LINE_BREAK.test(value);

const sharedTargets = (
  legend: SessionsLegendInput,
  target: string,
  name: string
): string[] =>
  legend.targets.filter(
    (other) =>
      other !== target &&
      Object.hasOwn(legend.providers[other]?.envVars ?? {}, name)
  );

/**
 * Read the session variables the legend lists out of `env`, grouped by
 * provider.
 *
 * Only exact names from the legend are read, as `env` spells them, and only own
 * string properties of `env`. A variable that is not set is left out. Pass the environment
 * explicitly, for example `process.env`; the reader never reads it itself.
 */
export const readSessionEnvWith = (
  legend: SessionsLegendInput,
  env: Readonly<Record<string, string | undefined>>,
  options: ReadSessionEnvOptions = {}
): SessionEnvResult => {
  // Windows resolves environment lookups without regard to case, so an own
  // property check alone would accept `claudecode` for `CLAUDECODE`.
  const names = new Set(Object.getOwnPropertyNames(env));
  const providers: Record<string, SessionEnvProviderReading> = {};
  for (const target of legend.targets) {
    const vars: Record<string, SessionEnvReading> = {};
    let distinctive = false;
    const recorded = legend.providers[target]?.envVars ?? {};
    for (const [name, entry] of Object.entries(recorded)) {
      const raw = names.has(name) ? env[name] : undefined;
      if (entry === undefined || typeof raw !== "string") {
        continue;
      }
      const sharedWith = sharedTargets(legend, target, name);
      const fact: SessionEnvFact =
        entry.hookField === undefined
          ? { evidence: entry.status, role: entry.role, sharedWith }
          : {
              evidence: entry.status,
              hookField: entry.hookField,
              role: entry.role,
              sharedWith,
            };
      if (!isSingleLine(raw)) {
        vars[name] = { ...fact, status: "invalid" };
      } else if (PERSONAL_ROLES.includes(entry.role) && options.personal !== true) {
        vars[name] = { ...fact, status: "withheld" };
      } else {
        vars[name] =
          entry.value === undefined
            ? { ...fact, status: "read", value: raw }
            : {
                ...fact,
                matchesRecordedValue: raw === entry.value,
                status: "read",
                value: raw,
              };
        distinctive ||=
          sharedWith.length === 0 &&
          entry.setIn !== undefined &&
          entry.status !== "unverified";
      }
    }
    providers[target] = { distinctive, vars };
  }
  return { providers };
};
