import { expect, test } from "bun:test";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import {
  runSkillsetCommand,
  skillsetHookSpawn,
} from "../runtime-hooks/commands";

const processor = String.raw`C:\Program Files\Command Processor\cmd.exe`;
const windows = {
  cwd: String.raw`C:\absent-skillset-test\repo`,
  env: { ComSpec: processor, PATH: String.raw`C:\absent-skillset-test\bin` },
  platform: "win32" as const,
};

test("ComSpec is an executable path even when the command line is verbatim", () => {
  const spawn = skillsetHookSpawn(
    { argv: ["echo invoked>marker&rem"], kind: "shell" },
    ["with spaces"],
    windows
  );
  expect(spawn.cmd).toEqual([
    processor,
    "/d",
    "/s",
    "/c",
    '"echo invoked>marker&rem "with spaces""',
  ]);
  expect(spawn.windowsVerbatimArguments).toBe(true);
});

const args = ["--label=ok", "one,two", "a;b", "end"];

test("each batch argument survives cmd separators", () => {
  const shim = String.raw`C:\absent-skillset-test\fake runner.cmd`;
  const spawn = skillsetHookSpawn(
    { argv: [shim], kind: "argv" },
    args,
    windows
  );
  expect(spawn.cmd.at(-1)).toBe(`""${shim}" "--label=ok" "one,two" "a;b" end"`);
});

test.skipIf(process.platform !== "win32")(
  "a spaced command processor runs a batch shim with distinct arguments",
  async () => {
    const root = await createTestFixtureRoot("hook-windows-");
    const tools = path.join(root, "command tools");
    await mkdir(tools);
    const comSpec = path.join(tools, "cmd.exe");
    const system = process.env.SystemRoot ?? process.env.SYSTEMROOT;
    if (!system) {
      throw new Error("Windows test needs SystemRoot");
    }
    await copyFile(path.join(system, "System32", "cmd.exe"), comSpec);
    const shim = path.join(tools, "echo args.cmd");
    const marker = path.join(root, "received arguments.txt");
    await writeFile(
      shim,
      '@echo off\r\n>"%SKILLSET_TEST_MARKER%" echo [%~1][%~2][%~3][%~4][%~5]\r\nexit /b 0\r\n'
    );
    const code = await runSkillsetCommand(args, {
      allowFailure: false,
      env: {
        ComSpec: comSpec,
        SKILLSET_HOOK_COMMAND: `"${shim}"`,
        SKILLSET_TEST_MARKER: marker,
      },
      rootPath: root,
    });
    expect(code).toBe(0);
    const received = await readFile(marker, "utf-8");
    expect(received.trim()).toBe("[--label=ok][one,two][a;b][end][]");
  }
);
