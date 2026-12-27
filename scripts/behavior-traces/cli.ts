import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, stat, writeFile } from "node:fs/promises";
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

const why = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * What a path really names, so two paths to one file agree even through a link.
 * A file not yet there is known by its directory. The path is used as it was
 * given, because resolving `link/..` as text names another directory than the
 * one the read or the write reaches.
 */
async function identity(file: string): Promise<string> {
  const found = await stat(file, { bigint: true }).catch(() => undefined);
  if (found !== undefined) return `${found.dev}:${found.ino}`;
  // A write would follow the link and make the file it names, which another path may name too.
  if ((await lstat(file).catch(() => undefined))?.isSymbolicLink()) throw new BehaviorTraceError(`behavior-traces: \`${file}\` is a link to something that does not exist; give the path of the file itself`);
  const parent = path.dirname(file);
  // Creating the missing directory would change what the rest of the path names.
  if (path.basename(file) === "..") throw new BehaviorTraceError(`behavior-traces: \`${file}\` goes up from a directory that does not exist; give the path without \`..\``);
  if (path.basename(file) === ".") return identity(parent);
  return parent === file ? file : `${await identity(parent)}/${path.basename(file)}`;
}

async function write(file: string, content: string): Promise<void> {
  try {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content);
  } catch (error) {
    throw new BehaviorTraceError(`behavior-traces: cannot write \`${file}\`: ${why(error)}`);
  }
}

async function read<Value>(file: string, kind: InputFile["kind"], parse: (value: unknown, label: string) => Value): Promise<{ readonly input: InputFile; readonly value: Value }> {
  const bytes = await readFile(file).catch((error: unknown) => {
    throw new BehaviorTraceError(`behavior-traces: cannot read \`${file}\`: ${why(error)}`);
  });
  const value = parse(own(() => parseJson(bytes.toString("utf8"), file)), file);
  return { input: { file, kind, sha256: createHash("sha256").update(bytes).digest("hex") }, value };
}

async function check(flags: Flags): Promise<string> {
  const [scenarioFiles, traceFiles, out, summary] = [flags.get("scenario") ?? [], flags.get("trace") ?? [], once(flags, "out"), once(flags, "summary")];
  if (scenarioFiles.length === 0 || traceFiles.length === 0 || out === undefined) throw new BehaviorTraceError(`behavior-traces: give at least one \`--scenario\`, one \`--trace\` and \`--out\`\n${USAGE}`);
  const known = (files: readonly string[]) => Promise.all(files.map((file) => identity(file)));
  const outputs = await known([out, ...(summary === undefined ? [] : [summary])]);
  const inputs = await known([...scenarioFiles, ...traceFiles]);
  if (outputs.some((output) => inputs.includes(output)) || outputs[0] === outputs[1]) throw new BehaviorTraceError("behavior-traces: the report and the summary need their own files, apart from every input");
  const scenarios = await Promise.all(scenarioFiles.map((file) => read(file, "scenario", parseScenario)));
  const traces = await Promise.all(traceFiles.map((file) => read(file, "trace", parseTrace)));
  const report = buildReport(scenarios.map(({ value }) => value), traces.map(({ value }) => value), [...scenarios, ...traces].map(({ input }) => input));
  const text = renderReport(report);
  // The only writes this tool makes: the report, and the summary when one was asked for.
  await write(out, `${JSON.stringify(report, null, 2)}\n`);
  if (summary !== undefined) await write(summary, `${text}\n`);
  return text;
}

/** Run one command and return what it prints. */
export async function runBehaviorTraces(args: readonly string[]): Promise<string> {
  const [command, ...rest] = args;
  if (command !== "check") throw new BehaviorTraceError(USAGE);
  return check(parseFlags(rest));
}
