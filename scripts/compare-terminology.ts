import { existsSync } from "node:fs";

import { check, exitCodeOf } from "@ropes/core";
import { renderHuman } from "@ropes/core/render";

import { trackedTerminologyFiles } from "./terminology-guard";

const cwd = process.cwd();
const paths = (await trackedTerminologyFiles(cwd)).filter(existsSync);

// An empty path list asks Ropes for the whole workspace, including untracked files.
if (paths.length === 0) {
  console.log("No tracked terminology files to compare.");
} else {
  // Keep the full inventory in one plan without putting thousands of paths on argv.
  const result = await check({ cwd, paths, strict: true });
  if (result.ok) {
    console.log(renderHuman(result.value));
    process.exitCode = exitCodeOf(result.value);
  } else {
    console.error(result.error);
    process.exitCode = 2;
  }
}
