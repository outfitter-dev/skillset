import { expect, test } from "bun:test";

import { checkWorkbenchSourceContract } from "../index";

for (const content of [
  "codex:\n  defaults:\n    instructions: {}\n",
  "defaults:\n  codex:\n    instructions: {}\n",
]) {
  test(`Workbench diagnoses retired defaults in ${JSON.stringify(content)}`, () => {
    const diagnostics = checkWorkbenchSourceContract({
      content,
      kind: "workspace-config",
      path: "skillset.yaml",
    });
    expect(
      diagnostics.some(
        (item) =>
          item.message.includes("is retired; use") &&
          item.message.includes(".rules")
      )
    ).toBe(true);
    expect(
      checkWorkbenchSourceContract({
        content: content.replace("instructions:", "rules:"),
        kind: "workspace-config",
        path: "skillset.yaml",
      })
    ).toEqual([]);
  });
}
