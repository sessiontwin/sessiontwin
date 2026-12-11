#!/usr/bin/env node
/**
 * Call `advance` from outside the browser.
 *
 * This is the piece the README spent a paragraph apologising for. The first
 * line of that README says the work continues after you close the laptop, and
 * until now that was only true of a mission the worker got right on its first
 * attempt: `chat` kicks one tick directly, and nothing called the second.
 *
 * Base44's own scheduler cannot do it. `automations` in `function.jsonc` is
 * refused on any app created after 6 July 2026 — "This app uses Workflows —
 * legacy automations are disabled for it" — and Workflows are a Builder-plan
 * feature configured through the dashboard's AI chat, with no CLI command and
 * no file format. There is no way to express "run this every five minutes" in
 * this repository.
 *
 * So the scheduler lives where one can be expressed: a GitHub Actions cron that
 * runs this file. That is a worse place for it than the platform — it is
 * best-effort, it can be delayed under load, and GitHub disables scheduled
 * workflows on a repository with no commits for 60 days. All three are written
 * down in the workflow next to the schedule, because a scheduler you believe is
 * running and is not is the same failure this whole project is about.
 *
 * MEASURED 2026-08-11: "best-effort" is worse than the word suggests. The cron
 * asks for every five minutes; the gaps between consecutive runs on this private
 * repository were 78, 71, 49, 76, 65, 62, 55, 46, 43 and 39 minutes. So the
 * workflow now runs this file SEVERAL TIMES per run, spaced, and reads the last
 * line of each to decide whether to keep going. That last line is the contract
 * between this file and the loop; it is documented where it is printed.
 *
 * Usage: base44 exec < bin/tick.js
 */
const started = Date.now();

const open = await base44.entities.Mission.filter({ status: "running" }, "created_date", 25);
const verifying = await base44.entities.Mission.filter({ status: "verifying" }, "created_date", 25);
const missions = [...open, ...verifying];

// A company at rest has work to do, and this gate could not see it.
//
// MEASURED by audit, 2026-08-10: this file asked only whether a mission was
// already in flight. `advance` does three things — it advances missions, it
// ticks the Super Agents, and it ticks customer operations — and the first was
// being used as the precondition for all three.
//
// So a founder who states an objective and walks away is never ticked: them
// objective sits in `planning`, no mission exists yet BECAUSE no tick has run
// to create one, and the gate reads "nothing open" forever. The first
// delegation of the first objective depended on some OTHER mission happening to
// be open at that moment. Same for a customer email that arrived while the
// company was idle.
//
// The gate itself is right and stays: invoking `advance` on a genuinely empty
// workspace every five minutes is waste, and a scheduler that fires for nothing
// is a scheduler nobody keeps. What was wrong is the question it asked. It now
// asks "is there anything the tick could act on", which is the union of the
// three things `advance` actually does.
//
// Terminal states are excluded deliberately. `blocked` is included: a blocked
// objective is waiting on a founder answer, and the tick is what notices the
// answer arrived — leaving it out would mean their answer sat unread until
// something else woke the company up, which is this same defect one step later.
const OBJECTIVE_LIVE = ["planning", "executing", "blocked"];
const CASE_LIVE = ["open", "pending", "escalated"];

async function anyLive(entity, statuses) {
  for (const status of statuses) {
    const rows = await base44.entities[entity].filter({ status }, "created_date", 1);
    if (rows.length) return status;
  }
  return null;
}

const liveObjective = await anyLive("Objective", OBJECTIVE_LIVE);
const liveCase = await anyLive("CustomerCase", CASE_LIVE);

// A connected mailbox is work waiting to be discovered.
//
// The first version of this gate asked about missions, objectives and cases —
// the three things that already EXIST. `tickCustomerOps` now polls Gmail, and
// the whole point of polling is the message that has not become a case yet. So
// a company with a connected mailbox, zero open cases and zero objectives —
// which is every company on its first quiet morning — printed "nothing open"
// and never looked at its inbox. The very first customer email is exactly the
// one that must not be missed.
const liveMailbox = await anyLive("MailConnection", ["active"]);

const idle = missions.length === 0 && !liveObjective && !liveCase && !liveMailbox;

// Why the tick failed, if it did — see the status line at the bottom.
let failure = null;

