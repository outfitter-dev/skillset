import { readFile } from "node:fs/promises";
import path from "node:path";

import { compareMenus, type CompareInput, type JudgeReport, type Report } from "../../catalog-routes/compare";
import { CHOICES_SCHEMA, type ChoiceFile, type Menu } from "../../catalog-routes/contract";
import { resolveDestinations } from "../../catalog-routes/mapping";
import { referencePacket, skillPacket, type Packet } from "../../catalog-routes/packet";
import { parseJson, parseMapping, parseMenu, parseRequests } from "../../catalog-routes/parse";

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

function resolved(input: CompareInput, id: string) {
  return resolveDestinations(input.requests, menuOf(input, input.baseline), menuOf(input, id), input.mappings);
}

export function skillPacketFor(input: CompareInput, id: string) {
  return skillPacket(menuOf(input, id), input.requests, resolved(input, id));
}

export function referencePacketFor(input: CompareInput, id: string, choices: ChoiceFile) {
  return referencePacket(menuOf(input, id), input.requests, resolved(input, id), choices);
}

/**
 * Answer a packet as a reviewer would, given answers by real request id. A
 * request without an answer is left out of the file.
 */
export function answer(
  sealed: { readonly key: { readonly requests: readonly { readonly id: string; readonly request: string }[] }; readonly packet: Packet },
  answers: Readonly<Record<string, string>>,
  reviewer = "reviewer-a"
): ChoiceFile {
  return {
    choices: sealed.key.requests.flatMap(({ id, request }) => {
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
  "shared-01": "run-service",
  "shared-02": "run-service",
  "shared-03": "pantry",
  "shared-04": "pantry",
  "shared-05": "allergen-check",
  "shared-06": "complaints",
  "shared-07": "bookings",
  "shared-08": "none",
  "shared-09": "none",
  "shared-10": "run-service",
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
