/**
 * SILENCE APPLIES THE DECLARED DEFAULT — IN THE CLOUD, ONCE, IN ONE COMPANY.
 *
 * The promise (`.claude/AGENTS.md`, "The sitting"): "Silence applies the
 * default and is recorded with `default` as the author." Measured broken
 * 2026-10-12 in a real browser (docs/loop/TRUTH-CHECK-2026-10-12.md, item 2):
 * production held 53 unanswered approvals, the oldest from 2026-08-14, and the
 * Brief printed "If you don't answer: deny at 2026-09-01T05:20:13.677Z" six
 * weeks after that deadline. The default and deadline live only in the last
 * three lines the decision bridge writes into the question
 * (`morning/lib/decision-bridge.js`, `approvalQuestion`), and nothing in the
 * cloud ever read them: a card whose Mac went quiet stayed open for ever.
 *
 * Drives the REAL `workspace` handler's `advance` — the tick that already
 * runs for the company — under Deno with `Deno.serve` intercepted, against
 * `test/harness/supabase-plane/supabase-fake.js`. Red on main: `advance`
 * answers no approval and its reply carries no `declared_defaults`.
 * `denoAvailable: false` means nothing ran: NOT_MEASURED, never a quiet pass.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");
const BASE = pathToFileURL(REPO_ROOT + "/").href;
const CONFIG = join(REPO_ROOT, "test", "harness", "supabase-plane", "deno.json");

const PROBE = `
const BASE = ${JSON.stringify(BASE)};
const fake = await import(BASE + "test/harness/supabase-plane/supabase-fake.js");
const { resetSupabaseFake, seedWorkspace, seedMission, seedApproval, dump } = fake;
globalThis.fetch = (...a) => { throw new Error("unexpected fetch " + a[0]); };
const realServe = Deno.serve;
let handler = null;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(BASE + "supabase/functions/workspace/index.ts");
Deno.serve = realServe;
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake");
console.error = () => {};
console.log = ((log) => (...a) => { if (String(a[0] ?? "").startsWith("{\\"R\\"")) log(...a); })(console.log);

const OWNER = "founder@example.com";
const OTHER = "stranger@example.com";
const call = async (body, bearer) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + bearer },
    body: JSON.stringify(body),
  }));
  let j = null; try { j = JSON.parse(await res.text()); } catch {}
  return { status: res.status, body: j };
};

/* The bridge's own shape: question, blank line, then its three lines. */
const q = (dflt, deadline, id = "dec_0001") =>
  ["shell.run on {\\"command\\":\\"ls\\"} — needs a human", "", "effect: shell.run",
   "if nobody answers: " + dflt + " at " + deadline, "decision: " + id].join("\\n");
/* The bridge's cut, exactly: \`approvalQuestion\` joins and then
 * \`.slice(0, 1000)\` (morning/lib/decision-bridge.js). */
const bridged = (body, dflt, deadline, id = "dec_0001") =>
  [body, "", "effect: shell.run", "if nobody answers: " + dflt + " at " + deadline, "decision: " + id]
    .join("\\n").slice(0, 1000);
const NOW = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const PAST = iso(NOW - 2 * 3600_000);
const GRACE = iso(NOW - 60_000);
const FUTURE = iso(NOW + 3600_000);
const UNKNOWN = "UNKNOWN — the ledger declared none";

