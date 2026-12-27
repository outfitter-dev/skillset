import { policyRules, type LintFinding } from "@skillset/schema";

/**
 * Findings by what they are about, so that two reports about different content
 * can be compared. The same rule about the same units is the same finding,
 * wherever its file is and whatever it measured. A rule with a limit and a rule
 * of a package each say one thing about a unit, so their findings also stay the
 * same when other targets are over than before. Any other finding is known by
 * its targets too, and one that measures nothing by its message, such as which
 * link is missing. Findings that still look the same are told apart by order.
 */
export function findingsByIdentity(findings: readonly LintFinding[]): ReadonlyMap<string, LintFinding> {
  const known = new Map<string, LintFinding>();
  for (const finding of findings) {
    const { actual, code, featureId, message, owners, ruleId, targets } = finding;
    const said = saysOneThing(finding) ? [] : [featureId ?? null, targets ?? null, actual === undefined ? message : null];
    const identity = [ruleId, code, owners, ...said];
    let copy = 0;
    while (known.has(JSON.stringify([...identity, copy]))) copy += 1;
    known.set(JSON.stringify([...identity, copy]), finding);
  }
  return known;
}

/** A package rule has its own id as its code, and isn't one that Skillset has. */
const saysOneThing = ({ code, ruleId, threshold }: LintFinding): boolean =>
  threshold !== undefined || (code === ruleId && !Object.hasOwn(policyRules, ruleId));
