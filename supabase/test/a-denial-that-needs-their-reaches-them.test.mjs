// The inverse promise: a real decision that reached nobody.
//
// Found 2026-08-22. `decidePublish` sets `needs_you: true` for exactly the cases
// the spec calls escalations — no lead, no founder approval on record, no
// connected account, a dead token. That field was read at **zero sites**. The
// only consumer marked the post blocked, wrote a reason into a column, and
// continued. So a credential that died was caught BEFORE publishing and produced
// silence, while the same credential dying DURING a publish minted an approval
// sixty lines below in the same file.
//
// Everything this product is measured on points one way: only real decisions
// should reach the founder. This was the other direction, and it is the more
// dangerous one — noise the user can dismiss, but a decision that never arrives the user
// cannot. The user finds out when the work did not happen.

import { test } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const HANDLER = readFileSync(join(ROOT, "supabase/functions/workspace/index.ts"), "utf8");
const DECIDER = readFileSync(join(ROOT, "supabase/functions/_shared/social-publish-edge.ts"), "utf8");

describe("a denial that needs their reaches them", () => {
  test("needs_you is read, not merely written", () => {
    assert.ok(DECIDER.includes("needs_you: true"),
      "the decider no longer marks any denial as needing them — this test must follow that change");
    assert.match(HANDLER, /if \(decision\.needs_you\)/,
      "decision.needs_you is computed and never read; a dead credential caught before publishing "
      + "is a real decision that reaches nobody");
  });

  test("it mints the same kind the gate treats as founder-blocking", () => {
    const i = HANDLER.indexOf("if (decision.needs_you)");
    const block = HANDLER.slice(i, i + 1200);
    assert.match(block, /from\("approvals"\)\.insert/, "it does not actually create an approval");
    assert.match(block, /kind:\s*"judgment"/,
      'the approval must be a kind isFounderBlockingApproval treats as blocking; "operational" would file it silently');
    assert.match(block, /owner_email:\s*workspace\.owner_email/, "the approval is not addressed to the owner");
  });

  test("a clock ticking every five minutes cannot build a queue of identical cards", () => {
    const i = HANDLER.indexOf("if (decision.needs_you)");
    /* RESTATED, NOT WEAKENED. These pinned the raw dedupe query, and that query
     * was the defect: written with `maybeSingle()`, TWO open duplicates answer
     * `{data: null, error: PGRST116}`, so the guard read them as "nothing open"
     * and inserted a third every five minutes, for ever. The rule — dedupe on
     * this key, consider only OPEN rows, act on the answer — is asserted here
     * against the helper that now enforces it for all three callers. See
     * the-ask-their-once-guard-cannot-fail-open.test.mjs. */
    const block = HANDLER.slice(i, i + 1200);
    assert.match(block, /hasOpenApproval\(sr, workspaceId, \{ question: blockedQuestion \}\)/,
      "the mint is not deduped on the question, so one dead token becomes a card every tick");
    assert.match(block, /if \(!openAlready\.open\)/, "the dedupe result is not acted on");
    const helper = readFileSync(join(ROOT, "supabase/functions/_shared/open-approval.ts"), "utf8");
    assert.match(helper, /\.eq\("answered", false\)/,
      "dedupe must consider only OPEN approvals, or answering one silences the next occurrence forever");
    /* Comments stripped: the helper's docstring quotes the query it replaced, so
     * a whole-file check fails on its own explanation. Fourth time today that a
     * `doesNotMatch` matched prose instead of code. */
    const helperCode = helper.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    assert.doesNotMatch(helperCode, /maybeSingle\(\)/, "an existence check is on maybeSingle again");
  });

  test("a denial that does NOT need their still stays quiet", () => {
    // `needs_you: false` exists in the decider for exactly this reason. Minting
    // on every denial would be the opposite failure, and it is the one that
    // teaches a founder to ignore the queue.
    assert.ok(DECIDER.includes("needs_you: false"),
      "every denial now escalates; the queue the user ignores is the queue that stops working");
    // Read the enclosing block rather than a character window: a comment added
    // above the mint pushed the update out of a fixed window while the behaviour
    // was unchanged, which is a brittle test reporting a defect that is not there.
    const i = HANDLER.indexOf("if (decision.needs_you)");
    const blockStart = HANDLER.lastIndexOf("if (!decision.allow) {", i);
    assert.ok(blockStart > 0 && blockStart < i,
      "the escalation is no longer inside the denial branch");
    assert.match(HANDLER.slice(blockStart, i), /status:\s*"blocked"/,
      "the post must still be marked blocked whether or not the user is needed");
  });
});
