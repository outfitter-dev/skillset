import type { LintPolicy } from "@skillset/schema";

export const policy = {
  extends: ["strict", "./policies/team.yaml"],
  overrides: [
    {
      exclude: ["./.skillset/plugins/p-3/"],
      files: ["./.skillset/plugins/"],
      rules: { "plugin/skill-count": { max: 30 } },
    },
  ],
  rules: { "workspace/plugin-count": { max: 30 } },
  version: 1,
} satisfies LintPolicy;

// Keep the literal JSON intact when formatters rewrite the fixture module.
export const source = `import type { LintPolicy } from "@skillset/schema";

export default ${JSON.stringify(policy, null, 2)} satisfies LintPolicy;`;
