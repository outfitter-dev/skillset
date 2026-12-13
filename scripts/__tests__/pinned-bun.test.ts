import { describe, expect, test } from "bun:test";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  readFile,
  readlink,
  realpath,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";

import {
  adoptPinnedBun,
  ensurePinnedBunx,
  isTransientSpawnFailure,
  pinnedBunExecutableName,
  pinnedBunFallbackFailure,
  pinnedBunxExecutableName,
  pinnedBunRootState,
  publishPinnedBunCache,
  replaceWindowsBunx,
} from "../pinned-bun";
import { createTestFixtureRoot } from "../test-helpers/fixture-root";

/**
 * `~/.bun/bin/bun` is a contested path. Every repository whose agent bootstrap
 * installs a pinned Bun writes that same file, and `scripts/test-sandbox.ts`
 * puts the resolved interpreter's directory on `PATH` for a whole run. While
 * resolution returned that directory, a bootstrap starting in another
 * repository could change which interpreter this run's subprocesses got,
 * halfway through a gate. That is observed behaviour, not a hypothesis: a
 * SET-607 timing sample was discarded when the path changed version mid-run.
 *
 * These tests pin the property that prevents it. Adoption takes an explicit
 * source and target because inside the test sandbox the running interpreter is
 * already the cached one, which would make the property vacuously true.
 */
async function temporaryDir(label: string): Promise<string> {
  return createTestFixtureRoot(`skillset-pinned-bun-${label}-`);
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected promise to reject");
}

/**
 * A stand-in interpreter that reports the version asked of it.
 *
 * POSIX only: on Windows `pinnedBunExecutableName()` names this `bun.exe`, and
 * a shell script under that name cannot be executed directly, so the suites
 * that use it are skipped there rather than asserting something untrue.
 */
async function fakeInterpreter(version: string): Promise<string> {
  const dir = await temporaryDir("ambient");
  const path = join(dir, pinnedBunExecutableName());
  await writeFile(path, `#!/bin/sh\necho "${version}"\n`);
  await chmod(path, 0o755);
  return path;
}

const posix = process.platform !== "win32";

describe.skipIf(!posix)("ensurePinnedBunx", () => {
  async function binDir(): Promise<string> {
    const dir = await temporaryDir("bunx-repair");
    await copyFile(await fakeInterpreter("9.9.9"), join(dir, "bun"));
    return dir;
  }

  test("replaces a dangling staged-path link", async () => {
    const dir = await binDir();
    const bunx = join(dir, "bunx");
    await symlink(join(dir, "deleted-staging", "bun"), bunx);

    await ensurePinnedBunx(dir);

    expect(await readlink(bunx)).toBe("bun");
    const child = Bun.spawn({ cmd: [bunx, "--version"], stdout: "pipe" });
    expect((await new Response(child.stdout).text()).trim()).toBe("9.9.9");
    expect(await child.exited).toBe(0);
  });

  test("fails closed when the sibling interpreter is absent", async () => {
    const dir = await temporaryDir("bunx-missing-bun");
    const bunx = join(dir, "bunx");
    await symlink("bun", bunx);

    await expect(ensurePinnedBunx(dir)).rejects.toThrow(
      "pinned Bun interpreter is missing or unusable"
    );
    expect(await readlink(bunx)).toBe("bun");
  });

  test("replaces an existing wrong executable", async () => {
    const dir = await binDir();
    const bunx = join(dir, "bunx");
    await writeFile(bunx, '#!/bin/sh\necho "1.2.3"\n');
    await chmod(bunx, 0o755);

    await ensurePinnedBunx(dir);

    expect(await readlink(bunx)).toBe("bun");
  });

  test("concurrent repairs converge on the owned relative link", async () => {
    const dir = await binDir();
    const bunx = join(dir, "bunx");
    await symlink("wrong-bun", bunx);

    await Promise.all(Array.from({ length: 8 }, () => ensurePinnedBunx(dir)));

    expect(await readlink(bunx)).toBe("bun");
  });
});

