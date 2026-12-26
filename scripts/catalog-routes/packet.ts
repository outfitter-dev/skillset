import { createHash } from "node:crypto";

import {
  CatalogRouteError,
  compareText,
  KEY_SCHEMA,
  offeredSkills,
  PACKET_SCHEMA,
  type ChoiceFile,
  type Menu,
  type OfferedReference,
  type OfferedSkill,
  type PacketStage,
  type RouteRequest,
} from "./contract";
import { destinationOf, type ResolvedMenu } from "./mapping";

export interface PacketRequest {
  readonly prompt: string;
  /** Reference stage only: the files of the skill the reviewer chose. */
  readonly references?: readonly OfferedReference[];
  readonly request: string;
  /** Reference stage only: the skill the reviewer chose at the skill stage. */
  readonly skill?: string;
}

/** What a reviewer reads. It has no menu label, no expectation and no mapping. */
export interface Packet {
  readonly answer: string;
  readonly hash: string;
  readonly task: string;
  readonly menu: readonly OfferedSkill[];
  readonly requests: readonly PacketRequest[];
  readonly schema: typeof PACKET_SCHEMA;
  readonly stage: PacketStage;
}

export interface KeyMenu {
  readonly id: string;
  readonly kind: Menu["kind"];
  readonly label: string;
  readonly requests: readonly { readonly expect: string; readonly id: string; readonly origin: string; readonly request: string }[];
}

/** What the packet hides. It stays with whoever compares, never with a reviewer. */
export interface PacketKey {
  /** Every menu that produces this packet. Menus that offer the same entries share one. */
  readonly menus: readonly KeyMenu[];
  readonly packet: string;
  readonly schema: typeof KEY_SCHEMA;
  readonly stage: PacketStage;
}

const TASK: Record<PacketStage, string> = {
  reference:
    "For each request you chose a skill. Its files are listed with the lines that mention them. Choose the one file you would open next for the request, `none` if you would open none of them, or `unknown` if you cannot tell. Use nothing but this file.",
  skill:
    "For each request, choose the one skill from `menu` that should handle it, `none` if no skill should, or `unknown` if you cannot tell. Use nothing but this file: do not look up the skills or guess where the requests come from.",
};

const ANSWER: Record<PacketStage, string> =
  {
    reference: "a path from the request's `references`",
    skill: "a skill id from `menu`",
  };

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** Hidden request names, in an order that owes nothing to the order they were written in. */
export function blindNames(requests: readonly RouteRequest[]): ReadonlyMap<string, string> {
  const order = requests
    .map(({ id, prompt }) => ({ id, rank: sha256(`${id}\n${prompt}`) }))
    .sort((left, right) => compareText(left.rank, right.rank));
  const width = Math.max(2, String(order.length).length);
  return new Map(order.map(({ id }, index) => [id, `q${String(index + 1).padStart(width, "0")}`]));
}

function seal(stage: PacketStage, menu: readonly OfferedSkill[], requests: readonly PacketRequest[]): Packet {
  const body = {
    answer:
      `Write a JSON file: {"schema": "catalog-route-choices@1", "packet": "<this file's hash>", "reviewer": "<a name for you>", ` +
      `"choices": [{"request": "q01", "choice": "<answer>"}]}. Each answer is ${ANSWER[stage]}, or \`none\`, or \`unknown\`. ` +
      "Give one entry for each request. A `note` beside a choice is allowed.",
    task: TASK[stage],
    menu,
    requests,
    schema: PACKET_SCHEMA,
    stage,
  } as const;
  return { ...body, hash: sha256(JSON.stringify(body)) };
}

function describe(resolved: ResolvedMenu, id: string): string {
  const { expect } = destinationOf(resolved, id);
  if (expect.kind === "none") return "none";
  return expect.reference === undefined ? expect.skill : `${expect.skill} + ${expect.reference}`;
}

