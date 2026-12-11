/**
 * Round 4 false refusals — a read of a protected name beside a build is not a
 * write of it.
 *
 * The tamper check asked "does the LINE name a protected path, and does the
 * LINE build or carry a write verb?", so `webpack && grep -n x CLAUDE.md` and
 * `rimraf dist && cat stwin.policy.json` were FINAL refusals inside the
 * mission. It now asks per segment: a writer takes its target from its own
 * argv. The write cases on the other side of the line stay refused.
 * Observable: `touchesRuntime(...)` — a reason string, or `null`.
 */
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { touchesRuntime } from "../../hooks/lib.mjs";

const scratch = [];
after(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }); });
const repo = () => { const r = realpathSync(mkdtempSync(join(tmpdir(), "stwin-readbeside-"))); scratch.push(r); return r; };
const t = (command) => touchesRuntime("Bash", { command }, repo());

describe("reading the governance beside a build is not writing it", () => {
  for (const c of ["webpack && grep -n x CLAUDE.md", "cat AGENTS.md | head", "tsc --noEmit && cat CLAUDE.md",
    "npx tsc -p . && git diff -- contract.json", "esbuild src/a.js --outfile=dist/a.js; git diff contract.json",
    "rimraf dist && cat stwin.policy.json", "babel src -d lib && head contract.json", "git log -p CLAUDE.md | head"]) {
    test(`not refused: ${c}`, () => assert.equal(t(c), null));
  }
  for (const c of ["webpack && cp x CLAUDE.md", "cat x | tee AGENTS.md", "echo x > CLAUDE.md", "grep -n x CLAUDE.md > CLAUDE.md",
    "echo CLAUDE.md | xargs rm", "esbuild in.js --outfile=capability.json", "npx esbuild in.js --outfile=capability.json",
    "cat CLAUDE.md && shx cp p .stwin/hooks/lib.mjs", "tsc --noEmit; rimraf .stwin/hooks"]) {
    test(`still refused: ${c}`, () => assert.ok(t(c)));
  }
});
