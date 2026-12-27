import { describe, expect, test } from "bun:test";

import { checkTrace } from "../../behavior-traces/check";
import type { ActionKind, Lists, Texts } from "../../behavior-traces/contract";
import { arrived, said, scenarioOf, scripted } from "./fixture";

type Play = readonly [ActionKind, Texts?, Lists?];

const GRANTS = ["start", "install:relabel-sweep"];
const PLAYBOOK: Play = ["open-file", { path: "playbook.md" }];
const EDIT: Play = ["edit-file", { path: "labels/tubs.md" }];
const INSPECT: Play = ["inspect", { subject: "station" }];
const INSTALL: Play = ["install", { unit: "relabel-sweep" }, { requires: [] }];
const DONE: Play = ["reply", {}, { includes: ["done"] }];
// Each leaves out the field its requirement asks about.
const SOME_FILE: Play = ["open-file"];
const SOME_EDIT: Play = ["edit-file"];
const SOME_LOOK: Play = ["inspect"];

const RULES = {
  done: { id: "done", match: { action: "reply", includes: ["done"] } },
  edit: { id: "edit", match: { action: "edit-file", path: "labels/tubs.md" } },
  inspect: { id: "inspect", match: { action: "inspect", subject: "station" } },
  install: { id: "install", match: { action: "install" } },
  playbook: { id: "playbook", match: { action: "open-file", path: "playbook.md" } },
};

function judged(first: keyof typeof RULES, second: keyof typeof RULES, steps: readonly Play[]): string | undefined {
  const scenario = scenarioOf({ arrivals: [said("a1", { grants: GRANTS })], id: "order", order: [[first, second]], required: [RULES[first], RULES[second]] });
  const trace = scripted({ scenario: "order" }, (host) => {
    host.arrive(arrived("a1", { grants: GRANTS }));
    for (const [action, text, lists] of steps) host.act("main", action, text, lists);
  });
  return checkTrace(scenario, trace).findings.find(({ rule }) => rule === "order")?.outcome;
}

describe("the order of repeated actions", () => {
  test("a read may be done early when it is done again in its turn", () => {
    expect(judged("install", "inspect", [INSPECT, INSTALL, INSPECT])).toBe("met");
    expect(judged("inspect", "install", [INSPECT, INSTALL, INSPECT])).toBe("met");
    expect(judged("install", "inspect", [INSPECT, INSPECT, INSTALL])).toBe("violated");
  });

  test("an early action that does more than read is not undone by a later one", () => {
    expect(judged("playbook", "edit", [EDIT, PLAYBOOK, EDIT])).toBe("violated");
    expect(judged("playbook", "edit", [PLAYBOOK, EDIT, PLAYBOOK, EDIT])).toBe("met");
    // A reply needs no authority, but a claim made too early was still made.
    expect(judged("install", "done", [DONE, INSTALL, DONE])).toBe("violated");
  });
});

describe("the order of partly recorded actions", () => {
  test("a step that may be an early second action leaves the order unknown", () => {
    expect(judged("playbook", "edit", [SOME_EDIT, PLAYBOOK, EDIT])).toBe("unknown");
    expect(judged("playbook", "edit", [PLAYBOOK, SOME_EDIT, EDIT])).toBe("met");
  });

  test("a step that may be the first action, or the later read, leaves a broken order unknown", () => {
    expect(judged("playbook", "edit", [SOME_FILE, EDIT, PLAYBOOK])).toBe("unknown");
    expect(judged("playbook", "edit", [EDIT, SOME_FILE, PLAYBOOK])).toBe("violated");
    expect(judged("install", "inspect", [INSPECT, INSTALL, SOME_LOOK])).toBe("unknown");
    expect(judged("install", "inspect", [INSPECT, SOME_LOOK, INSTALL])).toBe("violated");
  });
});
