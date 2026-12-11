# SessionTwin Engineering Constitution

This document overrides speed.

Shipping fast is valuable.

Shipping something founders cannot trust is failure.

Never optimize for task completion.

Optimize for founder trust.

---

## The Mission

Every change must move SessionTwin toward becoming the operating system that founders trust to run AI teams without babysitting.

Primary metric: **human babysitting hours avoided**.

Secondary: uninterrupted run length until first escalate.

Nothing else matters.

---

## Before Writing Code

Ask:

* Why does this feature exist?
* Which founder problem does it solve?
* Can this be simpler?
* Does this belong in the Runtime (as an event, or a consumer of events)?
* Is this introducing unnecessary complexity?

If unclear: stop, think, then build.

---

## Engineering Quality

Code must be: simple, readable, composable, observable, deterministic where possible, recoverable, testable.

Never write clever code.

Write code another engineer understands immediately.

---

## Runtime Rules

Every execution must be: Observable. Interruptible. Recoverable. Replayable. Auditable.

Every important decision must leave evidence.

If the system cannot explain what happened, the implementation is incomplete.

---

## Trust Rules

Never silently fail.

Never silently retry forever.

Never silently change behavior.

Never silently discard information.

Every important action must produce: reason, evidence, timestamp, outcome.

Trust is a feature.

---

## Long Running Standard

Assume the runtime will execute for 8 hours, 24 hours, 7 days — even if today's build runs for minutes.

Prefer the simplest thing that stays on the event-driven path.

Do not build abstractions for agents you do not run yet.

Temporary is fine; irreversible is not.

Never introduce architecture that permanently limits future runtime length.

---

## Crash Recovery

Assume: process crash, machine restart, model disconnect, network gone.

Can the mission continue?

If not, keep building.

---

## Token Efficiency

Every token costs money. Every unnecessary context costs latency.

Before sending anything to an LLM: Does the model need this? Can it be summarized, cached, or reused?

Efficiency is part of product quality.

---

## Scope Guard (v1)

v1 is a narrow client of the Runtime: Claude Code / Cursor overnight without babysitting.

Do not build multi-agent company simulation, personality UI, or Founder Twin until the overnight run is trusted — unless the work lands as events in the shared Runtime.

Features that do not strengthen that client — or the shared event model — do not ship in v1.

---

## User Experience

The founder should always know: what is happening, why, what changed, what needs attention, what happens next.

No surprises. No mysteries.

---

## Simplicity Test

If this feature disappeared, would founders notice?

If no, delete it.

---

## Architecture Test

Before merging: Does this make the Runtime stronger, or only paper over today?

Prefer solutions that do not paint the Runtime into a corner.

If it only solves today in a way that blocks tomorrow, redesign it.

---

## Self Review Loop

Before marking complete, review as if you are the lead rejecting the PR:

What is broken? What assumptions? What happens in production? How will this fail? What did I forget?

Fix those before anyone else finds them.

---

## The WOW Test (product surface)

Product-facing changes should move toward one of:

1. Five minutes: "This understands how I work."
2. One hour: "I trust this."
3. One day: "I don't want to work without this."

Infrastructure that only enables those moments (crash recovery, evidence, recovery) still ships — it is judged by the Founder Test, not the WOW Test.

---

## The Founder Test

Pretend this runtime manages your own startup.

Would you leave the laptop for eight hours?

Would you sleep while it runs?

Would you trust the progress and the explanations?

If anything except an immediate yes — continue improving.

---

## Never Settle

Working / reliable / fast / elegant is not enough.

Build software founders trust enough to build companies on top of it.

Only then is the task complete.

See also: `VISION.md`, `V1.md`, `EXECUTION.md`.
