import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { ACTION_KINDS, type ActionKind, type Evidence, type Scenario, type Trace } from "../../behavior-traces/contract";
import { createFakeActionHost, type FakeActionHost } from "../../behavior-traces/host";
import { parseScenario, parseTrace } from "../../behavior-traces/parse";

export const FIXTURE = path.join(import.meta.dir, "../../behavior-traces/fixture");

export const fixturePath = (...parts: readonly string[]) => path.join(FIXTURE, ...parts);

async function json(file: string): Promise<unknown> {
  const value: unknown = JSON.parse(await readFile(file, "utf8"));
  return value;
}

export async function loadScenario(id: string): Promise<Scenario> {
  return parseScenario(await json(fixturePath(id, "scenario.json")), id);
}

export async function loadTrace(scenario: string, id: string): Promise<Trace> {
  return parseTrace(await json(fixturePath(scenario, `${id}.trace.json`)), id);
}

export interface FixtureFiles {
  readonly scenario: string;
  readonly traces: readonly string[];
}

/** Every scenario directory of the fixture with the ids of its traces. */
export async function fixtureFiles(): Promise<readonly FixtureFiles[]> {
  const entries = await readdir(FIXTURE, { withFileTypes: true });
  const directories = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  return Promise.all(directories.map(async (scenario) => {
    const files = await readdir(fixturePath(scenario));
    return { scenario, traces: files.filter((file) => file.endsWith(".trace.json")).map((file) => file.slice(0, -".trace.json".length)).sort() };
  }));
}

export const SIMULATED: Evidence = { kind: "simulation", producer: "a test script" };

export interface Script {
  readonly evidence?: Evidence;
  readonly id?: string;
  readonly records?: readonly ActionKind[];
  readonly scenario: string;
}

/** Script a trace through the fake action host and read it back through the parser, as a file would be. */
export function scripted({ evidence = SIMULATED, id = "scripted", records = ACTION_KINDS, scenario }: Script, play: (host: FakeActionHost) => void): Trace {
  const host = createFakeActionHost({ evidence, id, records, scenario });
  play(host);
  return parseTrace(host.trace(), id);
}

/** A scenario written inline, read through the parser. */
export function scenarioOf(value: Readonly<Record<string, unknown>>): Scenario {
  return parseScenario({ schema: "behavior-scenario@1", title: "An invented scenario", ...value }, "inline");
}

export const said = (id: string, rest: Readonly<Record<string, unknown>> = {}) => ({ id, says: "An invented line.", session: "main", ...rest });
export const arrived = (id: string, rest: { readonly grants?: readonly string[]; readonly holds?: readonly string[]; readonly session?: string; readonly signals?: readonly string[] } = {}) =>
  ({ grants: [], holds: [], id, session: "main", signals: [], ...rest });
