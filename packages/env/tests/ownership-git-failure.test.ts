import { expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import type { Env } from "../src/pipeline";
import { createScratch } from "./support/scratch";
import { describeWithGit, SLOW } from "./support/slow";
import { applyValue, checkoutEnv, checkValue } from "./support/upgrade";

const config = (setup: string) => ({
  setup: { run: [`echo ${setup}`] },
  targets: ["bb"],
  version: 1,
});

const OUTPUT = ".bb-env-setup.sh";

/** Puts a `git` first on PATH that runs `body` before handing over to the real one. */
const withGit = (root: string, env: Env, body: string): Env => {
  const real = Bun.which("git", { PATH: env["PATH"] ?? "" });
  const bin = path.join(root, "stub-bin");
  mkdirSync(bin, { recursive: true });
  const stub = path.join(bin, "git");
  writeFileSync(stub, `#!/bin/sh\n${body}\nexec "${real}" "$@"\n`);
  chmodSync(stub, 0o755);
  return { ...env, PATH: `${bin}:${env["PATH"] ?? ""}` };
};

describeWithGit("when Git cannot say which repository this is", () => {
  const cases = [
    {
      body: 'echo "fatal: detected dubious ownership" >&2; exit 128',
      name: "every Git command fails",
      reason: /dubious ownership/u,
    },
    {
      body: 'case "$*" in *remote.origin.url*) exec sleep 5;; esac',
      name: "the remote lookup runs out of time",
      reason: /remote\.origin\.url failed/u,
    },
  ];
  for (const { body, name, reason } of cases) {
    test(
      `keeps a hand-edited generated file when ${name}`,
      () => {
        using fixture = createScratch({ layers: [] });
        const root = fixture.repo.dir;
        const url = "https://example.invalid/team/project.git";
        fixture.repo.git("remote", "set-url", "origin", url);
        const env = checkoutEnv(root, fixture.env);
        applyValue(root, env, config("one"));
        const file = path.join(root, OUTPUT);
        const edited = `${readFileSync(file, "utf-8")}\n# authored edit\n`;
        writeFileSync(file, edited);

        const broken = withGit(fixture.root, env, body);
        const report = checkValue(root, broken, config("two"));

        expect(report.report.refusals.join("\n")).toMatch(reason);
        expect(() => applyValue(root, broken, config("two"))).toThrow(reason);
        expect(readFileSync(file, "utf-8")).toBe(edited);
      },
      SLOW
    );
  }

  const brokenEntries = [
    {
      name: "its .git entry is a broken link",
      prepare: (root: string) => {
        rmSync(path.join(root, ".git"), { force: true, recursive: true });
        symlinkSync("missing-git-directory", path.join(root, ".git"));
        return root;
      },
    },
    {
      name: "it is reached through a link and its .git entry is broken",
      prepare: (root: string, scratch: string) => {
        rmSync(path.join(root, ".git"), { force: true, recursive: true });
        writeFileSync(path.join(root, ".git"), "gitdir: missing\n");
        const nested = path.join(root, "nested");
        mkdirSync(nested);
        writeFileSync(
          path.join(nested, OUTPUT),
          readFileSync(path.join(root, OUTPUT))
        );
        const link = path.join(scratch, "link");
        symlinkSync(nested, link);
        return link;
      },
    },
  ];
  for (const { name, prepare } of brokenEntries) {
    test(
      `keeps a generated file when ${name}`,
      () => {
        using fixture = createScratch({ layers: [] });
        const root = fixture.repo.dir;
        const env = checkoutEnv(root, fixture.env);
        applyValue(root, env, config("one"));
        const target = prepare(root, fixture.root);
        const before = readFileSync(path.join(target, OUTPUT), "utf-8");
        const reason = /rev-parse --git-common-dir failed/u;

        const report = checkValue(target, env, config("two"));

        expect(report.report.refusals.join("\n")).toMatch(reason);
        expect(() => applyValue(target, env, config("two"))).toThrow(reason);
        expect(readFileSync(path.join(target, OUTPUT), "utf-8")).toBe(before);
      },
      SLOW
    );
  }

  test(
    "keeps a hand-edited generated file when .git is a dangling symlink",
    () => {
      using fixture = createScratch({ layers: [] });
      const root = fixture.repo.dir;
      const env = checkoutEnv(root, fixture.env);
      applyValue(root, env, config("one"));
      const file = path.join(root, OUTPUT);
      const edited = `${readFileSync(file, "utf-8")}\n# authored edit\n`;
      writeFileSync(file, edited);

      rmSync(path.join(root, ".git"), { force: true, recursive: true });
      symlinkSync("missing-git-target", path.join(root, ".git"));

      const report = checkValue(root, env, config("two"));
      expect(report.report.refusals.join("\n")).toMatch(/rev-parse/u);
      expect(() => applyValue(root, env, config("two"))).toThrow(/rev-parse/u);
      expect(readFileSync(file, "utf-8")).toBe(edited);
    },
    SLOW
  );

  test(
    "still updates generated files where there is no history to miss",
    () => {
      using fixture = createScratch({ layers: [] });
      const root = fixture.repo.dir;
      const env = checkoutEnv(root, fixture.env);
      applyValue(root, env, config("one"));
      const generated = readFileSync(path.join(root, OUTPUT), "utf-8");

      const clone = fixture.gitClone("clone");
      const plain = path.join(fixture.root, "plain");
      for (const dir of [clone.dir, plain]) {
        const file = path.join(dir, OUTPUT);
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, generated);
        const fresh = checkoutEnv(dir, fixture.env);
        expect(checkValue(dir, fresh, config("two")).report.refusals).toEqual(
          []
        );
      }
      rmSync(plain, { force: true, recursive: true });
    },
    SLOW
  );
});
