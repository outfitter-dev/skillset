import { describe, expect, test } from "bun:test";

import { adaptiveHookMatcherCanReachValue } from "../adaptive-hook-matcher";

describe("adaptive hook matcher reachability", () => {
  test("Codex treats plain alternatives as whole values and regex branches as searches", () => {
    for (const [matcher, expected] of [
      ["oth", false],
      ["logout|oth", false],
      ["oth|", false],
      ["OTHER", false],
      ["logout|other", true],
      ["|other", true],
      ["^logout$|oth", true],
      ["(oth)", true],
      ["^oth$", false],
    ] as const) {
      expect(
        adaptiveHookMatcherCanReachValue(matcher, "codex", "SessionEnd", [
          "other",
        ]),
        matcher
      ).toBe(expected);
    }
  });

  test("uses Claude's narrower exact alphabet for FileChanged and StopFailure", () => {
    for (const event of ["FileChanged", "StopFailure"] as const) {
      for (const matcher of [
        "rate-limit|rate",
        "rate limit|rate",
        "rate,limit|rate",
      ]) {
        expect(
          adaptiveHookMatcherCanReachValue(matcher, "claude", event, [
            "rate_limit",
          ]),
          `${event}: ${matcher}`
        ).toBe(true);
      }
    }
  });

  test("keeps unrecognized regex syntax unknown", () => {
    expect(
      adaptiveHookMatcherCanReachValue(
        "rate[_-]limit",
        "claude",
        "StopFailure",
        ["rate_limit"]
      )
    ).toBeUndefined();
  });
});
