// N1 — the demo scripts must survive a repository path containing a space.
//
// Every demo script invokes the CLI through an unquoted `$STWIN`
// (demo/run.sh:47,51,68,69 · demo/unattended.sh:27,28 · demo/twin.sh:32,35,41,50,53,54).
// `STWIN` holds a command string built from the repository's own path, so when
// that path contains a space the shell word-splits it and node is handed a
// truncated path:
//
//     Error: Cannot find module '<home>/Library/Mobile'
//
// It had never been seen because the repository previously lived at a path with
// no spaces. It matters because `npm run demo` and `npm run night` are the two
// commands the README offers as its falsification test, and paths with spaces are
// the norm on macOS: "Mobile Documents", "My Documents", most Dropbox and iCloud
// layouts.
//
// `STWIN` is an array now, invoked as `"${STWIN[@]}"`. A command held in a string
// and expanded unquoted is the defect; this test fails if anyone puts it back.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, cpSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { must } from "../helpers/spawn.js";
import { scrubbedStwinEnv } from "../helpers/env.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** A process environment with every STWIN_* variable stripped.
 *
 *  These tests spawn the real CLI through a shell script. Forwarding the whole
 *  ambient environment means a STWIN_REPO or STWIN_KEY_HOME set in whatever shell
 *  invoked `npm test` silently redirects the child at another mission — a failure
 *  that looks exactly like a product defect. Start from a known environment and
 *  add back only what the test means to say.
 */
function cleanEnv(extra = {}) {
  const env = scrubbedStwinEnv();
  return { ...env, ...extra };
}

/** Copy the runtime WITHOUT the demo's mutable scratch repositories.
 *
 *  `demo/repo` and `demo/twin-repo` are gitignored scratch trees rebuilt by
 *  bootstrap on demand, and a previous run leaves a finished mission in them. A
 *  copy that carries one starts from a mission that is already COMPLETED.
 */
function copyRuntime(from, to) {
  mkdirSync(to, { recursive: true });
  for (const d of ["bin", "src", "demo", "hooks"]) cpSync(join(from, d), join(to, d), { recursive: true });
  cpSync(join(from, "package.json"), join(to, "package.json"));  // "type":"module" — Node 18 does not guess
  cpSync(join(from, "package.json"), join(to, "package.json"));
  for (const scratch of ["repo", "twin-repo"]) rmSync(join(to, "demo", scratch), { recursive: true, force: true });
}


describe("the demo scripts survive a repository path containing a space", () => {
  test("the night run completes under a path containing a space", () => {
    // A copy of the runtime under a directory whose name contains a space.
    const base = mkdtempSync(join(tmpdir(), "stwin-space-"));
    const home = join(base, "Mobile Documents");
    mkdirSync(home, { recursive: true });
    const copy = join(home, "stwin");
    mkdirSync(copy, { recursive: true });
    try {
      for (const d of ["bin", "src", "demo", "hooks"]) cpSync(join(ROOT, d), join(copy, d), { recursive: true });
      cpSync(join(ROOT, "package.json"), join(copy, "package.json"));  // "type":"module" — Node 18 does not guess
      cpSync(join(ROOT, "package.json"), join(copy, "package.json"));

      const r = must("bash", [join(copy, "demo", "unattended.sh")], {
        cwd: copy, timeout: 180000,
        env: cleanEnv({ STWIN_KEY_HOME: join(base, "keys") }),
      }, { what: "the night script under a spaced path" });
      const out = (r.stdout || "") + (r.stderr || "");

      // Both halves matter. The absence check alone is satisfied by a script that
      // never ran — an empty transcript contains no error message either — so the
      // mission must also be observed to finish.
      assert.doesNotMatch(out, /MODULE_NOT_FOUND|Cannot find module/,
        "the CLI path was word-split by the shell: quote every $STWIN invocation, or make STWIN an array");
      assert.match(out, /COMPLETED/,
        "the night script must actually reach a completed mission, not merely fail to print an error");
    } finally { rmSync(base, { recursive: true, force: true }); }
  });
});
