/**
 * When the company is stuck on THEM, the user finds out.
 *
 * `advance` has always refused honestly. Told to work an objective it cannot
 * staff, it releases the reserved run and pushes onto the tick's `blocked`
 * list: `{missing:"staffed employee", why:"advance will not invent a worker —
 * no honest agent match", do:"Hire an Engineering Claude employee or set
 * owner_agent_id"}`. Exactly right, and nobody ever saw it: `blocked` is
 * returned in the HTTP response, and since 2026-08-21 the caller is pg_cron,
 * which reads nothing. The answer lands in `net._http_response` and is looked
 * at by no one.
 *
 * So the company decided it needed them, said so, and kept it to itself — every
 * five minutes, forever. THE-COMPANY §17 puts exactly one queue in front of
 * the founder for "things that require the founder"; a decision discarded into
 * an HTTP body is not in that queue, and an objective can sit dead in a company
 * that looks alive.
 *
 * The tests below hold the two halves that make this safe rather than noisy:
 * the list of blocks that earn a place in their queue is SHORT and justified, and
 * a clock firing every five minutes asks ONCE.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const mod = await import(
  pathToFileURL(join(ROOT, "functions/_shared/advance-blocked-judgment.ts")).href
);
const { judgmentsFromBlocked, blockedApprovalPattern } = mod;
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const block = (missing, over = {}) => ({
  objective_id: "obj-1",
  missing,
  why: "because",
  do: "do this",
  ...over,
});

describe("the blocks that reach them are the ones only the user can clear", () => {
  it("nobody is on the outcome — the user is asked to staff it", () => {
    const [j] = judgmentsFromBlocked([block("staffed employee")]);
    assert.equal(j.objective_id, "obj-1");
    assert.equal(j.kind, "judgment");
    assert.match(j.question, /nobody on it/i);
    assert.ok(j.options.includes("hire someone"));
    // The question is the decision, not the machine's complaint.
    assert.doesNotMatch(j.question, /advance|enqueue|machine_queue|agent match/i);
  });

  it("the employee's tool is not one this company runs", () => {
    const [j] = judgmentsFromBlocked([
      block("founder-available executor", { why: "cli://cursor is Blocked until LIVE-PROVEN" }),
    ]);
    assert.match(j.question, /cursor/i, "the user is told WHICH tool, from the refusal itself");
    assert.equal(j.kind, "judgment");
  });

  it("there is no repository for the work to happen in", () => {
    const [j] = judgmentsFromBlocked([block("registered repo")]);
    assert.match(j.question, /repository/i);
  });

  it("the plan has run out of runs — and says nothing was charged", () => {
    /* RESTATED, NOT WEAKENED. This asserted the payment question came back from
     * `judgmentsFromBlocked`, i.e. once PER BLOCKED OBJECTIVE. Two things were
     * wrong with that and neither is the intent of this test:
     *
     *   · the advance handler already raises this question itself, once, at
     *     workspace level with `objective_id: null`, and its comment gives the
     *     reason — running out of runs is a fact about the COMPANY, and an
     *     objective-keyed copy can be hidden by judgment.ts's terminal-objective
     *     filter the moment that objective ends;
     *   · `judgmentsFromBlocked` keys only on `missing`, so it produced the
     *     question on an RPC ERROR too — defeating the handler's own
     *     `if (!reserveErr)` guard one layer up and telling them the plan had
     *     none left when nothing of the sort was established.
     *
     * The intent — a billing block is a PAYMENT decision, it reaches them, and
     * it says nothing was charged — is asserted here against the two places
     * that now carry it. See an-rpc-error-is-not-a-billing-fact.test.mjs. */
    const src = read("functions/_shared/advance-blocked-judgment.ts");
    const entry = src.slice(src.indexOf('"billing capacity": {'), src.indexOf('};', src.indexOf('"billing capacity": {')));
    assert.match(entry, /kind: "payment"/, "a limit is a payment decision, not a judgment call");
    assert.match(entry, /nothing was started and nothing was charged/i);

    const handler = read("functions/workspace/index.ts");
    const at = handler.indexOf("BILLING_EXHAUSTED_PATTERN,\n                  raised_by");
    assert.ok(at > 0, "HARNESS: the workspace-level billing approval was not found");
    const insert = handler.slice(Math.max(0, at - 1000), at);
    assert.match(insert, /kind: "payment"/, "the question that DOES reach them is not a payment decision");
    assert.match(insert, /objective_id: null/, "it must be about the company, not one objective");
    assert.match(insert, /used every run on its plan/i);

    // And it is not asked twice, nor asked at all on an UNKNOWN.
    assert.deepEqual(judgmentsFromBlocked([block("billing capacity")]), []);
  });

  it("a step's done_when is not something the company can check", () => {
    const [j] = judgmentsFromBlocked([
      block("plan step done_when", { why: "plan step 2 done_when is not an accepted verifier" }),
    ]);
    assert.match(j.question, /not something/i);
    assert.ok(j.options.includes("fix the plan"));
  });
});

