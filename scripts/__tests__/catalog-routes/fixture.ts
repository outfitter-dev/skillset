import { readFile } from "node:fs/promises";
import path from "node:path";

import { compareMenus, type CompareInput, type JudgeReport, type Report } from "../../catalog-routes/compare";
import { CHOICES_SCHEMA, type ChoiceFile, type Menu, type MenuSkill } from "../../catalog-routes/contract";
import { resolveDestinations } from "../../catalog-routes/mapping";
import { referencePacket, skillPacket, type KeyMenu, type SealedPacket } from "../../catalog-routes/packet";
import { parseMapping, parseMenu, parseRequests } from "../../catalog-routes/parse";
import { parseJson } from "../../catalog-routes/parse-fields";

export const FIXTURE = path.join(import.meta.dir, "../../catalog-routes/fixture");

export const fixturePath = (name: string) => path.join(FIXTURE, name);

async function load<Value>(name: string, parse: (value: unknown, label: string) => Value): Promise<Value> {
  return parse(parseJson(await readFile(fixturePath(name), "utf8"), name), name);
}

/** The invented kitchen catalog: a baseline, its consolidation, and a terse candidate. */
export async function kitchen(): Promise<CompareInput> {
  const shared = await load("shared.requests.json", parseRequests);
  const near = await load("near-misses.requests.json", parseRequests);
  return {
    baseline: shared.baseline,
    inputs: [],
    mappings: [await load("kitchen-v2.mapping.json", parseMapping)],
    menus: [
      await load("kitchen-v1.menu.json", parseMenu),
      await load("kitchen-v2.menu.json", parseMenu),
      await load("kitchen-v2-terse.menu.json", parseMenu),
    ],
    requests: [...shared.requests, ...near.requests],
  };
}

export function menuOf(input: CompareInput, id: string): Menu {
  const menu = input.menus.find((entry) => entry.id === id);
  if (menu === undefined) throw new Error(`no menu ${id}`);
  return menu;
}

/** The same input with some skills of one menu changed. */
export function withSkills(input: CompareInput, id: string, change: (skill: MenuSkill) => MenuSkill): CompareInput {
  return { ...input, menus: input.menus.map((menu) => (menu.id === id ? { ...menu, skills: menu.skills.map(change) } : menu)) };
}

function resolved(input: CompareInput, id: string) {
  return resolveDestinations(input.requests, menuOf(input, input.baseline), menuOf(input, id), input.mappings);
}

export function skillPacketFor(input: CompareInput, id: string) {
  return skillPacket(menuOf(input, id), input.requests, resolved(input, id));
}

export function referencePacketFor(input: CompareInput, id: string, choices: ChoiceFile) {
  return referencePacket(menuOf(input, id), input.requests, resolved(input, id), choices);
}

/** The one menu a packet that was not merged with another belongs to. */
export function keyOf({ key }: SealedPacket): KeyMenu {
  const [menu] = key.menus;
  if (menu === undefined || key.menus.length > 1) throw new Error("expected a key for one menu");
  return menu;
}

/**
 * Answer a packet as a reviewer would, given answers by real request id. A
 * request without an answer is left out of the file.
 */
export function answer(
  sealed: SealedPacket,
  answers: Readonly<Record<string, string>>,
  reviewer = "reviewer-a"
): ChoiceFile {
  return {
    choices: keyOf(sealed).requests.flatMap(({ id, request }) => {
      const choice = answers[id];
      return choice === undefined ? [] : [{ choice, request }];
    }),
    packet: sealed.packet.hash,
    reviewer,
    schema: CHOICES_SCHEMA,
  };
}

/** What a careful reader of the second kitchen menu would choose at the skill stage. */
export const CAREFUL_V2: Readonly<Record<string, string>> = {
  "near-01": "none",
  "near-02": "pantry",
  "near-03": "allergen-check",
  "shared-e4e9c558c5a3": "run-service",
  "shared-04744b767b1f": "run-service",
  "shared-03e62e05aee0": "pantry",
  "shared-9619c818fd0f": "pantry",
  "shared-069f6e24ff16": "allergen-check",
  "shared-7c318af4e8c2": "complaints",
  "shared-6cd52c872293": "bookings",
  "shared-05191e201195": "none",
  "shared-c6be9232d28b": "none",
  "shared-a4c1e4f6e9d8": "run-service",
};

export function judgeOf(report: Report, menu: string, judge: string): JudgeReport {
  const found = report.menus.find(({ id }) => id === menu)?.judges.find((entry) => entry.judge === judge);
  if (found === undefined) throw new Error(`no judge ${judge} on ${menu}`);
  return found;
}

export function rowOf(report: Report, menu: string, judge: string, request: string) {
  const row = judgeOf(report, menu, judge).rows.find((entry) => entry.request === request);
  if (row === undefined) throw new Error(`no row ${request}`);
  return row;
}

/** Compare with one reviewer's recorded answers for the second kitchen menu. */
export async function reviewed(
  skills: Readonly<Record<string, string>>,
  references?: Readonly<Record<string, string>>
): Promise<Report> {
  const input = await kitchen();
  const first = answer(skillPacketFor(input, "kitchen-v2"), skills);
  const second = references === undefined ? [] : [answer(referencePacketFor(input, "kitchen-v2", first), references)];
  return compareMenus({ ...input, choices: [first, ...second] });
}