test("ensurePinnedBunx repairs a stale Windows-style copy", async () => {
  const dir = await temporaryDir("bunx-windows-repair");
  const bun = join(dir, "bun.exe");
  const bunx = join(dir, "bunx.exe");
  await writeFile(bun, "pinned runtime");
  await chmod(bun, 0o755);
  await writeFile(bunx, "ambient runtime");

  await Promise.all(
    Array.from({ length: 4 }, () =>
      ensurePinnedBunx(dir, "bun.exe", "bunx.exe", "win32")
    )
  );

  expect(await readFile(bunx, "utf8")).toBe("pinned runtime");
});

for (const code of ["EBUSY", "EMFILE", "EACCES"] as const) {
  test(`a Windows shim hash failure (${code}) leaves the cache unclassified and untouched`, async () => {
    const root = await temporaryDir("bunx-unreadable");
    const bin = join(root, "bin");
    await mkdir(bin);
    const interpreter = join(bin, "bun.exe");
    const shim = join(bin, "bunx.exe");
    await writeFile(interpreter, "pinned runtime");
    await chmod(interpreter, 0o755);
    await writeFile(shim, "existing shim");
    const before = await stat(shim);
    const unavailable = Object.assign(new Error(code), { code });
    const hash = (file: string) =>
      file === shim ? Promise.reject(unavailable) : Promise.resolve("hash");

    expect(await pinnedBunRootState(root, "1.4.0", "bun.exe", "win32", hash)).toBe("unknown");
    const failure = await rejectionOf(
      ensurePinnedBunx(bin, "bun.exe", "bunx.exe", "win32", hash)
    );
    const fallback = new Error("installer failed");
    const combined = pinnedBunFallbackFailure(fallback, failure);
    if (code === "EMFILE") {
      expect(failure).toBe(unavailable);
      expect(combined).toBe(fallback);
    } else {
      expect(failure).toMatchObject({ cause: unavailable, code });
      expect((combined as Error).message).toContain("could not inspect pinned bunx");
      expect((combined as Error).message).toContain(shim);
      expect((combined as Error).message).toContain("installer failed");
    }
    expect(await readFile(shim, "utf-8")).toBe("existing shim");
    const after = await stat(shim);
    expect(after.ino).toBe(before.ino);
  });
}