describe("and the ones that must NOT — the queue's value is that everything in it is real", () => {
  for (const missing of [
    "enqueue capacity this tick",   // the next tick takes it
    "escalation",                   // an insert that failed; the next tick retries
    "policy escalation",
    "open objectives",              // not a problem at all
    "terminal close",               // a missing migration — an operator deploys it
  ]) {
    it(`"${missing}" never reaches them`, () => {
      assert.deepEqual(judgmentsFromBlocked([block(missing)]), []);
    });
  }

  it("a block that cannot say which objective it is about is not actionable", () => {
    assert.deepEqual(
      judgmentsFromBlocked([{ missing: "staffed employee", why: "w", do: "d" }]),
      [],
    );
  });

  it("one objective blocked twice in one tick asks once", () => {
    const out = judgmentsFromBlocked([
      block("staffed employee"),
      block("registered repo"),
    ]);
    assert.equal(out.length, 1);
  });

  it("two objectives blocked the same way are two decisions, not one", () => {
    const out = judgmentsFromBlocked([
      block("staffed employee"),
      block("staffed employee", { objective_id: "obj-2" }),
    ]);
    assert.equal(out.length, 2);
    assert.notEqual(blockedApprovalPattern(out[0]), blockedApprovalPattern(out[1]));
  });

  it("an empty or absent tick raises nothing", () => {
    assert.deepEqual(judgmentsFromBlocked([]), []);
    assert.deepEqual(judgmentsFromBlocked(null), []);
    assert.deepEqual(judgmentsFromBlocked(undefined), []);
  });
});

describe("a clock firing every five minutes asks once", () => {
  it("the pattern is per objective and stable across ticks", () => {
    const a = judgmentsFromBlocked([block("staffed employee")])[0];
    const b = judgmentsFromBlocked([block("staffed employee")])[0];
    assert.equal(blockedApprovalPattern(a), blockedApprovalPattern(b));
    assert.match(blockedApprovalPattern(a), /obj-1/);
  });

  it("advance checks for an OPEN one on that pattern before inserting", () => {
    /* RESTATED, NOT WEAKENED. This pinned the raw query — `.eq("pattern",
     * pattern)`, `.eq("answered", false)`, `if (alreadyOpen) continue;` — which
     * was exactly the read that FAILED OPEN: written with `maybeSingle()`, two
     * open duplicates answered `{data: null, error: PGRST116}` and a third card
     * was inserted every five minutes for ever. The rule this test is named for
     * is unchanged and is asserted below against the helper that now enforces
     * it. See the-ask-their-once-guard-cannot-fail-open.test.mjs. */
    const src = read("functions/workspace/index.ts");
    const at = src.indexOf("const blockedJudgments = judgmentsFromBlocked(blocked)");
    assert.ok(at > 0, "HARNESS: the blocked-judgment flag block was not found");
    const slice = src.slice(at, src.indexOf("const deliberation = brainDeliberationRow", at));
    /* CHANGED 2026-09-29 (audit F54), to the correct behaviour: `{ pattern }`
     * alone asked only for an UNANSWERED card, so the tick after any answer
     * raised an identical one. A card the user answered within
     * BLOCKED_REASK_AFTER_MS now counts as asked. */
    assert.match(slice, /hasOpenApproval\(sr, workspaceId, \{ pattern, answeredSince \}\)/);
    assert.match(slice, /nowMs - BLOCKED_REASK_AFTER_MS/);
    assert.match(slice, /if \(alreadyOpen\.open\) continue;/);
    // And an unreadable answer is not "nothing open" — it skips and says so.
    assert.match(slice, /if \(!alreadyOpen\.measured\)/);
  });
});

