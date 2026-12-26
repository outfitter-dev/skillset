import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { t3codeAdapter } from "../src/adapters/t3code";
import { parseBinerConfig } from "../src/config/schema";
import { compileProjection, planWrites } from "../src/emit/project";
import { classifyWrites } from "../src/ownership/drift";
import { contentHash } from "../src/ownership/state";
import { isolatedSurfaceRegistry, unwrap } from "./support/cursor-adapter";
import { scratchDir } from "./support/fixture";

const planFor = (run: readonly string[]) => {
  const toml = `version = 1\ntargets = ["t3code"]\n[setup]\nrun = ${JSON.stringify(run)}\n`;
  return unwrap(
    compileProjection(
      unwrap(parseBinerConfig(toml)),
      [t3codeAdapter],
      toml,
      isolatedSurfaceRegistry
    )
  );
};

const commandFor = (run: readonly string[]): string => {
  const [surface] = planFor(run).surfaces;
  if (surface?.kind !== "file") {
    throw new Error("expected file surface");
  }
  const document = JSON.parse(surface.content) as {
    scripts: { command: string }[];
  };
  return document.scripts[0]?.command ?? "";
};

/** PATH with a directory first that holds the given stand-in for one program. */
const pathWith = (add: (bin: string) => void): NodeJS.ProcessEnv => {
  const bin = scratchDir("t3-bin-");
  add(bin);
  return { ...process.env, PATH: `${bin}:${process.env["PATH"] ?? ""}` };
};

const bash = Bun.which("bash");
const fish = Bun.which("fish");
const shells = ["sh", ...(fish === null ? [] : ["fish"])];

// The quotes make each script take the encoded form.
describe("t3code commands that need encoding", () => {
  test("a step that reads stdin does not swallow the steps after it", () => {
    const command = commandFor(["echo 'one'", "cat >/dev/null", "echo three"]);
    const environments = [
      process.env,
      // Bash reads a script from a pipe one line at a time; dash does not.
      ...(bash === null
        ? []
        : [pathWith((bin) => symlinkSync(bash, path.join(bin, "sh")))]),
    ];
    for (const env of environments) {
      for (const shell of shells) {
        const run = spawnSync(shell, ["-c", command], {
          encoding: "utf-8",
          env,
          input: "",
        });
        expect(run.stdout).toBe("one\nthree\n");
        expect(run.status).toBe(0);
      }
    }
  });

  test("a step reads the stdin the host gave the command", () => {
    const command = commandFor(["echo 'got'", "cat"]);
    for (const shell of shells) {
      const run = spawnSync(shell, ["-c", command], {
        encoding: "utf-8",
        input: "typed\n",
      });
      expect(run.stdout).toBe("got\ntyped\n");
    }
  });

  test("a script sees no extra positional arguments", () => {
    const run = spawnSync("sh", ["-c", commandFor(["echo 'count' $#"])], {
      encoding: "utf-8",
    });
    expect(run.stdout).toBe("count 0\n");
  });

  test("a script sees the variables the host exported", () => {
    const command = commandFor([
      `echo 'host' "$script"`,
      `sh -c 'echo "child $script"'`,
    ]);
    for (const shell of shells) {
      const run = spawnSync(shell, ["-c", command], {
        encoding: "utf-8",
        env: { ...process.env, script: "./bootstrap.sh" },
      });
      expect(run.stdout).toBe("host ./bootstrap.sh\nchild ./bootstrap.sh\n");
      expect(run.status).toBe(0);
    }
  });

  test("a decoder that fails fails the setup", () => {
    const env = pathWith((bin) => {
      const decoder = path.join(bin, "base64");
      writeFileSync(decoder, "#!/bin/sh\necho 'echo partial'\nexit 64\n");
      chmodSync(decoder, 0o755);
    });
    for (const shell of shells) {
      const run = spawnSync(shell, ["-c", commandFor(["echo 'one'"])], {
        encoding: "utf-8",
        env,
      });
      expect(run.stdout).toBe("");
      expect(run.status).toBe(64);
    }
  });

  test("a file written with the earlier command form updates cleanly", () => {
    const projection = planFor(["echo 'one'"]);
    const [current] = unwrap(planWrites(projection, () => null));
    const document = JSON.parse(current?.content ?? "{}") as {
      scripts: { command: string }[];
    };
    const [script] = document.scripts;
    if (script === undefined) {
      throw new Error("expected a setup script");
    }
    script.command =
      ": biner-setup fmt-v3; printf %s ZWNobyAnb25lJwo= | base64 -d | sh";
    const earlier = `${JSON.stringify(document, null, 2)}\n`;
    const writes = unwrap(planWrites(projection, () => earlier));
    const state = {
      emitterFormatVersion: 3,
      files: {
        "t3.json": {
          kind: "file" as const,
          lastEmittedHash: contentHash(earlier),
        },
      },
      generator: "biner",
      inputHash: "earlier",
    };
    for (const history of [state, null]) {
      const report = classifyWrites(writes, history);
      expect(report.refusals).toEqual([]);
      expect(report.files[0]?.status.kind).toBe("update-managed");
    }
    expect(writes[0]?.content).toBe(current?.content ?? "");
  });
});
