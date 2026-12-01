import { expect, test } from "bun:test";
import {
  access,
  chmod,
  lstat,
  mkdir,
  readFile,
  readlink,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, sep } from "node:path";

import { createTestFixtureRoot } from "../test-helpers/fixture-root";
import {
  pinnedBunExecutableName,
  pinnedBunInstallCommand,
  pinnedBunRoot,
  prependExecutablePath,
  prependExecutablePathInEnv,
  publishPinnedBunCache,
} from "../pinned-bun";
import { resolveTestRepoIdentity, TEST_SANDBOX_LEASE } from "../test-sandbox-retention";

const runner = join(import.meta.dir, "..", "test-sandbox.ts");

test("SET-604: pinned runtimes use a host-specific persistent cache", () => {
  expect(pinnedBunRoot("1.2.3")).toBe(
    join(
      homedir(),
      ".cache",
      "skillset",
      "bun",
      `${process.platform}-${process.arch}`,
      "1.2.3"
    )
  );
});

test("SET-604: pinned runtime installation is native to each host", () => {
  expect(pinnedBunExecutableName("linux")).toBe("bun");
  expect(pinnedBunExecutableName("win32")).toBe("bun.exe");
  expect(pinnedBunInstallCommand("1.4.0", "linux")).toEqual([
    "bash",
    "-c",
    'curl -fsSL https://bun.com/install | bash -s -- "bun-v1.4.0"',
  ]);
  expect(pinnedBunInstallCommand("1.4.0", "win32")).toEqual([
    "powershell.exe",
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    'iex "& {$(irm https://bun.com/install.ps1)} -Version 1.4.0"',
  ]);
});

test("SET-604: pinned runtime PATH precedence uses the host delimiter", () => {
  expect(
    prependExecutablePath("C:\\cache\\bun", "C:\\Windows;C:\\Git", ";")
  ).toBe("C:\\cache\\bun;C:\\Windows;C:\\Git");
  expect(prependExecutablePath("/cache/bun", "/usr/bin:/bin", ":")).toBe(
    "/cache/bun:/usr/bin:/bin"
  );
  expect(prependExecutablePath("/cache/bun", undefined, ":")).toBe(
    "/cache/bun"
  );
});

test("Windows search path keeps its existing value under one PATH key", () => {
  const env: Record<string, string | undefined> = {
    Path: "C:\\Windows;C:\\Git\\cmd",
    TEMP: "D:\\a\\_temp",
  };
  prependExecutablePathInEnv(env, "C:\\cache\\bun", "win32");
  expect(env).toEqual({
    PATH: "C:\\cache\\bun;C:\\Windows;C:\\Git\\cmd",
    TEMP: "D:\\a\\_temp",
  });
  const posix: Record<string, string | undefined> = { PATH: "/usr/bin" };
  prependExecutablePathInEnv(posix, "/cache/bun", "linux");
  expect(posix.PATH).toBe(`/cache/bun${delimiter}/usr/bin`);
});

for (const staleKind of [
  "wrong-version",
  "non-executable",
  "spawn-invalid",
  "partial",
  "missing-bunx",
  "symlinked",
] as const) {
  test(`SET-604: pinned runtime publication replaces a ${staleKind} cache`, async () => {
    if (process.platform === "win32") return;

    const root = await createTestFixtureRoot("skillset-bun-publish-");
    const target = join(root, "target");
    const staging = join(root, "staging");
    await writeFakeBun(staging, "1.4.0");
    if (staleKind === "partial") {
      await mkdir(target);
      await writeFile(join(target, "interrupted-install"), "partial\n");
    } else if (staleKind === "spawn-invalid") {
      const binPath = join(target, "bin", "bun");
      await mkdir(dirname(binPath), { recursive: true });
      await writeFile(binPath, "not an executable\n");
      await chmod(binPath, 0o755);
    } else if (staleKind === "missing-bunx") {
      // A concurrent legacy publisher: the right version, but no shim.
      await writeFakeBun(target, "1.4.0", 0o755, { bunx: false });
    } else if (staleKind === "symlinked") {
      await writeFakeBun(join(root, "ambient"), "1.4.0");
      await mkdir(join(target, "bin"), { recursive: true });
      await symlink(join(root, "ambient", "bin", "bun"), join(target, "bin", "bun"));
      await symlink("bun", join(target, "bin", "bunx"));
    } else {
      await writeFakeBun(
        target,
        staleKind === "wrong-version" ? "1.3.0" : "1.4.0",
        staleKind === "non-executable" ? 0o644 : 0o755
      );
    }

    await publishPinnedBunCache("1.4.0", staging, target);

    expect(await runVersion(join(target, "bin", "bun"))).toBe("1.4.0");
    expect((await lstat(join(target, "bin", "bun"))).isSymbolicLink()).toBe(false);
    expect(await readlink(join(target, "bin", "bunx"))).toBe("bun");
    await expect(access(staging)).rejects.toThrow();
    expect(
      await Array.fromAsync(new Bun.Glob("target.invalid-*").scan(root))
    ).toEqual([]);
  });
}

