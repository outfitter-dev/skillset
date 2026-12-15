import type { LintPolicy } from "@skillset/schema";

export const policy = {
  preset: "strict",
  rules: {
    "plugin/skill-count": { max: 30 },
    "workspace/plugin-count": { max: 30 },
  },
  version: 1,
} satisfies LintPolicy;

// Keep the literal JSON intact when formatters rewrite the fixture module.
export const source = `import type { LintPolicy } from "@skillset/schema";

export default ${JSON.stringify(policy, null, 2)} satisfies LintPolicy;`;