function key(packet: Packet, menu: Menu, requests: readonly RouteRequest[], resolved: ResolvedMenu, names: ReadonlyMap<string, string>): PacketKey {
  const listed = new Set(packet.requests.map(({ request }) => request));
  return {
    menus: [{
      id: menu.id,
      kind: menu.kind,
      label: menu.label,
      requests: requests
        .map(({ id, origin }) => ({ expect: describe(resolved, id), id, origin, request: names.get(id) ?? "" }))
        .filter(({ request }) => listed.has(request))
        .sort((left, right) => compareText(left.request, right.request)),
    }],
    packet: packet.hash,
    schema: KEY_SCHEMA,
    stage: packet.stage,
  };
}

export interface SealedPacket {
  readonly key: PacketKey;
  readonly packet: Packet;
}

/** One entry for each packet, whose key lists every menu that produced it. */
export function mergeSealed(sealed: readonly SealedPacket[]): readonly SealedPacket[] {
  const merged = new Map<string, SealedPacket>();
  for (const next of sealed) {
    const { key, packet } = merged.get(next.packet.hash) ?? next;
    const added = next.key.menus.filter(({ id }) => !key.menus.some((menu) => menu.id === id));
    merged.set(packet.hash, { key: { ...key, menus: [...key.menus, ...added] }, packet });
  }
  return [...merged.values()];
}

/** The skill-stage packet: every request beside the entries the menu offers. */
export function skillPacket(menu: Menu, requests: readonly RouteRequest[], resolved: ResolvedMenu): SealedPacket {
  const names = blindNames(requests);
  const offered = offeredSkills(menu).map(({ description, id }) => ({ description, id })).sort((left, right) => compareText(left.id, right.id));
  const listed = requests
    .map(({ id, prompt }) => ({ prompt, request: names.get(id) ?? "" }))
    .sort((left, right) => compareText(left.request, right.request));
  const packet = seal("skill", offered, listed);
  return { key: key(packet, menu, requests, resolved, names), packet };
}

export type Answer = ChoiceFile["choices"][number];

/** The answers in a file, by hidden request name, after checking that they answer this packet. */
export function answersTo(choices: ChoiceFile, packet: Packet): ReadonlyMap<string, Answer> {
  if (choices.packet !== packet.hash) {
    throw new CatalogRouteError(
      `catalog-routes: choices from \`${choices.reviewer}\` answer packet ${choices.packet.slice(0, 12)}, not ${packet.hash.slice(0, 12)}. The menu or the requests changed, so write a new packet and have it answered again`
    );
  }
  const known = new Set(packet.requests.map(({ request }) => request));
  const stray = choices.choices.find(({ request }) => !known.has(request));
  if (stray !== undefined) throw new CatalogRouteError(`catalog-routes: choices from \`${choices.reviewer}\` answer \`${stray.request}\`, which the packet does not ask`);
  return new Map(choices.choices.map((answer) => [answer.request, answer]));
}

/**
 * The reference-stage packet, written after the skill stage is answered. Each
 * request shows only the files of the skill that reviewer chose, as an agent
 * sees a skill's files only after it has opened the skill.
 */
export function referencePacket(menu: Menu, requests: readonly RouteRequest[], resolved: ResolvedMenu, skillChoices: ChoiceFile): SealedPacket {
  const first = skillPacket(menu, requests, resolved);
  const answers = answersTo(skillChoices, first.packet);
  const names = blindNames(requests);
  const listed = requests.flatMap(({ id, prompt }): PacketRequest[] => {
    const request = names.get(id) ?? "";
    const chosen = offeredSkills(menu).find((skill) => skill.id === answers.get(request)?.choice);
    if (chosen === undefined || chosen.references.length === 0) return [];
    const references = chosen.references.map(({ cue, path }) => ({ cue, path })).sort((left, right) => compareText(left.path, right.path));
    return [{ prompt, references, request, skill: chosen.id }];
  }).sort((left, right) => compareText(left.request, right.request));
  const packet = seal("reference", [], listed);
  return { key: key(packet, menu, requests, resolved, names), packet };
}
