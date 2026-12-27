import { describe, expect, test } from "bun:test";

import { CLI_ROUTE_FLAGS, HIDDEN_CLI_ROUTES } from "../cli-contract";
import { renderCliHelp } from "../cli-help";
import { CLI_PRESENTATION_CATALOG } from "../cli-presentation";
import { cliVersion } from "../cli-version";
import { terminalColorEnabled } from "../terminal-renderer";
import { skillsetCliArgv } from "../../../../scripts/test-helpers/skillset-cli";

describe("SET-307 CLI presentation", () => {
  test("covers the canonical public route contract exactly once", () => {
    expect(
      CLI_PRESENTATION_CATALOG.map((entry) => entry.route)
        .toSorted()
        .join("\n")
    ).toBe(Object.keys(CLI_ROUTE_FLAGS).toSorted().join("\n"));
    expect(
      new Set(CLI_PRESENTATION_CATALOG.map((entry) => entry.route)).size
    ).toBe(CLI_PRESENTATION_CATALOG.length);
  });

  test("renders concise grouped root help", () => {
    const output = renderCliHelp(["--help"], { color: false, width: 80 });
    expect(output).toContain("Source-first compiler");
    expect(output).toContain("Author\n");
    expect(output).toContain("Build\n");
    expect(output).toContain("skillset <command> --help");
    expect(output).toContain("skillset --version");
    expect(output).not.toContain("--claude-setting-sources");
    expect(output.split("\n").length).toBeLessThan(56);
  });

  test("selects focused route and command-family help", () => {
    const build = renderCliHelp(["build", "--help"], {
      color: false,
      width: 80,
    });
    expect(build).toContain("skillset build");
    expect(build).toContain("--updated");
    expect(build).not.toContain("skillset diff");

    const restore = renderCliHelp(["restore", "--help"], {
      color: false,
      width: 80,
    });
    expect(restore).toContain("skillset restore <backup-id>");
    expect(restore).toContain("skillset restore --list");
    expect(restore).toContain("List integrity-checked generated-output backups");

    const change = renderCliHelp(["change", "--help"], {
      color: false,
      width: 80,
    });
    expect(change).toContain("skillset change <command>");
    expect(change).toContain("add      Add a pending source change.");
    expect(change).not.toContain("test worker");
  });

  test("presents init adoption and import origin without acquisition claims", () => {
    const init = renderCliHelp(["init", "--help"], {
      color: false,
      width: 100,
    });
    expect(init).toContain("--adopt");
    expect(init).not.toContain("--from");

    const importHelp = renderCliHelp(["import", "--help"], {
      color: false,
      width: 100,
    });
    expect(importHelp).toContain("Select the provider origin for local import.");
    expect(importHelp).not.toContain("Git URL");
    expect(importHelp).not.toContain("external path");
  });

  test("lists the subcommands of a command that also runs on its own", () => {
    const trial = renderCliHelp(["trial", "--help"], {
      color: false,
      width: 80,
    });
    expect(trial).toContain("skillset trial <draft-path>");
    for (const name of ["brief", "check", "facts", "fix", "replay", "compare", "serve"]) {
      expect(trial).toMatch(new RegExp(`^  ${name} +\\S`, "mu"));
    }
    expect(trial).toContain("skillset trial <command> --help");
    const facts = renderCliHelp(["trial", "facts", "--help"], {
      color: false,
      width: 80,
    });
    expect(facts).not.toContain("Commands");
    const build = renderCliHelp(["build", "--help"], {
      color: false,
      width: 80,
    });
    expect(build).not.toContain("Commands");
  });

  test("does not treat option or positional values as help route words", () => {
    for (const args of [
      ["build", "--root", "nested", "--help"],
      ["build", "--root=nested", "--help"],
      ["build", "workspace-input", "--help"],
    ]) {
      const output = renderCliHelp(args, { color: false, width: 80 });
      expect(output).toContain("Usage\n  skillset build [--yes]");
      expect(output).toContain("--updated");
      expect(output).not.toContain("skillset build <command>");
    }

    const change = renderCliHelp(
      ["change", "add", "--root", "nested", "--help"],
      { color: false, width: 80 }
    );
    expect(change).toContain("skillset change add");
    expect(change).toContain("--bump");
    expect(change).not.toContain("skillset change <command>");
  });

  test("renders every public route and flag in exhaustive help", () => {
    const output = renderCliHelp(["--help", "--all"], {
      color: false,
      width: 100,
    });
    for (const entry of CLI_PRESENTATION_CATALOG) {
      expect(output, entry.route).toContain(`skillset ${entry.route}`);
      for (const flag of entry.flags)
        expect(output, `${entry.route} ${flag}`).toContain(flag);
    }
    for (const hidden of Object.keys(HIDDEN_CLI_ROUTES))
      expect(output).not.toContain(hidden);
  });

  test("wraps narrow output and disables ANSI when requested", () => {
    for (const args of [["--help"], ["build", "--help"], ["--help", "--all"]]) {
      const output = renderCliHelp(args, { color: false, width: 40 });
      expect(Bun.stripANSI(output)).toBe(output);
      for (const line of output.split("\n"))
        expect(Bun.stringWidth(line)).toBeLessThanOrEqual(40);
    }
    expect(
      Bun.stripANSI(renderCliHelp(["--help"], { color: true, width: 80 }))
    ).not.toBe(renderCliHelp(["--help"], { color: true, width: 80 }));
  });

  test("honors TTY, NO_COLOR, and dumb-terminal color policy", () => {
    expect(terminalColorEnabled({ isTTY: true, term: "xterm-256color" })).toBe(
      true
    );
    expect(
      terminalColorEnabled({ isTTY: true, noColor: "", term: "xterm-256color" })
    ).toBe(false);
    expect(terminalColorEnabled({ isTTY: true, term: "dumb" })).toBe(false);
    expect(terminalColorEnabled({ isTTY: false, term: "xterm-256color" })).toBe(
      false
    );
  });

  test("flushes fast-path help and version output to a pipe", async () => {
    for (const args of [
      ["--version"],
      ["--help"],
      ["build", "--help"],
      ["--help", "--all"],
    ]) {
      const child = Bun.spawn([...skillsetCliArgv(), ...args], {
        env: { ...process.env, NO_COLOR: "1" },
        stderr: "pipe",
        stdout: "pipe",
      });
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      expect(exitCode, args.join(" ")).toBe(0);
      expect(stderr, args.join(" ")).toBe("");
      expect(stdout, args.join(" ")).toBe(
        args[0] === "--version"
          ? `${cliVersion}\n`
          : // The piped child has no terminal width and falls back to 80
            // columns; render the expectation at that width, not this
            // process's terminal width.
            `${renderCliHelp(args, { color: false, width: 80 })}\n`
      );
    }
  });
});


test("SET-447: lookup help exposes capability aliases and qualified evidence", () => {
  const output = renderCliHelp(["lookup", "--help"], { color: false, width: 120 });
  expect(output).toContain("lookup capability [semantic-id-or-native-alias...]");
  expect(output).toContain("developer_instructions");
  expect(output).toContain("pinned evidence");
  expect(output.replace(/\s+/gu, " ")).toContain("activation or effectiveness");
});
