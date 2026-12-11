import { rmSync, mkdirSync, cpSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname, isAbsolute, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { git } from "./git.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const FIXTURE = join(ROOT, "demo", "fixture");
const SCRATCH = join(ROOT, "demo", ".scratch");

/**
 * WHERE MORNING KEEPS ITS OWN STATE — one answer, asked by every caller.
 *
 * Default: `$HOME/.morning`, exactly as before. With `MORNING_HOME` set, that
 * directory instead — for the link (cloud.json), the file-store credential,
 * claims, locks, watch heartbeats, decisions, the management journal, plans,
 * the machine id, the run counter, the allowed-commands file, the service env
 * and the packs. Until 2026-10-07 there was no override at all, so a second
 * worker on one Mac — or a rehearsal of a stranger's Mac on the operator's —
 * could only share, and overwrite, their live production link.
 *
 * REFUSED, never guessed:
 *   · a relative MORNING_HOME. It would resolve against whatever directory the
 *     process happened to start in — a different state dir per cwd, which is
 *     the same as having none.
 *   · a MORNING_HOME inside a git repository (it, or any ancestor, holds a
 *     `.git`). morning keeps the machine credential and claim leases here; a
 *     path inside a working tree is one `git add -A` away from committing them,
 *     and a participant working in that tree can read them in place. run.js
 *     moved claims OUT of `<repo>/.stwin` for exactly that reason.
 * A refusal throws: every caller is about to read or write a secret-bearing
 * path, and none of them has a safe fallback that is not the real ~/.morning.
 *
 * `home` lets a caller that already threads a home through (tests, launchd
 * planning) keep doing so; `MORNING_HOME` still wins over it, because a caller
 * that names a home is naming the account's home, not morning's state dir.
 *
 * @param {{ env?: Record<string, string|undefined>, home?: string }} [opts]
 * @returns {string} an absolute path; the directory may not exist yet
 */
export function morningHome({ env = process.env, home } = {}) {
  const explicit = String(env?.MORNING_HOME ?? "");
  if (explicit !== "") return validatedMorningHome(explicit);
  return join(home || homedir(), ".morning");
}

/**
 * A morning-owned path as a person should read it: `~/.morning/<parts>` when
 * MORNING_HOME is unset (the account name does not travel into a message),
 * and the real directory when it is set — a message that says `~/.morning`
 * to an operator whose state is elsewhere sends them to the wrong file.
 *
 * @param {...string} parts
 */
export function morningPathForDisplay(...parts) {
  const explicit = String(process.env.MORNING_HOME ?? "");
  return explicit !== "" ? join(validatedMorningHome(explicit), ...parts) : join("~", ".morning", ...parts);
}

const validated = new Map();
function validatedMorningHome(raw) {
  if (validated.has(raw)) return validated.get(raw);
  if (!isAbsolute(raw)) {
    throw new Error(
      `MORNING_HOME must be an absolute path — got "${raw}". `
        + "Unset it to use ~/.morning, or give the full path of a directory outside any git repository.",
    );
  }
  const dir = resolve(raw);
  const repo = enclosingGitRepo(dir);
  if (repo) {
    throw new Error(
      `MORNING_HOME=${dir} is inside the git repository at ${repo} — `
        + "morning keeps its machine credential and claim leases there. Choose a directory outside any repository.",
    );
  }
  validated.set(raw, dir);
  return dir;
}

/** The nearest directory at or above `dir` that holds a `.git` (dir or file), or null. */
function enclosingGitRepo(dir) {
  let cur = dir;
  for (;;) {
    if (existsSync(join(cur, ".git"))) return cur;
    const up = dirname(cur);
    if (up === cur) return null;
    cur = up;
  }
}

export function demoRepo() {
  rmSync(SCRATCH, { recursive: true, force: true });
  mkdirSync(SCRATCH, { recursive: true });
  cpSync(FIXTURE, SCRATCH, { recursive: true });
  writeFileSync(join(SCRATCH, ".morning-scratch"), "1\n");
  git(SCRATCH, ["init", "-q"]);
  git(SCRATCH, ["config", "user.email", "demo@morning.dev"]);
  git(SCRATCH, ["config", "user.name", "Morning Demo"]);
  git(SCRATCH, ["add", "-A"]);
  git(SCRATCH, ["commit", "-q", "-m", "broken divide()"]);
  return SCRATCH;
}

/**
 * The scripted participant `--demo` drives.
 *
 * Overridable so the recovery suites can point `--demo` at a participant that
 * fails the way a real provider fails — exits non-zero, hangs, dies by signal —
 * and prove morning reports each one as what it was. Read only on the `--demo`
 * path (`runMission` passes `--script` nowhere else), so it cannot choose the
 * executable for a real claimed mission.
 */
export function participantScript() {
  const override = process.env.MORNING_DEMO_PARTICIPANT;
  if (override && existsSync(override)) return override;
  return bundledParticipantScript();
}

/**
 * The scripted participant that ships INSIDE this package — no override, no
 * environment, no caller.
 *
 * Separate from `participantScript()` because one decision needs to tell the
 * two apart: the demo may run without OS isolation, and that is only defensible
 * while the thing it runs is a file we shipped. `MORNING_DEMO_PARTICIPANT`
 * exists so the recovery suites can point `--demo` at a participant that hangs
 * or dies by signal — which is exactly the case where "it's our own code" stops
 * being true. See `demoMayRunUnisolated` in lib/run.js.
 */
export function bundledParticipantScript() {
  return join(ROOT, "demo", "participant.js");
}
