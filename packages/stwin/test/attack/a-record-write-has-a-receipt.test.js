// A write path with no receipt makes junk in an append-only ledger rational.
//
// FOUND 2026-08-19 on a real mission, ported 2026-10-01 from the archived
// rescue branch (929333c). `stwin record` printed NOTHING and exited 0, so a
// participant could not tell a successful append from a no-op. One of them
// wrote a one-word `probe` decision to find out whether its write had landed —
// into a ledger that cannot retract it — and then a second entry explaining
// that the first was noise. Both reached every successor's brief.
//
// main had already closed the other half of that day (a body no reader
// renders is refused at the keyboard, src/state.js `isRenderableRecord`). What
// it still did not do is say anything when the write SUCCEEDED.
//
// The receipt answers the two questions that came apart: did it record (the
// seq and hash it landed at), and will it read (the line the brief will show,
// computed by the SAME `readRecord()` the brief uses — so a receipt cannot
// promise a rendering the brief does not produce).

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { startedMission } from "../helpers/mission.js";

const m = startedMission({ prefix: "stwin-record-receipt-" });
after(() => m.cleanup());
// Colour codes sit between the lines the receipt is asserted on.
m.env.NO_COLOR = "1";

test("a recorded decision prints where it landed and what the successor will read", () => {
  const r = m.must(["record", "decision", JSON.stringify({ choice: "adapter over rewrite", rationale: "47 call sites" })]);
  const last = m.events().at(-1);
  assert.equal(last.type, "DecisionRecorded", "harness failure — the decision did not land");
  assert.match(r.stdout, new RegExp(`recorded.*seq ${last.seq}`),
    `a successful write printed no receipt:\n${JSON.stringify(r.stdout)}`);
  assert.match(r.stdout, /successor will read/);
  assert.match(r.stdout, /adapter over rewrite/);
  assert.match(r.stdout, /47 call sites/);
});

test("the receipt shows the brief's rendering, not the raw body", () => {
  // `{text}` is the shape the CLI once advertised; the brief reads it through
  // the alias list. The receipt must show the same normalised line.
  const r = m.must(["record", "ruled-out", JSON.stringify({ text: "one big RegExp", because: "backtracks" })]);
  assert.match(r.stdout, /successor will read:\s*\n\s*one big RegExp/);
  const brief = m.must(["brief"]).stdout;
  assert.match(brief, /one big RegExp/, "harness failure — the brief does not render what the receipt promised");
});
