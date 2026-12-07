import { expect, test } from "bun:test";
import { copyFile, mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";

import {
  buildLegend,
  legendDir,
  legendJsonFiles,
  legendReaderSources,
  legendSource,
} from "../build-legend";
import { createTestFixtureRoot } from "../test-helpers/fixture-root";

const root = path.join(import.meta.dir, "../..");

// Qualification builds from a staged tree holding only these declared inputs.
test("the legend builds from its declared inputs alone", async () => {
  const staged = await createTestFixtureRoot("legend-staged-build-");
  try {
    const inputs = [
      "LICENSE",
      ...legendJsonFiles.map((name) => path.join(legendSource, name)),
      ...legendReaderSources.map((name) => path.join(legendDir, name)),
    ];
    for (const input of inputs) {
      await mkdir(path.dirname(path.join(staged, input)), { recursive: true });
      await copyFile(path.join(root, input), path.join(staged, input));
    }
    await buildLegend(staged);
    const dist = path.join(staged, legendDir, "dist");
    const { readHookPayload } = await import(path.join(dist, "hooks.js"));
    expect(
      readHookPayload("claude", { hook_event_name: "Stop", session_id: "c1" })
        .fields.conversationId.value
    ).toBe("c1");
    expect(await readFile(path.join(dist, "hooks.d.ts"), "utf-8")).toContain(
      "export declare const readHookPayload"
    );
    const { readSessionEnv } = await import(path.join(dist, "sessions.js"));
    expect(
      readSessionEnv({ CLAUDE_CODE_SESSION_ID: "c1" }).providers.claude.vars
        .CLAUDE_CODE_SESSION_ID.value
    ).toBe("c1");
    const { readHostEnv } = await import(path.join(dist, "hosts.js"));
    expect(readHostEnv({ TMUX_PANE: "%1" }).hosts[0].fields.pane).toBe("%1");
    const { placements } = await import(path.join(dist, "placements.js"));
    expect(placements.providers.codex.pluginParity.events.parity).toBe("same");
    const { worktrees } = await import(path.join(dist, "worktrees.js"));
    expect(worktrees.providers.claude.capabilities["share.copy"].activatingSurface).toBe(".worktreeinclude");
    const { codex } = await import(path.join(dist, "index.js"));
    expect(codex.target).toBe("codex");
    expect(codex.envVars.CODEX_THREAD_ID.role).toBe("thread-id");
  } finally {
    await rm(staged, { force: true, recursive: true });
  }
});
