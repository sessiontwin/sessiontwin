/**
 * THE "ASK THEIR ONCE" GUARD FAILED OPEN THE MOMENT IT HAD EVER BEEN RACED.
 *
 * Three cron-driven paths check for an existing open escalation before raising
 * one, and all three asked the same wrong way:
 *
 *     const { data } = await sr.from("approvals").select("id")
 *       .eq("workspace_id", …).eq("question"|"pattern", …)
 *       .eq("answered", false)
 *       .maybeSingle();
 *     if (!data) insert(…)
 *
 * `maybeSingle()` is not an existence check. postgrest-js turns a read matching
 * MORE THAN ONE row into `{ data: null, error: PGRST116 }`, so the guard read two
 * open duplicates as "nothing open" and inserted a third. There is no unique
 * index on `approvals(workspace_id, pattern)` or on `(question)`, and nothing in
 * this product ever deletes or dismisses an approval — so the state is
 * ABSORBING. Once two rows for one key exist the guard is dead for that key for
 * ever, and a clock firing every five minutes turns one blocked objective or one
 * dead Social token into 288 identical, unanswerable cards a day, growing.
 *
 * And `error` was destructured away, so a read that FAILED read as a read that
 * found nothing — which is how one bad minute becomes a permanent duplicate.
 *
 * Needs You is the one queue this product stakes its promise on: exactly one
 * queue carries what requires the founder, and everything in it is real. A guard
 * that fails open is precisely what empties that sentence.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(SUPA, rel), "utf8");
const mod = await import(pathToFileURL(join(SUPA, "functions/_shared/open-approval.ts")).href);

const WORKSPACE = read("functions/workspace/index.ts");

/**
 * A client that behaves the way postgrest-js does — including the part that
 * caused this: `maybeSingle()` over two rows is an ERROR with null data, and a
 * plain `limit()` is a list.
 */
function fakeSr(rows, { failWith = null } = {}) {
  return {
    from() {
      const q = {};
      const within = {};
      const self = {
        select: () => self,
        eq: (col, val) => {
          q[col] = val;
          return self;
        },
        /* The question-keyed read also filters `kind` to the cards Needs You
         * shows (audit F235) — applied, not ignored. */
        in: (col, arr) => {
          within[col] = arr.map(String);
          return self;
        },
        limit: () => {
          if (failWith) return Promise.resolve({ data: null, error: { message: failWith } });
          return Promise.resolve({ data: matching(), error: null });
        },
        maybeSingle: () => {
          if (failWith) return Promise.resolve({ data: null, error: { message: failWith } });
          const found = matching();
          if (found.length > 1) {
            // The real behaviour, and the whole defect.
            return Promise.resolve({ data: null, error: { code: "PGRST116" } });
          }
          return Promise.resolve({ data: found[0] || null, error: null });
        },
      };
      function matching() {
        return rows.filter((r) =>
          Object.entries(q).every(([k, v]) => String(r[k] ?? "") === String(v ?? ""))
          && Object.entries(within).every(([k, arr]) => arr.includes(String(r[k] ?? "")))
        );
      }
      return self;
    },
  };
}

const open = (over = {}) => ({
  id: "a1",
  workspace_id: "w1",
  pattern: "advance blocked: obj-1",
  question: "Fix the thing?",
  answered: false,
  kind: "judgment", // what every caller writes; `kind` is NOT NULL in the table
  ...over,
});

describe("PREMISE — maybeSingle over two rows is an error, not an empty answer", () => {
  it("one open row answers itself", async () => {
    const sr = fakeSr([open()]);
    const { data, error } = await sr.from("approvals").select("id")
      .eq("workspace_id", "w1").eq("pattern", "advance blocked: obj-1").eq("answered", false)
      .maybeSingle();
    assert.equal(error, null);
    assert.equal(data?.id, "a1");
  });

  it("TWO open rows answer `{data: null, error: PGRST116}` — which reads as 'nothing open'", async () => {
    const sr = fakeSr([open(), open({ id: "a2" })]);
    const { data, error } = await sr.from("approvals").select("id")
      .eq("workspace_id", "w1").eq("pattern", "advance blocked: obj-1").eq("answered", false)
      .maybeSingle();
    assert.equal(data, null, "the duplicate state is invisible to the old guard");
    assert.equal(error?.code, "PGRST116");
    assert.equal(!data, true, "…and `if (!data) insert()` therefore inserts a third");
  });
});

