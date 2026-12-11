// The morning report must show the agent's work, not the runtime's.
//
// `stwin hooks install` writes `.claude/settings.json` and `.cursor/hooks.json`,
// and the quickstart now runs it BEFORE `stwin start` — it must, because `run`
// refuses to hand a mission to an agent whose effects it cannot see. So those
// files fall inside the mission's diff window with no agent having touched them.
//
// Measured on a customer walkthrough, 2026-08-05, immediately after fixing the
// quickstart ordering: the report said
//
//     REVIEW THESE 6 HUNKS — the rest is mechanical
//       .claude/settings.json:1   adds lines
//       .cursor/hooks.json:1      adds lines
//       …
//
// where exactly one hunk was the actual change (`if b == 0:` in src/calc.py).
// Five sixths of the "review this" list was stwin's own scaffolding. The
// promise being sold is "the morning is short"; a report padded with the
// product's own config is the fastest way to make that promise stop being read.
//
// This is a defect the FIX for the quickstart introduced, which is why it is
// guarded rather than merely corrected — the two changes have to travel
// together or the second reopens on the next reorder.
//
// THE DISTINGUISHING OBSERVABLE (rule 4): the presence of any `.claude/` or
// `.cursor/` path in `triage().semantic` or `.mechanical`. Zero is healthy.
// Before the fix, a settings file with added lines classified `semantic`
// ("adds lines") and sorted near the top of what the human was told to read.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { scratch } from "../helpers/scratch.js";
import { triage } from "../../src/review.js";

/** A repo with one real source change plus the files `hooks install` writes. */
function repoWithScaffolding() {
  const d = scratch("stwin morning-");
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"],
                   ["config", "commit.gpgsign", "false"]]) {
    execFileSync("git", a, { cwd: d, stdio: "ignore" });
  }
  mkdirSync(join(d, "src"), { recursive: true });
  writeFileSync(join(d, "src", "calc.py"), "def divide(a, b):\n    return a / b\n");
  execFileSync("git", ["add", "-A"], { cwd: d, stdio: "ignore" });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: d, stdio: "ignore" });
  const base = execFileSync("git", ["rev-parse", "HEAD"], { cwd: d, encoding: "utf8" }).trim();

  // What `stwin hooks install` leaves behind — multi-line, so it produces real
  // hunks rather than being skipped for being trivial.
  mkdirSync(join(d, ".claude"), { recursive: true });
  mkdirSync(join(d, ".cursor"), { recursive: true });
  writeFileSync(join(d, ".claude", "settings.json"),
    JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Write|Bash", hooks: [{ type: "command", command: "x" }] }] } }, null, 2) + "\n");
  writeFileSync(join(d, ".cursor", "hooks.json"),
    JSON.stringify({ version: 1, hooks: { preToolUse: [{ matcher: "Write", command: "y" }] } }, null, 2) + "\n");

  // And the one change a human actually needs to look at.
  writeFileSync(join(d, "src", "calc.py"),
    "def divide(a, b):\n    if b == 0:\n        raise ValueError('cannot divide by zero')\n    return a / b\n");

  execFileSync("git", ["add", "-A"], { cwd: d, stdio: "ignore" });
  execFileSync("git", ["commit", "-q", "-m", "work"], { cwd: d, stdio: "ignore" });
  return { d, base };
}

describe("the morning does not review the runtime's own scaffolding", () => {
  test("no agent-settings file reaches the review list", () => {
    const { d, base } = repoWithScaffolding();
    const t = triage(d, base, "HEAD");
    assert.ok(!t.error, `harness failure: ${t.error}`);

    const all = [...t.semantic, ...t.mechanical].map((h) => h.file);
    // R5 — prove the triage actually saw this diff. An empty result would pass
    // the assertion below for entirely the wrong reason.
    assert.ok(all.length > 0, "harness failure: the triage found no hunks at all");

    const scaffolding = all.filter((f) => f.startsWith(".claude/") || f.startsWith(".cursor/"));
    assert.deepEqual(scaffolding, [],
      "`stwin hooks install` wrote these, not the agent — a morning report that " +
      "asks a human to review the product's own config is padding the one list " +
      "the product exists to keep short");
  });

  test("and the change that matters is still the thing it points at", () => {
    // The counterweight. Excluding paths is only correct while the real work
    // still surfaces; an exclusion that swallowed everything would pass above.
    const { d, base } = repoWithScaffolding();
    const t = triage(d, base, "HEAD");

    assert.equal(t.semantic.length, 1,
      `expected exactly the source change to need review, got ${t.semantic.length}: ` +
      t.semantic.map((h) => h.file).join(", "));
    assert.equal(t.semantic[0].file, "src/calc.py");
    assert.match(t.semantic[0].added.join("\n"), /if b == 0/);
  });

  test("the ledger's own directory stays excluded — it holds the capability key", () => {
    // The original reason NEVER_REVIEW exists. Widening the list must not have
    // disturbed it: a report that quotes a line of `.stwin/` has printed part of
    // a secret.
    const { d, base } = repoWithScaffolding();
    execFileSync("git", ["checkout", "-q", "-b", "s"], { cwd: d });
    mkdirSync(join(d, ".stwin"), { recursive: true });
    writeFileSync(join(d, ".stwin", "events.jsonl"), '{"seq":1,"secret":"do-not-print"}\n');
    execFileSync("git", ["add", "-f", ".stwin/events.jsonl"], { cwd: d, stdio: "ignore" });
    execFileSync("git", ["commit", "-q", "-m", "ledger"], { cwd: d, stdio: "ignore" });

    const t = triage(d, base, "HEAD");
    const leaked = [...t.semantic, ...t.mechanical].filter((h) => h.file.startsWith(".stwin/"));
    assert.deepEqual(leaked, [], "the ledger must never reach a review list");
  });
});
