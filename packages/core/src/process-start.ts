import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

/**
 * An opaque marker of when the process with this id started, or `undefined`
 * when the host cannot tell.
 *
 * A process id alone does not name a process for long: once the process ends
 * the system hands the id to another program. Two readings that differ mean
 * two different processes. The marker is compared for equality only, and only
 * with another reading taken on the same host.
 */
export function readProcessStart(pid: number): string | undefined {
  if (pid !== process.pid) return readStart(pid);
  // This process's own start never changes; every write asks for it.
  ownStart ??= { value: readStart(pid) };
  return ownStart.value;
}

let ownStart: { readonly value: string | undefined } | undefined;

function readStart(pid: number): string | undefined {
  try {
    if (process.platform === "linux") {
      // Field 22 of /proc/<pid>/stat is the start time in clock ticks since
      // boot. The command name (field 2) may hold spaces and parentheses, so
      // the fields are counted from the last closing parenthesis.
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const start = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
      if (start === undefined || !/^\d+$/u.test(start)) return;
      // Ticks count from boot, so the boot is part of the marker.
      return `${readBootId()}:${start}`;
    }
    if (process.platform === "win32") return;
    // A fixed locale and time zone give the same text for the same process
    // whatever the caller's environment is.
    const result = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8",
      env: { LC_ALL: "C", PATH: process.env.PATH ?? "/usr/bin:/bin", TZ: "UTC" },
      timeout: 2_000,
    });
    const start = result.status === 0 ? result.stdout.trim() : "";
    return start.length > 0 ? start : undefined;
  } catch {
    return;
  }
}

function readBootId(): string {
  try {
    return readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
  } catch {
    return "";
  }
}