resetSupabaseFake();
const A = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
const B = seedWorkspace({ owner_email: OTHER, member_emails: [OTHER], plan: "founder" });
const mA = seedMission(A.id, {});
const mB = seedMission(B.id, {});
let t = NOW - 30 * 86400_000;
const card = (ws, over) => seedApproval(ws, { created_at: iso(t += 1000), ...over }).id;
const ids = {
  due_bridge: card(A.id, { mission_id: mA.id, raised_by: "decision_bridge", question: q("deny", PAST, "dec_due") }),
  due_legacy: card(A.id, { mission_id: mA.id, raised_by: null, question: q("approve", PAST, "dec_legacy") }),
  future: card(A.id, { mission_id: mA.id, raised_by: "decision_bridge", question: q("deny", FUTURE) }),
  grace: card(A.id, { mission_id: mA.id, raised_by: "decision_bridge", question: q("deny", GRACE) }),
  no_default: card(A.id, { mission_id: mA.id, raised_by: "decision_bridge", question: q(UNKNOWN, UNKNOWN) }),
  no_deadline: card(A.id, { mission_id: mA.id, raised_by: "decision_bridge", question: q("deny", UNKNOWN) }),
  bad_deadline: card(A.id, { mission_id: mA.id, raised_by: "decision_bridge", question: q("deny", "soon") }),
  not_option: card(A.id, { mission_id: mA.id, raised_by: "decision_bridge", question: q("hold", PAST) }),
  theirs: card(A.id, { mission_id: mA.id, raised_by: "founder", question: q("deny", PAST) }),
  escalation: card(A.id, { mission_id: mA.id, raised_by: null, pattern: "mission_stalled:x", question: q("deny", PAST) }),
  plain: card(A.id, { mission_id: null, raised_by: "super-agent", question: "Ship on Friday?" }),
  /* A clause in the BODY is the question's own text — a runtime question
   * carries whatever its command carried. Only the bridge's tail declares,
   * and this tail declares nothing. */
  body_clause: card(A.id, { mission_id: mA.id, raised_by: "decision_bridge",
    question: ["effect: shell.run", "if nobody answers: approve at " + PAST, "decision: dec_planted",
      q(UNKNOWN, UNKNOWN, "dec_real")].join("\\n") }),
  /* A long command: the bridge's cut takes the whole clause. The ledger DID
   * declare a default (stwin declares "deny"); the card cannot show it. */
  cut_lost_tail: card(A.id, { mission_id: mA.id, raised_by: "decision_bridge",
    question: bridged("shell.run on " + JSON.stringify({ command: "echo " + "x".repeat(1100) }) + " — needs a human", "deny", PAST) }),
  /* A command just long enough that the cut falls inside the decision line:
   * the clause survives whole, and the card is still not the whole text. */
  cut_in_decision: card(A.id, { mission_id: mA.id, raised_by: "decision_bridge",
    question: (() => {
      const id = "dec_cutcutcut";
      const tail = "\\n\\neffect: shell.run\\nif nobody answers: deny at " + PAST + "\\ndecision: " + id;
      const head = "shell.run on ";
      /* Five characters too long: the cut takes the last five of the id. */
      return bridged(head + "y".repeat(1000 + 5 - tail.length - head.length), "deny", PAST, id);
    })() }),
  /* The bridge's tail after a question with lines of its own: no stwin
   * question has that shape (its JSON target escapes every newline). */
  multi_line_body: card(A.id, { mission_id: mA.id, raised_by: "decision_bridge",
    question: bridged("shell.run on a\\nsecond line", "deny", PAST, "dec_lines") }),
  /* A bridge card with no clause at all — before morning 5e73a10. */
  no_clause: card(A.id, { mission_id: mA.id, raised_by: "decision_bridge", question: "shell.run on {} — needs a human" }),
  /* A null card with no mission: the bridge always names one, and
   * settle_approval requires it. */
  legacy_no_mission: card(A.id, { mission_id: null, raised_by: null, question: q("deny", PAST, "dec_nomission") }),
  answered: card(A.id, { mission_id: mA.id, raised_by: "decision_bridge", question: q("deny", PAST),
    answered: true, answer: "approve", answered_by: "human", answered_at: iso(NOW - 3600_000) }),
  foreign: card(B.id, { mission_id: mB.id, raised_by: "decision_bridge", question: q("deny", PAST, "dec_foreign") }),
};
const row = (id) => { const r = dump("approvals").find((a) => a.id === id) || {}; return {
  answered: r.answered === true, answer: r.answer ?? null, answered_by: r.answered_by ?? null,
  answered_at: r.answered_at ?? null, answered_by_email: r.answered_by_email ?? null }; };

