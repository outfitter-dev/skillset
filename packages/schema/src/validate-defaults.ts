import { DEFAULT_SURFACES, TARGET_NAMES } from "./contracts";
import { isSchemaRecord } from "./json";
import { RETIRED_RULE_DEFAULTS_SURFACE } from "./retired-vocabulary";
import type {
  SchemaJsonRecord,
  SkillsetSchemaDiagnostic,
  SkillsetSchemaValidationResult,
} from "./types";
import { formatList } from "./value-contracts";

const surfaces = new Set<string>(DEFAULT_SURFACES);
const targets = new Set<string>(TARGET_NAMES);

const diagnostic = (
  path: string,
  code: string,
  message: string
): SkillsetSchemaDiagnostic => ({
  code: `schema/defaults/${code}`,
  message,
  path,
});

/** Validate surface names while leaving each value to its feature owner. */
export const validateDefaultSurfaces = (
  value: unknown,
  path = "$"
): SkillsetSchemaValidationResult => {
  const diagnostics: SkillsetSchemaDiagnostic[] = [];
  if (value === undefined) {
    return { diagnostics, ok: true };
  }
  if (isSchemaRecord(value)) {
    for (const key of Object.keys(value)) {
      if (key === RETIRED_RULE_DEFAULTS_SURFACE) {
        diagnostics.push(
          diagnostic(
            `${path}.${key}`,
            "retired-surface",
            `${path}.${key} is retired; use ${path}.rules`
          )
        );
      } else if (surfaces.has(key)) {
        continue;
      } else {
        diagnostics.push(
          diagnostic(
            `${path}.${key}`,
            "surface",
            `unsupported defaults surface ${JSON.stringify(key)} in ${path}; expected ${formatList(DEFAULT_SURFACES)}`
          )
        );
      }
    }
  } else {
    diagnostics.push(
      diagnostic(path, "type", `expected ${path} to be an object`)
    );
  }
  return { diagnostics, ok: diagnostics.length === 0 };
};

/** Validate both supported config spellings against the shared vocabulary. */
export const validateConfigDefaults = (
  record: SchemaJsonRecord,
  path: string
): readonly SkillsetSchemaDiagnostic[] => {
  const diagnostics: SkillsetSchemaDiagnostic[] = [];
  const { defaults } = record;
  if (defaults !== undefined) {
    const defaultsPath = `${path}.defaults`;
    if (isSchemaRecord(defaults)) {
      for (const [target, value] of Object.entries(defaults)) {
        if (targets.has(target)) {
          diagnostics.push(
            ...validateDefaultSurfaces(value, `${defaultsPath}.${target}`)
              .diagnostics
          );
        } else {
          diagnostics.push(
            diagnostic(
              `${defaultsPath}.${target}`,
              "target",
              `unsupported target ${JSON.stringify(target)} in ${defaultsPath}; expected ${formatList(TARGET_NAMES)}`
            )
          );
        }
      }
    } else {
      diagnostics.push(
        diagnostic(
          defaultsPath,
          "type",
          `expected ${defaultsPath} to be an object`
        )
      );
    }
  }
  for (const target of TARGET_NAMES) {
    const options = record[target];
    if (isSchemaRecord(options)) {
      diagnostics.push(
        ...validateDefaultSurfaces(
          options.defaults,
          `${path}.${target}.defaults`
        ).diagnostics
      );
    }
  }
  return diagnostics;
};
