import { expect, test } from "bun:test";
import nodePath from "node:path";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { buildSkillsetResult, verifySkillsetResult } from "../build";
import { SkillsetRenderResultError } from "../render-result";

const { join } = nodePath;
const path = "plugins/demo/hooks/hooks.json";
const fixture = async (
  policy: string,
  targets = "claude, codex",
  match = "logout"
) => {
  const root = await createTestFixtureRoot("skillset-shared-hook-");
  const plugin = join(root, ".skillset/plugins/demo");
  await Bun.write(
    join(root, "skillset.yaml"),
    `compile:\n  targets: [${targets}]\n  unsupportedDestination: ${policy}\n`
  );
  await Bun.write(
    join(plugin, "skillset.yaml"),
    "skillset:\n  name: demo\nhooks:\n  SessionStart: [start]\n  SessionEnd: [end]\n"
  );
  await Bun.write(
    join(plugin, "hooks/start.json"),
    JSON.stringify({ events: ["SessionStart"], run: { command: "echo start" } })
  );
  await Bun.write(
    join(plugin, "hooks/end.json"),
    JSON.stringify({
      events: ["SessionEnd"],
      match,
      run: { command: "echo end" },
    })
  );
  return root;
};

test.each(["warn", "skip", "force"])(
  "%s keeps one shared hook file and records the unreachable Codex matcher",
  async (policy) => {
    const root = await fixture(policy);
    const build = await buildSkillsetResult(root);
    expect(build.data.filter((file) => file.path === path)).toHaveLength(1);
    expect(await Bun.file(join(root, path)).json()).toEqual({
      hooks: {
        SessionEnd: [
          {
            hooks: [{ command: "echo end", type: "command" }],
            matcher: "logout",
          },
        ],
        SessionStart: [{ hooks: [{ command: "echo start", type: "command" }] }],
      },
    });
    const unsupported = expect.objectContaining({
      destination: "hooks",
      featureId: "adaptive-hooks",
      policy: `unsupported:${policy}`,
      reason: expect.stringContaining('matcher "logout"'),
      status: "unsupported",
      target: "codex",
    });
    expect(build.renderResults).toContainEqual(unsupported);
    const verified = await verifySkillsetResult(root);
    expect(verified.renderResults).toContainEqual(unsupported);
    const lock = await Bun.file(join(root, "plugins/skillset.lock")).json();
    expect(lock.renderResults).toContainEqual(unsupported);
  }
);

test("the strict policy blocks the shared package before writing", async () => {
  const root = await fixture("error");
  await expect(buildSkillsetResult(root)).rejects.toBeInstanceOf(
    SkillsetRenderResultError
  );
  expect(await Bun.file(join(root, path)).exists()).toBe(false);
});

test.each([
  ["codex", "logout"],
  ["claude, codex", "unreachable"],
])("omits a matcher with no live destination in %s", async (targets, match) => {
  const root = await fixture("warn", targets, match);
  await buildSkillsetResult(root);
  expect(await Bun.file(join(root, path)).json()).toEqual({
    hooks: {
      SessionStart: [{ hooks: [{ command: "echo start", type: "command" }] }],
    },
  });
});

test("a peer with plugin output disabled cannot keep an unreachable matcher", async () => {
  const root = await fixture("warn");
  await Bun.write(
    join(root, "skillset.yaml"),
    "compile:\n  targets: [claude, codex]\n  unsupportedDestination: warn\nclaude:\n  plugins: false\n"
  );
  await buildSkillsetResult(root);
  const file = await Bun.file(join(root, path)).json();
  expect(file.hooks).not.toHaveProperty("SessionEnd");
});

test("a dead matcher alone cannot create a plugin hook file", async () => {
  const root = await fixture("warn", "codex");
  await Bun.write(
    join(root, ".skillset/plugins/demo/skillset.yaml"),
    "skillset:\n  name: demo\nhooks:\n  SessionEnd: [end]\n"
  );
  const build = await buildSkillsetResult(root);
  expect(build.renderResults).toContainEqual(
    expect.objectContaining({
      featureId: "adaptive-hooks",
      status: "unsupported",
      target: "codex",
    })
  );
  expect(await Bun.file(join(root, path)).exists()).toBe(false);
});

test.each([
  { label: "explicit provider scope", override: { providers: ["claude"] } },
  {
    label: "different commands",
    override: { codex: { run: { command: "echo different" } } },
  },
  { label: "different matchers", override: { codex: { match: "other" } } },
])("preserves shared path conflicts for $label", async ({ override }) => {
  const root = await fixture("warn");
  await Bun.write(
    join(root, ".skillset/plugins/demo/hooks/end.json"),
    JSON.stringify({
      events: ["SessionEnd"],
      match: "logout",
      run: { command: "echo end" },
      ...override,
    })
  );
  await expect(buildSkillsetResult(root)).rejects.toThrow(
    "conflicting writers"
  );
});

test("shared script hooks retain ordered attachment matchers and one copy of the script", async () => {
  const root = await fixture("warn");
  const plugin = join(root, ".skillset/plugins/demo");
  await Bun.write(
    join(plugin, "skillset.yaml"),
    "skillset:\n  name: demo\nhooks:\n  SessionEnd:\n    - hook: close\n      match: logout\n    - hook: close\n      match: other\n"
  );
  await Bun.write(
    join(plugin, "hooks/close/hook.json"),
    JSON.stringify({ events: ["SessionEnd"], run: { script: "./close.sh" } })
  );
  const script = "#!/bin/sh\necho closing\n";
  await Bun.write(join(plugin, "hooks/close/close.sh"), script);
  const build = await buildSkillsetResult(root);
  const file = await Bun.file(join(root, path)).json();
  expect(file.hooks.SessionEnd).toEqual([
    expect.objectContaining({ matcher: "logout" }),
    expect.objectContaining({ matcher: "other" }),
  ]);
  const scriptPath = "plugins/demo/hooks/close/close.sh";
  expect(
    build.data.filter((output) => output.path === scriptPath)
  ).toHaveLength(1);
  expect(await Bun.file(join(root, scriptPath)).text()).toBe(script);
});
