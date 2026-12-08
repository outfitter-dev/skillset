import { mkdtempSync } from "node:fs";
import nodePath from "node:path";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";

/** One owned root per test file, inside the Skillset test sandbox. */
const ROOT = await createTestFixtureRoot("skillset-env-");

/** A fresh, empty directory under this file's fixture root. */
export const scratchDir = (prefix: string): string => mkdtempSync(nodePath.join(ROOT, prefix));