describe("replaceWindowsBunx", () => {
  // Windows refuses to rename over a file another handle holds open (a
  // concurrent repair hashing it, or a scanner) with EPERM. POSIX rename never
  // does, so the contention is injected to exercise the Windows branch here.
  const contended = (code: string) =>
    Object.assign(new Error(`${code}: rename`), { code });

  test("retries a contended replace until it lands", async () => {
    let calls = 0;
    const delays: number[] = [];
    await replaceWindowsBunx(
      "staged",
      "target",
      () => Promise.resolve(false),
      () => {
        calls += 1;
        if (calls < 3) {
          throw contended(calls === 1 ? "EPERM" : "EBUSY");
        }
        return Promise.resolve();
      },
      (milliseconds) => {
        delays.push(milliseconds);
        return Promise.resolve();
      }
    );
    expect(calls).toBe(3);
    expect(delays).toEqual([50, 100]);
  });

  test("stops once a concurrent repair has published the pinned copy", async () => {
    let calls = 0;
    await replaceWindowsBunx("staged", "target", async () => true, async () => {
      calls += 1;
      throw contended("EPERM");
    });
    expect(calls).toBe(1);
  });

  test("rechecks a locked concurrent publication before touching the shim again", async () => {
    let inspections = 0;
    let renames = 0;
    const delays: number[] = [];
    await replaceWindowsBunx(
      "staged",
      "target",
      () => {
        inspections += 1;
        if (inspections < 3) {
          throw contended(inspections === 1 ? "EBUSY" : "EACCES");
        }
        return Promise.resolve(true);
      },
      () => {
        renames += 1;
        throw contended("EPERM");
      },
      (ms) => {
        delays.push(ms);
        return Promise.resolve();
      }
    );
    expect({ delays, inspections, renames }).toEqual({
      delays: [50, 100],
      inspections: 3,
      renames: 1,
    });
  });

  test("preserves the original contention for fallback when every publication check is locked", async () => {
    const renameError = contended("EPERM");
    const delays: number[] = [];
    let inspections = 0;
    let renames = 0;
    const failure = await rejectionOf(replaceWindowsBunx(
      "staged",
      "target",
      () => {
        inspections += 1;
        throw contended("EBUSY");
      },
      () => {
        renames += 1;
        throw renameError;
      },
      (ms) => {
        delays.push(ms);
        return Promise.resolve();
      }
    ));
    expect(inspections).toBe(10);
    expect(renames).toBe(1);
    expect(delays).toEqual([50, 100, 150, 200, 250, 300, 350, 400, 450]);
    expect(failure).toMatchObject({ cause: renameError, code: "EPERM" });
    const fallback = new Error("installer failed");
    const combined = pinnedBunFallbackFailure(fallback, failure);
    expect(combined).toBeInstanceOf(AggregateError);
    expect((combined as AggregateError).errors).toEqual([failure, fallback]);
  });

  test("resumes replacement only after a locked shim can be classified as stale", async () => {
    const order: string[] = [];
    await replaceWindowsBunx(
      "staged",
      "target",
      () => {
        order.push("inspect");
        if (order.length === 2) {
          throw contended("EPERM");
        }
        return Promise.resolve(false);
      },
      () => {
        order.push("rename");
        if (order.length === 1) {
          throw contended("EBUSY");
        }
        return Promise.resolve();
      },
      () => Promise.resolve()
    );
    expect(order).toEqual(["rename", "inspect", "inspect", "rename"]);
  });

  test("propagates inspection errors unrelated to Windows contention", async () => {
    const unavailable = contended("EMFILE");
    const failure = await rejectionOf(replaceWindowsBunx(
      "staged",
      "target",
      () => Promise.reject(unavailable),
      () => Promise.reject(contended("EPERM")),
      () => Promise.resolve()
    ));
    expect(failure).toBe(unavailable);
  });

  test("explains exhausted contention without waiting in the test", async () => {
    let calls = 0;
    const delays: number[] = [];
    const contention = contended("EPERM");
    const replacement = replaceWindowsBunx(
      "staged",
      "target",
      () => Promise.resolve(false),
      () => {
        calls += 1;
        throw contention;
      },
      (milliseconds) => {
        delays.push(milliseconds);
        return Promise.resolve();
      }
    );
    const failure = await rejectionOf(replacement);
    expect(calls).toBe(10);
    expect(delays).toEqual([50, 100, 150, 200, 250, 300, 350, 400, 450]);
    expect(failure).toMatchObject({ cause: contention, code: "EPERM" });
    expect((failure as Error).message).toContain(
      "could not replace pinned bunx at target after 10 attempts because it remains in use"
    );
  });

  test("does not retry an unrelated failure", async () => {
    let calls = 0;
    const delays: number[] = [];
    const unrelated = contended("ENOENT");
    const replacement = replaceWindowsBunx(
      "staged",
      "target",
      () => Promise.resolve(false),
      () => {
        calls += 1;
        throw unrelated;
      },
      (milliseconds) => {
        delays.push(milliseconds);
        return Promise.resolve();
      }
    );
    const failure = await rejectionOf(replacement);
    expect(calls).toBe(1);
    expect(delays).toEqual([]);
    expect(failure).toBe(unrelated);
  });

  test("retains exhausted repair context only when fallback provisioning fails", async () => {
    const contention = contended("EPERM");
    const replacement = replaceWindowsBunx(
      "staged",
      "target",
      () => Promise.resolve(false),
      () => {
        throw contention;
      },
      () => Promise.resolve()
    );
    const repairFailure = await rejectionOf(replacement);
    const fallbackFailure = new Error("installer failed");

    const failure = pinnedBunFallbackFailure(
      fallbackFailure,
      repairFailure
    );

    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors).toEqual([
      repairFailure,
      fallbackFailure,
    ]);
    expect(failure).toMatchObject({ cause: fallbackFailure });
    expect((failure as Error).message).toContain(
      "could not replace pinned bunx at target"
    );
    expect((failure as Error).message).toContain("installer failed");
  });

  test("leaves fallback failures unchanged after unrelated repair errors", () => {
    const fallbackFailure = new Error("installer failed");
    expect(
      pinnedBunFallbackFailure(
        fallbackFailure,
        contended("ENOENT")
      )
    ).toBe(fallbackFailure);
  });
});

