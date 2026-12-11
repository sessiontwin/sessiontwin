/**
 * THE STAND-IN ANNOUNCED WHY THE MODEL WAS UNAVAILABLE WITHOUT ASKING IT.
 *
 * `test/helpers/worker.js` prefers a live model and falls back to applying a
 * supplied patch. The fallback printed one fixed sentence:
 *
 *     no live model (claude -p does not authenticate here)
 *
 * `liveModelAvailable()` returned a bare boolean, so that sentence was the only
 * cause anyone downstream ever saw — no matter which of four different things
 * had happened. Under `STWIN_FORCE_SCRIPT=1` it is not merely imprecise, it is
 * false: no probe runs at all. The caller asked for the stand-in. Every
 * rehearsal driven that way — and they are driven that way on purpose, to keep
 * a night's tokens for the night — printed a confident diagnosis of an
 * environment nobody had looked at.
 *
 * This is the same defect the runtime already fixed in `nextParticipant`, which
 * remembers its skips so an abandon summary can say why nobody could be handed
 * the mission "instead of asserting a machine problem that may not exist". A
 * harness gets no exemption from a rule the product it tests must follow: an
 * unmeasured cause, stated in a log a person reads at 08:00, is worse than
 * saying nothing, because it sends them to fix authentication that is fine.
 *
 * The four outcomes are now kept apart — forced off, binary unspawnable, probe
 * refused, probe answered without PONG — because each asks something different
 * of whoever reads it.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const WORKER = join(ROOT, "test", "helpers", "worker.js");
const made = [];

/** Run the real participant far enough to reach its fallback line. */
function runWorker(env) {
  const dir = mkdtempSync(join(tmpdir(), "stwin-probe-"));
  made.push(dir);
  const brief = join(dir, "brief.md");
  writeFileSync(brief, "# brief\nmake the failing test pass\n");
  const r = spawnSync(process.execPath, [WORKER], {
    encoding: "utf8",
    cwd: dir,
    env: { ...process.env, STWIN_BRIEF: brief, STWIN_REPO: dir, STWIN_WORKER_EDIT: "", ...env },
  });
  return `${r.stdout || ""}${r.stderr || ""}`;
}

describe("THE DEFECT — a cause nobody measured", () => {
  const out = () => runWorker({ STWIN_FORCE_SCRIPT: "1" });

  test("forced script mode does not blame authentication", () => {
    assert.doesNotMatch(
      out(),
      /does not authenticate here|Failed to authenticate|401/i,
      "the model was never probed, and the log named a cause anyway",
    );
  });

  test("it says the caller asked for the stand-in, and that no probe ran", () => {
    const o = out();
    assert.match(o, /STWIN_FORCE_SCRIPT=1/, "the real reason is the flag, and it is not named");
    assert.match(o, /not probed|was not probed/i);
  });

  test("the reason survives into the nothing-to-do error, not just the happy line", () => {
    /* With no STWIN_WORKER_EDIT and no model, the participant refuses. That
     * refusal is the line a supervisor records, so it must carry the cause
     * itself — asserting the flag appears SOMEWHERE in the output is not the
     * same claim, because the fallback `say()` already prints it a line
     * earlier. A mutation that stripped the cause from this error alone passed
     * the looser version, which is how the looser version was caught. */
    const line = out().split("\n").find((l) => /nothing to do/.test(l));
    assert.ok(line, "the refusal never printed");
    assert.match(line, /STWIN_FORCE_SCRIPT=1/, "the refusal itself reported no cause");
  });
});

describe("the probe still reports what it actually found", () => {
  test("an unspawnable binary is reported as unspawnable, not as a login problem", () => {
    // PATH emptied: `claude` cannot be spawned. The honest answer names that.
    const o = runWorker({ STWIN_FORCE_SCRIPT: "", PATH: "/nonexistent" });
    assert.match(o, /no live model|nothing to do/, "the fallback branch was not reached");
    assert.doesNotMatch(o, /does not authenticate here/i);
    assert.match(o, /could not be spawned|ENOENT|exited/i);
  });
});

describe("PREMISE — the fixed sentence is gone from the source", () => {
  test("no branch can print a hardcoded authentication cause", () => {
    const src = spawnSync("cat", [WORKER], { encoding: "utf8" }).stdout;
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    assert.doesNotMatch(
      code,
      /does not authenticate here/,
      "the sentence still exists in code, so some path still prints it",
    );
  });
});

process.on("exit", () => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});
