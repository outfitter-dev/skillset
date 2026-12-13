import { describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";

import {
  isBunVersionAllowed,
  isCompatibleBunVersion,
  isStrictBunVersion,
  readPackageManagerBunVersion,
  readPinnedBunVersion,
  satisfiesSupportedBunRange,
  supportedBunRangeProblem,
} from "../bootstrap/bun";
import { loadBootstrapConfig } from "../bootstrap/config";
import {
  describeGhStackViewFailure,
  extensionListIncludesGhStack,
  isLinkedWorktree,
  readRepoHealth,
} from "../bootstrap/git";
import { detectHost, resolveRepoRoot } from "../bootstrap/host";
import { parseBootstrapArgs } from "../bootstrap/main";
import {
  ensureBunAvailable,
  hasRepoInstallState,
  listWorkspaceGlobs,
  normalizeTrackedCheckoutModes,
} from "../bootstrap/repo";
import { isRepoRoot } from "../bootstrap/shared";
import { resolveCleanupTarget } from "../bootstrap/teardown";
import { collectToolStatus } from "../bootstrap/tools";
import { createTestFixtureRoot } from "../test-helpers/fixture-root";
import {
  createTestGitFixtureRoot,
  initializeTestGitRepository,
  runTestGit,
} from "../test-helpers/git-remote";

const repoRoot = join(import.meta.dir, "..", "..");
const packageJson = JSON.parse(
  await Bun.file(join(repoRoot, "package.json")).text()
) as {
  readonly engines?: {
    readonly bun?: string;
  };
  readonly workspaces?: readonly string[];
};
const expectedWorkspaces = Array.isArray(packageJson.workspaces)
  ? packageJson.workspaces
  : [];

const makeRepoRoot = async (): Promise<string> => {
  const root = await createTestFixtureRoot("skillset-bootstrap-root-");
  mkdirSync(join(root, ".skillset"), { recursive: true });
  mkdirSync(join(root, "apps/skillset/src"), { recursive: true });
  writeFileSync(
    join(root, "package.json"),
    '{"name":"skillset-workspace","packageManager":"bun@1.4.0","engines":{"bun":">=1.4.0"},"workspaces":[]}\n'
  );
  writeFileSync(join(root, ".bun-version"), "1.4.0\n");
  writeFileSync(join(root, "skillset.yaml"), "skillset:\n  name: skillset\n");
  writeFileSync(join(root, "apps/skillset/src/cli.ts"), "");
  return root;
};

const makeShellBootstrapFixture = async (): Promise<{
  root: string;
  home: string;
  fakeBin: string;
  installer: string;
  installLog: string;
}> => {
  const root = await createTestFixtureRoot("skillset-bootstrap-shell-");
  const home = join(root, "home");
  const fakeBin = join(root, "fake-bin");
  const installer = join(root, "installer.sh");
  const installLog = join(root, "install.log");
  await Promise.all([
    mkdir(join(root, "scripts", "bootstrap"), { recursive: true }),
    mkdir(home, { recursive: true }),
    mkdir(fakeBin, { recursive: true }),
    mkdir(join(root, "tmp"), { recursive: true }),
  ]);
  await Promise.all([
    copyFile(
      join(repoRoot, "scripts", "bootstrap.sh"),
      join(root, "scripts", "bootstrap.sh")
    ),
    copyFile(
      join(repoRoot, "scripts", "pinned-bun.ts"),
      join(root, "scripts", "pinned-bun.ts")
    ),
    copyFile(
      join(repoRoot, "scripts", "bootstrap", "resolve-runtime.ts"),
      join(root, "scripts", "bootstrap", "resolve-runtime.ts")
    ),
    copyFile(
      join(repoRoot, "scripts", "bootstrap", "bun-npm-package.sh"),
      join(root, "scripts", "bootstrap", "bun-npm-package.sh")
    ),
    writeFile(join(root, ".bun-version"), `${Bun.version}\n`),
    writeFile(
      join(root, "scripts", "bootstrap", "main.ts"),
      'console.log(JSON.stringify({ version: Bun.version, path: process.execPath, which: Bun.which("bun"), args: process.argv.slice(2) }));\n'
    ),
    writeFile(
      installer,
      '#!/bin/sh\nprintf "used\\n" >> "$SKILLSET_TEST_INSTALL_LOG"\nmkdir -p "$BUN_INSTALL/bin"\ncp "$SKILLSET_TEST_BUN_SOURCE" "$BUN_INSTALL/bin/bun"\nchmod +x "$BUN_INSTALL/bin/bun"\ncase "$SHELL" in */zsh) printf "# bun\\n" >> "$HOME/.zshrc";; esac\n'
    ),
    writeFile(join(home, ".zshrc"), "# user shell\n"),
  ]);
  const curl = join(fakeBin, "curl");
  await writeFile(curl, '#!/bin/sh\nexec /bin/cat "$SKILLSET_TEST_INSTALLER"\n');
  await chmod(curl, 0o755);
  // bootstrap.sh appends common install paths. Shadow an ambient matching Bun
  // so cold-start tests still exercise provisioning on a contributor's machine.
  const missingBun = join(fakeBin, "bun");
  await writeFile(missingBun, "#!/bin/sh\nexit 1\n");
  await chmod(missingBun, 0o755);
  return { fakeBin, home, installer, installLog, root };
};

const runShellBootstrapFixture = (
  fixture: Awaited<ReturnType<typeof makeShellBootstrapFixture>>,
  ...args: string[]
) =>
  Bun.spawnSync({
    cmd: ["bash", join(fixture.root, "scripts", "bootstrap.sh"), ...args],
    cwd: fixture.root,
    env: {
      ...process.env,
      BUN_INSTALL: join(fixture.home, ".bun"),
      HOME: fixture.home,
      PATH: `${fixture.fakeBin}:/usr/bin:/bin`,
      SHELL: "/bin/zsh",
      SKILLSET_TEST_BUN_SOURCE: process.execPath,
      SKILLSET_TEST_INSTALLER: fixture.installer,
      SKILLSET_TEST_INSTALL_LOG: fixture.installLog,
      TMPDIR: join(fixture.root, "tmp"),
    },
    stderr: "pipe",
    stdout: "pipe",
  });

describe("bootstrap dispatcher", () => {
  test("keeps legacy flags routed to repo", () => {
    expect(parseBootstrapArgs(["--force"])).toEqual({
      command: "repo",
      force: true,
      provider: undefined,
      update: false,
    });
    expect(parseBootstrapArgs(["--update"])).toEqual({
      command: "repo",
      force: false,
      provider: undefined,
      update: true,
    });
  });

  test("parses explicit subcommands", () => {
    expect(parseBootstrapArgs(["agent", "--update"])).toEqual({
      command: "agent",
      force: false,
      provider: undefined,
      update: true,
    });
    expect(parseBootstrapArgs(["codex"])).toEqual({
      command: "codex",
      force: false,
      provider: "codex",
      update: false,
    });
    expect(parseBootstrapArgs(["claude"])).toEqual({
      command: "claude",
      force: false,
      provider: "claude",
      update: false,
    });
    expect(parseBootstrapArgs(["cursor"])).toEqual({
      command: "cursor",
      force: false,
      provider: "cursor",
      update: false,
    });
    expect(parseBootstrapArgs(["t3code"])).toEqual({
      command: "t3code",
      force: false,
      provider: "t3code",
      update: false,
    });
    expect(parseBootstrapArgs(["doctor"])).toEqual({
      command: "doctor",
      force: false,
      provider: undefined,
      update: false,
    });
    expect(parseBootstrapArgs(["teardown"])).toEqual({
      command: "teardown",
      force: false,
      provider: undefined,
      update: false,
    });
    expect(parseBootstrapArgs(["sweep"])).toEqual({
      command: "teardown",
      force: false,
      provider: undefined,
      update: false,
    });
  });

  test("shell entrypoint exposes help without mutating setup state", () => {
    const proc = Bun.spawnSync({
      cmd: ["bash", "./scripts/bootstrap.sh", "--help"],
      cwd: repoRoot,
      stderr: "pipe",
      stdout: "pipe",
    });

    expect(proc.exitCode).toBe(0);
    expect(proc.stdout.toString()).toContain(
      "repo|agent|codex|claude|cursor|t3code|doctor|teardown"
    );
  });

  test("detectHost and resolveRepoRoot support T3 Code worktrees", async () => {
    const config = loadBootstrapConfig();
    const projectRoot = await makeRepoRoot();
    const worktreeRoot = await makeRepoRoot();
    try {
      expect(
        detectHost({ T3CODE_PROJECT_ROOT: projectRoot }, config).provider
      ).toBe("t3code");
      expect(
        detectHost({ CLAUDECODE: "1", T3CODE_THREAD_ID: "t1" }, config).provider
      ).toBe("t3code");
      expect(
        resolveRepoRoot(
          "/nonexistent",
          {
            T3CODE_PROJECT_ROOT: projectRoot,
            T3CODE_WORKTREE_PATH: worktreeRoot,
          },
          config,
          "t3code"
        )
      ).toBe(worktreeRoot);
      expect(
        resolveRepoRoot(
          "/nonexistent",
          { T3CODE_PROJECT_ROOT: projectRoot },
          config,
          "t3code"
        )
      ).toBe(projectRoot);
    } finally {
      rmSync(projectRoot, { force: true, recursive: true });
      rmSync(worktreeRoot, { force: true, recursive: true });
    }
  });

  test("doctor reports a missing git instead of crashing", async () => {
    // PATH holds only a link to the running Bun, as on a Windows runner whose
    // Git layout drops git from the trimmed CI PATH. Bun's own install
    // directory may also hold git, so it is not used directly.
    const binDir = await createTestFixtureRoot("skillset-bootstrap-no-git-");
    await symlink(process.execPath, join(binDir, "bun"));
    const proc = Bun.spawnSync({
      cmd: [process.execPath, "./scripts/bootstrap/main.ts", "doctor"],
      cwd: repoRoot,
      env: { HOME: process.env.HOME ?? "", PATH: binDir },
      stderr: "pipe",
      stdout: "pipe",
    });

    expect(proc.exitCode).toBe(0);
    expect(proc.stderr.toString()).toContain(
      "git: missing (repo health checks skipped)"
    );
  });

  test("cold session bootstrap uses a versioned cache without creating global Bun", async () => {
    const fixture = await makeShellBootstrapFixture();
    const result = runShellBootstrapFixture(fixture, "claude");
    expect(result.exitCode).toBe(0);
    const report = JSON.parse(result.stdout.toString()) as {
      version: string;
      path: string;
      args: string[];
    };
    expect(report.version).toBe(Bun.version);
    expect(report.path).toBe(
      join(
        fixture.home,
        ".cache",
        "skillset",
        "bun",
        `${process.platform}-${process.arch}`,
        Bun.version,
        "bin",
        "bun"
      )
    );
    expect(report.args).toEqual(["claude"]);
    expect(await readFile(fixture.installLog, "utf-8")).toBe("used\n");
    expect(
      await Bun.file(join(fixture.home, ".bun", "bin", "bun")).exists()
    ).toBe(false);
    expect(await readFile(join(fixture.home, ".zshrc"), "utf-8")).toBe(
      "# user shell\n"
    );
    for (const command of ["doctor", "teardown"]) {
      const diagnostic = runShellBootstrapFixture(fixture, command);
      expect(diagnostic.exitCode).toBe(0);
      const diagnosticReport = JSON.parse(diagnostic.stdout.toString());
      expect(diagnosticReport.args).toEqual([command]);
      expect(diagnosticReport.which).toBe(report.path);
    }
  });

  test("exec runs commands with cached pinned Bun in a separate Bun-free process and t3.json uses bash", async () => {
    const fixture = await makeShellBootstrapFixture();
    const setup = runShellBootstrapFixture(fixture, "t3code");
    expect(setup.exitCode).toBe(0);
    expect(await readFile(fixture.installLog, "utf-8")).toBe("used\n");

    const followUp = runShellBootstrapFixture(
      fixture,
      "exec",
      "bun",
      "--version"
    );
    expect(followUp.exitCode).toBe(0);
    expect(followUp.stdout.toString().trim()).toBe(Bun.version);
    // Reused the private cache without reinstalling or touching global Bun.
    expect(await readFile(fixture.installLog, "utf-8")).toBe("used\n");
    expect(
      await Bun.file(join(fixture.home, ".bun", "bin", "bun")).exists()
    ).toBe(false);

    const t3Config = JSON.parse(
      await readFile(join(repoRoot, "t3.json"), "utf-8")
    ) as { scripts: { name: string; command: string }[] };
    for (const script of t3Config.scripts) {
      expect(script.command.startsWith("bash scripts/bootstrap.sh ")).toBe(true);
    }
    expect(
      t3Config.scripts.find((s) => s.name === "Check (Fast)")?.command
    ).toBe("bash scripts/bootstrap.sh exec bun run check:fast");
    expect(t3Config.scripts.find((s) => s.name === "Check")?.command).toBe(
      "bash scripts/bootstrap.sh exec bun run check"
    );
  });

  test("cold session bootstrap falls back to the npm registry package when the installer is unreachable", async () => {
    const fixture = await makeShellBootstrapFixture();
    const npmLog = join(fixture.root, "npm.log");
    // An egress policy that denies bun.sh surfaces as curl -f exiting 22.
    await writeFile(join(fixture.fakeBin, "curl"), "#!/bin/sh\nexit 22\n");
    // `npm pack <spec>` writes the registry tarball into cwd and prints its name.
    await writeFile(
      join(fixture.fakeBin, "npm"),
      [
        "#!/bin/sh",
        'printf "%s\\n" "$*" >> "$SKILLSET_TEST_NPM_LOG"',
        'staging="$(mktemp -d)"',
        'mkdir -p "$staging/package/bin"',
        // A launcher keeps the tarball small; adoption copies the real
        // interpreter it execs into the cache.
        `printf '#!/bin/sh\\nexec "%s" "$@"\\n' "$SKILLSET_TEST_BUN_SOURCE" > "$staging/package/bin/bun"`,
        'tar -czf oven-bun.tgz -C "$staging" package',
        'rm -rf "$staging"',
        "echo oven-bun.tgz",
        "",
      ].join("\n")
    );
    await chmod(join(fixture.fakeBin, "npm"), 0o755);

    const result = Bun.spawnSync({
      cmd: ["bash", join(fixture.root, "scripts", "bootstrap.sh"), "claude"],
      cwd: fixture.root,
      env: {
        ...process.env,
        BUN_INSTALL: join(fixture.home, ".bun"),
        HOME: fixture.home,
        PATH: `${fixture.fakeBin}:/usr/bin:/bin`,
        SHELL: "/bin/zsh",
        SKILLSET_TEST_BUN_SOURCE: process.execPath,
        SKILLSET_TEST_NPM_LOG: npmLog,
        TMPDIR: join(fixture.root, "tmp"),
      },
      stderr: "pipe",
      stdout: "pipe",
    });

    expect(result.exitCode).toBe(0);
    expect(result.stderr.toString()).toContain(
      "Bun installer unreachable; trying the npm registry package instead"
    );
    const report = JSON.parse(result.stdout.toString()) as {
      version: string;
      path: string;
    };
    expect(report.version).toBe(Bun.version);
    expect(report.path).toBe(
      join(
        fixture.home,
        ".cache",
        "skillset",
        "bun",
        `${process.platform}-${process.arch}`,
        Bun.version,
        "bin",
        "bun"
      )
    );
    expect(await readFile(npmLog, "utf-8")).toMatch(
      new RegExp(
        `^pack --silent @oven/bun-${process.platform}-${process.arch === "arm64" ? "aarch64" : "x64"}(-musl)?(-baseline)?@${Bun.version.replaceAll(".", "\\.")}\\n$`,
        "u"
      )
    );
    expect(
      await Bun.file(join(fixture.home, ".bun", "bin", "bun")).exists()
    ).toBe(false);
  });

  test("npm fallback selects the Bun package Bun's installer would pick for the host", async () => {
    const root = await createTestFixtureRoot("skillset-bun-npm-package-");
    const fakeBin = join(root, "bin");
    await mkdir(fakeBin, { recursive: true });
    const fake = async (name: string, body: string) => {
      await writeFile(join(fakeBin, name), `#!/bin/sh\n${body}\n`);
      await chmod(join(fakeBin, name), 0o755);
    };
    const select = async (host: {
      readonly os: string;
      readonly machine: string;
      readonly ldd?: string;
      readonly cpuinfo?: string;
      readonly sysctl?: Readonly<Record<string, string>>;
    }) => {
      await fake(
        "uname",
        `case "$1" in -s) echo ${host.os};; -m) echo ${host.machine};; esac`
      );
      // musl's loader prints its banner for --version and exits 1.
      await fake("ldd", host.ldd ?? 'echo "ldd (GNU libc) 2.39"');
      const sysctl = Object.entries(host.sysctl ?? {})
        .map(([key, value]) => `${key}) echo "${value}";;`)
        .join(" ");
      await fake("sysctl", `case "$2" in ${sysctl} *) exit 1;; esac`);
      const cpuinfo = join(root, "cpuinfo");
      await writeFile(cpuinfo, host.cpuinfo ?? "flags : sse4_2 avx avx2\n");
      const proc = Bun.spawnSync({
        cmd: [
          "bash",
          join(repoRoot, "scripts", "bootstrap", "bun-npm-package.sh"),
        ],
        env: {
          PATH: `${fakeBin}:/usr/bin:/bin`,
          SKILLSET_BOOTSTRAP_CPUINFO: cpuinfo,
        },
        stderr: "pipe",
        stdout: "pipe",
      });
      expect(proc.exitCode).toBe(0);
      return proc.stdout.toString().trim();
    };

    expect(await select({ machine: "x86_64", os: "Linux" })).toBe(
      "@oven/bun-linux-x64"
    );
    expect(
      await select({ cpuinfo: "flags : sse4_2\n", machine: "x86_64", os: "Linux" })
    ).toBe("@oven/bun-linux-x64-baseline");
    expect(
      await select({
        ldd: 'echo "musl libc (x86_64)" >&2; exit 1',
        machine: "x86_64",
        os: "Linux",
      })
    ).toBe("@oven/bun-linux-x64-musl");
    expect(
      await select({
        ldd: 'echo "musl libc (aarch64)" >&2; exit 1',
        machine: "aarch64",
        os: "Linux",
      })
    ).toBe("@oven/bun-linux-aarch64-musl");
    expect(await select({ machine: "arm64", os: "Darwin" })).toBe(
      "@oven/bun-darwin-aarch64"
    );
    expect(
      await select({
        machine: "x86_64",
        os: "Darwin",
        sysctl: { "machdep.cpu.leaf7_features": "SMEP BMI1 AVX2 BMI2" },
      })
    ).toBe("@oven/bun-darwin-x64");
    expect(
      await select({
        machine: "x86_64",
        os: "Darwin",
        sysctl: { "machdep.cpu.leaf7_features": "SMEP" },
      })
    ).toBe("@oven/bun-darwin-x64-baseline");
    expect(
      await select({
        machine: "x86_64",
        os: "Darwin",
        sysctl: { "sysctl.proc_translated": "1" },
      })
    ).toBe("@oven/bun-darwin-aarch64");
  });

  test("session bootstrap leaves a different global Bun's bytes and inode time untouched", async () => {
    const fixture = await makeShellBootstrapFixture();
    const globalBin = join(fixture.home, ".bun", "bin");
    const globalBun = join(globalBin, "bun");
    await mkdir(globalBin, { recursive: true });
    await writeFile(
      globalBun,
      `#!/bin/sh\nif [ "$1" = "--version" ]; then printf '1.3.14\\n'; exit 0; fi\nexec "${process.execPath}" "$@"\n`
    );
    await chmod(globalBun, 0o755);
    const before = await stat(globalBun);
    const beforeBytes = await readFile(globalBun);
    const result = runShellBootstrapFixture(fixture, "claude");
    expect(result.exitCode).toBe(0);
    const report = JSON.parse(result.stdout.toString()) as {
      version: string;
      path: string;
    };
    expect(report.version).toBe(Bun.version);
    expect(report.path).toContain(join(fixture.home, ".cache", "skillset", "bun"));
    expect(await readFile(fixture.installLog, "utf-8")).toBe("used\n");
    const after = await stat(globalBun);
    expect(await readFile(globalBun)).toEqual(beforeBytes);
    expect(after.ino).toBe(before.ino);
    expect(after.ctimeMs).toBe(before.ctimeMs);
  });

  test("TypeScript repair installs into the owned cache without rewriting global Bun", async () => {
    const fixture = await makeShellBootstrapFixture();
    const globalBin = join(fixture.home, ".bun", "bin");
    const globalBun = join(globalBin, "bun");
    await mkdir(globalBin, { recursive: true });
    await writeFile(globalBun, '#!/bin/sh\nprintf "1.3.14\\n"\n');
    await chmod(globalBun, 0o755);
    const before = await stat(globalBun);
    const beforeBytes = await readFile(globalBun);
    const repairModule = join(repoRoot, "scripts", "bootstrap", "bun.ts");
    const script = [
      `import { installPinnedBun } from ${JSON.stringify(repairModule)};`,
      `await installPinnedBun(${JSON.stringify(fixture.root)});`,
      'console.log(process.env.PATH?.split(":")[0]);',
    ].join("\n");
    const result = Bun.spawnSync({
      cmd: [process.execPath, "-e", script],
      cwd: fixture.root,
      env: {
        ...process.env,
        BUN_INSTALL: join(fixture.home, ".bun"),
        HOME: fixture.home,
        PATH: `${globalBin}:/usr/bin:/bin`,
      },
      stderr: "pipe",
      stdout: "pipe",
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString().trim()).toBe(
      join(
        fixture.home,
        ".cache",
        "skillset",
        "bun",
        `${process.platform}-${process.arch}`,
        Bun.version,
        "bin"
      )
    );
    const after = await stat(globalBun);
    expect(await readFile(globalBun)).toEqual(beforeBytes);
    expect(after.ino).toBe(before.ino);
    expect(after.ctimeMs).toBe(before.ctimeMs);
  });
});

describe("bootstrap repo policy", () => {
  test("workspace globs stay aligned with root package.json", async () => {
    await expect(listWorkspaceGlobs(repoRoot)).resolves.toEqual(
      expectedWorkspaces
    );
  });

  test("Bun pin stays aligned across repo metadata", () => {
    const range = packageJson.engines?.bun;
    expect(readPinnedBunVersion(repoRoot)).toBe("1.4.5");
    expect(readPackageManagerBunVersion(repoRoot)).toBe("1.4.5");
    expect(supportedBunRangeProblem(range)).toBeUndefined();
    expect(satisfiesSupportedBunRange(readPinnedBunVersion(repoRoot), range ?? "")).toBe(true);
  });

  test("compatible Bun versions require whole candidate and pin versions", () => {
    for (const malformed of ["1.4.4junk", "1.4.4.7", "1.4.4-01", "01.4.4", "1.4", "v1.4.4", "1.4.4\n", "~1.4.4"]) {
      expect(isCompatibleBunVersion(malformed, "1.4.4")).toBe(false);
      expect(isCompatibleBunVersion("1.4.4", malformed)).toBe(false);
    }
  });

  test("compatible policy preserves the pin's minor line and canary support", () => {
    for (const candidate of ["1.4.4", "1.4.5", "1.4.4-canary.1", "1.4.5-canary.20+build", "1.4.4+build"]) {
      expect(isCompatibleBunVersion(candidate, "1.4.4")).toBe(true);
    }
    for (const candidate of ["1.4.3", "1.4.3-canary.1", "1.3.99", "1.5.0", "2.4.4"]) {
      expect(isCompatibleBunVersion(candidate, "1.4.4")).toBe(false);
    }
    expect(isCompatibleBunVersion("1.4.4", "1.4.4-canary.1")).toBe(true);
    expect(isCompatibleBunVersion("1.4.4", "1.4.4+build")).toBe(true);
    expect(isCompatibleBunVersion("1.4.9007199254740992", "1.4.9007199254740993")).toBe(false);
    expect(isCompatibleBunVersion("1.4.9007199254740993", "1.4.9007199254740993")).toBe(true);
  });

  test("Bun checks distinguish package ranges from repo pins", () => {
    expect(satisfiesSupportedBunRange("1.4.0", ">=1.4.0")).toBe(true);
    expect(satisfiesSupportedBunRange("1.4.1", ">=1.4.0")).toBe(true);
    expect(satisfiesSupportedBunRange("1.5.0", ">=1.4.0")).toBe(true);
    expect(satisfiesSupportedBunRange("1.3.14", ">=1.4.0")).toBe(false);
    expect(satisfiesSupportedBunRange("1.5.0", ">=1.4.0 <1.5.0")).toBe(false);
    // Components past Number.MAX_SAFE_INTEGER must not round into each other.
    expect(
      satisfiesSupportedBunRange("9007199254740992.0.0", ">=9007199254740993.0.0")
    ).toBe(false);
    expect(
      satisfiesSupportedBunRange("1.9007199254740992.0", ">=1.4.0 <1.9007199254740993.0")
    ).toBe(true);
    expect(isCompatibleBunVersion("1.4.1", "1.4.0")).toBe(true);
    expect(isCompatibleBunVersion("1.5.0", "1.4.0")).toBe(false);
    expect(isBunVersionAllowed("1.4.0", "1.4.0", "strict")).toBe(true);
    expect(isBunVersionAllowed("1.4.1", "1.4.0", "strict")).toBe(false);
  });

  test("Bun compatible checks intentionally tolerate prerelease builds", () => {
    expect(satisfiesSupportedBunRange("1.4.1-canary.20+abc123", ">=1.4.0")).toBe(
      true
    );
    expect(satisfiesSupportedBunRange("1.3.14-canary.2", ">=1.4.0")).toBe(
      false
    );
    expect(isCompatibleBunVersion("1.4.1-canary.20+abc123", "1.4.0")).toBe(
      true
    );
    expect(isCompatibleBunVersion("1.5.0-canary.1", "1.4.0")).toBe(false);
    expect(isBunVersionAllowed("1.4.0-canary.1", "1.4.0", "strict")).toBe(
      false
    );
  });

  test("a prerelease is admitted only when its release is in range and does not precede the floor", () => {
    // #608: a 1.5.0 canary previews 1.5.0, which an exclusive <1.5.0 excludes.
    expect(satisfiesSupportedBunRange("1.5.0-canary.1", ">=1.4.0 <1.5.0")).toBe(
      false
    );
    expect(satisfiesSupportedBunRange("1.4.9-canary.1", ">=1.4.0 <1.5.0")).toBe(
      true
    );
    // A 1.4.0 prerelease precedes 1.4.0 itself, so it is below >=1.4.0.
    expect(satisfiesSupportedBunRange("1.4.0-canary.1", ">=1.4.0")).toBe(false);
    expect(satisfiesSupportedBunRange("1.4.0", ">=1.4.0 <1.5.0")).toBe(true);
    expect(satisfiesSupportedBunRange("1.4.99", ">=1.4.0 <1.5.0")).toBe(true);
  });

  test("candidate Bun versions must be whole strict versions, never truncated", () => {
    // #608: a prefix match used to read 1.4.0garbage as 1.4.0.
    for (const malformed of [
      "1.4.0garbage",
      "1.4.0.1",
      "01.4.0",
      "1.4",
      "1.4.0-01",
      "1.4.0-",
      "v1.4.0",
      " 1.4.0",
    ]) {
      expect(isStrictBunVersion(malformed)).toBe(false);
      expect(satisfiesSupportedBunRange(malformed, ">=1.4.0")).toBe(false);
    }
    for (const valid of ["1.4.0", "1.4.1-canary.20", "1.4.1-canary.20+abc123", "1.4.0-0"]) {
      expect(isStrictBunVersion(valid)).toBe(true);
    }
  });

  test("supported Bun ranges must set a lower bound", () => {
    expect(supportedBunRangeProblem(">=0.0.0")).toBe(
      '">=0.0.0" must set a lower bound: it admits 0.0.0'
    );
    expect(supportedBunRangeProblem(">=1.5.0 <1.5.0")).toBe(
      '">=1.5.0 <1.5.0" admits no version: the upper bound must exceed the lower bound'
    );
    for (const missing of [undefined, "", "   "]) {
      expect(supportedBunRangeProblem(missing)).toBe(
        "must declare a supported Bun range"
      );
    }
  });

  test("supported Bun ranges use only ordinary spaces around and between bounds", () => {
    for (const gap of ["\t", "\r\n", "\n", "\u00A0", "\u2003", "\u2028", "\uFEFF"]) {
      for (const range of [
        `${gap}>=1.4.0 <1.5.0`,
        `>=1.4.0${gap}<1.5.0`,
        `>=1.4.0 <1.5.0${gap}`,
      ]) {
        expect(supportedBunRangeProblem(range)).toBe(
          "must use only ASCII spaces around and between version bounds"
        );
        expect(satisfiesSupportedBunRange("1.4.0", range)).toBe(false);
      }
    }
    const spaced = "  >=1.4.0   <1.5.0  ";
    expect(supportedBunRangeProblem(spaced)).toBeUndefined();
    expect(satisfiesSupportedBunRange("1.4.0", spaced)).toBe(true);
    expect(satisfiesSupportedBunRange("1.5.0", spaced)).toBe(false);
  });

  test("supported Bun ranges accept only >=X.Y.Z [<X.Y.Z]", () => {
    // Bun's parser skips what it cannot read and widens what it half-reads,
    // so anything beyond this one shape could admit versions below the floor.
    expect(Bun.semver.satisfies("1.2.0", ">=1.4.0 || garbage >0.0.0")).toBe(
      true
    );
    expect(Bun.semver.satisfies("1.4.0", ">=2.0.0 || >=1.4.0-01")).toBe(true);
    for (const [range, token] of [
      // #608 threads and earlier review examples.
      [">=2.0.0 || >=1.4.0-01", "||"],
      [">=1.4.0 || garbage >0.0.0", "||"],
      [">=1.x.2", ">=1.x.2"],
      ["1.x.2", "1.x.2"],
      [">=1.4.0-canary.1", ">=1.4.0-canary.1"],
      [">=1.4.0 <1.5.0-canary.1", "<1.5.0-canary.1"],
      [">=1.4.0abc", ">=1.4.0abc"],
      [">=1.4.0 garbage", "garbage"],
      // Forms general semver allows but this repo does not use.
      ["^1.4.0", "^1.4.0"],
      ["~1.4.0", "~1.4.0"],
      ["1.4.x", "1.4.x"],
      ["*", "*"],
      ["1.4.0 - 1.5.0", "1.4.0"],
      [">=1.4", ">=1.4"],
      [">=01.4.0", ">=01.4.0"],
      [">=1.4.0+build", ">=1.4.0+build"],
      [">= 1.4.0", ">="],
      ["<1.5.0", "<1.5.0"],
      [">=1.4.0 <=1.5.0", "<=1.5.0"],
      [">=1.4.0 >=1.3.0", ">=1.3.0"],
      [">=1.4.0 <1.5.0 <1.6.0", "<1.6.0"],
    ] as const) {
      expect(supportedBunRangeProblem(range)).toBe(
        `${JSON.stringify(range)} must have the form >=X.Y.Z [<X.Y.Z]: unexpected token ${JSON.stringify(token)}`
      );
    }
    for (const valid of [">=1.4.0", ">=1.4.0 <1.5.0", ">=1.4.0 <2.0.0", ">=0.0.1"]) {
      expect(supportedBunRangeProblem(valid)).toBeUndefined();
    }
  });

  test("repo root detection accepts current and migration workspace markers", async () => {
    const ordinaryRoot = await makeRepoRoot();
    const legacyRoot = await makeRepoRoot();
    const dedicatedRoot = await makeRepoRoot();
    expect(isRepoRoot(ordinaryRoot)).toBe(true);

    rmSync(join(legacyRoot, "skillset.yaml"), { force: true });
    writeFileSync(
      join(legacyRoot, "skillset.yaml"),
      "skillset:\n  name: legacy\n"
    );
    expect(isRepoRoot(legacyRoot)).toBe(true);

    rmSync(join(dedicatedRoot, "skillset.yaml"), { force: true });
    writeFileSync(
      join(dedicatedRoot, "skillset.yaml"),
      "skillset:\n  name: dedicated\n"
    );
    mkdirSync(join(dedicatedRoot, "skillset"), { recursive: true });
    expect(isRepoRoot(dedicatedRoot)).toBe(true);
  });

  test("stale Bun is repaired before policy enforcement fails", async () => {
    const root = await makeRepoRoot();
    const installs: string[] = [];
    let checks = 0;
    await ensureBunAvailable(
      {
        config: loadBootstrapConfig(),
        force: false,
        host: {
          bunPolicy: "compatible",
          provider: "generic",
          remote: false,
        },
        repoRoot: root,
        update: false,
      },
      {
        checkBunVersion: (_repoRoot, policy) => {
          checks += 1;
          return checks === 1
            ? {
                actual: "1.3.14",
                ok: false,
                pinned: "1.4.0",
                policy,
                reason:
                  "Expected Bun 1.4.0 or newer compatible patch, found 1.3.14",
              }
            : {
                actual: "1.4.0",
                ok: true,
                pinned: "1.4.0",
                policy,
              };
        },
        installPinnedBun: async (installRoot, versionFile) => {
          installs.push(`${installRoot}:${versionFile ?? ""}`);
        },
      }
    );

    expect(checks).toBe(2);
    expect(installs).toEqual([`${root}:.bun-version`]);
  });

  test("dependency state allows workspace packages without dependencies", async () => {
    const root = await createTestFixtureRoot("skillset-install-state-");
    writeFileSync(
      join(root, "package.json"),
      '{"name":"root","workspaces":["packages/*"]}\n'
    );
    mkdirSync(join(root, "node_modules"), { recursive: true });
    mkdirSync(join(root, "packages/no-deps"), { recursive: true });
    writeFileSync(
      join(root, "packages/no-deps/package.json"),
      '{"name":"no-deps"}\n'
    );
    mkdirSync(join(root, "packages/with-deps/node_modules"), {
      recursive: true,
    });
    writeFileSync(
      join(root, "packages/with-deps/package.json"),
      '{"name":"with-deps","dependencies":{"yaml":"^2.8.1"}}\n'
    );

    await expect(hasRepoInstallState(root)).resolves.toBe(true);

    rmSync(join(root, "packages/with-deps/node_modules"), {
      force: true,
      recursive: true,
    });
    await expect(hasRepoInstallState(root)).resolves.toBe(false);
  });

  test("bootstrap normalizes tracked checkout modes without touching untracked files or symlinks", async () => {
    if (process.platform === "win32") {
      return;
    }
    const root = await createTestGitFixtureRoot("skillset-bootstrap-modes-");
    const work = await mkdtemp(join(root, "work-"));
    const regular = join(work, "regular.txt");
    const executable = join(work, "run.sh");
    const link = join(work, "regular-link");
    const untracked = join(work, "private.txt");
    await writeFile(regular, "regular\n");
    await writeFile(executable, "#!/bin/sh\n");
    await chmod(executable, 0o755);
    await symlink("regular.txt", link);
    await initializeTestGitRepository(work, { disposableRoot: root });
    await chmod(regular, 0o600);
    await chmod(executable, 0o700);
    await writeFile(untracked, "private\n", { mode: 0o600 });

    await expect(normalizeTrackedCheckoutModes(work)).resolves.toEqual({
      executable: 1,
      regular: 1,
    });
    const [regularEntry, executableEntry, untrackedEntry, linkEntry] =
      await Promise.all([
        lstat(regular),
        lstat(executable),
        lstat(untracked),
        lstat(link),
      ]);
    expect(regularEntry.mode % 0o1000).toBe(0o644);
    expect(executableEntry.mode % 0o1000).toBe(0o755);
    expect(untrackedEntry.mode % 0o1000).toBe(0o600);
    expect(linkEntry.isSymbolicLink()).toBe(true);
    await expect(normalizeTrackedCheckoutModes(work)).resolves.toEqual({
      executable: 0,
      regular: 0,
    });
  });

  test("bootstrap rejects checkout mode normalization when Git cannot list tracked files", async () => {
    if (process.platform === "win32") {
      return;
    }
    const root = await createTestGitFixtureRoot(
      "skillset-bootstrap-mode-failure-"
    );
    const work = await mkdtemp(join(root, "work-"));
    await expect(normalizeTrackedCheckoutModes(work)).rejects.toThrow();
  });

  test("bootstrap leaves unmerged checkout modes untouched", async () => {
    if (process.platform === "win32") {
      return;
    }
    const root = await createTestGitFixtureRoot(
      "skillset-bootstrap-unmerged-modes-"
    );
    const work = await mkdtemp(join(root, "work-"));
    const conflicted = join(work, "conflicted.txt");
    await writeFile(conflicted, "base\n");
    await initializeTestGitRepository(work, { disposableRoot: root });
    await runTestGit(work, "switch", "-c", "executable-change");
    await writeFile(conflicted, "branch\n");
    await chmod(conflicted, 0o755);
    await runTestGit(work, "add", "conflicted.txt");
    await runTestGit(work, "commit", "-m", "executable change");
    await runTestGit(work, "switch", "main");
    await writeFile(conflicted, "main\n");
    await runTestGit(work, "add", "conflicted.txt");
    await runTestGit(work, "commit", "-m", "main change");
    await expect(
      runTestGit(work, "merge", "executable-change")
    ).rejects.toThrow();
    await chmod(conflicted, 0o600);

    await expect(normalizeTrackedCheckoutModes(work)).resolves.toEqual({
      executable: 0,
      regular: 0,
    });
    expect((await lstat(conflicted)).mode % 0o1000).toBe(0o600);
  });

  test("root resolution prefers provider env vars before cwd", async () => {
    const config = loadBootstrapConfig();
    const codexRoot = await makeRepoRoot();
    const claudeRoot = await makeRepoRoot();
    expect(
      resolveRepoRoot(
        claudeRoot,
        {
          CLAUDE_PROJECT_DIR: claudeRoot,
          CODEX_WORKTREE_PATH: codexRoot,
        } as NodeJS.ProcessEnv,
        config
      )
    ).toBe(codexRoot);
  });

  test("provider-specific root resolution prefers the requested provider", async () => {
    const config = loadBootstrapConfig();
    const codexRoot = await makeRepoRoot();
    const claudeRoot = await makeRepoRoot();
    const nonRepoRoot = await createTestFixtureRoot("skillset-bootstrap-nonrepo-");
    expect(isRepoRoot(nonRepoRoot)).toBe(false);
    expect(
      resolveRepoRoot(
        nonRepoRoot,
        {
          CLAUDE_PROJECT_DIR: claudeRoot,
          CODEX_WORKTREE_PATH: codexRoot,
        } as NodeJS.ProcessEnv,
        config,
        "claude"
      )
    ).toBe(claudeRoot);
  });

  test("Claude sentinel env does not act as a repo root", async () => {
    const config = loadBootstrapConfig();
    const sentinelRoot = await makeRepoRoot();
    const cwdRoot = await makeRepoRoot();
    expect(
      resolveRepoRoot(
        cwdRoot,
        {
          CLAUDECODE: sentinelRoot,
        } as NodeJS.ProcessEnv,
        config,
        "claude"
      )
    ).toBe(cwdRoot);
  });

  test("host detection honors explicit provider and remote overrides", () => {
    expect(
      detectHost(
        {
          SKILLSET_AGENT_ENV_PROVIDER: "codex",
          SKILLSET_AGENT_ENV_REMOTE: "true",
        } as NodeJS.ProcessEnv,
        loadBootstrapConfig()
      )
    ).toMatchObject({
      bunPolicy: "strict",
      provider: "codex",
      remote: true,
    });
  });

  test("host detection recognizes the Cursor agent env", () => {
    expect(
      detectHost(
        { CURSOR_AGENT: "1" } as NodeJS.ProcessEnv,
        loadBootstrapConfig()
      )
    ).toMatchObject({ provider: "cursor" });
  });

  test("Cursor root resolution falls back to cwd without a provider env var", async () => {
    const config = loadBootstrapConfig();
    const cwdRoot = await makeRepoRoot();
    expect(
      resolveRepoRoot(
        cwdRoot,
        { CURSOR_AGENT: "1" } as NodeJS.ProcessEnv,
        config,
        "cursor"
      )
    ).toBe(cwdRoot);
  });

  test("linked worktree detection compares git dir and common dir", () => {
    expect(isLinkedWorktree(".git/worktrees/branch", ".git")).toBe(true);
    expect(isLinkedWorktree(".git", ".git")).toBe(false);
  });

  test("optional tool absence is reported without throwing", () => {
    expect(collectToolStatus(["definitely-not-a-real-tool"], repoRoot)).toEqual(
      [{ name: "definitely-not-a-real-tool", present: false }]
    );
  });

  test("teardown rejects cleanup targets outside the repo", () => {
    expect(() => resolveCleanupTarget(repoRoot, "../outside")).toThrow(
      "outside repo"
    );
    expect(() => resolveCleanupTarget(repoRoot, ".")).toThrow("outside repo");
    expect(resolveCleanupTarget(repoRoot, "..cache")).toBe(join(repoRoot, "..cache"));
  });

  test("teardown cleanup includes current generated state paths", () => {
    const config = loadBootstrapConfig();
    expect(config.cleanup.directories).toContain("dist");
    expect(config.cleanup.directories).not.toContain(".skillset/cache");
    expect(config.cleanup.directories).not.toContain(".skillset/snapshots");
  });
});

describe("agent stack diagnostics", () => {
  test("recognizes the gh-stack extension in list output", () => {
    expect(
      extensionListIncludesGhStack("gh stack\tgithub/gh-stack\tv0.2.1\n")
    ).toBe(true);
    expect(
      extensionListIncludesGhStack(
        "NAME REPO VERSION\ngh stack    github/gh-stack    v0.2.1\n"
      )
    ).toBe(true);
    expect(
      extensionListIncludesGhStack("gh copilot\tgithub/gh-copilot\tv1\n")
    ).toBe(false);
    expect(extensionListIncludesGhStack("")).toBe(false);
  });

  test("reports only an unstacked branch as having no stack", () => {
    expect(describeGhStackViewFailure(2)).toBe(
      "  gh stack: no stack for this branch"
    );
    expect(describeGhStackViewFailure(4)).toBe(
      "  gh stack: GitHub auth or API failure (stack inspection disabled)"
    );
    expect(describeGhStackViewFailure(6)).toBe(
      "  gh stack: branch belongs to multiple stacks"
    );
    expect(describeGhStackViewFailure(1)).toBe(
      "  gh stack: unavailable (stack inspection disabled)"
    );
  });
});

describe("readRepoHealth", () => {
  const initRepo = async (): Promise<string> => {
    const disposableRoot = await createTestGitFixtureRoot(
      "skillset-repo-health-"
    );
    const root = await mkdtemp(join(disposableRoot, "repo-"));
    writeFileSync(join(root, "file.txt"), "x\n");
    await initializeTestGitRepository(root, { disposableRoot });
    return root;
  };

  test("reports a healthy repo", async () => {
    const root = await initRepo();
    const health = readRepoHealth(root);
    expect(health.coreBare).toBe(false);
    expect(health.staleWorktrees).toEqual([]);
  });

  test("flags core.bare corruption", async () => {
    const root = await initRepo();
    await runTestGit(root, "config", "core.bare", "true");
    expect(readRepoHealth(root).coreBare).toBe(true);
  });

  test("flags worktrees locked by dead processes and keeps live locks", async () => {
    const root = await initRepo();
    const deadPath = join(root, "wt-dead");
    const livePath = join(root, "wt-live");
    await runTestGit(root, "worktree", "add", "-q", deadPath);
    await runTestGit(root, "worktree", "add", "-q", livePath);
    await runTestGit(
      root,
      "worktree",
      "lock",
      "--reason",
      "agent x (pid 999999999 start now)",
      deadPath
    );
    await runTestGit(
      root,
      "worktree",
      "lock",
      "--reason",
      `agent y (pid ${process.pid} start now)`,
      livePath
    );

    const health = readRepoHealth(root);
    // git reports realpath; macOS tmpdir is a symlink, so compare suffixes.
    expect(
      health.staleWorktrees.map((worktree) =>
        worktree.path.endsWith("/wt-dead")
      )
    ).toEqual([true]);
  });
});
