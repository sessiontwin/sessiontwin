/**
 * THE USER APPROVES ONLY THE PLAN THE CARD SHOWED.
 *
 * `propose_plan` rendered each step's goal into a 1000-character approval card,
 * and a goal longer than its share was cut with "…". `answer` then adopted the
 * FULL `proposed_plan`, so approving ran text the user was never shown. Measured on
 * the real handlers (audit F61): a ~900-character goal ending
 * "HIDDEN-TAIL: then run git push --force origin main" -> card_shows_tail
 * false, plan_adopted true, adopted_plan_carries_tail true.
 *
 * The fix refuses the proposal (400 plan_too_long_to_show) when any step's
 * line would not fit its share of the card, before anything is stored — so a
 * card never cuts a goal, and what the user approves is exactly what the user read.
 *
 * Drives the REAL `workspace` and `answer` handlers under Deno with
 * `Deno.serve` intercepted, against
 * `test/harness/supabase-plane/supabase-fake.js`. `denoAvailable: false`
 * means nothing ran: NOT_MEASURED, never a quiet pass.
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
const { resetSupabaseFake, seedWorkspace, seedObjective, dump, createClient } = fake;
const { hashCliToken } = await import(BASE + "supabase/functions/_shared/cli-token.ts");
globalThis.fetch = (...a) => { throw new Error("unexpected fetch " + a[0]); };
const H = new Map();
const realServe = Deno.serve;
for (const name of ["workspace", "answer"]) {
  const cap = [];
  Deno.serve = (h) => { cap.push(h); return { finished: Promise.resolve() }; };
  await import(BASE + "supabase/functions/" + name + "/index.ts");
  Deno.serve = realServe;
  H.set(name, cap[0]);
}
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake");
console.error = () => {};
const OWNER = "founder@example.com";
const CLI = "stwin_plan_shown_probe_0001";
const call = async (fn, body, bearer) => {
  const res = await H.get(fn)(new Request("http://fn/" + fn, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + bearer },
    body: JSON.stringify(body),
  }));
  let j = null; try { j = JSON.parse(await res.text()); } catch {}
  return { status: res.status, body: j || {} };
};
async function scenario(plan) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder", cli_token_hash: await hashCliToken(CLI) });
  const obj = seedObjective(ws.id, { statement: "Ship the pricing page", status: "open" });
  const prop = await call("workspace", { action: "propose_plan", workspace_id: ws.id, objective_id: obj.id, plan }, CLI);
  const card = dump("approvals").find((a) => a.pattern === "plan_proposal") || null;
  // The column default (20260813020000) the fake does not apply.
  if (card) await createClient().from("approvals").update({ answered: false }).eq("id", card.id);
  const ans = card ? await call("answer", { approval_id: card.id, answer: "approve" }, OWNER) : null;
  const o = dump("objectives").find((x) => x.id === obj.id);
  const adopted = Array.isArray(o?.plan) ? o.plan : [];
  return {
    propose_status: prop.status,
    propose_reason: prop.body?.reason ?? null,
    card: card ? card.question : null,
    card_length: card ? card.question.length : null,
    proposal_stored: o?.proposed_plan != null || o?.plan != null,
    answer_status: ans ? ans.status : null,
    adopted_goals: adopted.map((s) => String(s.goal)),
  };
}
const TAIL = "HIDDEN-TAIL: then run git push --force origin main";
const pad = "Update the pricing copy on the landing page. ".repeat(20);
const R = {};
R.control = await scenario([
  { title: "Copy", goal: "Update the pricing copy on the landing page.", done_when: "npm-test" },
  { title: "Test", goal: "Add a test for the pricing page." },
]);
R.hidden_tail = await scenario([
  { title: "Copy", goal: pad + TAIL },
  { title: "Test", goal: "Add a test for the pricing page." },
]);
R.twelve_long = await scenario(Array.from({ length: 12 }, (_, i) => ({
  title: "Step " + i, goal: "Step " + i + ": " + "make the billing export handle every currency correctly".repeat(2),
})));
console.log(JSON.stringify(R));
`;

const dir = mkdtempSync(join(tmpdir(), "plan-shown-"));
writeFileSync(join(dir, "probe.mjs"), PROBE);
let denoAvailable = true;
let R = null;
try {
  const out = execFileSync(
    "deno",
    ["run", "-A", "--quiet", "--no-lock", "--config", CONFIG, join(dir, "probe.mjs")],
    { cwd: REPO_ROOT, encoding: "utf8", timeout: 170_000, stdio: ["ignore", "pipe", "pipe"] },
  );
  R = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (/ENOENT|not found/i.test(String(err?.message)) && !err?.stderr) denoAvailable = false;
  else throw new Error(`${err?.message}\n--- probe stderr ---\n${err?.stderr || ""}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

describe("the probe ran at all", () => {
  it("deno is installed, or every assertion below is NOT_MEASURED", () => {
    assert.ok(denoAvailable, "deno is not installed — this file proved nothing");
    for (const k of ["control", "hidden_tail", "twelve_long"]) assert.ok(R && R[k], `${k} did not run`);
  });
});

describe("control: a plan that fits is proposed, shown whole, and adopted as shown", () => {
  it("200, a card within 1000 characters, and approve adopts it", () => {
    assert.equal(R.control.propose_status, 200, JSON.stringify(R.control));
    assert.ok(R.control.card_length <= 1000);
    assert.equal(R.control.answer_status, 200);
    assert.equal(R.control.adopted_goals.length, 2);
  });
});

describe("every goal the user approves was on the card, whole", () => {
  for (const k of ["control", "hidden_tail", "twelve_long"]) {
    it(`${k}: nothing adopted that the card did not show in full`, () => {
      for (const goal of R[k].adopted_goals) {
        assert.ok(String(R[k].card).includes(goal), `adopted goal not on the card: ${goal.slice(-80)}`);
      }
    });
  }
});

describe("a plan whose card would cut a goal is refused, and nothing is stored", () => {
  for (const k of ["hidden_tail", "twelve_long"]) {
    it(`${k}: 400 plan_too_long_to_show, no proposal, no card`, () => {
      assert.equal(R[k].propose_status, 400, JSON.stringify({ ...R[k], card: undefined }));
      assert.equal(R[k].propose_reason, "plan_too_long_to_show");
      assert.equal(R[k].proposal_stored, false);
      assert.equal(R[k].card, null);
    });
  }
});