test("SET-604: pinned runtime publication rejects a wrong staged version", async () => {
  if (process.platform === "win32") return;

  const root = await createTestFixtureRoot("skillset-bun-staging-");
  const target = join(root, "target");
  const staging = join(root, "staging");
  await writeFakeBun(staging, "1.3.0");

  await expect(
    publishPinnedBunCache("1.4.0", staging, target)
  ).rejects.toThrow("staged runtime does not report bun-v1.4.0");

  await expect(access(staging)).resolves.toBeNull();
  await expect(access(target)).rejects.toThrow();
});

test("SET-604: concurrent pinned runtime publishers accept only a valid winner", async () => {
  if (process.platform === "win32") return;

  const root = await createTestFixtureRoot("skillset-bun-race-");
  const target = join(root, "target");
  const first = join(root, "first");
  const second = join(root, "second");
  await Promise.all([
    writeFakeBun(target, "1.3.0"),
    writeFakeBun(first, "1.4.0"),
    writeFakeBun(second, "1.4.0"),
  ]);

  await Promise.all([
    publishPinnedBunCache("1.4.0", first, target),
    publishPinnedBunCache("1.4.0", second, target),
  ]);

  expect(await runVersion(join(target, "bin", "bun"))).toBe("1.4.0");
});

test("SET-388: fresh runner isolates XDG, preserves HOME, and cleans its sandbox", async () => {
  const decoy = await decoyEnvironment();
  const before = await decoySnapshot(decoy.files);
  const result = await run(
    [
      "bun",
      "-e",
      "const fs=await import('node:fs/promises');console.log(JSON.stringify({count:process.env.GIT_CONFIG_COUNT,git:[process.env.GIT_CONFIG_GLOBAL,process.env.GIT_CONFIG_SYSTEM],gitSizes:await Promise.all([process.env.GIT_CONFIG_GLOBAL,process.env.GIT_CONFIG_SYSTEM].map(async(path)=>(await fs.stat(path)).size)),home:process.env.HOME,marker:process.env.SKILLSET_TEST_SANDBOX,noSystem:process.env.GIT_CONFIG_NOSYSTEM,prompt:process.env.GIT_TERMINAL_PROMPT,xdg:[process.env.XDG_CONFIG_HOME,process.env.XDG_CACHE_HOME,process.env.XDG_DATA_HOME,process.env.XDG_STATE_HOME]}))",
    ],
    decoy.env
  );

  expect(result.exitCode, result.stderr).toBe(0);
  const observed = JSON.parse(result.stdout.trim()) as {
    readonly count?: string;
    readonly git: readonly string[];
    readonly gitSizes: readonly number[];
    readonly home: string;
    readonly marker: string;
    readonly noSystem: string;
    readonly prompt: string;
    readonly xdg: readonly string[];
  };
  expect(observed.home).toBe(decoy.home);
  // The decoys also live under a `skillset-test-*` sandbox (the parent run's),
  // so a name match cannot tell replaced roots from inherited ones: require
  // containment in this runner's own sandbox and inequality with the decoy.
  const sandboxRoot = dirname(observed.marker);
  const expectedReplacements: readonly (readonly [string, string])[] = [
    [observed.xdg[0]!, decoy.env.XDG_CONFIG_HOME],
    [observed.xdg[1]!, decoy.env.XDG_CACHE_HOME],
    [observed.xdg[2]!, decoy.env.XDG_DATA_HOME],
    [observed.xdg[3]!, decoy.env.XDG_STATE_HOME],
    [observed.git[0]!, decoy.env.GIT_CONFIG_GLOBAL],
    [observed.git[1]!, decoy.env.GIT_CONFIG_SYSTEM],
  ];
  for (const [path, decoyValue] of expectedReplacements) {
    expect(isStrictlyInside(sandboxRoot, path), `${path} in ${sandboxRoot}`).toBeTrue();
    expect(path).not.toBe(decoyValue);
  }
  expect(observed.gitSizes).toEqual([0, 0]);
  expect(observed.noSystem).toBe("1");
  expect(observed.prompt).toBe("0");
  expect(observed.count).toBeUndefined();
  await expect(access(observed.marker)).rejects.toThrow();
  expect(await decoySnapshot(decoy.files)).toEqual(before);
});

