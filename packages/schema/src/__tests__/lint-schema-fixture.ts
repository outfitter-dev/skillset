import Ajv2020 from "ajv/dist/2020";

import { lintPackageContract, lintPolicyContract } from "../contracts";
import type { SchemaJsonRecord } from "../types";

const compile = (schema: SchemaJsonRecord) => {
  const validate = new Ajv2020({ strict: false }).compile(schema);
  // A key that a test sets to undefined is one the file doesn't have.
  return (value: unknown): boolean => validate(JSON.parse(JSON.stringify(value)));
};

export const policySchemaAccepts = compile(lintPolicyContract.schema);
export const packageSchemaAccepts = compile(lintPackageContract.schema);
/** Checks one condition on its own, as a rule for `subject` would. */
export const whenSchemaAccepts = Object.fromEntries((["plugin", "skill", "workspace"] as const).map((subject) =>
  [subject, compile({ $defs: lintPackageContract.schema.$defs, $ref: `#/$defs/${subject}When` })]
)) as Readonly<Record<"plugin" | "skill" | "workspace", (value: unknown) => boolean>>;
