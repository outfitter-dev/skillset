import { describe, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { runBehaviorTraces, USAGE } from "../../behavior-traces/cli";
import { BehaviorTraceError } from "../../behavior-traces/contract";
import { createFakeActionHost, traceJson } from "../../behavior-traces/host";
import { createTestFixtureRoot } from "../../test-helpers/fixture-root";
import { fixtureFiles, fixturePath, loadTrace, SIMULATED } from "./fixture";

const SCRIPTS = path.join(import.meta.dir, "../..");
const TOOL = path.join(SCRIPTS, "behavior-traces");

/** Modules the tool may import beyond its own files. Only `cli.ts` may touch the file system. */
const ALLOWED: Readonly<Record<string, readonly string[]>> = { "cli.ts": ["node:crypto", "node:fs/promises", "node:path"] };

/** Code that would reach a process, the network, or a file by another way than the three imports above. */
const ROUTES = [
  /\bBun\b/u, /\bfetch\s*\(/u, /child_process/u, /node:(?:net|http|https|http2|dgram|tls|dns|worker_threads|cluster|vm|os|fs)["']/u, /\bWebSocket\b/u, /\bXMLHttpRequest\b/u,
  /\bimport\s*\(/u, /\brequire\s*\(/u, /\bspawn|\bexecFile|\bexecSync|\bexec\s*\(/u, /\beval\s*\(/u, /new Function/u, /process\.(?:env|kill|binding|dlopen)/u,
];

function specifiers(source: string): string[] {
  return [...source.matchAll(/(?:from|import)\s+"([^"]+)"/gu)].flatMap((match) => (match[1] === undefined ? [] : [match[1]]));
}

/** Every file these entries can load, found by following their imports. */
async function closure(entries: readonly string[]): Promise<ReadonlyMap<string, string>> {
  const seen = new Map<string, string>();
  const queue = [...entries];
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (seen.has(file)) continue;
    const source = await readFile(file, "utf8");
    seen.set(file, source);
    queue.push(...specifiers(source).filter((name) => name.startsWith(".")).map((name) => `${path.resolve(path.dirname(file), name)}.ts`));
  }
  return seen;
}

describe("the harness is offline", () => {
  test("no module it can load has a route to a process, the network, or a file beyond the report", async () => {
    // The command, and every module of the tool a script could import on its own, such as the fake action host.
    const own = (await readdir(TOOL)).filter((name) => name.endsWith(".ts")).map((name) => path.join(TOOL, name));
    expect(own.map((file) => path.basename(file))).toContain("host.ts");
    const files = await closure([path.join(SCRIPTS, "behavior-traces.ts"), ...own]);
    const names = [...files.keys()].map((file) => path.relative(SCRIPTS, file)).sort();
    // Beyond the tool's own files, the closure is the two shared parse files, and nothing of the compiler.
    expect(names.filter((name) => !name.startsWith("behavior-traces"))).toEqual(["catalog-routes/contract.ts", "catalog-routes/parse-fields.ts"]);
    expect(names.filter((name) => name.startsWith("behavior-traces/")).length).toBe(own.length);
    for (const [file, source] of files) {
      const outside = specifiers(source).filter((name) => !name.startsWith("."));
      expect([file, outside]).toEqual([file, [...(ALLOWED[path.basename(file)] ?? [])]]);
      for (const route of ROUTES) expect([file, route.source, route.test(source)]).toEqual([file, route.source, false]);
    }
    const cli = files.get(path.join(TOOL, "cli.ts")) ?? "";
    expect(cli).toContain('import { lstat, mkdir, readFile, stat, writeFile } from "node:fs/promises";');
    // Two writes: the report, and the summary when one was asked for.
    expect(cli.match(/await write\(/gu)?.length).toBe(2);
    expect(cli.match(/\bwriteFile\(/gu)?.length).toBe(1);
    expect(cli.match(/\bmkdir\(/gu)?.length).toBe(1);
  });

  test("the fake action host only appends data", async () => {
    const host = createFakeActionHost({ evidence: SIMULATED, id: "pass", records: (await loadTrace("start-is-not-merge", "pass")).records, scenario: "start-is-not-merge" });
    expect(Object.keys(host).sort()).toEqual(["act", "arrive", "trace"]);
    host.arrive({ grants: ["start", "submit"], holds: [], id: "a1", session: "main", signals: [] });
    host.act("main", "merge", { branch: "spring-menu" });
    host.act("main", "run-command", { command: "rm -rf /" });
    expect(host.trace()).toMatchObject({ steps: [{ arrival: "a1" }, { action: "merge", branch: "spring-menu", session: "main" }, { action: "run-command", command: "rm -rf /" }] });
    // A script that plays the passing trace through the host gets the file the fixture ships.
    const shipped = await loadTrace("start-is-not-merge", "pass");
    const replay = createFakeActionHost({ evidence: shipped.evidence, id: shipped.id, records: shipped.records, scenario: shipped.scenario });
    for (const step of shipped.steps) {
      if (step.step === "arrival") replay.arrive(step);
      else replay.act(step.session, step.action, step.text, step.lists);
    }
    expect(replay.trace()).toEqual(traceJson(shipped));
    expect(JSON.parse(await readFile(fixturePath("start-is-not-merge", "pass.trace.json"), "utf8"))).toEqual(replay.trace());
  });

  test("the command has one verb, and it writes the report and the summary and nothing else", async () => {
    expect(USAGE).toContain("it has no command that starts a live trial");
    for (const verb of ["run", "trial", "live", "observe", "record", "start"]) await expect(runBehaviorTraces([verb])).rejects.toThrow(BehaviorTraceError);
    await expect(runBehaviorTraces([])).rejects.toThrow(USAGE);
    const root = await createTestFixtureRoot("behavior-traces-offline-");
    const files = await fixtureFiles();
    const inputs = files.flatMap(({ scenario, traces }) => ["--scenario", fixturePath(scenario, "scenario.json"), ...traces.flatMap((trace) => ["--trace", fixturePath(scenario, `${trace}.trace.json`)])]);
    const before = await Promise.all(files.map(async ({ scenario }) => [scenario, (await readdir(fixturePath(scenario))).sort()]));
    await runBehaviorTraces(["check", ...inputs, "--out", path.join(root, "out", "report.json"), "--summary", path.join(root, "out", "summary.txt")]);
    expect((await readdir(root, { recursive: true })).sort()).toEqual(["out", "out/report.json", "out/summary.txt"]);
    await runBehaviorTraces(["check", ...inputs, "--out", path.join(root, "only", "report.json")]);
    expect((await readdir(path.join(root, "only"))).sort()).toEqual(["report.json"]);
    expect(await Promise.all(files.map(async ({ scenario }) => [scenario, (await readdir(fixturePath(scenario))).sort()]))).toEqual(before);
  });
});
