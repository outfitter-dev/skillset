import { expect } from "bun:test";

import type { Result } from "../../src/config/result";

export const expectErrors = (
  result: Result<unknown>,
  pattern: RegExp
): void => {
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.errors.join("\n")).toMatch(pattern);
  }
};
