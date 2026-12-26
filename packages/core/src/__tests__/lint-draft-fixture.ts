/** One workspace that the lint draft tests try drafts against. */

const skill = (name: string, body: string, description = `Use ${name}.`) =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;

/** A description of exactly `length` characters. */
export const describedIn = (length: number): string => "Use it when asked. ".repeat(40).slice(0, length - 1).trimEnd().padEnd(length - 1, "x") + ".";

/** The five skills that read the alpha partial. The last reaches it through another partial. */
export const ALPHA_READERS = ["a1", "a2", "a3", "a4", "a5"] as const;
/** The four skills that read the beta partial. */
export const BETA_READERS = ["b1", "b2", "b3", "b4"] as const;

export const pathOf = (name: string): string => `.skillset/skills/${name}/SKILL.md`;

const example = (name: string, marker: string, expect: string) =>
  `      - { name: ${name}, body: "## ${marker}\\n", expect: ${expect} }\n`;

const markerRule = (name: string, marker: string, extra = "") =>
  `  markers/${name}:\n    subject: skill\n    when: { heading: ${marker}, phase: rendered }\n    message: The skill carries the ${name} partial\n    examples:\n` +
  example("with the marker", marker, "finding") + example("without it", "Something Else", "pass") + extra;

export const PACKAGE = `version: 1\nnamespace: markers\nrules:\n${markerRule("alpha", "Alpha Marker")}${markerRule("beta", "Beta Marker")}`;

/** The same package with a second rule that is an error unless a policy says otherwise. */
export const STRICT_BETA_PACKAGE = PACKAGE.replace("  markers/beta:\n", "  markers/beta:\n    severity: error\n");

/** The same package with an example that says a skill with the marker passes. */
export const WRONG_PACKAGE = `version: 1\nnamespace: markers\nrules:\n${markerRule("alpha", "Alpha Marker")}${markerRule("beta", "Beta Marker", example("wrong on purpose", "Beta Marker", "pass"))}`;

export const POLICY = `# The team's policy.
version: 1
rules:
  # Evals come later.
  eval/skill-coverage: off   # not yet
  skill/body-lines: { max: 400 }

overrides:
  - files: [.skillset/skills/plain/]
    rules:
      skill/body-lines: off
`;

export const DRAFT = `version: 1
packages:
  markers: ../lint/markers
rules:
  skill/description-budget: { max: 300 }
  markers/alpha: warning
  markers/beta: error
`;

export const DRAFT_PATH = "drafts/tighten.yaml";
export const POLICY_PATH = "skillset.lint.yaml";
export const PACKAGE_PATH = "lint/markers/skillset.lint-package.yaml";

/**
 * Descriptions of 350, 420 and 520 characters, so a limit of 500 reports one
 * skill and a limit of 300 reports three. Two shared partials each carry a
 * heading no skill writes itself, so a rule that selects the heading in the
 * rendered body finds exactly the skills that include the partial.
 */
export const WORKSPACE: Readonly<Record<string, string>> = {
  "skillset.yaml": "compile:\n  targets: [claude, codex]\n",
  ".skillset/shared/alpha.md": "## Alpha Marker\n\nAlpha text.\n",
  ".skillset/shared/beta.md": "## Beta Marker\n\nBeta text.\n",
  ".skillset/shared/wrap.md": "Wrapped.\n\n{{> shared:alpha.md}}\n",
  ...Object.fromEntries(ALPHA_READERS.map((name) => [
    pathOf(name),
    skill(name, name === "a5" ? "{{> shared:wrap.md}}" : "{{> shared:alpha.md}}", name === "a1" ? describedIn(350) : undefined),
  ])),
  ...Object.fromEntries(BETA_READERS.map((name) => [
    pathOf(name),
    skill(name, "{{> shared:beta.md}}", name === "b1" ? describedIn(420) : undefined),
  ])),
  [pathOf("plain")]: skill("plain", "## Alpha Marker In Name Only\n\nBody.", describedIn(520)),
  [pathOf("short")]: skill("short", "Body."),
  [PACKAGE_PATH]: PACKAGE,
  [DRAFT_PATH]: DRAFT,
  [POLICY_PATH]: POLICY,
};

/** The same workspace with one skill that includes a file that doesn't exist, so nothing renders. */
export const UNRENDERABLE: Readonly<Record<string, string>> = {
  ...WORKSPACE,
  [pathOf("short")]: skill("short", "{{> shared:missing.md}}"),
};