describe.skipIf(!posix)("adoptPinnedBun", () => {
  test("publishes a copy that is independent of the source path", async () => {
    const version = "9.9.9";
    const source = await fakeInterpreter(version);
    const targetRoot = join(await temporaryDir("cache"), version);

    await adoptPinnedBun(version, targetRoot, source);

    const published = join(targetRoot, "bin", pinnedBunExecutableName());
    const [copy, original] = await Promise.all([
      stat(published),
      stat(await realpath(source)),
    ]);
    // A distinct inode is what makes the cached interpreter immune to later
    // writes at the source name, however the installer performs them.
    expect(copy.ino).not.toBe(original.ino);
    expect(copy.size).toBe(original.size);
    expect(copy.mode & 0o111).not.toBe(0);
  });

  test("the published interpreter reports the adopted version", async () => {
    const version = "9.9.9";
    const source = await fakeInterpreter(version);
    const targetRoot = join(await temporaryDir("cache"), version);

    await adoptPinnedBun(version, targetRoot, source);

    const child = Bun.spawn({
      cmd: [join(targetRoot, "bin", pinnedBunExecutableName()), "--version"],
      stdout: "pipe",
    });
    expect((await new Response(child.stdout).text()).trim()).toBe(version);
    expect(await child.exited).toBe(0);
  });

  test("publishes a bunx beside the interpreter", async () => {
    // `scripts/package-smoke.ts` runs the packed CLI through `bunx`, inside
    // `bun run check`. A cache root holding only `bun` leaves `bunx` to resolve
    // from the rest of PATH, where it is a symlink to the contested
    // ~/.bun/bin/bun this whole change exists to stop depending on.
    const version = "9.9.9";
    const targetRoot = join(await temporaryDir("cache"), version);

    await adoptPinnedBun(version, targetRoot, await fakeInterpreter(version));

    const bunxPath = join(targetRoot, "bin", pinnedBunxExecutableName());
    expect(await Bun.file(bunxPath).exists()).toBe(true);
    const child = Bun.spawn({ cmd: [bunxPath, "--version"], stdout: "pipe" });
    expect((await new Response(child.stdout).text()).trim()).toBe(version);
    expect(await child.exited).toBe(0);
  });

  test("an ambient replacement cannot redirect a running gate's next bun lookup", async () => {
    const version = "9.9.9";
    const source = await fakeInterpreter(version);
    const targetRoot = join(await temporaryDir("cache"), version);
    await adoptPinnedBun(version, targetRoot, source);

    const runRoot = await temporaryDir("run");
    const started = join(runRoot, "started");
    const proceed = join(runRoot, "proceed");
    const child = Bun.spawn({
      cmd: [
        "/bin/sh",
        "-c",
        ': > "$STARTED"; while [ ! -e "$PROCEED" ]; do sleep 0.01; done; bun --version',
      ],
      env: {
        ...process.env,
        PATH: [join(targetRoot, "bin"), dirname(source), process.env.PATH]
          .filter(Boolean)
          .join(delimiter),
        PROCEED: proceed,
        STARTED: started,
      },
      stdout: "pipe",
    });
    try {
      const deadline = Date.now() + 5_000;
      while (!(await Bun.file(started).exists()) && Date.now() < deadline) {
        await Bun.sleep(10);
      }
      expect(await Bun.file(started).exists()).toBe(true);
      await writeFile(source, '#!/bin/sh\necho "1.2.3"\n');
    } finally {
      await writeFile(proceed, "");
    }

    expect((await new Response(child.stdout).text()).trim()).toBe(version);
    expect(await child.exited).toBe(0);
  });

  test("republishing an already valid cache root is a no-op", async () => {
    const version = "9.9.9";
    const source = await fakeInterpreter(version);
    const targetRoot = join(await temporaryDir("cache"), version);
    const published = join(targetRoot, "bin", pinnedBunExecutableName());

    await adoptPinnedBun(version, targetRoot, source);
    const first = await stat(published);
    await adoptPinnedBun(version, targetRoot, source);
    const second = await stat(published);

    expect(second.ino).toBe(first.ino);
  });

  test("refuses a source that does not report the requested version", async () => {
    const source = await fakeInterpreter("1.2.3");
    const targetRoot = join(await temporaryDir("cache"), "9.9.9");

    await expect(
      adoptPinnedBun("9.9.9", targetRoot, source)
    ).rejects.toThrow(/does not report bun-v9\.9\.9/u);
  });
});

