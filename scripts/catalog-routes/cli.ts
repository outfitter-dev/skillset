import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { gitReadOnlyEnv } from "@skillset/core/internal/git-env";

import { compareMenus } from "./compare";
import { CatalogRouteError, type ChoiceFile, type Mapping, type Menu, type RequestSet, type RouteRequest } from "./contract";
import { resolveDestinations } from "./mapping";
import { referencePacket, skillPacket, type SealedPacket } from "./packet";
import { parseChoices, parseJson, parseMapping, parseMenu, parseProbes, parseRequests, requestsJson } from "./parse";
import { renderReport } from "./render";
import { sharedRequests, snapshotWorkspace } from "./snapshot";

export const USAGE = `usage: bun scripts/catalog-routes.ts <command> [flags]

  snapshot  --id <menu> --label <text> (--root <dir> | --repo <dir> --commit <rev>) [--target <name>] --menu-out <file> --probes-out <file>
  shared    --baseline <probes> [--other <probes>]... --out <requests>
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

async function read<Value>(file: string, parse: (value: unknown, label: string) => Value): Promise<Value> {
  return parse(parseJson(await readFile(file, "utf8"), file), file);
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

async function snapshot(flags: Flags): Promise<string> {
  const shared = { id: one(flags, "id"), label: one(flags, "label"), ...(flags.has("target") ? { target: one(flags, "target") } : {}) };
  const repo = optional(flags, "repo");
  let result;
  if (repo === undefined) {
    result = await snapshotWorkspace({ ...shared, root: one(flags, "root") });
  } else {
    // Read the commit itself, never the checkout, so local edits cannot enter a pinned menu.
    const commit = await git(repo, "rev-parse", "--verify", `${one(flags, "commit")}^{commit}`);
    const tree = await git(repo, "rev-parse", "--verify", `${commit}^{tree}`);
    const scratch = await mkdtemp(path.join(tmpdir(), "catalog-routes-"));
    try {
      const root = path.join(scratch, "tree");
      await mkdir(root);
      await git(repo, "archive", "--format=tar", `--output=${path.join(scratch, "tree.tar")}`, commit);
      const tar = Bun.spawn(["tar", "-xf", path.join(scratch, "tree.tar"), "-C", root], { stdin: "ignore", stderr: "pipe" });
      if ((await tar.exited) !== 0) throw new CatalogRouteError(`catalog-routes: could not unpack ${commit}: ${await new Response(tar.stderr).text()}`);
      result = await snapshotWorkspace({ ...shared, commit, root, tree });
    } finally {
      await rm(scratch, { force: true, recursive: true });
    }
  }
  await write(one(flags, "menu-out"), result.menu);
  await write(one(flags, "probes-out"), result.probes);
  const { menu, probes } = result;
  return `menu ${menu.id}: ${menu.skills.length} skills, ${probes.probes.length} probes (${probes.skipped} skipped), content ${menu.source?.contentHash.slice(0, 12)}`;
}

async function shared(flags: Flags): Promise<string> {
  const baseline = await read(one(flags, "baseline"), parseProbes);
  const others = await Promise.all((flags.get("other") ?? []).map((file) => read(file, parseProbes)));
  const { counts, requests } = sharedRequests(baseline, others);
  await write(one(flags, "out"), requestsJson(requests));
  const changed = Object.entries(counts.changed).map(([menu, total]) => `${total} expect a different id in ${menu}`);
  return [`${counts.baselineProbes} baseline probes, ${counts.baselineDistinct} distinct prompts, ${counts.shared} shared`, ...changed].join("; ");
}

interface Inputs {
  readonly baseline: string;
  readonly choices: readonly ChoiceFile[];
  readonly mappings: readonly Mapping[];
  readonly menus: readonly Menu[];
  readonly requests: readonly RouteRequest[];
}

async function inputs(flags: Flags): Promise<Inputs> {
  const all = <Value>(name: string, parse: (value: unknown, label: string) => Value) =>
    Promise.all((flags.get(name) ?? []).map((file) => read(file, parse)));
  const sets: readonly RequestSet[] = await all("requests", parseRequests);
  const [first] = sets;
  if (first === undefined) throw new CatalogRouteError("catalog-routes: give at least one `--requests` file");
  if (sets.some(({ baseline }) => baseline !== first.baseline)) throw new CatalogRouteError("catalog-routes: the request files are written against different baseline menus");
  const requests = sets.flatMap((set) => set.requests);
  const repeated = requests.find((request, index) => requests.findIndex(({ id, prompt }) => id === request.id || prompt === request.prompt) !== index);
  if (repeated !== undefined) throw new CatalogRouteError(`catalog-routes: request \`${repeated.id}\` appears twice, by id or by prompt`);
  return {
    baseline: first.baseline,
    choices: await all("choices", parseChoices),
    mappings: await all("mapping", parseMapping),
    menus: await all("menu", parseMenu),
    requests,
  };
}

async function packet(flags: Flags): Promise<string> {
  const { baseline, choices, mappings, menus, requests } = await inputs(flags);
  const base = menus.find(({ id }) => id === baseline);
  if (base === undefined) throw new CatalogRouteError(`catalog-routes: the requests are written against menu \`${baseline}\`, which was not given`);
  const written: string[] = [];
  const save = async ({ key, packet: sealed }: SealedPacket) => {
    // The file name is the packet's hash, so it gives a reviewer no menu name.
    const name = `packet-${sealed.hash.slice(0, 12)}.${sealed.stage}`;
    await write(path.join(one(flags, "out-dir"), `${name}.json`), sealed);
    await write(path.join(one(flags, "key-dir"), `${name}.key.json`), key);
    written.push(`${name}.json: menu ${key.menu.id}, ${sealed.stage} stage, ${sealed.requests.length} requests`);
  };
  if (path.resolve(one(flags, "out-dir")) === path.resolve(one(flags, "key-dir"))) {
    throw new CatalogRouteError("catalog-routes: keep the keys in a different directory from the packets a reviewer reads");
  }
  for (const menu of menus) {
    const resolved = resolveDestinations(requests, base, menu, mappings);
    const first = skillPacket(menu, requests, resolved);
    await save(first);
    for (const answered of choices.filter((file) => file.packet === first.packet.hash)) {
      await save(referencePacket(menu, requests, resolved, answered));
    }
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
