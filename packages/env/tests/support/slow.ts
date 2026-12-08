import { describe } from "bun:test";

/** Timeout for tests that build a scratch Git repository. */
export const SLOW = 60_000;

/** Groups tests that build a scratch Git repository. */
export const describeWithGit = (name: string, body: () => void): void => {
  describe(name, body);
};
