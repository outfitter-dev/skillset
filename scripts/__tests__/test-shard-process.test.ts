import { expect, test } from "bun:test";
import { join } from "node:path";

import { createTestFixtureRoot } from "../test-helpers/fixture-root";
import { expectProcessGone } from "../test-helpers/process";
import { waitForPids } from "../test-helpers/wait";
import { runAllOrAbort, runProcess } from "../test-shard-process";

test("SET-608: a timed-out shard and its descendant cannot remain active", async () => {
  if (process.platform === "win32") return;
  const root = await createTestFixtureRoot("skillset-shard-timeout-");
  const log = join(root, "timeout.log");
  const result = await runProcess(
    process.execPath,
    [
      "-e",
      "const child=Bun.spawn({cmd:[process.execPath,'-e','await Bun.sleep(30000)'],stdout:'ignore',stderr:'ignore'});console.log(child.pid);await Bun.sleep(30000)",
    ],
    root,
    process.env,
    log,
    2_000,
    new AbortController().signal
  );
  expect(result.timedOut).toBeTrue();
  expect(result.exitCode).not.toBe(0);
  await expectProcessGone(await waitForPid(log));
});

test("SET-608: cancellation terminates a running shard process group", async () => {
  if (process.platform === "win32") return;
  const root = await createTestFixtureRoot("skillset-shard-cancel-");
  const log = join(root, "cancel.log");
  const controller = new AbortController();
  const running = runProcess(
    process.execPath,
    [
      "-e",
      "const child=Bun.spawn({cmd:[process.execPath,'-e','await Bun.sleep(30000)'],stdout:'ignore',stderr:'ignore'});console.log(child.pid);await Bun.sleep(30000)",
    ],
    root,
    process.env,
    log,
    30_000,
    controller.signal
  );
  const { pid } = await cancelWhenReady(log, controller, running);
  await expectProcessGone(pid);
});

test("SET-608: leader exit does not spare a descendant ignoring SIGTERM", async () => {
  if (process.platform === "win32") return;
  const root = await createTestFixtureRoot("skillset-shard-stubborn-");
  const log = join(root, "stubborn.log");
  const ready = join(root, "descendant-ready");
  const controller = new AbortController();
  const running = runProcess(
    process.execPath,
    [
      "-e",
      `const fs=require('node:fs');const marker=${JSON.stringify(ready)};const child=Bun.spawn({cmd:[process.execPath,'-e',"process.on('SIGTERM',()=>{});require('node:fs').writeFileSync(process.argv[1],'ready');await Bun.sleep(30000)",marker],stdout:'ignore',stderr:'ignore'});while(!fs.existsSync(marker))await Bun.sleep(10);console.log(child.pid);await Bun.sleep(30000)`,
    ],
    root,
    process.env,
    log,
    30_000,
    controller.signal
  );
  const { pid, elapsed } = await cancelWhenReady(log, controller, running);
  expect(elapsed).toBeGreaterThanOrEqual(2000);
  await expectProcessGone(pid);
});

test("SET-667: a rejected shard launch terminates its running siblings first", async () => {
  if (process.platform === "win32") return;
  const root = await createTestFixtureRoot("skillset-shard-reject-");
  const log = join(root, "sibling.log");
  const controller = new AbortController();
  const run = runAllOrAbort(controller, [
    () =>
      runProcess(
        process.execPath,
        [
          "-e",
          // Ignoring SIGTERM forces the SIGKILL escalation, so the group only
          // dies ~2s after the abort: an unawaited abort would return first.
          "process.on('SIGTERM',()=>{});console.log(process.pid);await Bun.sleep(30000)",
        ],
        root,
        process.env,
        log,
        30_000,
        controller.signal
      ),
    async () => {
      await waitForPid(log);
      return runProcess(
        join(root, "missing-shard-binary"),
        [],
        root,
        process.env,
        join(root, "missing.log"),
        30_000,
        controller.signal
      );
    },
  ]);
  await expect(run).rejects.toThrow();
  const pid = await waitForPid(log);
  expectGroupGone(pid);
  expect(controller.signal.aborted).toBeTrue();
});

async function waitForPid(path: string): Promise<number> {
  const [pid] = await waitForPids(path, 1, "shard PID", { timeoutMs: 5_000 });
  if (pid === undefined) throw new Error("missing shard PID");
  return pid;
}

// The stubborn child prints its PID only after installing its signal handler.
// Start the escalation clock at cancellation, independent of startup latency.
async function cancelWhenReady(
  log: string,
  controller: AbortController,
  running: ReturnType<typeof runProcess>
) {
  try {
    const pid = await waitForPid(log);
    const started = performance.now();
    controller.abort("SIGTERM");
    const result = await running;
    expect(result.timedOut).toBeFalse();
    expect(result.signal).toBe("SIGTERM");
    return { pid, elapsed: performance.now() - started };
  } finally {
    if (!controller.signal.aborted) {
      controller.abort("SIGTERM");
      await running;
    }
  }
}

/** No grace period: the group must already be gone when the run settles. */
function expectGroupGone(pgid: number): void {
  try {
    process.kill(-pgid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return;
    throw error;
  }
  throw new Error(`process group ${pgid} outlived the rejected shard run`);
}