test("SET-388: sandbox containment rejects prefix siblings", () => {
  const root = join(sep, "tmp", "skillset-test-abc");
  expect(isStrictlyInside(root, join(root, "xdg", "config"))).toBeTrue();
  expect(isStrictlyInside(root, `${root}d${sep}xdg`)).toBeFalse();
  expect(isStrictlyInside(root, root)).toBeFalse();
  expect(isStrictlyInside(root, dirname(root))).toBeFalse();
});

test("SET-388: fresh runner strips inherited Git repository targeting", async () => {
  const names = [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_COMMON_DIR",
    "GIT_NAMESPACE",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  ];
  const result = await run(
    [
      "bun",
      "-e",
      `console.log(JSON.stringify(Object.fromEntries(${JSON.stringify(names)}.map((name) => [name, process.env[name]]))))`,
    ],
    {
      ...Object.fromEntries(names.map((name) => [name, `/ambient/${name}`])),
      SKILLSET_TEST_SANDBOX: "",
    }
  );

  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout.trim())).toEqual({});
});

test("SET-389: Git fixtures ignore ambient config, includes, templates, hooks, and identity", async () => {
  const contamination = await gitContaminationEnvironment();
  const before = await fileSnapshot(contamination.files);
  const helperUrl = new URL("../test-helpers/git-remote.ts", import.meta.url)
    .href;
  const result = await run(
    [
      "bun",
      "-e",
      `const fs=await import("node:fs/promises");const helper=await import(${JSON.stringify(helperUrl)});const root=await helper.createTestGitFixtureRoot();const work=await fs.mkdtemp(root+"/work-");await fs.writeFile(work+"/README.md","fixture\\n");const remote=await helper.createTestGitRemote(work,{disposableRoot:root});console.log(JSON.stringify({branch:await helper.runTestGit(work,"branch","--show-current"),config:await helper.runTestGit(work,"config","--list","--show-origin"),identity:await helper.runTestGit(work,"show","-s","--format=%an <%ae>|%cn <%ce>",remote.sha),template:await Bun.file(work+"/.git/leaked-template").exists()}));`,
    ],
    contamination.env
  );

  expect(result.exitCode, result.stderr).toBe(0);
  const observed = JSON.parse(result.stdout.trim()) as {
    readonly branch: string;
    readonly config: string;
    readonly identity: string;
    readonly template: boolean;
  };
  expect(observed.branch).toBe("main");
  expect(observed.identity).toBe(
    "Skillset Tests <skillset@example.test>|Skillset Tests <skillset@example.test>"
  );
  expect(observed.template).toBeFalse();
  for (const leaked of [
    "commit.gpgsign",
    "core.attributesfile",
    "core.excludesfile",
    "core.hookspath",
    "credential.helper",
    "init.defaultbranch",
    "init.templatedir",
  ]) {
    expect(observed.config.toLowerCase()).not.toContain(leaked);
  }
  await expect(access(contamination.hookSentinel)).rejects.toThrow();
  await expect(access(contamination.credentialSentinel)).rejects.toThrow();
  expect(await fileSnapshot(contamination.files)).toEqual(before);
});