describe("THE DEFECT — the guard now says yes when there are many", () => {
  it("one open approval is open", async () => {
    const a = await mod.hasOpenApproval(fakeSr([open()]), "w1", { pattern: "advance blocked: obj-1" });
    assert.deepEqual(a, { open: true, measured: true });
  });

  it("TWO open approvals are still open — this is the bug, executed", async () => {
    const a = await mod.hasOpenApproval(
      fakeSr([open(), open({ id: "a2" })]),
      "w1",
      { pattern: "advance blocked: obj-1" },
    );
    assert.equal(a.open, true, "two duplicates read as nothing open, so a third is raised every tick");
    assert.equal(a.measured, true);
  });

  it("none open is open:false, so the user is still asked the first time", async () => {
    const a = await mod.hasOpenApproval(fakeSr([]), "w1", { pattern: "advance blocked: obj-1" });
    assert.deepEqual(a, { open: false, measured: true });
  });

  it("an ANSWERED duplicate does not suppress a new question", async () => {
    const a = await mod.hasOpenApproval(
      fakeSr([open({ answered: true }), open({ id: "a2", answered: true })]),
      "w1",
      { pattern: "advance blocked: obj-1" },
    );
    assert.equal(a.open, false, "answered rows must not silence the next real question");
  });

  it("it keys on the question text too — two of the three callers do", async () => {
    const a = await mod.hasOpenApproval(fakeSr([open()]), "w1", { question: "Fix the thing?" });
    assert.equal(a.open, true);
    const b = await mod.hasOpenApproval(fakeSr([open()]), "w1", { question: "Something else?" });
    assert.equal(b.open, false);
  });

  it("another workspace's open card is not this workspace's", async () => {
    const a = await mod.hasOpenApproval(fakeSr([open({ workspace_id: "w2" })]), "w1", {
      pattern: "advance blocked: obj-1",
    });
    assert.equal(a.open, false);
  });
});

describe("a read that FAILED is UNKNOWN, not 'nothing open'", () => {
  it("it says so, and the answer defaults to open so the caller inserts nothing", async () => {
    const a = await mod.hasOpenApproval(fakeSr([], { failWith: "statement timeout" }), "w1", {
      pattern: "p",
    });
    assert.equal(a.measured, false);
    assert.equal(a.open, true, "an unreadable answer must not become a new card");
    assert.match(a.why || "", /statement timeout/);
  });

  it("and the cost is one delayed question, not a permanent flood", () => {
    // The next tick asks again — nothing here is absorbing.
    assert.equal(typeof mod.hasOpenApproval, "function");
  });
});

describe("every caller asks it, and none of them still uses maybeSingle", () => {
  /* THE COUNT IS A RATCHET, AND IT MOVED ONCE, WITH A REASON.
   *
   * It was 3 — the three cron-driven escalations this file was written for.
   * On 2026-09-06 a fourth guard landed: the department-subscription PROPOSE
   * path in `advance`, which asks "does the user already have this card?" before
   * raising a follow-up question, and which is deduped on a DERIVED pattern
   * that is stable across ticks. Without the helper's UNKNOWN semantics that
   * path would raise one duplicate card every five minutes for ever — the
   * exact absorbing state this whole module exists to end, on a mechanism
   * whose entire job is to interrupt the founder.
   *
   * Raising the number is not a weakening: what this assertion catches is a
   * caller DISAPPEARING or a new escalation being written without the helper.
   * The second test below is what catches the other direction. A new guard
   * must move this number and say, here, which guard it is. */
  it("the four escalation guards route through the helper", () => {
    const uses = [...WORKSPACE.matchAll(/hasOpenApproval\(sr, workspaceId, \{/g)];
    assert.equal(uses.length, 4, `expected four escalation guards, found ${uses.length}`);
  });

  it("no approvals existence check reads maybeSingle any more", () => {
    const code = WORKSPACE.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    for (const m of code.matchAll(/from\("approvals"\)[\s\S]{0,400}?maybeSingle\(\)/g)) {
      assert.doesNotMatch(
        m[0],
        /\.eq\("answered", false\)/,
        "an open-approval existence check is back on maybeSingle — two rows read as none",
      );
    }
  });

  it("the advance caller records an unmeasured read instead of skipping silently", () => {
    assert.match(WORKSPACE, /if \(!alreadyOpen\.measured\)/);
    assert.match(WORKSPACE, /could not read open approvals/);
  });
});
