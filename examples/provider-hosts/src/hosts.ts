import type { HostLocationField } from "../../../packages/registry-data/src/hosts";
import { hostFacts, hostLocationFields } from "../../../packages/registry-data/src/hosts";

export type HostEnvironment = Readonly<Record<string, string | undefined>>;

export interface HostLocation {
  readonly host: string;
  readonly fields: Readonly<Partial<Record<HostLocationField, string>>>;
}

function readEnv(env: HostEnvironment, name: string): string | undefined {
  return Object.hasOwn(env, name) ? env[name]?.trim() || undefined : undefined;
}

/** Resolve inherited environment claims in catalog order. Location liveness is unchecked. */
export function resolveHosts(env: HostEnvironment): readonly HostLocation[] {
  const matches = hostFacts.filter(({ markers }) =>
    markers.some((marker) =>
      typeof marker === "string"
        ? readEnv(env, marker) !== undefined
        : readEnv(env, marker.name) === marker.equals
    )
  );
  const hidden = new Set(matches.flatMap((host) => host.hides ?? []));
  return matches
    .filter((host) => !hidden.has(host.id))
    .map((host) => {
      const fields: Partial<Record<HostLocationField, string>> = {};
      for (const field of hostLocationFields) {
        const names = host.fields[field];
        if (names === undefined) {
          continue;
        }
        for (const name of typeof names === "string" ? [names] : names) {
          const value = readEnv(env, name);
          if (value !== undefined) {
            fields[field] = value;
            break;
          }
        }
      }
      return { host: host.id, fields };
    });
}
