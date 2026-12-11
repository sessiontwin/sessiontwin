import { accessSync, constants as fsConstants, existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";

/**
 * Resolve a binary on THIS process's PATH, then next to the running node.
 *
 * Do not spawn `/usr/bin/which`. On macOS that program is a csh script; under
 * launchd (no TTY) it can miss binaries that are on `process.env.PATH`.
 * `morning watch` then fails doctor with "no production CLI tools on PATH"
 * while the same PATH in a terminal is green. Walking PATH is the same
 * question the next `spawn` will ask.
 *
 * launchd's default PATH is `/usr/bin:/bin:/usr/sbin:/sbin`. The plist may
 * add nvm; if that env is lost, `dirname(process.execPath)` is still the
 * node that launchd spawned — and `claude` is usually linked beside it.
 */
/**
 * PATH with every entry that is not absolute dropped (SEC-31, 2026-11-13).
 * '', '.', 'bin', './node_modules/.bin' resolve against the cwd — for a
 * worker, their repository — so a repository-planted `git` or `claude` would
 * be what runs. Order kept, duplicates dropped; nothing absolute left: the
 * launchd default, never an empty PATH. The one copy: the service plist and
 * unit (lib/watch.js `servicePath`), `searchDirs` below, and the process's
 * own PATH (bin/morning.js, before any command runs).
 */
export const DEFAULT_ABSOLUTE_PATH = "/usr/local/bin:/usr/bin:/bin";

function real(p) {
  try { return realpathSync(p); } catch { return resolve(p); }
}
function inside(root, p) {
  return p === root || p.startsWith(root.endsWith(sep) ? root : root + sep);
}

/**
 * The repository roots whose PATH entries are dropped (SEC-31, round 3). An
 * ABSOLUTE entry inside their repository — direnv's `PATH_add bin`, a
 * `$PWD/node_modules/.bin` — is the same defect as a relative one: the
 * repository chooses the tool. A root that is their home, or holds it, is not
 * used: dropping it would drop every tool the user installed for themselves
 * (~/.local/bin, nvm), and a repository at ~ is not one this worker targets.
 */
function repoRoots(outside, home) {
  const h = real(home || homedir());
  return (outside || []).filter(Boolean).map((r) => real(String(r))).filter((r) => r !== "/" && !inside(r, h));
}

/**
 * `outside`: repository roots — an entry inside any of them is dropped too.
 */
export function absolutePathOnly(path, { outside = [], home } = {}) {
  const roots = repoRoots(outside, home);
  const seen = new Set();
  const kept = [];
  for (const raw of String(path ?? "").split(":")) {
    if (!raw.startsWith("/") || seen.has(raw)) continue;
    if (roots.length) {
      const r = real(raw);
      if (roots.some((root) => inside(root, r))) continue;
    }
    seen.add(raw);
    kept.push(raw);
  }
  return kept.length ? kept.join(":") : DEFAULT_ABSOLUTE_PATH;
}

/**
 * The repository a `morning` command will spawn tools in: its explicit
 * `--repo`, else the current directory when that is a git work tree root.
 * Used only to strip PATH entries inside it (bin/morning.js).
 */
export function commandRepoRoots(argv = process.argv, cwd = (() => { try { return process.cwd(); } catch { return null; } })()) {
  const roots = [];
  const i = argv.indexOf("--repo");
  if (i > 0 && argv[i + 1] && !argv[i + 1].startsWith("--")) roots.push(resolve(cwd || "/", argv[i + 1]));
  if (cwd && existsSync(join(cwd, ".git"))) roots.push(cwd);
  return roots;
}

export function searchDirs(env = process.env, execPath = process.execPath) {
  const dirs = [];
  const seen = new Set();
  const add = (dir) => {
    const d = String(dir || "").trim();
    // Absolute only (SEC-31): a relative entry is their repository's file.
    if (!d || !d.startsWith("/") || seen.has(d)) return;
    seen.add(d);
    dirs.push(d);
  };
  for (const dir of String(env.PATH || "").split(":")) add(dir);
  add(dirname(String(execPath || "")));
  const home = String(env.HOME || "").trim();
  if (home) add(join(home, ".local/bin"));
  return dirs;
}

export function which(cmd, env = process.env, execPath = process.execPath) {
  const name = String(cmd || "").trim();
  if (!name || name.includes("/") || name.includes("\\")) return null;
  for (const dir of searchDirs(env, execPath)) {
    const candidate = join(dir, name);
    try {
      accessSync(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      // not here
    }
  }
  return null;
}