test("SET-388: concurrent runners own distinct sandboxes and propagate failures", async () => {
  const decoy = await decoyEnvironment();
  const command = [
    "bun",
    "-e",
    "console.log(process.env.SKILLSET_TEST_SANDBOX); process.exit(Number(process.argv[1]))",
    "7",
  ];
  const [first, second] = await Promise.all([
    run(command, decoy.env),
    run(command, decoy.env),
  ]);
  expect(first.exitCode).toBe(7);
  expect(second.exitCode).toBe(7);
  expect(first.stdout.trim()).not.toBe(second.stdout.trim());
  await expect(access(first.stdout.trim())).rejects.toThrow();
  await expect(access(second.stdout.trim())).rejects.toThrow();
});

test("SET-388: ambient unset, relative, and unusable XDG values are replaced", async () => {
  const result = await run(
    [
      "bun",
      "-e",
      "console.log([process.env.XDG_CONFIG_HOME,process.env.XDG_CACHE_HOME,process.env.XDG_DATA_HOME,process.env.XDG_STATE_HOME].every((value)=>value?.includes('skillset-test-')))",
    ],
    {
      SKILLSET_TEST_SANDBOX: "",
      XDG_CACHE_HOME: "",
      XDG_CONFIG_HOME: "relative-config",
      XDG_DATA_HOME: "/dev/null",
      XDG_STATE_HOME: "/not/writable/state",
    }
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout.trim()).toBe("true");
});

test("SET-388: nested runners reuse the validated descriptor", async () => {
  const result = await run([
    "bun",
    runner,
    "--",
    "bun",
    "-e",
    "console.log(process.env.SKILLSET_TEST_SANDBOX)",
  ]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout.trim().split("\n")).toHaveLength(1);
});

test("SET-632: nested runners reject repository targeting added inside the sandbox", async () => {
  const result = await run([
    "bun",
    "-e",
    `const proc=Bun.spawn({cmd:["bun",${JSON.stringify(runner)},"--","bun","-e","console.log('unexpected')"],env:{...process.env,GIT_DIR:"/ambient/.git"},stderr:"pipe",stdout:"pipe"});const [exitCode,stderr]=await Promise.all([proc.exited,new Response(proc.stderr).text()]);console.log(JSON.stringify({exitCode,stderr}));`,
  ]);

  expect(result.exitCode, result.stderr).toBe(0);
  const nested = JSON.parse(result.stdout.trim()) as {
    readonly exitCode: number;
    readonly stderr: string;
  };
  expect(nested.exitCode).toBe(1);
  expect(nested.stderr).toContain(
    "GIT_DIR must not survive into the owned test sandbox"
  );
});