describe.skipIf(!posix)("pinnedBunRootState", () => {
  test("reports a root holding the requested interpreter as valid", async () => {
    const version = "9.9.9";
    const targetRoot = join(await temporaryDir("cache"), version);
    await adoptPinnedBun(version, targetRoot, await fakeInterpreter(version));

    expect(await pinnedBunRootState(targetRoot, version, "bun")).toBe("valid");
  });

  test("reports a root holding a different interpreter as invalid", async () => {
    const targetRoot = join(await temporaryDir("cache"), "9.9.9");
    await adoptPinnedBun("1.2.3", targetRoot, await fakeInterpreter("1.2.3"));

    expect(await pinnedBunRootState(targetRoot, "9.9.9", "bun")).toBe("invalid");
  });

  test("reports a symlinked interpreter as invalid, even at the right version", async () => {
    // A link into a mutable install such as ~/.bun/bin/bun would let a later
    // rewrite of its target change the interpreter a running gate uses.
    const version = "9.9.9";
    const targetRoot = join(await temporaryDir("cache"), version);
    const binDir = join(targetRoot, "bin");
    await mkdir(binDir, { recursive: true });
    await symlink(await fakeInterpreter(version), join(binDir, "bun"));
    await symlink("bun", join(binDir, "bunx"));

    expect(await pinnedBunRootState(targetRoot, version, "bun")).toBe("invalid");
  });

  test("reports a symlinked root or bin directory as invalid", async () => {
    // Either link would route the interpreter, and any bunx repair, through
    // a directory this cache does not own, such as ~/.bun.
    const version = "9.9.9";
    const cache = await temporaryDir("cache");
    const realRoot = join(cache, "real");
    await adoptPinnedBun(version, realRoot, await fakeInterpreter(version));
    expect(await pinnedBunRootState(realRoot, version, "bun")).toBe("valid");

    const linkedRoot = join(cache, "linked-root");
    await symlink(realRoot, linkedRoot);
    expect(await pinnedBunRootState(linkedRoot, version, "bun")).toBe("invalid");

    const linkedBin = join(cache, "linked-bin");
    await mkdir(linkedBin);
    await symlink(join(realRoot, "bin"), join(linkedBin, "bin"));
    expect(await pinnedBunRootState(linkedBin, version, "bun")).toBe("invalid");
  });

  test("reports a root without the pinned bunx as invalid", async () => {
    // A same-version root published by a checkout that predates the shim
    // holds only `bun`; accepting it would leave `bunx` to the ambient PATH.
    const version = "9.9.9";
    const targetRoot = join(await temporaryDir("cache"), version);
    const binDir = join(targetRoot, "bin");
    await mkdir(binDir, { recursive: true });
    await copyFile(await fakeInterpreter(version), join(binDir, "bun"));

    expect(await pinnedBunRootState(targetRoot, version, "bun")).toBe("invalid");
  });

  test("reports a corrupt interpreter as invalid, so it is replaced", async () => {
    // An interrupted install leaves a file that cannot be executed. That is a
    // real answer about the file and SET-604 requires publication to replace
    // it; only the host running out of capacity is treated as "ask again".
    const targetRoot = join(await temporaryDir("cache"), "9.9.9");
    const binDir = join(targetRoot, "bin");
    await mkdir(binDir, { recursive: true });
    const binPath = join(binDir, "bun");
    await writeFile(binPath, "not an executable\n");
    await chmod(binPath, 0o755);

    expect(await pinnedBunRootState(targetRoot, "9.9.9", "bun")).toBe("invalid");
  });
});

