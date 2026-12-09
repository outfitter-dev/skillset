import { check, type CheckResult, type Env, type Result } from "@skillset/env";

const env: Env = process.env;
const result: Result<CheckResult> = check(process.cwd(), env);
if (result.ok) {
  const refusals: readonly string[] = result.value.report.refusals;
  console.log(refusals.length);
}
