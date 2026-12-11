#!/usr/bin/env node
// A participant wrapper that measures what it spends.
//
// The runtime does not call models and cannot know what a mission cost — a
// participant has to tell it (src/budget.js, `costIsReported`). This wrapper
// is one participant that tells it: it runs `claude -p` in JSON mode, hands
// the model's answer through on stdout unchanged, and reports the provider's
// own usage figures through `stwin cost` — the same funnel a human types into.
//
// Descriptor shape (see src/participant.js):
//
//   {"id":"w","command":"node","args":["bin/participant-claude.mjs","${BRIEF}"]}
//
// The law it inherits: a measurement is reported whole or not at all.
//   - usage present         → cost --usd … --tokens-in … --tokens-out … [--tokens-cached …]
//   - usage absent, cost known → cost --usd …          (the mission shows "unmeasured")
//   - nothing extractable   → no report at all         (the mission shows "nothing reporting cost")
// It never estimates. `chars / 4` is not a measurement, and a fake zero for
// money is the same lie as a fake zero for tokens.
//
// Field mapping, deliberate and narrow (Claude Code `-p --output-format json`):
//   input   ← usage.input_tokens + usage.cache_creation_input_tokens
//   output  ← usage.output_tokens
//   cached  ← usage.cache_read_input_tokens   (reported only when present)
//
// This mapping is now the runtime's mapping too. `tokensFrom` in
// `src/observe.js` read three of those four fields and dropped cache creation
// entirely, so the runtime's own meter and this one disagreed about what an
// input token IS — a 60-turn run's largest component counted here and vanished
// there. Both now fold cache creation into `input`. If you change one, change
// the other, and say which number the ledger is supposed to hold.
//
// The row this file still cannot do: cost absent, usage present. `stwin cost`
// requires `--usd`, so a launch whose provider reported tokens and no money has
// nowhere to put the tokens. That is safe to fix now — a usd-less report no
// longer folds to a lying $0 (src/state.js `usdMeasurement`) — but the fix is
// in `bin/stwin.js`, which is not this lane's to write. See the cross-lane
// findings in the cost-accounting report.
//
// This file is participant-side by design. Nothing in src/ may import it —
// the runtime stays model-indifferent, and a codex or human participant that
// reports nothing is a legal participant whose mission honestly says so.

import { spawnSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { constants as osConstants } from "node:os";

const brief = process.argv[2];
if (!brief) {
  console.error("usage: participant-claude.mjs \"<brief>\"");
  process.exit(1);
}

const STWIN = join(dirname(fileURLToPath(import.meta.url)), "stwin.js");

const r = spawnSync("claude", ["-p", brief, "--output-format", "json"], {
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
});

if (r.error) {
  // Harness failure, said as one — not an empty answer that reads as a refusal.
  console.error(`participant-claude: \`claude\` did not start: ${r.error.message}`);
  process.exit(1);
}

// A `claude` that died by a signal (an OOM kill, a SIGKILL from a timeout, a
// SIGSEGV) has `status: null`. Every exit below used `r.status ?? 0`, so that
// death was reported upward as a clean exit carrying partial output — and the
// supervisor, which reads only `code === 0 && !signal` as clean, judged a
// crash as a participant that finished. The shell's convention instead:
// 128 + the signal's number, said on stderr.
const exitCode = r.status ?? (r.signal ? 128 + (osConstants.signals[r.signal] ?? 0) : 1);
if (r.signal) console.error(`participant-claude: \`claude\` was killed by ${r.signal}; exiting ${exitCode}`);

let parsed = null;
try { parsed = JSON.parse(r.stdout); } catch { /* handled below */ }

if (!parsed || typeof parsed !== "object") {
  // The model spoke, but not in the shape we can measure. The answer still
  // belongs to the mission; the measurement honestly does not exist.
  process.stdout.write(r.stdout ?? "");
  console.error("participant-claude: output was not JSON; no cost reported");
  process.exit(exitCode);
}

// The answer goes through unchanged — the wrapper is a meter, not an editor.
process.stdout.write(typeof parsed.result === "string" ? parsed.result : r.stdout);

const usd = parsed.total_cost_usd;
const u = parsed.usage;
const count = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0;

if (!count(usd)) {
  // No cost figure means no report: `cost --usd 0` would increment
  // costReports and turn "nothing reporting cost" into a lying $0.
  console.error("participant-claude: no total_cost_usd in result; no cost reported");
  process.exit(exitCode);
}

const args = [STWIN, "cost", "--usd", String(usd), "--note", "participant-claude measured"];
// A cache field that is ABSENT contributes the documented zero. A cache field
// that is PRESENT and unreadable makes the measurement incomplete, and half a
// measurement reported as a whole one is the lie this wrapper exists to avoid —
// so the token half is dropped and the mission says "unmeasured". Same rule as
// `tokensFrom`.
const present = (v) => v !== undefined && v !== null;
const part = (v) => (present(v) ? (count(v) ? v : null) : 0);
if (u && count(u.input_tokens) && count(u.output_tokens)) {
  const created = part(u.cache_creation_input_tokens);
  const cached = part(u.cache_read_input_tokens);
  if (created === null || cached === null) {
    console.error("participant-claude: usage carried an unreadable cache count; tokens not reported");
  } else {
    args.push("--tokens-in", String(u.input_tokens + created), "--tokens-out", String(u.output_tokens));
    if (present(u.cache_read_input_tokens)) args.push("--tokens-cached", String(cached));
  }
}

const report = spawnSync("node", args, { encoding: "utf8" });
if (report.status !== 0) {
  console.error(`participant-claude: cost report failed: ${(report.stderr || "").slice(0, 300)}`);
}

process.exit(exitCode);