describe("raising the flag cannot break the tick it reports on", () => {
  const src = read("functions/workspace/index.ts");
  const slice = src.slice(
    src.indexOf("const blockedJudgments = judgmentsFromBlocked(blocked)"),
    src.indexOf("const deliberation = brainDeliberationRow"),
  );

  it("the insert is wrapped — this is downstream of work already refused", () => {
    assert.match(slice, /try \{[\s\S]*from\("approvals"\)[\s\S]*\} catch/);
  });

  it("it is scoped to this workspace and carries the ACL the queue reads", () => {
    /* The existence check's own `.eq("workspace_id", …)` moved into
     * _shared/open-approval.ts; what this block still owns is the INSERT, which
     * is what the rest of these assertions are about. Both are checked. */
    assert.match(slice, /hasOpenApproval\(sr, workspaceId,/);
    assert.match(
      read("functions/_shared/open-approval.ts"),
      /\.eq\("workspace_id", workspaceId\)/,
      "the open-approval read stopped being tenant-scoped",
    );
    assert.match(slice, /owner_email: workspace\.owner_email \|\| email/);
    assert.match(slice, /workspace_member_emails: members/);
    assert.match(slice, /acl_epoch/);
  });

  it("the count is reported rather than assumed", () => {
    assert.match(slice, /founderFlagged \+= 1/);
    assert.match(src, /founder_flagged: blockedJudgments\.length/);
  });

  /* 2026-08-22 — the silence this whole block exists to fix had reappeared one
   * layer up, inside the code that fixes it. `if (!raiseErr) founderFlagged +=
   * 1` was the entire error handling: a refused insert (a missing column, an
   * RLS rule, a constraint) left the counter one lower and said nothing, and
   * the response reported only that count — never how many flags were WANTED.
   * A notification channel that had stopped working looked exactly like a tick
   * with fewer blocks, and nothing anywhere could tell the two apart. */
  it("says how many flags it wanted, not just how many it got", () => {
    assert.match(src, /wanted: blockedJudgments\.length/);
    assert.match(src, /raised: founderFlagged/);
  });

  it("a refused insert is recorded, not dropped", () => {
    assert.match(slice, /if \(raiseErr\) \{/, "the insert error is still discarded");
    assert.match(slice, /flagFailures\.push\(\{ objective_id: j\.objective_id, why: raiseErr\.message \}\)/);
  });

  it("a thrown insert is recorded too", () => {
    // The catch used to swallow the throw entirely. Failing to TELL them about
    // a block is strictly worse news than the block.
    assert.match(slice, /\} catch \(e\) \{/);
    assert.match(slice, /approval insert threw/);
  });

  it("the failure lands where every other refusal in this tick lands", () => {
    // `blocked` is the array the response returns and the only place a reader
    // looks. A failure kept in a local variable is a failure nobody reads.
    assert.match(src, /for \(const f of flagFailures\) \{[\s\S]{0,400}blocked\.push\(/);
    assert.match(src, /missing: "a decision the founder can see"/);
    assert.match(
      src,
      /raising the question failed/,
      "the entry must say the notification failed, not merely repeat the block",
    );
  });

  it("failures are listed, not only counted", () => {
    assert.match(src, /failed: flagFailures\.length \? flagFailures : undefined/);
  });

  it("it mints no mission, no verdict and no close", () => {
    assert.doesNotMatch(slice, /from\("missions"\)/);
    assert.doesNotMatch(slice, /from\("verdicts"\)/);
    assert.doesNotMatch(slice, /status:\s*"achieved"/);
  });
});

describe("the kinds it raises are kinds the queue actually shows", () => {
  it("every kind this raises is one the Needs You filter admits", async () => {
    /* Imported, not grepped: the filter is the thing that decides whether the user
     * ever sees these, and a regex over its source would keep passing if the
     * constant were reshaped. Its own docstring names "a department with
     * nobody in it" as the reason `judgment` was added — which is exactly the
     * block this module routes. */
    const { FOUNDER_BLOCKING_APPROVAL_KINDS } = await import(
      pathToFileURL(join(ROOT, "functions/_shared/judgment.ts")).href
    );
    const raised = new Set([
      ...judgmentsFromBlocked([
        block("staffed employee"),
        block("founder-available executor", { objective_id: "o2" }),
        block("registered repo", { objective_id: "o3" }),
        block("billing capacity", { objective_id: "o4" }),
        block("plan step done_when", { objective_id: "o5" }),
      ]).map((j) => j.kind),
    ]);
    assert.ok(raised.size > 0, "HARNESS: nothing was raised, so the check is vacuous");
    for (const kind of raised) {
      assert.ok(
        FOUNDER_BLOCKING_APPROVAL_KINDS.includes(kind),
        `kind "${kind}" is raised but the Needs You filter drops it — the user would never see it`,
      );
    }
  });
});
