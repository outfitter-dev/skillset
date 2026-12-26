import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { parseJson } from "../catalog-routes/parse-fields";
import { BehaviorTraceError } from "./contract";
import { parseScenario, parseTrace } from "./parse";
import { own } from "./parse-steps";
import { buildReport, renderReport, type InputFile } from "./report";

export const USAGE = `usage: bun scripts/behavior-traces.ts check --scenario <file>... --trace <file>... --out <report> [--summary <file>]

Offline. The command reads the scenario and trace files and writes the report.
It runs no action a trace names, and it has no command that starts a live trial.`;

const FLAGS = ["scenario", "trace", "out", "summary"];

type Flags = ReadonlyMap<string, readonly string[]>;

function parseFlags(args: readonly string[]): Flags {
  const flags = new Map<string, string[]>();
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index] ?? "";
    const value = args[index + 1];
    if (!name.startsWith("--") || !FLAGS.includes(name.slice(2))) throw new BehaviorTraceError(`behavior-traces: unknown flag \`${name}\`\n${USAGE}`);
    if (value === undefined) throw new BehaviorTraceError(`behavior-traces: \`${name}\` needs a value`);
    flags.set(name.slice(2), [...(flags.get(name.slice(2)) ?? []), value]);
  }
  return flags;
}

function once(flags: Flags, name: string): string | undefined {
  const values = flags.get(name) ?? [];
  if (values.length > 1) throw new BehaviorTraceError(`behavior-traces: give \`--${name}\` once`);
  return values[0];
}

async function read<Value>(file: string, kind: InputFile["kind"], parse: (value: unknown, label: string) => Value): Promise<{ readonly input: InputFile; readonly value: Value }> {
  const bytes = await readFile(file).catch((error: unknown) => {
    throw new BehaviorTraceError(`behavior-traces: cannot read \`${file}\`: ${error instanceof Error ? error.message : String(error)}`);
  });
  const value = parse(own(() => parseJson(bytes.toString("utf8"), file)), file);
  return { input: { file: path.basename(file), kind, sha256: createHash("sha256").update(bytes).digest("hex") }, value };
}

async function check(flags: Flags): Promise<string> {
  const [scenarioFiles, traceFiles, out, summary] = [flags.get("scenario") ?? [], flags.get("trace") ?? [], once(flags, "out"), once(flags, "summary")];
  if (scenarioFiles.length === 0 || traceFiles.length === 0 || out === undefined) throw new BehaviorTraceError(`behavior-traces: give at least one \`--scenario\`, one \`--trace\` and \`--out\`\n${USAGE}`);
  const outputs = [out, ...(summary === undefined ? [] : [summary])].map((file) => path.resolve(file));
  const overwritten = [...scenarioFiles, ...traceFiles].find((file) => outputs.includes(path.resolve(file)));
  if (overwritten !== undefined || outputs[0] === outputs[1]) throw new BehaviorTraceError("behavior-traces: the report and the summary need their own files, apart from every input");
  const scenarios = await Promise.all(scenarioFiles.map((file) => read(file, "scenario", parseScenario)));
  const traces = await Promise.all(traceFiles.map((file) => read(file, "trace", parseTrace)));
  const report = buildReport(scenarios.map(({ value }) => value), traces.map(({ value }) => value), [...scenarios, ...traces].map(({ input }) => input));
  const text = renderReport(report);
  // The only writes this tool makes: the report, and the summary when one was asked for.
  await mkdir(path.dirname(outputs[0] ?? out), { recursive: true });
  await writeFile(outputs[0] ?? out, `${JSON.stringify(report, null, 2)}\n`);
  if (outputs[1] !== undefined) {
    await mkdir(path.dirname(outputs[1]), { recursive: true });
    await writeFile(outputs[1], `${text}\n`);
  }
  return text;
}

/** Run one command and return what it prints. */
export async function runBehaviorTraces(args: readonly string[]): Promise<string> {
  const [command, ...rest] = args;
  if (command !== "check") throw new BehaviorTraceError(USAGE);
  return check(parseFlags(rest));
}