test.skipIf(!posix || process.getuid?.() === 0)(
  "publication leaves a cache it cannot inspect untouched",
  async () => {
    const parent = await temporaryDir("bun-unreadable");
    const version = "9.9.9";
    const source = await fakeInterpreter(version);
    const staging = join(parent, "staging");
    const target = join(parent, "target");
    await adoptPinnedBun(version, staging, source);
    await adoptPinnedBun(version, target, source);
    const bin = join(target, "bin");
    const before = await stat(target);
    const delays: number[] = [];
    await chmod(bin, 0o000);
    try {
      expect(await pinnedBunRootState(target, version, "bun")).toBe("unknown");
      await expect(
        publishPinnedBunCache(version, staging, target, "bun", (wait) => {
          delays.push(wait);
          return Promise.resolve();
        })
      ).rejects.toThrow("existing cache was left untouched");
    } finally {
      await chmod(bin, 0o755);
    }
    const after = await stat(target);
    expect(after.ino).toBe(before.ino);
    expect(delays).toEqual([50, 100, 150, 200, 250]);
    expect(await pinnedBunRootState(target, version, "bun")).toBe("valid");
    expect(await pinnedBunRootState(staging, version, "bun")).toBe("valid");
  }
);

test("resolvePinnedBun repairs a legacy cache in place and reuses it on the next run", async () => {
  const home = await temporaryDir("home");
  const { version } = Bun;
  const cacheRoot = join(
    home,
    ".cache",
    "skillset",
    "bun",
    `${process.platform}-${process.arch}`,
    version
  );
  const binDir = join(cacheRoot, "bin");
  const binPath = join(binDir, pinnedBunExecutableName());
  await writeFile(join(home, ".bun-version"), version);
  await mkdir(binDir, { recursive: true });
  await copyFile(process.execPath, binPath);
  const before = await lstat(binPath, { bigint: true });

  // Bun caches the home directory on startup. Refuse to touch a real cache
  // if the child ignored the fixture profile.
  const expectCachedRuntime = (): void => {
    const probe = Bun.spawnSync({
      cmd: [
        process.execPath,
        "-e",
        `import { pinnedBunRoot, resolvePinnedBun } from "./pinned-bun.ts";
         if (pinnedBunRoot(Bun.version) !== process.env.EXPECTED_CACHE) throw new Error("unexpected home");
         console.log(JSON.stringify(await resolvePinnedBun(process.env.HOME)));`,
      ],
      cwd: join(import.meta.dir, ".."),
      env: {
        ...process.env,
        EXPECTED_CACHE: cacheRoot,
        HOME: home,
        PATH: binDir,
        USERPROFILE: home,
      },
    });
    expect(probe.exitCode, probe.stderr.toString()).toBe(0);
    expect(JSON.parse(probe.stdout.toString())).toEqual({
      binDir,
      binPath,
      source: "cached",
      version,
    });
  };

  expectCachedRuntime();
  const shim = join(binDir, pinnedBunxExecutableName());
  const repaired = await lstat(shim, { bigint: true });

  expectCachedRuntime();
  const reused = await lstat(shim, { bigint: true });
  const after = await lstat(binPath, { bigint: true });
  expect(reused.ino).toBe(repaired.ino);
  expect(after.ino).toBe(before.ino);
});

describe("isTransientSpawnFailure", () => {
  test("treats momentary host conditions as retryable", () => {
    // ETXTBSY is the reason this classification exists: it is what exec
    // returns while another process is still writing the file, which is this
    // cache's own publication window.
    for (const code of ["EAGAIN", "EBUSY", "EMFILE", "ENFILE", "ENOMEM", "ETXTBSY"]) {
      expect(isTransientSpawnFailure(Object.assign(new Error(code), { code }))).toBe(
        true
      );
    }
  });

  test("treats a verdict about the file itself as final", () => {
    for (const code of ["ENOEXEC", "EACCES", "ENOENT", "EPERM"]) {
      expect(isTransientSpawnFailure(Object.assign(new Error(code), { code }))).toBe(
        false
      );
    }
    expect(isTransientSpawnFailure(new Error("no code"))).toBe(false);
    expect(isTransientSpawnFailure(undefined)).toBe(false);
  });
});
