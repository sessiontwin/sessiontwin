/**
 * A temp base another uid can reach — for probes that, as root, copy a binary
 * into a fresh dir and run it as uid 65534.
 *
 * WHY THIS FILE EXISTS (QA-34, 2026-11-13). Those probes made their own dir
 * 0755 but put it under os.tmpdir(), and TMPDIR is the caller's: a fresh
 * `mktemp -d` TMPDIR is 0700, uid 65534 cannot traverse it, and the probe
 * died at exec with `/usr/bin/env: '<tmp>/node': Permission denied`. The test
 * then failed as HARNESS — honestly, but for the harness's reason, not the
 * kernel rule it exists to measure. Same suite, same kernel, TMPDIR=/tmp: green.
 *
 * Rule: use tmpdir() when every ancestor is traversable by "other"; else /tmp
 * when IT is; else throw a HARNESS error naming the blocking directory. Never
 * a silent skip — the caller's arm still runs or still fails by name.
 */
import { statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

/** The first ancestor of `dir` (inclusive) that "other" cannot traverse, or null. */
export function blockingAncestor(dir) {
  let d = resolve(dir);
  for (;;) {
    let mode;
    try { mode = statSync(d).mode; } catch { return d; }
    if ((mode & 0o001) === 0) return d;
    const up = dirname(d);
    if (up === d) return null;
    d = up;
  }
}

export function worldTraversableTmpdir() {
  const own = tmpdir();
  if (blockingAncestor(own) === null) return own;
  if (blockingAncestor("/tmp") === null) return "/tmp";
  throw new Error(`HARNESS — no temp base another uid can traverse: ${blockingAncestor(own)} (from TMPDIR ${own}) and ${blockingAncestor("/tmp")} are closed to "other"`);
}
