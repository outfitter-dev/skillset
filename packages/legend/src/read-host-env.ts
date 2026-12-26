/**
 * Reads a process environment against the hosts legend.
 *
 * The reader takes the environment and the legend as arguments, so this module
 * has no imports and reads no ambient state (FOR-77 trial edit). The published
 * `@skillset/legend/hosts` entry binds it to the legend shipped beside it.
 */

export type HostMarker =
  | string
  | { readonly name: string; readonly equals: string };

/** The part of the hosts legend the reader uses. */
export interface HostsLegendInput {
  readonly locationFields: readonly string[];
  readonly hosts: readonly {
    readonly id: string;
    readonly markers: readonly HostMarker[];
    readonly fields: Readonly<Record<string, readonly string[] | undefined>>;
    readonly hides?: readonly string[];
  }[];
}

/** One app the environment says the process runs inside. */
export interface HostReading {
  readonly host: string;
  /** The location fields that are set, by legend field name. */
  readonly fields: Readonly<Record<string, string>>;
  /** The variable each field was read from, by legend field name. */
  readonly sources: Readonly<Record<string, string>>;
}

export interface HostEnvResult {
  /** Hosts in legend order, which puts the outermost kind of app first. */
  readonly hosts: readonly HostReading[];
}

const MAX_VALUE = 4096;
// Control characters, plus the two Unicode line separators.
const CONTROL_OR_LINE_BREAK = /[\p{Cc}\u2028\u2029]/u;

/**
 * Read the hosts the legend lists out of `env`, with the location each one
 * reports.
 *
 * A host is reported when any of its markers is set, unless another reported
 * host is built on it. Values are trimmed, and a blank value counts as unset. A
 * location value that is too long or has a line break or control character is
 * skipped, and the next variable for that field is tried.
 *
 * Only exact names from the legend are read, as `env` spells them, and only own
 * string properties of `env`. Pass the environment explicitly, for example
 * `process.env`; the reader never reads it itself.
 *
 * These are inherited claims, not checked ones: a multiplexer server or a
 * background job can carry another pane's variables. Nothing here says the
 * location is still alive.
 */
export const readHostEnvWith = (
  legend: HostsLegendInput,
  env: Readonly<Record<string, string | undefined>>
): HostEnvResult => {
  // Windows resolves environment lookups without regard to case, so an own
  // property check alone would accept `tmux_pane` for `TMUX_PANE`.
  const names = new Set(Object.getOwnPropertyNames(env));
  const read = (name: string): string | undefined => {
    const raw = names.has(name) ? env[name] : undefined;
    return typeof raw === "string" ? raw.trim() || undefined : undefined;
  };
  const matches = legend.hosts.filter(({ markers }) =>
    markers.some((marker) =>
      typeof marker === "string"
        ? read(marker) !== undefined
        : read(marker.name) === marker.equals
    )
  );
  const hidden = new Set(matches.flatMap((host) => host.hides ?? []));
  const hosts: HostReading[] = [];
  for (const host of matches) {
    if (hidden.has(host.id)) {
      continue;
    }
    const fields: Record<string, string> = {};
    const sources: Record<string, string> = {};
    for (const field of legend.locationFields) {
      for (const name of host.fields[field] ?? []) {
        // Check the value as set: trimming first would hide a trailing line
        // break and accept the altered value.
        const raw = names.has(name) ? env[name] : undefined;
        if (typeof raw !== "string" || CONTROL_OR_LINE_BREAK.test(raw)) {
          continue;
        }
        const value = raw.trim();
        if (value.length > 0 && value.length <= MAX_VALUE) {
          fields[field] = value;
          sources[field] = name;
          break;
        }
      }
    }
    hosts.push({ fields, host: host.id, sources });
  }
  return { hosts };
};

export const plantedFor77Fault: number = "not a number";
