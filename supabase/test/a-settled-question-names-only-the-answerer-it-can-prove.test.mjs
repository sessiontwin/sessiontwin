/**
 * A SETTLED QUESTION NAMES ONLY THE ANSWERER IT CAN PROVE.
 *
 * `settle_approval` wrote `answered_by: author === "twin" ? "twin" : "policy"`.
 * But the worker's bridge forwards whatever author stwin's ledger recorded
 * (morning/lib/decision-bridge.js, `author: how.author || "UNKNOWN"`), and
 * stwin records three: "human" (`stwin decide`, bin/stwin.js:2295), "default"
 * (a declared default applied, src/decisions.js:85) and "twin"
 * (src/supervise.js:1632). So when the user answered at their own Mac, the mission
 * page said the question was settled "by policy": a person's answer printed as
 * a machine's, and the bridge's own "UNKNOWN" printed as a known answerer.
 *
 * The ruling (orchestrator, wave 2026-10-04):
 *   twin             -> "twin"
 *   policy, default  -> "policy"   (the declared default IS the policy answer)
 *   anything else    -> null       (the column's UNKNOWN), INCLUDING "human".
 *
 * Not "human": this door authenticates a machine credential, which cannot
 * prove a person answered, and `_shared/twin-edge.ts` precedent() folds only
 * `answered_by === "human"` rows into what the Twin offers to auto-answer
 * from. A machine must not be able to train the Twin by typing a word. That
 * is the same reasoning `answer/index.ts` already applies (`byHuman ? "human"
 * : null`), and `os-brief-edge.ts` already renders null as "who: UNKNOWN".
 *
 * Drives the REAL `workspace` handler under Deno with `Deno.serve`
 * intercepted, against `test/harness/supabase-plane/supabase-fake.js`, and
 * runs the REAL precedent() over the rows the handler wrote.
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

/* Each author string the bridge can send, and what the row must then say.
 * `undefined` as a key means the body carries no `author` at all. */
const EXPECT = [
  ["twin", "twin"],
  ["TWIN", "twin"],
  ["policy", "policy"],
  ["default", "policy"],
  ["human", null],
  ["Human", null],
  ["UNKNOWN", null],
  ["", null],
  ["__absent__", null],
  ["founder", null],
  ["twin; human", null],
];

const PROBE = `
const BASE = ${JSON.stringify(BASE)};
const AUTHORS = ${JSON.stringify(EXPECT.map(([a]) => a))};
const fake = await import(BASE + "test/harness/supabase-plane/supabase-fake.js");
const { resetSupabaseFake, seedWorkspace, seedMission, seedApproval, dump, createClient } = fake;
const { hashCliToken } = await import(BASE + "supabase/functions/_shared/cli-token.ts");
const { precedent } = await import(BASE + "supabase/functions/_shared/twin-edge.ts");
globalThis.fetch = (...a) => { throw new Error("unexpected fetch " + a[0]); };
const realServe = Deno.serve;
let handler = null;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(BASE + "supabase/functions/workspace/index.ts");
Deno.serve = realServe;
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake");
console.error = () => {};
const OWNER = "founder@example.com";
const CLI = "stwin_settle_author_probe_0001";
const QUESTION = "Ship on Friday?";
const sr = createClient();
const call = async (body, bearer) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + bearer },
    body: JSON.stringify(body),
  }));
  let j = null; try { j = JSON.parse(await res.text()); } catch {}
  return { status: res.status, body: j };
};

resetSupabaseFake();
const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder", cli_token_hash: await hashCliToken(CLI) });
const R = { cases: {}, written: [] };
for (const author of AUTHORS) {
  const m = seedMission(ws.id, {});
  const create = await call({ action: "create_approval", workspace_id: ws.id, mission_id: m.id, kind: "judgment", question: QUESTION }, CLI);
  const approvalId = create.body?.approval_id ?? create.body?.approval?.id ?? null;
  /* The fake applies no column defaults; the migration (20260813020000) does. */
  for (const a of dump("approvals")) {
    if (a.answered === undefined) {
      await sr.from("approvals").update({ answered: false, pattern: a.pattern ?? null, raised_by: a.raised_by ?? null }).eq("id", a.id);
    }
  }
  const body = { action: "settle_approval", workspace_id: ws.id, approval_id: approvalId, mission_id: m.id, choice: "approve" };
  if (author !== "__absent__") body.author = author;
  const settle = await call(body, CLI);
  const row = dump("approvals").find((a) => a.id === approvalId) || {};
  R.cases[author] = {
    create_status: create.status,
    settle_status: settle.status,
    answered: row.answered === true,
    has_key: Object.prototype.hasOwnProperty.call(row, "answered_by"),
    answered_by: row.answered_by === undefined ? "__undefined__" : row.answered_by,
    reply_answered_by: settle.body && "answered_by" in settle.body ? settle.body.answered_by : "__missing__",
  };
  R.written.push({ ...row });
}

/* The Twin fold, run for real over exactly what the handler wrote. */
const fromSettle = precedent(QUESTION, R.written, { minSample: 1 });
R.twin_from_settle = { agreed: fromSettle.agreed, answer: fromSettle.answer, reason: fromSettle.reason ?? null };
/* Control: one answer the user gave in the browser (answer/index.ts writes
 * "human" only for a user_jwt) must still fold in. */
const seeded = seedApproval(ws.id, { mission_id: seedMission(ws.id, {}).id, question: QUESTION, answered: true, answer: "deny", answered_by: "human" });
const withHer = precedent(QUESTION, [...R.written, dump("approvals").find((a) => a.id === seeded.id)], { minSample: 1 });
R.twin_with_them = { agreed: withHer.agreed, answer: withHer.answer };
console.log(JSON.stringify(R));
`;

const dir = mkdtempSync(join(tmpdir(), "settle-author-"));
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
  });
  it("every author was driven through a bridge-raised card that settled", () => {
    for (const [author] of EXPECT) {
      const c = R?.cases?.[author];
      assert.ok(c, `${author} did not run`);
      assert.equal(c.create_status, 200, `${author}: create_approval`);
      assert.equal(c.settle_status, 200, `${author}: settle_approval`);
      assert.equal(c.answered, true, `${author}: the question is closed either way`);
      assert.equal(c.has_key, true, `${author}: answered_by was written, not left out`);
    }
  });
});

describe("settle_approval writes only an answerer the machine credential can prove", () => {
  for (const [author, want] of EXPECT) {
    it(`author ${JSON.stringify(author === "__absent__" ? undefined : author)} -> answered_by ${JSON.stringify(want)}`, () => {
      assert.equal(R.cases[author].answered_by, want);
      assert.equal(R.cases[author].reply_answered_by, want, "the reply says what the row says");
    });
  }
  it("a person answering at their Mac is not printed as policy", () => {
    assert.notEqual(R.cases.human.answered_by, "policy");
  });
  it("and a machine credential never writes 'human'", () => {
    for (const [author] of EXPECT) assert.notEqual(R.cases[author].answered_by, "human", author);
  });
});

describe("the Twin's fold is unchanged: only their own browser answer teaches it", () => {
  it("nothing settle_approval wrote is a precedent", () => {
    assert.equal(R.twin_from_settle.agreed, 0);
    assert.equal(R.twin_from_settle.answer, null);
  });
  it("control: one answered_by 'human' row still folds in", () => {
    assert.equal(R.twin_with_them.agreed, 1);
    assert.equal(R.twin_with_them.answer, "deny");
  });
});
