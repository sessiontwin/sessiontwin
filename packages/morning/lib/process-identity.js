/**
 * Who a pid IS, not just whether it is alive — audit F75.
 *
 * A pid is a number the kernel hands out again. A `morning watch` killed with
 * the machine (power loss, a forced reboot: no `finally` ran) leaves its repo
 * lock naming its pid, and after the reboot any unrelated process of the same
 * user that is handed that pid answers `kill(pid, 0)` — so the lock was honoured
 * for as long as that stranger lived, and launchd's KeepAlive restarted the
 * watch into the same refusal every ThrottleInterval.
 *
 * So a lock now records two facts about its writer, and both are read from the
 * kernel, never from the wall clock:
 *
 *   boot      — the boot session the writer ran in. Linux:
 *               /proc/sys/kernel/random/boot_id; macOS: `sysctl
 *               kern.bootsessionuuid`. No process outlives its boot, so a lock
 *               written in another boot session names nobody alive now.
 *   pid_start — when the writer's process started, in the kernel's own terms.
 *               Linux: field 22 of /proc/<pid>/stat (clock ticks since boot, an
 *               exact integer). macOS: `ps -o lstart=` under TZ=UTC0 (the
 *               kernel's p_start rendered at one-second resolution, the same
 *               string every time it is asked about the same process). Each
 *               token carries its source, so a token read one way is never
 *               compared with one read the other way.
 *
 * WHY NOT THE LOCK'S TIMESTAMPS. The rejected fix compared the pid's start with
 * the lock's `acquired_at`/`refreshed_at`. That is a wall-clock comparison, and
 * its fixture had to shrink a live holder's lock age from hours to seconds to
 * pass — the one property the lock exists to keep is that a live holder is never
 * expired by the clock. Nothing here reads `Date`. A lock's age is still never
 * an input.
 *
 * Unknown is not a mismatch. A record written before this change carries
 * neither field, and a host where neither probe answers yields null; both fall
 * back to liveness alone — refuse, never guess.
 */
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

let cachedBoot; // undefined = not probed yet; null = probed, unknown

/** This machine's current boot session id, or null when it cannot be read. */
export function bootSession() {
  if (cachedBoot !== undefined) return cachedBoot;
  let id = null;
  try {
    id = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim() || null;
  } catch {
    /* not Linux, or not readable — try the macOS primitive */
  }
  if (!id) {
    const r = spawnSync("sysctl", ["-n", "kern.bootsessionuuid"], { encoding: "utf8" });
    const out = r.status === 0 ? String(r.stdout || "").trim() : "";
    id = out || null;
  }
  cachedBoot = id ? `boot:${id}` : null;
  return cachedBoot;
}

/** Linux: exact start of `pid` in clock ticks since boot, or null. */
function linuxStartTicks(pid) {
  let stat;
  try {
    stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  } catch {
    return null;
  }
  // `comm` (field 2) is parenthesised and may contain spaces or parens, so the
  // fields are only safe to index after the LAST ")" — see proc(5). rest[19]
  // is field 22, starttime.
  const close = stat.lastIndexOf(")");
  if (close === -1) return null;
  const ticks = stat.slice(close + 2).split(" ")[19];
  return /^\d+$/.test(ticks || "") ? ticks : null;
}

/**
 * A token naming the start of `pid`'s current process, or null when it cannot
 * be read. Two calls about the same process return the same string; a pid that
 * has been handed to a different process returns a different one.
 */
export function processStartToken(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const ticks = linuxStartTicks(pid);
  if (ticks) return `ticks:${ticks}`;
  const r = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], {
    encoding: "utf8",
    env: { ...process.env, TZ: "UTC0", LC_ALL: "C" },
  });
  const out = r.status === 0 ? String(r.stdout || "").trim().replace(/\s+/g, " ") : "";
  return out ? `lstart:${out}` : null;
}

let cachedSelf;
/** This process's own identity fields, to write into a lock it takes. */
export function selfIdentity() {
  if (cachedSelf === undefined) {
    cachedSelf = {};
    const boot = bootSession();
    const start = processStartToken(process.pid);
    if (boot) cachedSelf.boot = boot;
    if (start) cachedSelf.pid_start = start;
  }
  return { ...cachedSelf };
}

/** The part of a token before the first ":" — which probe produced it. */
function source(token) {
  const s = String(token || "");
  const i = s.indexOf(":");
  return i > 0 ? s.slice(0, i) : "";
}

/**
 * Is `record` provably NOT describing the process that now has `record.pid`?
 *
 * True only on positive evidence: the record names a boot session and it is
 * not this one, or it names a start token and the pid's current process, read
 * by the same probe, started at a different instant. Missing fields, an
 * unreadable probe, or tokens from two different probes are not evidence and
 * return false — the caller then judges by liveness alone, as before.
 */
export function provablyAnotherProcess(record) {
  if (!record || typeof record !== "object") return false;
  if (typeof record.boot === "string" && record.boot) {
    const now = bootSession();
    if (now && now !== record.boot) return true;
  }
  if (typeof record.pid_start === "string" && record.pid_start) {
    const now = processStartToken(record.pid);
    if (now && source(now) === source(record.pid_start) && now !== record.pid_start) return true;
  }
  return false;
}
