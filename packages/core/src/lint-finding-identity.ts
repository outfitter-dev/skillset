import type { LintFinding } from "@skillset/schema";

/**
 * Findings by what they are about, so that two reports about different content
 * can be compared. The same rule about the same units is the same finding,
 * wherever its file is and whatever it measured. A finding that measures
 * nothing is known by its message too, such as which link is missing. Findings
 * that still look the same are told apart by their order.
 */
export function findingsByIdentity(findings: readonly LintFinding[]): ReadonlyMap<string, LintFinding> {
  const known = new Map<string, LintFinding>();
  for (const finding of findings) {
    const { actual, code, featureId, message, owners, ruleId, targets } = finding;
    const identity = [ruleId, code, owners, featureId ?? null, targets ?? null, actual === undefined ? message : null];
    let copy = 0;
    while (known.has(JSON.stringify([...identity, copy]))) copy += 1;
    known.set(JSON.stringify([...identity, copy]), finding);
  }
  return known;
}
