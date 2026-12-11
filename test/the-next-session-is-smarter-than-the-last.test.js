/**
 * THE LOOP. This file is the MVP, and every other file in this change exists to
 * make it pass honestly.
 *
 * Ingestion on its own proves nothing — a store that fills up is not a company
 * that learns. The claim being tested is the whole sentence:
 *
 *     A meaningful piece of work from one AI session can be turned into durable
 *     intelligence, and that intelligence makes a LATER session better —
 *     without making unrelated sessions noisier.
 *
 * So it runs the chain end to end in one process:
 *
 *     session output
 *        → morning/lib/session-learnings.js   (local extraction, model stubbed)
 *        → base44/shared/session-learnings.js (validation → Belief rows)
 *        → company-brain.js rankBeliefs        (relevance)
 *        → carryForwardContext                 (what the next worker is told)
 *
 * The only thing stubbed is the model call itself. Everything between the
 * extractor's output and the next worker's prompt is the real code path.
 *
 * CROSS-PACKAGE, ON PURPOSE. The first half lives in `morning` because it runs
 * on the founder's machine and the second half lives here because it runs in the
 * cloud — that split IS the architecture, and a test that only exercised one
 * side would be testing a half a customer never uses. It resolves `morning` as a
 * sibling directory, which is how this repository is laid out on the machine
 * that runs it, and SKIPS rather than fails when that is not so: a standalone
 * checkout of this repo alone is a legitimate state, not a broken one.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { validateSessionLearnings } from "../base44/shared/session-learnings.js";
import { carryForwardContext, rankBeliefs } from "../base44/shared/company-brain.js";
import { packagePath } from "../bin/packages.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const MORNING = packagePath("morning", "lib", "session-learnings.js");
const haveMorning = existsSync(MORNING);

/* ── the two sessions ──────────────────────────────────────────────────────── */

/** Session one: real work, in the invoices repo, that discovers something. */
const SESSION_ONE = {
  mission_id: "m-rounding-1",
  objective_id: "obj-invoices",
  repo: "acme/invoices",
  goal: "Fix the tax rounding bug in invoice totals",
  doneWhen: "npm test",
  output: [
    "Ran npm test — 3 failures in tax.test.js.",
    "Traced it: formatTotal() receives the subtotal as a STRING from the API layer,",
    "and the rounding helper truncates strings instead of rounding them.",
    "Casting to Number before the call fixes all three.",
    "Also tried retrying the v1 tax endpoint on 429 — that never recovers,",
    "because the rate limit is per-day, not per-minute.",
  ].join("\n"),
};

/** What the founder's own Claude replied. Stubbed here; real on their machine. */
const MODEL_REPLY = JSON.stringify([
  { kind: "learning", statement: "The rounding helper truncates rather than rounds when the subtotal arrives as a string from the API layer." },
  { kind: "failure", statement: "Retrying the v1 tax endpoint after a 429 never recovers because the rate limit is per-day, not per-minute." },
]);

/** A later objective in the SAME area. Should be told. */
const RELATED_OBJECTIVE = {
  id: "obj-invoices-2",
  workspace_id: "ws-1",
  statement: "Add VAT to the invoice subtotal rounding path",
  target: "npm test passes with VAT cases covered",
  status: "executing",
  plan: [],
};

/** A later objective with nothing to do with any of it. Should NOT be told. */
const UNRELATED_OBJECTIVE = {
  id: "obj-onboarding",
  workspace_id: "ws-1",
  statement: "Write the welcome email sequence for new signups",
  target: "three emails drafted and reviewed",
  status: "executing",
  plan: [],
};

const WORKSPACE_CTX = {
  workspace_id: "ws-1",
  owner_email: "founder@example.com",
  workspace_member_emails: ["founder@example.com"],
  acl_epoch: 1,
  mission_id: SESSION_ONE.mission_id,
  objective_id: SESSION_ONE.objective_id,
  repo: SESSION_ONE.repo,
  tool: "cli://claude-code",
  session_id: SESSION_ONE.mission_id,
  digest: "d".repeat(64),
};

