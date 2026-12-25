// Intentionally separate from the native inspection dependency graph.
import { pathToFileURL } from "node:url";

import { policyRules, parseLintPolicy } from "@skillset/schema";

const [flag, file] = process.argv.slice(2);
if (flag !== "--trust-code" || !file) {
  throw new Error("Pass --trust-code <file> to execute author code");
}
const { default: policy } = await import(pathToFileURL(file).href);
console.log(JSON.stringify(parseLintPolicy(policy, policyRules)));