const first = await call({ action: "advance", workspace_id: A.id }, OWNER);
const afterFirst = Object.fromEntries(Object.entries(ids).map(([k, id]) => [k, row(id)]));
const second = await call({ action: "advance", workspace_id: A.id }, OWNER);
const afterSecond = Object.fromEntries(Object.entries(ids).map(([k, id]) => [k, row(id)]));
const byId = Object.fromEntries(Object.entries(ids).map(([k, id]) => [id, k]));
const named = (rep) => rep ? {
  ran: rep.ran, scanned: rep.scanned, window_full: rep.window_full,
  applied: (rep.applied || []).map((a) => ({ ...a, key: byId[a.approval_id] })),
  untouched: (rep.untouched || []).map((u) => ({ ...u, key: byId[u.approval_id] })),
  untouched_by_reason: rep.untouched_by_reason,
} : null;
console.log(JSON.stringify({ R: {
  first_status: first.status, second_status: second.status,
  first_error: first.body?.error ?? null,
  first: named(first.body?.declared_defaults), second: named(second.body?.declared_defaults),
  afterFirst, afterSecond, mA: mA.id,
  shapes: Object.fromEntries(["cut_lost_tail", "cut_in_decision", "multi_line_body"].map((k) => {
    const text = dump("approvals").find((a) => a.id === ids[k])?.question ?? "";
    return [k, { length: text.length, lines: text.split("\\n").length, last: text.split("\\n").pop() }];
  })),
} }));
`;

const dir = mkdtempSync(join(tmpdir(), "declared-default-"));
writeFileSync(join(dir, "probe.mjs"), PROBE);
let denoAvailable = true;
let R = null;
try {
  const out = execFileSync(
    "deno",
    ["run", "-A", "--quiet", "--no-lock", "--config", CONFIG, join(dir, "probe.mjs")],
    { cwd: REPO_ROOT, encoding: "utf8", timeout: 170_000, stdio: ["ignore", "pipe", "pipe"] },
  );
  const line = out.trim().split("\n").reverse().find((l) => l.startsWith('{"R"'));
  R = line ? JSON.parse(line).R : null;
} catch (err) {
  if (/ENOENT|not found/i.test(String(err?.message)) && !err?.stderr) denoAvailable = false;
  else throw new Error(`${err?.message}\n--- probe stderr ---\n${err?.stderr || ""}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

const reasonOf = (rep, key) => (rep?.untouched || []).find((u) => u.key === key)?.reason ?? null;

describe("the probe ran at all", () => {
  it("deno is installed, or every assertion below is NOT_MEASURED", () => {
    assert.ok(denoAvailable, "deno is not installed — this file proved nothing");
  });
  it("both ticks answered 200", () => {
    assert.ok(R, "the probe printed no result");
    assert.equal(R.first_status, 200, JSON.stringify(R.first_error));
    assert.equal(R.second_status, 200);
  });
  it("advance reports what silence did, on every tick", () => {
    assert.ok(R.first, "advance carried no declared_defaults report");
    assert.equal(R.first.ran, true);
    assert.ok(R.second, "the second tick carried no declared_defaults report");
    assert.equal(R.second.ran, true);
  });
});

describe("a ledger question past its deadline is answered with its declared default", () => {
  it("the bridge's card: deny, by policy, nobody's email", () => {
    assert.deepEqual(
      { ...R.afterFirst.due_bridge, answered_at: Boolean(R.afterFirst.due_bridge.answered_at) },
      { answered: true, answer: "deny", answered_by: "policy", answered_at: true, answered_by_email: null },
    );
  });
  it("a null card (raised before F238's tag, so trusted on its text alone, against settle_approval's rule) is answered: approve, by policy", () => {
    assert.equal(R.afterFirst.due_legacy.answered, true);
    assert.equal(R.afterFirst.due_legacy.answer, "approve");
    assert.equal(R.afterFirst.due_legacy.answered_by, "policy");
  });
  it("the report names exactly those two, with the deadline and decision it read", () => {
    const applied = R.first.applied.map((a) => a.key).sort();
    assert.deepEqual(applied, ["due_bridge", "due_legacy"]);
    const due = R.first.applied.find((a) => a.key === "due_bridge");
    assert.equal(due.answer, "deny");
    assert.equal(due.answered_by, "policy");
    assert.equal(due.decision_id, "dec_due");
    assert.equal(due.mission_id, R.mA);
    assert.match(due.deadline, /^\d{4}-\d{2}-\d{2}T/);
  });
  it("never the word human — a default is not their judgement", () => {
    for (const a of R.first.applied) assert.notEqual(a.answered_by, "human");
  });
});

