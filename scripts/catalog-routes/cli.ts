import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { gitReadOnlyEnv } from "@skillset/core/internal/git-env";
import { isPathInside } from "@skillset/core/internal/path";

import { compareMenus } from "./compare";
import { CatalogRouteError, type ChoiceFile } from "./contract";
import { resolveMenus } from "./menus";
import { mergeSealed, referencePacket, skillPacket } from "./packet";
import { parseChoices, parseMapping, parseMenu, parseProbes, parseRequests, requestsJson } from "./parse";
import { parseJson } from "./parse-fields";
import { renderReport } from "./render";
import type { CompareInput, InputFile } from "./report";
import { sharedRequests } from "./shared";
import { snapshotWorkspace, type Snapshot, type SnapshotOptions } from "./snapshot";

export const USAGE = `usage: bun scripts/catalog-routes.ts <command> [flags]

  snapshot  --id <menu> --label <text> (--root <dir> | --repo <dir> --commit <rev>) [--target <name>] --menu-out <file> --probes-out <file>
  shared    --baseline <probes> --other <probes>... --out <requests>
  packet    --menu <file>... --requests <file>... [--mapping <file>]... [--choices <file>]... --out-dir <dir> --key-dir <dir>
  compare   --menu <file>... --requests <file>... [--mapping <file>]... [--choices <file>]... --out <report> [--summary <file>]

Every command is offline. None starts an agent or calls a provider.`;

type Flags = ReadonlyMap<string, readonly string[]>;

function parseFlags(args: readonly string[], allowed: readonly string[]): Flags {
  const flags = new Map<string, string[]>();
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index] ?? "";
    const value = args[index + 1];
    if (!name.startsWith("--") || !allowed.includes(name.slice(2))) throw new CatalogRouteError(`catalog-routes: unknown flag \`${name}\`\n${USAGE}`);
    if (value === undefined) throw new CatalogRouteError(`catalog-routes: \`${name}\` needs a value`);
    flags.set(name.slice(2), [...(flags.get(name.slice(2)) ?? []), value]);
  }
  return flags;
}

function one(flags: Flags, name: string): string {
  const values = flags.get(name) ?? [];
  const [value] = values;
  if (value === undefined || values.length > 1) throw new CatalogRouteError(`catalog-routes: give \`--${name}\` once`);
  return value;
}

function optional(flags: Flags, name: string): string | undefined {
  return flags.has(name) ? one(flags, name) : undefined;
}

type Parse<Value> = (value: unknown, label: string) => Value;

interface ReadFile<Value> {
  readonly sha256: string;
  readonly value: Value;
}

async function readHashed<Value>(file: string, parse: Parse<Value>): Promise<ReadFile<Value>> {
  const bytes = await readFile(file).catch((error: unknown) => {
    throw new CatalogRouteError(`catalog-routes: cannot read \`${file}\`: ${error instanceof Error ? error.message : String(error)}`);
  });
  return { sha256: createHash("sha256").update(bytes).digest("hex"), value: parse(parseJson(bytes.toString("utf8"), file), file) };
}

async function read<Value>(file: string, parse: Parse<Value>): Promise<Value> {
  return (await readHashed(file, parse)).value;
}