if (idle) {
  console.log("nothing open");
} else {
  const why = [
    missions.length ? `${missions.length} mission(s): ${missions.map((m) => m.id.slice(-6)).join(", ")}` : null,
    liveObjective ? `objective ${liveObjective}` : null,
    liveCase ? `case ${liveCase}` : null,
    liveMailbox ? "mailbox connected" : null,
  ].filter(Boolean).join(" · ");
  console.log(`open — ${why}`);

  // One call, not one per mission. `advance` already picks its own batch and
  // caps it at what fits inside a function's five minutes — doing that
  // arithmetic twice, in two places, is how the two versions drift apart.
  const res = await base44.functions.invoke("advance", {
    ...(Deno.env.get("CRON_SECRET") ? { cron_secret: Deno.env.get("CRON_SECRET") } : {}),
  });
  const body = res?.data ?? res;

  // A REFUSED `advance` USED TO LOOK EXACTLY LIKE A SUCCESSFUL ONE.
  //
  // Both branches below printed a line and the program went on to exit 0. From
  // outside — which is now a shell loop deciding whether to keep ticking — a
  // tick whose `advance` returned HTTP 500 was indistinguishable from a tick
  // that advanced three missions. The failure is recorded here and reported on
  // the status line, so the caller can act on it without parsing prose.
  if (res?.error) {
    failure = String(res.error);
    console.log(`  advance error: ${res.error}`);
  } else if (res?.status && res.status >= 400) {
    failure = `advance HTTP ${res.status}`;
    console.log(`  advance HTTP ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
  }

  for (const a of body?.advanced ?? []) {
    const what = a.completed ? "completed"
      : a.refused ? `refused: ${a.refused}`
      : a.waiting ? `waiting: ${a.waiting}`
      : a.repairing ? `repairing (${a.failed} failed)`
      : a.skipped ? `skipped: ${a.skipped}`
      : a.error ? `ERROR: ${a.error}`
      : "advanced";
    console.log(`  ${String(a.mission).slice(-6)}  ${what}`);
  }

  // The management layer runs on this same tick. Print it, because a Super Agent
  // you cannot see running is indistinguishable from one that has stopped.
  for (const s of body?.super_agents?.managed ?? []) {
    const line = s.error
      ? `ERROR: ${s.error}`
      : `${s.status}${s.blocked_reason ? ` (${s.blocked_reason})` : ""} · ${s.steps_verified ?? "?"}/${s.steps_total ?? "?"} verified`;
    console.log(`  obj ${String(s.objective).slice(-6)}  ${line}`);
  }

  // The webhook presence sweep rides this same tick, and a run log that did not
  // mention it would be the exact defect the sweep exists to fix, one level up:
  // a thing scheduled, believed to be running, and invisible.
  //
  // A SWEEP THAT SPENT NOTHING IS NOT A SWEEP THAT DID NOTHING. `checked: 0`
  // with `eligible: 0` is the healthy steady state — every answer is younger
  // than the 24-hour staleness TTL, so there was nothing to re-measure and no
  // GitHub call was made. That is printed rather than hidden, because "it ran
  // and found nothing due" and "it never ran" are two different facts and only
  // one of them is fine.
  //
  // `complete` is the one to read: false means the sweep did NOT reach
  // everything — out of budget, a quarantined credential, or a repo scan that
  // was itself cut short — and null means nothing was left unreached in what it
  // was handed and nobody said whether that was everything.
  const sweep = body?.super_agents?.webhook_sweep;
  if (sweep) {
    if (sweep.available === false) {
      console.log(`  webhook sweep  not run — ${sweep.error || sweep.reason || "no reason given"}`);
    } else {
      const parts = [
        `${sweep.checked}/${sweep.eligible} stale re-measured of ${sweep.considered} repo(s)`,
        sweep.present ? `${sweep.present} present` : null,
        sweep.absent ? `${sweep.absent} ABSENT` : null,
        sweep.refused ? `${sweep.refused} refused` : null,
        sweep.unreachable ? `${sweep.unreachable} unreachable` : null,
        sweep.scopes_learned ? `${sweep.scopes_learned} scope(s) learned` : null,
        sweep.unreached ? `${sweep.unreached} NOT REACHED` : null,
        sweep.scan_truncated ? `scan truncated at ${sweep.scan_cap}` : null,
        `complete: ${sweep.complete === null ? "unknown" : sweep.complete}`,
      ].filter(Boolean);
      console.log(`  webhook sweep  ${parts.join(" · ")}`);
    }
  }

  // Customer Operations runs on the same tick and is the first Super Agent, so a
  // customer who wrote in is visible here rather than only in the dashboard.
  for (const r of body?.customer_ops?.routed ?? []) {
    const line = r.error
      ? `ERROR: ${r.error}`
      : `${r.route}${r.created_objective ? ` → objective ${String(r.objective_id).slice(-6)}` : ""}`
        + `${r.already_owned ? " (already owned)" : ""}${r.made_founder_visible ? " → needs you" : ""}`;
    console.log(`  case ${String(r.case_number || r.case).slice(-8)}  ${line}`);
  }
}

// THE ONE LINE ANOTHER PROGRAM IS ALLOWED TO READ.
//
// The workflow runs this file several times per scheduled run, and between
// ticks it has exactly two decisions to make: is there any point in a next one,
// and did this one actually work. Everything above is written for a human
// reading a run log; this is written for the loop.
//
//   tick status: idle              nothing exists that a tick could act on
//   tick status: worked            `advance` was invoked and answered
//   tick status: error: <why>      `advance` refused, failed, or errored
//
// `idle` ends the run early. A company with no missions, no live objective, no
// live case and no connected mailbox will not grow one while this runner sleeps
// — nothing but the product creates those rows, and the product is not running
// here. Sleeping through the remaining ticks to re-read the same emptiness is
// the waste the gate above exists to prevent, and on a private repository it is
// billed by the minute.
//
// `error` fails the run. Note what is NOT an error: a per-mission `a.error` in
// the loop above. That is `advance` doing its job and reporting an outcome, and
// one permanently broken mission must not paint every run red forever — this
// repository has a test named for that mistake.
//
// The transport is stdout because that is the only channel this program is sure
// it has: it is handed to `base44 exec` on stdin and executed remotely, and
// whether a `Deno.exit(1)` in here becomes a non-zero exit of the CLI is the
// CLI's business, not something to build a failure policy on.
console.log(`tick status: ${failure ? `error: ${failure}` : idle ? "idle" : "worked"}`);
console.log(`tick took ${((Date.now() - started) / 1000).toFixed(1)}s`);
