import { expect, test } from "bun:test";
import { selfInvocationArgv } from "../self-invocation";

test("a source run restarts through Bun with its entry module", () => {
  expect(selfInvocationArgv({ executable: "/usr/local/bin/bun", main: "/repo/apps/skillset/src/cli.ts" })).toEqual(["/usr/local/bin/bun", "/repo/apps/skillset/src/cli.ts"]);
});

test("a compiled binary restarts as the executable alone", () => {
  expect(selfInvocationArgv({ executable: "/opt/skillset/bin/skillset", main: "/$bunfs/root/skillset" })).toEqual(["/opt/skillset/bin/skillset"]);
  expect(selfInvocationArgv({ executable: "C:\\skillset\\skillset.exe", main: "B:\\~BUN\\root\\skillset.exe" })).toEqual(["C:\\skillset\\skillset.exe"]);
  expect(selfInvocationArgv({ executable: "C:\\skillset\\skillset.exe", main: "B:/~BUN/root/skillset.exe" })).toEqual(["C:\\skillset\\skillset.exe"]);
});

test("the default runtime describes the current process", () => {
  expect(selfInvocationArgv()).toEqual([process.execPath, Bun.main]);
});
