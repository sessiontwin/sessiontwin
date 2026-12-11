// The flagship demo's headline number is measured, not asserted.
//
// `demo/unattended.sh` ended with:
//
//     printf '  human inputs consumed overnight: 0\n'
//
// A literal. In the demo the README points at, from a chapter titled "Don't trust
// a word of this", whose whole argument is that every claim in the file can be
// falsified in one command. It would have printed `0` on a night that woke the
// operator six times, and the real count was already being computed four lines
// below the `status | head -8` immediately above it — and thrown away.
//
// This is `27` in FINDINGS.md, and it is the most expensive kind of defect this
// repository can ship: not a wrong mechanism, but a true document containing one
// sentence that is theatre. A reader who finds it stops believing the other
// forty.
//
// Two guards, because either alone is defeatable:
//
//   1. Behavioural — the number the demo prints equals a count computed here, by
//      an implementation that shares no code with the one under test.
//   2. Structural — the script must read the ledger. A literal restores the
//      defect while leaving guard 1 green on any night whose true count is 0,
//      which is every night the demo currently runs.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { must } from "../helpers/spawn.js";
import { scrubbedStwinEnv } from "../helpers/env.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCRIPT = join(ROOT, "demo", "unattended.sh");

describe("the demo measures what it prints", () => {
  test("the human-input count is read from the ledger, not written into the script", () => {
    const raw = readFileSync(SCRIPT, "utf8");

    // Comments are stripped first. This guard is about what the script *does*;
    // the comment above the fix quotes the defect it replaced, and a guard that
    // cannot tell a description of a defect from the defect is the "prose is
    // code" mistake pointing the other way.
    const src = raw.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");

    // Pin the meaning, not the formatting (R9): any literal count after the
    // phrase, at any spacing, in any quoting style. A previous claims guard was
    // defeated three separate ways — a line wrap, whitespace, and one extra
    // asterisk — by pinning the characters instead of the assertion.
    const literal = /human inputs? consumed[^\n]*?:\s*\d/i;
    assert.doesNotMatch(src.replace(/\$\{?\w+\}?/g, "«var»"), literal,
      "the demo states its headline number instead of measuring it");

    assert.match(src, /events\.jsonl/,
      "the demo must read the ledger to know how many human inputs a night consumed");
  });

  test("the number the demo prints equals an independent count of the ledger", () => {
    const keys = mkdtempSync(join(tmpdir(), "stwin-demo-measures-keys-"));
    const scratch = mkdtempSync(join(tmpdir(), "stwin-demo-measures-repo-"));
    try {
      const env = scrubbedStwinEnv();
      env.STWIN_REPO = join(scratch, "repo");
      env.STWIN_KEY_HOME = keys;
      env.STWIN_STEP_MS = "1";

      const r = must("bash", [SCRIPT], { cwd: ROOT, encoding: "utf8", env, timeout: 240000 },
        { what: "npm run night" });

      const printed = (r.stdout + r.stderr).match(/human inputs consumed overnight:\s*(\d+)/);
      assert.ok(printed, `the night did not print the count:\n${r.stdout}\n${r.stderr}`);

      // An independent recount. Deliberately not imported from the runtime: a
      // count that agrees with itself proves nothing.
      const ledger = join(env.STWIN_REPO, ".stwin", "events.jsonl");
      assert.ok(existsSync(ledger), `the night left no ledger at ${ledger}`);
      const events = readFileSync(ledger, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));

      const began = events.findIndex(
        (e) => e.type === "MissionPhaseChanged" && e.payload?.to === "EXECUTING");
      assert.ok(began >= 0, "the demo's mission never entered EXECUTING");
      const expected = events.slice(began + 1).filter((e) => e.actor === "human").length;

      assert.equal(Number(printed[1]), expected,
        `the demo printed ${printed[1]} human inputs; the ledger records ${expected}`);
    } finally {
      rmSync(keys, { recursive: true, force: true });
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
