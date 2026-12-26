import {
  LINT_FACT_BRIEF_SCHEMA,
  LINT_PACKAGE_SUBJECTS,
  LintPolicyError,
  lintFacts,
  parseLintPackage,
  type LintFactBrief,
  type LintFactBriefRequest,
  type LintFactId,
} from "@skillset/schema";
import YAML from "yaml";

import { InputValidationError } from "./input-validation-error";
import { describeLintFact, describeLintFacts } from "./lint-fact-list";
import { PACKAGE_MANIFESTS } from "./lint-package-files";
import { markdownHeadings } from "./markdown-headings";

const NAMESPACE = "proposed";

const refuse = (message: string): never => {
  throw new InputValidationError(`skillset: lint brief: ${message}`);
};

/** Whether a new fact could have this name. It is also safe to print in a command, because it is only letters and digits. */
export const isLintFactName = (name: string): boolean => /^[a-z][A-Za-z0-9]*$/u.test(name);

/** What a rule can ask of a fact of each kind. */
const ANSWERS = {
  headings: (_name: string) => "`heading: <text>` finds a skill whose body has a heading with exactly that text",
  number: (name: string) => `\`fact: ${name}\` compares the count with a number`,
  text: (name: string) => `\`property: ${name}\` tests whether the text is there, or is one you give`,
} as const;

/** `codeBlockCount` as `code-block-count`, for a rule and a directory. */
const kebab = (name: string): string => name.replaceAll(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`);

/**
 * Say what to ask for when a rule needs a fact that Skillset does not
 * measure. The brief keeps the author's intent word for word, lists the facts
 * the subject does have, and proposes a package that fails to load for that
 * one reason, with the error it fails with. The error comes from reading the
 * proposed manifest with the code that reads every package.
 *
 * The brief is output only. It writes nothing, it is never read as a rule,
 * and it never offers another fact in place of the missing one.
 */
export function briefMissingLintFact(request: LintFactBriefRequest): LintFactBrief {
  const intent = request.intent.trim();
  if (intent === "") refuse("say what the rule should catch, in your own words");
  const subject = LINT_PACKAGE_SUBJECTS.find((known) => known === request.subject) ??
    refuse(`a rule in a package judges a ${LINT_PACKAGE_SUBJECTS.join(", a ").replace(/, a (\w+)$/u, ", or the $1")}; received ${JSON.stringify(request.subject)}`);
  const { kind, name } = request;
  if (kind !== "count" && kind !== "text") refuse(`a fact is a count or a text; received ${JSON.stringify(kind)}`);
  if (!isLintFactName(name)) refuse(`name the fact as the others are named, such as codeBlockCount; received ${JSON.stringify(name)}`);

  const requested = { kind, name };
  const shared = { intent, requested, schema: LINT_FACT_BRIEF_SCHEMA, subject, subjectFacts: describeLintFacts(subject) } as const;
  const id = `${subject}/${name}`;
  if (Object.hasOwn(lintFacts, id)) {
    const existing = describeLintFact(id as LintFactId);
    const has = `A ${subject} already has ${name}, which is ${existing.kind === "number" ? "a count" : existing.kind === "text" ? "a text" : "the list of headings"}: ${existing.meaning}`;
    if (existing.kind !== (kind === "count" ? "number" : "text")) {
      return {
        ...shared,
        existing,
        next: `Don't write the rule against ${name} as a stand-in. If another of the subject's facts answers it, use that one. If none does, ask for a new fact under a name of its own, because ${name} is taken: run skillset trial brief ${subject}/<new name> --kind ${kind} --reason "<what the rule should catch>", which gives the fixture and what an issue must say.`,
        reason: `${has} In a rule, ${ANSWERS[existing.kind](name)}. It can't answer this question, because it gives no ${kind === "count" ? "number to compare" : "text to test"}.`,
        status: "other-kind",
      };
    }
    return {
      ...shared,
      existing,
      next: `Write the rule with ${existing.readAs ?? "fact"}: ${name}${existing.phases.length === 1 ? "" : `, and ${existing.phases.map((phase) => `phase: ${phase}`).join(" or ")}`}. No request is needed.`,
      reason: has,
      status: "exists",
    };
  }

  const ruleId = `${NAMESPACE}/${kebab(name)}`;
  const directory = `proposals/${kebab(name)}`;
  const rule = kind === "count"
    ? {
        subject,
        when: { fact: name, gt: "max" },
        max: 0,
        message: intent,
        examples: [
          { name: "at the limit", facts: { [name]: 0 }, expect: "pass" },
          { name: "one over", facts: { [name]: 1 }, expect: "finding" },
        ],
      }
    : {
        subject,
        when: { property: name, present: false },
        message: intent,
        examples: [
          { name: "without the value", properties: { [name]: null }, expect: "finding" },
          { name: "with the value", properties: { [name]: "example" }, expect: "pass" },
        ],
      };
  const manifest = { version: 1, namespace: NAMESPACE, rules: { [ruleId]: rule } };
  const expectedError = errorOf(manifest) ??
    refuse(`the proposed rule for ${name} loads, so nothing is missing; check the name`);
  const manifestPath = `${directory}/${PACKAGE_MANIFESTS[1]}`;
  const draftPath = `${directory}/draft.yaml`;
  return {
    ...shared,
    evidence: [
      `What ${name} ${kind === "count" ? "counts" : "holds"}, in one sentence, and what one unit of it is.`,
      `The subject and the phase: a ${subject}, as authored (source), as rendered, or both. For a rendered value, say whether each target's copy can differ.`,
      `What the value is when there is nothing to ${kind === "count" ? "count: zero, or no value at all" : "hold: no value, never a blank text"}.`,
      "When the value can't be read, so that the rule reports itself incomplete and never passes the unit.",
      "One unit that should get a finding and a nearby one that should pass, as the two examples in the fixture. Replace their placeholder values with real ones.",
      "The error this brief expects, copied from the command, to show that the fixture fails for that reason alone.",
    ],
    fixture: {
      command: `skillset trial check ${directory}`,
      doneWhen: `If ${name} is measured both as authored and as rendered, add phase: source or phase: rendered beside it in the condition first, because a rule must then say which one it reads. After that, the package loads, both examples hold, and skillset trial ${draftPath} shows the finding on the unit that should get one.`,
      expectedError,
      files: [
        {
          path: manifestPath,
          text: `# A proposed fixture, not a rule in use. It can't load until Skillset measures ${name}.\n${YAML.stringify(manifest)}`,
        },
        {
          path: draftPath,
          text: `# Try this once the package loads.\n${YAML.stringify({ version: 1, packages: { [NAMESPACE]: "./" }, rules: { [ruleId]: "warning" } })}`,
        },
      ],
    },
    next: `Add the fixture files by hand, run the command to see the error, and open an issue in the Skillset repository with the files, the error, and the evidence. Until ${name} exists the rule can't be adopted. Don't write it against another fact as a stand-in.`,
    reason: `A ${subject} has no fact named ${name}. A condition reads only the facts that Skillset measures, and a rule can't compute one of its own or read a file.`,
    status: "missing",
  };
}

/** The error that reading the manifest stops with, or `undefined` when it loads. */
function errorOf(manifest: unknown): string | undefined {
  try {
    parseLintPackage(manifest, markdownHeadings, () => {});
    return undefined;
  } catch (error) {
    if (!(error instanceof LintPolicyError)) throw error;
    return error.message;
  }
}