/** Run the machine half for real when morning is beside us. */
async function extractLocally() {
  const { extractLearnings } = await import(MORNING);
  return extractLearnings({
    goal: SESSION_ONE.goal,
    doneWhen: SESSION_ONE.doneWhen,
    outcome: "completed (passed=true)",
    session: SESSION_ONE.output,
    env: { MORNING_LEARNINGS: "1" },
    run: () => ({ ok: true, output: MODEL_REPLY }),
  });
}

describe("the loop — one session's learning reaches the next session that needs it", () => {
  it("step 1 · a finished session yields typed candidates, on this machine", { skip: !haveMorning }, async () => {
    const extracted = await extractLocally();
    assert.equal(extracted.ok, true);
    assert.equal(extracted.learnings.length, 2);
    assert.deepEqual(extracted.learnings.map((l) => l.kind).sort(), ["failure", "learning"]);
    // Only kind and statement crossed the boundary — no transcript.
    for (const l of extracted.learnings) {
      assert.deepEqual(Object.keys(l).sort(), ["kind", "statement"]);
    }
  });

  it("step 2 · they become Belief rows, asserted and cited", { skip: !haveMorning }, async () => {
    const extracted = await extractLocally();
    const { rows } = validateSessionLearnings(extracted.learnings, WORKSPACE_CTX);

    assert.equal(rows.length, 2);
    for (const row of rows) {
      assert.equal(row.standing, "asserted", "a model that read prose has asserted, not evidenced");
      assert.equal(row.workspace_id, "ws-1");
      assert.equal(row.objective_id, "obj-invoices");
      assert.equal(row.citations[0].type, "session");
      assert.equal(row.citations[0].repo, "acme/invoices");
      assert.match(row.recorded_by, /^session:\/\//);
    }
  });

  it("step 3+4 · a later RELATED session is told, and told it is unverified", { skip: !haveMorning }, async () => {
    const extracted = await extractLocally();
    const { rows } = validateSessionLearnings(extracted.learnings, WORKSPACE_CTX);

    const context = carryForwardContext({
      step: { order: 1, mission_id: "m-vat-1" },
      planRow: { mission_ids: [], steps: [] },
      objective: RELATED_OBJECTIVE,
      beliefs: rows,
    });

    // THE PAYOFF. The next worker on the rounding path is told what the last
    // session discovered about the rounding path.
    assert.match(context, /truncates rather than rounds/);

    // And is told it is a claim, not a finding. This is the fact/inference
    // boundary surviving all the way to the prompt.
    assert.match(context, /asserted, not verified/);

    // It knows which outcome it is for, and says these are rows.
    assert.match(context, /Objective: Add VAT/);
    assert.match(context, /rows, not advice/);
  });

  it("a known failure outranks a general learning when both are relevant", { skip: !haveMorning }, async () => {
    const { rows } = validateSessionLearnings((await extractLocally()).learnings, WORKSPACE_CTX);
    /* Same objective id as the session that produced them, which is the
     * strongest relevance signal there is — so both rows ride and the BAND
     * ordering is what decides which the worker reads first. */
    const context = carryForwardContext({
      step: { order: 2, mission_id: "m-rounding-2" },
      planRow: { mission_ids: [], steps: [] },
      objective: { ...RELATED_OBJECTIVE, id: "obj-invoices" },
      beliefs: rows,
    });
    assert.match(context, /rate limit is per-day/);
    assert.match(context, /truncates rather than rounds/);
    assert.ok(
      context.indexOf("rate limit is per-day") < context.indexOf("truncates rather than rounds"),
      "do-not-repeat must reach the worker before nice-to-know",
    );
  });

  it("KNOWN LIMIT · relevance is lexical, so a semantic cousin is not carried", { skip: !haveMorning }, async () => {
    /* THIS TEST DOCUMENTS A GAP RATHER THAN A GUARANTEE, and it is here so the
     * gap is visible rather than discovered later by a founder.
     *
     * `rankBeliefs` measures relevance as shared content words. It is
     * deterministic, explainable and free, which is why it was chosen over
     * embeddings — but it cannot know that VAT work is tax work. The failure
     * about the v1 TAX endpoint shares no term with an objective phrased about
     * VAT, so a different objective row does not carry it.
     *
     * The mitigation that already exists: a belief keeps its `objective_id`, so
     * continuing the SAME outcome carries everything regardless of wording (the
     * test above). What is genuinely not solved is a NEW outcome that is
     * semantically adjacent and lexically disjoint.
     *
     * If this turns out to matter in real use, the honest fix is better linking
     * — repo scope, or the founder tagging an objective — not a vector index
     * bolted onto an architecture whose whole claim is that it is auditable. */
    const { rows } = validateSessionLearnings((await extractLocally()).learnings, WORKSPACE_CTX);
    const failureRow = rows.find((r) => r.kind === "failure");
    const context = carryForwardContext({
      step: { order: 1, mission_id: "m-vat-1" },
      planRow: { mission_ids: [], steps: [] },
      objective: RELATED_OBJECTIVE, // a DIFFERENT objective id, worded about VAT
      beliefs: [failureRow],
    });
    assert.doesNotMatch(context, /rate limit is per-day/);
  });

  it("step 5 · an UNRELATED later session is not told any of it", { skip: !haveMorning }, async () => {
    const extracted = await extractLocally();
    const { rows } = validateSessionLearnings(extracted.learnings, WORKSPACE_CTX);

    const context = carryForwardContext({
      step: { order: 1, mission_id: "m-emails-1" },
      planRow: { mission_ids: [], steps: [] },
      objective: UNRELATED_OBJECTIVE,
      beliefs: rows,
    });

    /* THE HALF THAT MAKES THE OTHER HALF SAFE. Without this, "the next session
     * is smarter" is bought by making every session noisier, and the founder
     * eventually turns the whole thing off. An asserted row reaches work it is
     * ABOUT and nowhere else. */
    assert.doesNotMatch(context, /truncates rather than rounds/);
    assert.doesNotMatch(context, /rate limit is per-day/);
    assert.equal(context, "", "nothing relevant means nothing carried, not an empty header");
  });

  it("the whole chain is deterministic", { skip: !haveMorning }, async () => {
    const once = validateSessionLearnings((await extractLocally()).learnings, WORKSPACE_CTX).rows;
    const twice = validateSessionLearnings((await extractLocally()).learnings, WORKSPACE_CTX).rows;
    const ctx = (rows) => carryForwardContext({
      step: { order: 1, mission_id: "m-vat-1" },
      planRow: { mission_ids: [], steps: [] },
      objective: RELATED_OBJECTIVE,
      beliefs: rows,
    });
    assert.equal(ctx(once), ctx(twice));
    // statements are identical; only observed_at moves, and it is not on the wire
    assert.deepEqual(once.map((r) => r.statement), twice.map((r) => r.statement));
  });

  it("a contradicted learning stops riding without being deleted", { skip: !haveMorning }, async () => {
    const { rows } = validateSessionLearnings((await extractLocally()).learnings, WORKSPACE_CTX);
    // Reality disagreed later. The row stays — a company that erases what it got
    // wrong cannot learn from it — but it must not reach another worker.
    const corrected = rows.map((r) => ({ ...r, standing: "contradicted", contradicted_by: "verdict v-9" }));
    const context = carryForwardContext({
      step: { order: 1, mission_id: "m-vat-2" },
      planRow: { mission_ids: [], steps: [] },
      objective: RELATED_OBJECTIVE,
      beliefs: corrected,
    });
    assert.doesNotMatch(context, /truncates rather than rounds/);
    assert.equal(rankBeliefs(corrected, { objective: RELATED_OBJECTIVE }).length, 0);
  });
});