async function write(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`);
}

async function git(repo: string, ...args: readonly string[]): Promise<string> {
  const child = Bun.spawn(["git", "-C", repo, ...args], { env: gitReadOnlyEnv(), stderr: "pipe", stdin: "ignore", stdout: "pipe" });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new CatalogRouteError(`catalog-routes: git ${args.join(" ")} failed: ${stderr.trim()}`);
  return stdout.trim();
}

/** Read the commit itself, never the checkout, so local edits cannot enter a pinned menu. */
async function snapshotCommit(repo: string, rev: string, options: Omit<SnapshotOptions, "root">): Promise<Snapshot> {
  const commit = await git(repo, "rev-parse", "--verify", `${rev}^{commit}`);
  const tree = await git(repo, "rev-parse", "--verify", `${commit}^{tree}`);
  const scratch = await mkdtemp(path.join(tmpdir(), "catalog-routes-"));
  try {
    const root = path.join(scratch, "tree");
    await mkdir(root);
    await git(repo, "archive", "--format=tar", `--output=${path.join(scratch, "tree.tar")}`, commit);
    const tar = Bun.spawn(["tar", "-xf", path.join(scratch, "tree.tar"), "-C", root], { stdin: "ignore", stderr: "pipe" });
    if ((await tar.exited) !== 0) throw new CatalogRouteError(`catalog-routes: could not unpack ${commit}: ${await new Response(tar.stderr).text()}`);
    return await snapshotWorkspace({ ...options, commit, root, tree });
  } finally {
    await rm(scratch, { force: true, recursive: true });
  }
}

async function measured(flags: Flags): Promise<Snapshot> {
  const options = { id: one(flags, "id"), label: one(flags, "label"), ...(flags.has("target") ? { target: one(flags, "target") } : {}) };
  const [commit, repo, root] = [optional(flags, "commit"), optional(flags, "repo"), optional(flags, "root")];
  if (root !== undefined && repo === undefined && commit === undefined) return snapshotWorkspace({ ...options, root });
  if (root === undefined && repo !== undefined && commit !== undefined) return snapshotCommit(repo, commit, options);
  throw new CatalogRouteError("catalog-routes: give either `--root` for a working tree, or `--repo` with `--commit` for a pinned menu");
}

async function snapshot(flags: Flags): Promise<string> {
  const { menu, probes } = await measured(flags);
  await write(one(flags, "menu-out"), menu);
  await write(one(flags, "probes-out"), probes);
  return `menu ${menu.id} (${menu.kind}): ${menu.skills.length} skills, ${probes.probes.length} probes (${probes.skipped} skipped), content ${menu.source?.contentHash.slice(0, 12)}`;
}

async function shared(flags: Flags): Promise<string> {
  const baseline = await read(one(flags, "baseline"), parseProbes);
  const others = await Promise.all((flags.get("other") ?? []).map((file) => read(file, parseProbes)));
  const { counts, requests } = sharedRequests(baseline, others);
  await write(one(flags, "out"), requestsJson(requests));
  const changed = Object.entries(counts.changed).map(([menu, total]) => `${total} expect a different id in ${menu}`);
  return [`${counts.baselineProbes} baseline probes, ${counts.baselineDistinct} distinct prompts, ${counts.shared} shared`, ...changed].join("; ");
}

async function inputs(flags: Flags): Promise<CompareInput> {
  const files: InputFile[] = [];
  const all = async <Value>(kind: InputFile["kind"], parse: Parse<Value>): Promise<Value[]> => {
    const paths = flags.get(kind) ?? [];
    const found = await Promise.all(paths.map((file) => readHashed(file, parse)));
    files.push(...found.map(({ sha256 }, index) => ({ file: path.basename(paths[index] ?? ""), kind, sha256 })));
    return found.map(({ value }) => value);
  };
  const sets = await all("requests", parseRequests);
  const [first] = sets;
  if (first === undefined) throw new CatalogRouteError("catalog-routes: give at least one `--requests` file");
  if (sets.some(({ baseline }) => baseline !== first.baseline)) throw new CatalogRouteError("catalog-routes: the request files are written against different baseline menus");
  const requests = sets.flatMap((set) => set.requests);
  const repeated = requests.find((request, index) => requests.findIndex(({ id, prompt }) => id === request.id || prompt === request.prompt) !== index);
  if (repeated !== undefined) throw new CatalogRouteError(`catalog-routes: request \`${repeated.id}\` appears twice, by id or by prompt`);
  const mappings = await all("mapping", parseMapping);
  const choices: readonly ChoiceFile[] = await all("choices", parseChoices);
  const menus = await all("menu", parseMenu);
  return { baseline: first.baseline, choices, inputs: files, mappings, menus, requests };
}

function refuseNested(packets: string, keys: string): void {
  if (isPathInside(packets, keys, { allowEqual: true }) || isPathInside(keys, packets)) {
    throw new CatalogRouteError("catalog-routes: keep the keys in a different directory from the packets a reviewer reads, with neither inside the other");
  }
}

/** Make both directories, then compare their real paths, so neither a nested path nor a link can put a key beside a packet. */
async function separateDirectories(packets: string, keys: string): Promise<void> {
  refuseNested(path.resolve(packets), path.resolve(keys));
  const real = async (directory: string) => {
    try {
      await mkdir(directory, { recursive: true });
      return await realpath(directory);
    } catch (error) {
      throw new CatalogRouteError(`catalog-routes: cannot use the directory \`${directory}\`: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  refuseNested(await real(packets), await real(keys));
}

async function packet(flags: Flags): Promise<string> {
  const [packets, keys] = [one(flags, "out-dir"), one(flags, "key-dir")];
  const input = await inputs(flags);
  const sealed = resolveMenus(input).flatMap(({ menu, resolved }) => {
    const first = skillPacket(menu, input.requests, resolved);
    const answered = (input.choices ?? []).filter((file) => file.packet === first.packet.hash);
    return [first, ...answered.map((file) => referencePacket(menu, input.requests, resolved, file))];
  });
  await separateDirectories(packets, keys);
  const written: string[] = [];
  for (const { key, packet: next } of mergeSealed(sealed)) {
    // The file name is the packet's hash, so it gives a reviewer no menu name.
    const name = `packet-${next.hash.slice(0, 12)}.${next.stage}`;
    await write(path.join(packets, `${name}.json`), next);
    await write(path.join(keys, `${name}.key.json`), key);
    written.push(`${name}.json: menu ${key.menus.map(({ id }) => id).join(", ")}, ${next.stage} stage, ${next.requests.length} requests`);
  }
  return written.join("\n");
}

async function compare(flags: Flags): Promise<string> {
  const report = compareMenus(await inputs(flags));
  const summary = renderReport(report);
  await write(one(flags, "out"), report);
  const file = optional(flags, "summary");
  if (file !== undefined) await write(file, summary);
  return summary;
}

/** Run one command and return what it prints. */
export async function runCatalogRoutes(args: readonly string[]): Promise<string> {
  const [command, ...rest] = args;
  const compared = ["menu", "requests", "mapping", "choices"];
  switch (command) {
    case "snapshot":
      return snapshot(parseFlags(rest, ["id", "label", "root", "repo", "commit", "target", "menu-out", "probes-out"]));
    case "shared":
      return shared(parseFlags(rest, ["baseline", "other", "out"]));
    case "packet":
      return packet(parseFlags(rest, [...compared, "out-dir", "key-dir"]));
    case "compare":
      return compare(parseFlags(rest, [...compared, "out", "summary"]));
    default:
      throw new CatalogRouteError(USAGE);
  }
}