test("SET-388: child commands use a portable umask under restrictive callers", async () => {
  if (process.platform === "win32") {
    return;
  }
  const script =
    "const fs=await import('node:fs/promises');const path=await import('node:path');const root=path.dirname(process.env.SKILLSET_TEST_SANDBOX);const probe=path.join(root,'mode-probe');await fs.writeFile(probe,'probe');console.log(JSON.stringify({mode:(await fs.stat(probe)).mode&0o777,umask:process.umask()}))";
  const proc = Bun.spawn({
    cmd: [
      "sh",
      "-c",
      'umask 077\nexec "$@"',
      "skillset-test",
      "bun",
      runner,
      "--",
      "bun",
      "-e",
      script,
    ],
    env: { ...process.env, SKILLSET_TEST_SANDBOX: "" },
    stderr: "pipe",
    stdout: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);

  expect(exitCode, stderr).toBe(0);
  expect(JSON.parse(stdout.trim())).toEqual({ mode: 0o644, umask: 0o022 });
});

test("SET-388: inherited worktree descriptors fail before child execution or cleanup", async () => {
  const worktree = await createTestFixtureRoot("skillset-worktree-forgery-");
  const sandboxPath = join(worktree, "skillset-test-nested");
  const xdg = {
    cache: join(sandboxPath, "xdg", "cache"),
    config: join(sandboxPath, "xdg", "config"),
    data: join(sandboxPath, "xdg", "data"),
    state: join(sandboxPath, "xdg", "state"),
  };
  await writeFile(join(worktree, ".git"), "gitdir: /tmp/linked-worktree\n");
  await Promise.all(
    Object.values(xdg).map((path) => mkdir(path, { recursive: true }))
  );
  const descriptorPath = join(sandboxPath, "descriptor.json");
  const sentinel = join(sandboxPath, "child-ran");
  await writeFile(
    descriptorPath,
    JSON.stringify({
      createdAt: new Date().toISOString(),
      invocationId: crypto.randomUUID(),
      repoRoot: await realpath(join(import.meta.dir, "..", "..")),
      sandboxPath: await realpath(sandboxPath),
      schemaVersion: 1,
    })
  );

  const result = await run(
    ["bun", "-e", `await Bun.write(${JSON.stringify(sentinel)}, "started")`],
    {
      SKILLSET_TEST_SANDBOX: descriptorPath,
      XDG_CACHE_HOME: xdg.cache,
      XDG_CONFIG_HOME: xdg.config,
      XDG_DATA_HOME: xdg.data,
      XDG_STATE_HOME: xdg.state,
    }
  );

  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("invalid inherited test sandbox");
  expect(result.stderr).toContain("Git worktree");
  await expect(access(sentinel)).rejects.toThrow();
  await expect(access(descriptorPath)).resolves.toBeNull();
});

test("SET-388: explicit retention reports the owned sandbox and descriptor", async () => {
  const result = await run(
    ["bun", "-e", "console.log(process.env.SKILLSET_TEST_SANDBOX)"],
    { SKILLSET_TEST_SANDBOX: "", SKILLSET_TEST_SANDBOX_RETAIN: "1" }
  );
  expect(result.exitCode, result.stderr).toBe(0);
  const descriptorPath = result.stdout.trim();
  expect(result.stderr).toContain("retained test sandbox");
  expect(result.stderr).toContain(`descriptor: ${descriptorPath}`);
  const sandboxPath = dirname(descriptorPath);
  try {
    await expect(access(descriptorPath)).resolves.toBeNull();
    const descriptor = JSON.parse(await readFile(descriptorPath, "utf8")) as { invocationId: string };
    const lease = JSON.parse(await readFile(join(sandboxPath, TEST_SANDBOX_LEASE), "utf8")) as {
      gitCommonDir: string;
      invocationId: string;
      pid: number;
    };
    expect(lease.invocationId).toBe(descriptor.invocationId);
    expect(lease.gitCommonDir).toBe(await resolveTestRepoIdentity(join(import.meta.dir, "..", "..")));
    expect(Number.isSafeInteger(lease.pid)).toBe(true);
  } finally {
    await rm(sandboxPath, { recursive: true });
  }
});

test("SET-628: unavailable Git identity does not fail test execution or authorize cleanup", async () => {
  if (process.platform === "win32") return;
  const bin = await createTestFixtureRoot("skillset-failing-git-");
  const fakeGit = join(bin, "git");
  await writeFile(fakeGit, "#!/bin/sh\nexit 1\n");
  await chmod(fakeGit, 0o755);
  const result = await run(
    ["bun", "-e", "console.log(process.env.SKILLSET_TEST_SANDBOX)"],
    {
      PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
      SKILLSET_TEST_SANDBOX: "",
      SKILLSET_TEST_SANDBOX_RETAIN: "1",
    }
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toContain("could not record test sandbox lease");
  expect(result.stderr).toContain("could not scan stale test sandboxes");
  const sandboxPath = dirname(result.stdout.trim());
  try {
    await expect(access(join(sandboxPath, TEST_SANDBOX_LEASE))).rejects.toThrow();
  } finally {
    await rm(sandboxPath, { recursive: true });
  }
});

test("SET-626: explicit retention keeps fixtures created under the owned sandbox", async () => {
  const helperPath = join(import.meta.dir, "..", "test-helpers", "fixture-root.ts");
  const script = `const { createTestFixtureRoot } = await import(${JSON.stringify(helperPath)}); const { join } = await import("node:path"); const root = await createTestFixtureRoot("skillset-retained-fixture-"); await Bun.write(join(root, "sentinel"), "kept"); console.log(JSON.stringify({ root, descriptor: process.env.SKILLSET_TEST_SANDBOX }));`;
  const result = await run(["bun", "-e", script], {
    SKILLSET_TEST_SANDBOX: "",
    SKILLSET_TEST_SANDBOX_RETAIN: "1",
  });
  expect(result.exitCode, result.stderr).toBe(0);
  const evidence = JSON.parse(result.stdout.trim()) as {
    descriptor: string;
    root: string;
  };
  const sandboxPath = dirname(evidence.descriptor);
  expect(basename(sandboxPath)).toMatch(/^skillset-test-/u);
  expect(dirname(evidence.root)).toBe(sandboxPath);
  try {
    expect(result.stderr).toContain("retained test sandbox");
    await expect(access(evidence.descriptor)).resolves.toBeNull();
    await expect(access(join(evidence.root, "sentinel"))).resolves.toBeNull();
  } finally {
    await rm(sandboxPath, { recursive: true });
  }
});

test("SET-388: cleanup refuses a replaced sandbox and reports retention", async () => {
  const result = await run(
    [
      "bun",
      "-e",
      "const fs=await import('node:fs/promises');const descriptor=await Bun.file(process.env.SKILLSET_TEST_SANDBOX).json();console.log(process.env.SKILLSET_TEST_SANDBOX);await fs.rm(descriptor.sandboxPath,{recursive:true});await fs.symlink(process.cwd(),descriptor.sandboxPath)",
    ],
    { SKILLSET_TEST_SANDBOX: "" }
  );
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("could not clean test sandbox");
  expect(result.stderr).toContain("refusing to clean unowned test sandbox");
  const sandboxPath = dirname(result.stdout.trim());
  await rm(sandboxPath);
});

for (const [signal, expectedExit] of [
  ["SIGINT", 130],
  ["SIGTERM", 143],
] as const) {
  test(`SET-388: ${signal} is forwarded and the owned sandbox is cleaned`, async () => {
    const proc = Bun.spawn({
      cmd: [
        "bun",
        runner,
        "--",
        "bun",
        "-e",
        "console.log(process.env.SKILLSET_TEST_SANDBOX); await Bun.sleep(10000)",
      ],
      env: { ...process.env, SKILLSET_TEST_SANDBOX: "" },
      stderr: "pipe",
      stdout: "pipe",
    });
    const descriptorPath = (await readLine(proc.stdout)).trim();
    proc.kill(signal);
    const [stderr, exitCode] = await Promise.all([
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    expect(exitCode, stderr).toBe(expectedExit);
    await expect(access(descriptorPath)).rejects.toThrow();
  });
}

/** A cache root as publication leaves it: the interpreter plus its `bunx` link. */
async function writeFakeBun(
  root: string,
  version: string,
  mode = 0o755,
  { bunx = true }: { readonly bunx?: boolean } = {}
): Promise<void> {
  const binPath = join(root, "bin", "bun");
  await mkdir(dirname(binPath), { recursive: true });
  await writeFile(
    binPath,
    `#!/bin/sh\nprintf '%s\\n' ${JSON.stringify(version)}\n`
  );
  await chmod(binPath, mode);
  if (bunx) await symlink("bun", join(root, "bin", "bunx"));
}

async function runVersion(binPath: string): Promise<string> {
  const proc = Bun.spawn({ cmd: [binPath, "--version"], stdout: "pipe" });
  const [stdout, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    proc.exited,
  ]);
  expect(exitCode).toBe(0);
  return stdout.trim();
}

function isStrictlyInside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

async function decoyEnvironment() {
  const root = await createTestFixtureRoot("skillset-decoy-");
  const home = join(root, "home");
  const roots = {
    cache: join(root, "xdg-cache"),
    config: join(root, "xdg-config"),
    data: join(root, "xdg-data"),
    state: join(root, "xdg-state"),
  };
  const files = Object.entries(roots).map(([name, path]) =>
    join(path, "decoy", `${name}.txt`)
  );
  const gitFiles = [
    join(root, "git", "global-config"),
    join(root, "git", "system-config"),
  ];
  await Promise.all(
    files.map(async (path) => {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, `do not touch ${path}\n`);
    })
  );
  await Promise.all(
    gitFiles.map(async (path) => {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, "[commit]\n  gpgsign = true\n");
    })
  );
  await mkdir(home);
  return {
    env: {
      HOME: home,
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_GLOBAL: gitFiles[0]!,
      GIT_CONFIG_KEY_0: "core.hooksPath",
      GIT_CONFIG_SYSTEM: gitFiles[1]!,
      GIT_CONFIG_VALUE_0: "/definitely-unavailable",
      NODE_ENV: "development",
      SKILLSET_TEST_SANDBOX: "",
      XDG_CACHE_HOME: roots.cache,
      XDG_CONFIG_HOME: roots.config,
      XDG_DATA_HOME: roots.data,
      XDG_STATE_HOME: roots.state,
    },
    files: [...files, ...gitFiles],
    home,
  };
}

async function gitContaminationEnvironment() {
  const root = await createTestFixtureRoot("skillset-git-decoy-");
  const home = join(root, "home");
  const gitRoot = join(root, "git");
  const template = join(root, "template");
  const hooks = join(root, "hooks");
  const include = join(root, "included-config");
  const global = join(gitRoot, "global-config");
  const system = join(gitRoot, "system-config");
  const excludes = join(root, "global-excludes");
  const attributes = join(root, "global-attributes");
  const hookSentinel = join(root, "hook-ran");
  const credentialSentinel = join(root, "credential-ran");
  await Promise.all([
    mkdir(home, { recursive: true }),
    mkdir(gitRoot, { recursive: true }),
    mkdir(template, { recursive: true }),
    mkdir(hooks, { recursive: true }),
  ]);
  await writeFile(join(template, "leaked-template"), "ambient\n");
  await writeFile(
    join(hooks, "pre-commit"),
    `#!/bin/sh\ntouch ${JSON.stringify(hookSentinel)}\n`
  );
  await chmod(join(hooks, "pre-commit"), 0o755);
  await writeFile(excludes, "*.ambient\n");
  await writeFile(attributes, "* ambient=true\n");
  await writeFile(
    include,
    `[commit]\n  gpgsign = true\n[init]\n  defaultBranch = ambient\n  templateDir = ${template}\n[core]\n  hooksPath = ${hooks}\n  excludesFile = ${excludes}\n  attributesFile = ${attributes}\n[credential]\n  helper = "!touch ${credentialSentinel}"\n`
  );
  await writeFile(global, `[include]\n  path = ${include}\n`);
  await writeFile(system, `[include]\n  path = ${include}\n`);
  return {
    credentialSentinel,
    env: {
      EMAIL: "ambient@example.com",
      GIT_AUTHOR_EMAIL: "ambient-author@example.com",
      GIT_AUTHOR_NAME: "Ambient Author",
      GIT_COMMITTER_EMAIL: "ambient-committer@example.com",
      GIT_COMMITTER_NAME: "Ambient Committer",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_GLOBAL: global,
      GIT_CONFIG_KEY_0: "core.hooksPath",
      GIT_CONFIG_PARAMETERS:
        "'user.name=Ambient Params' 'user.email=params@example.com'",
      GIT_CONFIG_SYSTEM: system,
      GIT_CONFIG_VALUE_0: hooks,
      GIT_TEMPLATE_DIR: template,
      HOME: home,
      SKILLSET_TEST_SANDBOX: "",
    },
    files: [attributes, excludes, global, include, system],
    hookSentinel,
  };
}

async function decoySnapshot(files: readonly string[]) {
  return Promise.all(
    files.map(async (path) => ({
      bytes: await readFile(path),
      entries: await Array.fromAsync(
        new Bun.Glob("**/*").scan({
          cwd: dirname(dirname(path)),
          onlyFiles: false,
        })
      ),
      path,
    }))
  );
}

async function fileSnapshot(files: readonly string[]) {
  return Promise.all(
    files.map(async (path) => ({
      bytes: await readFile(path),
      path,
    }))
  );
}

async function run(
  command: readonly string[],
  env: Record<string, string> = {}
): Promise<{
  readonly exitCode: number;
  readonly stderr: string;
  readonly stdout: string;
}> {
  const proc = Bun.spawn({
    cmd: ["bun", runner, "--", ...command],
    env: { ...process.env, ...env },
    stderr: "pipe",
    stdout: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stderr, stdout };
}

async function readLine(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (!text.includes("\n")) {
    const next = await reader.read();
    if (next.done) break;
    text += decoder.decode(next.value, { stream: true });
  }
  reader.releaseLock();
  return text;
}
