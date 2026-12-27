import { describe, expect, test } from "bun:test";

import { parseCliRequest } from "../cli-args";
import { parseRefactorCommandRequest } from "../refactor-args";

const CONTEXT = { cwd: "/workspaces/workshop" };
const FOLD = ["refactor", "fold", ".skillset/skills/true-wheel", ".skillset/skills/tune-gears/references/true-wheel.md"] as const;
const EXTRACT = ["refactor", "extract", FOLD[3], FOLD[2]] as const;

describe("SET-983 refactor arguments", () => {
  test("a fold with no flags is a preview", () => {
    expect(parseRefactorCommandRequest(FOLD, CONTEXT)).toEqual({
      from: FOLD[2],
      jsonOutput: false,
      operation: "fold",
      rootGiven: false,
      rootPath: "/workspaces/workshop",
      to: FOLD[3],
      yes: false,
    });
  });

  test("flags are read in any order, and a write carries the digest it confirms", () => {
    expect(
      parseRefactorCommandRequest(["refactor", "--yes", "extract", "--root", "nested", EXTRACT[2], "--description", "True a wheel.", EXTRACT[3], "--reviewed", "sha256:abc", "--json"], CONTEXT)
    ).toEqual({
      description: "True a wheel.",
      from: EXTRACT[2],
      jsonOutput: true,
      operation: "extract",
      reviewed: "sha256:abc",
      rootGiven: true,
      rootPath: "/workspaces/workshop/nested",
      to: EXTRACT[3],
      yes: true,
    });
  });

  test("the canonical parser routes refactor", () => {
    expect(parseCliRequest(FOLD, CONTEXT)).toMatchObject({ command: "refactor", request: { operation: "fold", yes: false } });
  });

  test("a write is never selected by one flag alone", () => {
    expect(() => parseRefactorCommandRequest([...FOLD, "--yes"], CONTEXT)).toThrow("refactor --yes requires --reviewed with the digest the preview printed");
    expect(() => parseRefactorCommandRequest([...FOLD, "--reviewed", "sha256:abc"], CONTEXT)).toThrow("refactor --reviewed requires --yes");
    expect(() => parseRefactorCommandRequest([...FOLD, "--reviewed"], CONTEXT)).toThrow();
  });

  test("usage errors name what is missing or unknown", () => {
    for (const [args, message] of [
      [["refactor"], "refactor requires fold or extract first"],
      [["refactor", "split", "a", "b"], "refactor requires fold or extract first; received split"],
      [["refactor", "fold", "a"], "refactor fold requires <from> and <to>"],
      [[...FOLD, "extra"], "refactor accepts exactly <fold|extract>, <from> and <to>"],
      [[...FOLD, "--description", "True a wheel."], "refactor fold does not take --description"],
      [EXTRACT, "refactor extract requires --description"],
      [[...FOLD, "--force"], "refactor only supports --description, --json, --reviewed, --root, and --yes; received --force"],
      [[...FOLD, "--all"], "received --all"],
    ] as const) {
      expect(() => parseRefactorCommandRequest(args, CONTEXT)).toThrow(message);
    }
  });
});