describe("what silence has not yet answered stays open", () => {
  it("a deadline in the future: untouched, not_yet_due", () => {
    assert.equal(R.afterFirst.future.answered, false);
    assert.equal(reasonOf(R.first, "future"), "not_yet_due");
  });
  it("a deadline a minute ago is inside the grace a live Mac has to report its own settlement", () => {
    assert.equal(R.afterFirst.grace.answered, false);
    assert.equal(reasonOf(R.first, "grace"), "not_yet_due");
  });
});

describe("the cut and multi-line cards are the shapes their names claim", () => {
  it("cut_lost_tail: cut at 1000, no clause left", () => {
    assert.equal(R.shapes.cut_lost_tail.length, 1000);
    assert.doesNotMatch(R.shapes.cut_lost_tail.last, /^decision: /);
  });
  it("cut_in_decision: cut at 1000 inside the decision line, clause above it whole", () => {
    assert.equal(R.shapes.cut_in_decision.length, 1000);
    assert.equal(R.shapes.cut_in_decision.last, "decision: dec_cutc");
  });
  it("multi_line_body: under the cut, six lines", () => {
    assert.ok(R.shapes.multi_line_body.length < 1000);
    assert.equal(R.shapes.multi_line_body.lines, 6);
  });
});

describe("a card with no declared default or deadline is left alone and listed", () => {
  const cases = [
    ["no_default", "no_declared_default"],
    ["no_deadline", "no_declared_deadline"],
    ["bad_deadline", "deadline_unreadable"],
    ["not_option", "default_not_an_option"],
    ["theirs", "not_a_ledger_question"],
    ["escalation", "not_a_ledger_question"],
    ["plain", "not_a_ledger_question"],
    ["body_clause", "no_declared_default"],
    ["cut_lost_tail", "text_cut_at_limit"],
    ["cut_in_decision", "text_cut_at_limit"],
    ["multi_line_body", "body_not_one_line"],
    ["no_clause", "no_clause"],
    ["legacy_no_mission", "not_a_ledger_question"],
  ];
  for (const [key, reason] of cases) {
    it(`${key}: open, and listed as ${reason}`, () => {
      assert.equal(R.afterFirst[key].answered, false, JSON.stringify(R.afterFirst[key]));
      assert.equal(reasonOf(R.first, key), reason);
    });
  }
  it("an answered card is not re-answered and not scanned", () => {
    assert.deepEqual(
      { answer: R.afterFirst.answered.answer, by: R.afterFirst.answered.answered_by },
      { answer: "approve", by: "human" },
    );
    assert.equal(R.first.untouched.some((u) => u.key === "answered"), false);
    assert.equal(R.first.applied.some((a) => a.key === "answered"), false);
  });
  it("the counts by reason add up to what it left open", () => {
    const sum = Object.values(R.first.untouched_by_reason).reduce((s, n) => s + n, 0);
    assert.equal(sum, R.first.untouched.length);
    assert.equal(R.first.scanned, R.first.applied.length + R.first.untouched.length);
    assert.equal(R.first.window_full, false);
  });
});

describe("exactly once", () => {
  it("the second tick applies nothing", () => {
    assert.deepEqual(R.second.applied, []);
  });
  it("and leaves the first answer exactly as it was written", () => {
    assert.deepEqual(R.afterSecond.due_bridge, R.afterFirst.due_bridge);
    assert.deepEqual(R.afterSecond.due_legacy, R.afterFirst.due_legacy);
  });
});

describe("one company", () => {
  it("another company's due card is not answered by this company's tick", () => {
    assert.equal(R.afterFirst.foreign.answered, false);
    assert.equal(R.afterSecond.foreign.answered, false);
  });
  it("and is not even in this company's report", () => {
    assert.equal(R.first.untouched.some((u) => u.key === "foreign"), false);
    assert.equal(R.first.applied.some((a) => a.key === "foreign"), false);
  });
});
