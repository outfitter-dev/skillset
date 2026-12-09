import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { apply, buildInit, check, loadRepo } from "@skillset/env";

const repo = path.resolve("repo");
mkdirSync(repo);
const env = {
  ...process.env,
  CLIMB_ENVIRONMENT_STATE_HOME: path.resolve("state"),
};
const source = path.join(repo, "biner.toml");
for (const ending of ["\n", "\r\n"]) {
  for (const quotes of [0, 1, 2]) {
    const command = `echo "ready${'"'.repeat(quotes)}`;
    writeFileSync(
      source,
      `version = 1\ntargets = ["bb"]\n[setup]\nrun = ["""echo "ready\\${ending}    ${'"'.repeat(3 + quotes)}]\n`
    );
    const parsed = loadRepo(repo, env);
    assert.equal(parsed.ok, true, JSON.stringify(parsed));
    assert.deepEqual(parsed.value.config.setup.run, [command]);
  }
}

writeFileSync(
  source,
  'version = 1\ntargets = ["codex"]\n[codex]\nname = "Smoke"\n[setup]\nrun = ["echo ready"]\n'
);
const planned = check(repo, env);
assert.equal(planned.ok, true, JSON.stringify(planned));
assert.equal(apply(repo, env).ok, true);
const repeated = apply(repo, env);
assert.equal(repeated.ok, true);
assert.deepEqual(repeated.value.written, []);
assert.equal(check(repo, env).value.report.dirty, false);

const native = path.join(repo, ".codex/environments/environment.toml");
const generated = readFileSync(native, "utf-8");
writeFileSync(
  source,
  readFileSync(source, "utf-8").replace("echo ready", "echo changed")
);
for (const timestamp of [
  "2026-12-02T20:00:00Z",
  "2026-12-02T20:00:00",
  "2026-12-02",
  "20:00:00",
]) {
  const dated = `${generated}\n[metadata]\nlast_used = ${timestamp}\n`;
  writeFileSync(native, dated);
  const foreign = check(repo, env);
  assert.equal(foreign.ok, false);
  assert.match(foreign.errors.join("\n"), /refusing to carry/u);
  assert.equal(readFileSync(native, "utf-8"), dated);
}

const empty = path.resolve("empty");
mkdirSync(empty);
assert.equal(
  buildInit(empty, { adopt: false, codexName: "Smoke", targets: ["codex"] }).ok,
  true
);
console.log(
  "env consumer passed six TOML cases, repeated Codex apply and foreign-value refusal"
);
