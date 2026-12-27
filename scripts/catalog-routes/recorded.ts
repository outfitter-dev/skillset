import {
  CatalogRouteError,
  type ChoiceFile,
  type Judge,
  type Menu,
  type ReferenceChoice,
  type RouteRequest,
  type SkillChoice,
} from "./contract";
import type { ResolvedMenu } from "./mapping";
import type { PlacedMenu } from "./menus";
import { answersTo, blindNames, referencePacket, skillPacket, type Answer } from "./packet";

function noted({ note }: Answer): { readonly note?: string } {
  return note === undefined ? {} : { note };
}

/**
 * A judge that replays a reviewer's recorded choices for one menu. The packets
 * are derived again from the current inputs, and choices that answer any other
 * packet are refused, so an answer never outlives the menu it was given for.
 */
export function recordedJudge(
  menu: Menu,
  requests: readonly RouteRequest[],
  resolved: ResolvedMenu,
  skillChoices: ChoiceFile,
  referenceChoices?: ChoiceFile
): Judge {
  const names = blindNames(requests);
  const skills = answersTo(skillChoices, skillPacket(menu, requests, resolved).packet);
  const second = referenceChoices === undefined ? undefined : referencePacket(menu, requests, resolved, skillChoices).packet;
  const references = second === undefined || referenceChoices === undefined ? undefined : answersTo(referenceChoices, second);
  const asked = new Set(second?.requests.map(({ request }) => request));
  return {
    id: `recorded:${skillChoices.reviewer}`,
    kind: "recorded",
    reference(request, _skill, offered) {
      if (offered.length === 0) return { choice: { kind: "none" } };
      const name = names.get(request.id) ?? "";
      const answer = asked.has(name) ? references?.get(name) : undefined;
      if (answer === undefined) return undefined;
      const choice: ReferenceChoice = answer.choice === "none" || answer.choice === "unknown" ? { kind: answer.choice } : { kind: "reference", path: answer.choice };
      return { choice, ...noted(answer) };
    },
    skill(request) {
      const answer = skills.get(names.get(request.id) ?? "");
      if (answer === undefined) return undefined;
      const choice: SkillChoice = answer.choice === "none" || answer.choice === "unknown" ? { kind: answer.choice } : { kind: "skill", skill: answer.choice };
      return { choice, ...noted(answer) };
    },
  };
}

/**
 * Match each choices file to the menu and stage it answers. A file that
 * answers no packet these inputs produce is stale, and is an error.
 */
export function recordedJudges(
  menus: readonly PlacedMenu[],
  requests: readonly RouteRequest[],
  files: readonly ChoiceFile[]
): ReadonlyMap<string, readonly Judge[]> {
  const used = new Set<ChoiceFile>();
  const judges = new Map<string, Judge[]>();
  for (const { menu, resolved } of menus) {
    const hash = skillPacket(menu, requests, resolved).packet.hash;
    for (const first of files.filter((file) => file.packet === hash)) {
      used.add(first);
      const followUp = referencePacket(menu, requests, resolved, first).packet.hash;
      const second = files.find((file) => file.packet === followUp && file.reviewer === first.reviewer);
      if (second !== undefined) used.add(second);
      judges.set(menu.id, [...(judges.get(menu.id) ?? []), recordedJudge(menu, requests, resolved, first, second)]);
    }
  }
  const stale = files.find((file) => !used.has(file));
  if (stale !== undefined) {
    throw new CatalogRouteError(
      `catalog-routes: choices from \`${stale.reviewer}\` answer packet ${stale.packet.slice(0, 12)}, which these menus and requests do not produce. The inputs changed since the packet was written, or a reference-stage file has no skill-stage file from the same reviewer`
    );
  }
  return judges;
}
