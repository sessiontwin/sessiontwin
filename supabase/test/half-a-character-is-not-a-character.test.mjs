/**
 * HALF A CHARACTER IS NOT A CHARACTER.
 *
 * `.slice(0, n)` cuts by UTF-16 CODE UNIT. A founder-typed employee name whose
 * 120th code unit lands between the two halves of an emoji was cut to a LONE
 * SURROGATE — half a character, which is no character at all. The parked work
 * at the workspace root's `docs/pending/2026-09-01-edge-hand-wellformedness.README.md`
 * (retired 2026-10-03 when it landed here; read it at root `d708e2a`) records what
 * Postgres does with one (measured there by `migration-hand` on PostgreSQL
 * 16.13, NOT re-measured by this file): it refuses at the json→text boundary
 * with 22P02 (22P05 for U+0000) — a class `f748faf`'s 23514 translator never
 * sees — so the founder got a 500 naming our json parser for a request the
 * product should either have stored or refused by name.
 *
 * The fix is in `_shared/char-length.ts` and takes both halves:
 *
 *   · `sliceChars` cuts by CODE POINT, so a cut can never manufacture half a
 *     pair. That PREVENTS the fault, which is fairer than refusing their name for
 *     damage this handler did to it.
 *   · `unstorableText` / `firstUnstorable` refuse what ARRIVED unstorable — a
 *     lone surrogate the caller sent, or a NUL — as a 400 that names the field,
 *     `reason: "text_not_storable"`.
 *
 * WHAT MAKES THE GUARD STOP BEING A CHECK, and so what this file feeds it:
 *   a lone HIGH surrogate, a lone LOW surrogate, a reversed pair (two lone
 *   halves), a NUL, a string sliced at an odd boundary the way the shipping
 *   call sites sliced it — and the CONTROL without which a correct guard and a
 *   guard that rejects all astral text look identical: a WELL-FORMED astral
 *   pair, which must still be ACCEPTED, at every layer.
 *
 * THE ORACLE IS NOT THE GUARD'S OWN REGEX. Well-formedness is judged by
 * `String.prototype.isWellFormed()` (ES2024, Node 22), a second implementation
 * that cannot agree with `char-length.ts`'s lookaround regex by coincidence.
 *
 * Three layers, each driven for real:
 *   1. the pure helpers, imported from the `.ts` source;
 *   2. `validateFleetStreams`, the fleet enqueue's whole validator;
 *   3. the REAL `workspace` handler under Deno with `Deno.serve` intercepted,
 *      against `test/harness/supabase-plane/supabase-fake.js` — `hire_agent`,
 *      `create_approval` and `register_push`. The fake does not enforce
 *      Postgres's text rules, so this layer asserts what the handler STORED
 *      and what it ANSWERED; it does not claim to reproduce 22P02.
 *      Deno missing is a failure here, never a quiet pass.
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
const FUNCTIONS = join(REPO_ROOT, "supabase", "functions");

const cl = await import(pathToFileURL(join(FUNCTIONS, "_shared/char-length.ts")).href);
const fleet = await import(pathToFileURL(join(FUNCTIONS, "_shared/fleet-streams.ts")).href);
const webPush = await import(pathToFileURL(join(FUNCTIONS, "_shared/web-push.ts")).href);

const EMOJI = "\u{1F600}"; // 😀 — two code units, one character
const CLEF = "\u{1D11E}"; // 𝄞 — a non-emoji astral character
const HIGH = "\ud83d";
const LOW = "\ude00";

/** The shipping cut: `n - 1` ASCII then an astral character, cut at `n`. */
const oddBoundary = (n) => "a".repeat(n - 1) + EMOJI + "tail";

describe("the independent oracle says what this file claims it says", () => {
  it("isWellFormed exists in this Node, or nothing below is judged", () => {
    assert.equal(typeof "".isWellFormed, "function",
      "UNVERIFIED: String.prototype.isWellFormed is missing — the oracle is absent");
  });
  it("the shipping .slice really does cut a pair in half at an odd boundary", () => {
    const cut = oddBoundary(120).slice(0, 120);
    assert.equal(cut.isWellFormed(), false, "the defect this file is about is not reproduced");
    assert.equal(cut.at(-1), HIGH);
  });
});

describe("char-length.ts: the helpers exist", () => {
  for (const name of ["sliceChars", "unstorableText", "unstorableTextError", "firstUnstorable"]) {
    it(`${name} is exported`, () => {
      assert.equal(typeof cl[name], "function", `char-length.ts does not export ${name}`);
    });
  }
});

describe("unstorableText: every input that would make it stop being a check", () => {
  const refuse = [
    ["a lone HIGH surrogate", HIGH, "lone_surrogate"],
    ["a lone LOW surrogate", LOW, "lone_surrogate"],
    ["a lone high inside text", `Dana ${HIGH} Levi`, "lone_surrogate"],
    ["a lone low inside text", `Dana ${LOW} Levi`, "lone_surrogate"],
    ["a high at the very end", `name${HIGH}`, "lone_surrogate"],
    ["a low at the very start", `${LOW}name`, "lone_surrogate"],
    ["a REVERSED pair — two lone halves", LOW + HIGH, "lone_surrogate"],
    ["a string sliced at an odd boundary, as the call sites sliced it",
      oddBoundary(120).slice(0, 120), "lone_surrogate"],
    ["a NUL", "\u0000", "nul"],
    ["a NUL inside text", "Dana\u0000Levi", "nul"],
    ["a NUL beside a lone surrogate — NUL is the stricter fact", `\u0000${HIGH}`, "nul"],
  ];
  for (const [label, s, kind] of refuse) {
    it(`refuses ${label} as ${kind}`, () => {
      assert.equal(cl.unstorableText(s), kind);
    });
  }

  const accept = [
    ["a WELL-FORMED astral pair (the control)", EMOJI],
    ["a well-formed pair inside text", `ship ${EMOJI} today`],
    ["a non-emoji astral character", CLEF],
    ["many pairs back to back", EMOJI.repeat(50)],
    ["Hebrew, BMP", "שלום עולם"],
    ["plain ascii", "Dana Levi"],
    ["the empty string", ""],
    ["a BMP character just below the surrogate range", "퟿"],
    ["a BMP character just above the surrogate range", ""],
  ];
  for (const [label, s] of accept) {
    it(`ACCEPTS ${label}`, () => {
      assert.equal(cl.unstorableText(s), null);
    });
  }

  it("agrees with the independent oracle on every string of up to three code units from a hostile alphabet", () => {
    const alphabet = ["a", HIGH, LOW, "\ud800", "\udbff", "\udc00", "\udfff", "퟿", ""];
    let checked = 0;
    const walk = (s, depth) => {
      if (s) {
        const want = s.isWellFormed() ? null : "lone_surrogate";
        assert.equal(cl.unstorableText(s), want, `disagrees on ${JSON.stringify(s)}`);
        checked++;
      }
      if (depth === 0) return;
      for (const c of alphabet) walk(s + c, depth - 1);
    };
    walk("", 3);
    assert.ok(checked > 700, `only ${checked} strings were checked`);
  });

  it("the refusal sentence never quotes the bad character back", () => {
    for (const kind of ["lone_surrogate", "nul"]) {
      const sentence = cl.unstorableTextError("display_name", kind);
      assert.equal(sentence.isWellFormed(), true);
      assert.ok(!sentence.includes("\u0000"));
      assert.match(sentence, /display_name/);
    }
  });

  it("firstUnstorable names the first bad field in insertion order and skips empty ones", () => {
    assert.equal(cl.firstUnstorable({ a: "ok", b: null, c: undefined, d: "" }), null);
    const got = cl.firstUnstorable({ a: "fine", b: `x${HIGH}`, c: "\u0000" });
    assert.equal(got.field, "b");
    assert.equal(got.kind, "lone_surrogate");
    assert.match(got.error, /\bb\b/);
    assert.equal(cl.firstUnstorable({ a: EMOJI }), null, "a well-formed pair was refused");
  });
});

describe("sliceChars: a cut that never lands inside a pair", () => {
  it("cuts the odd-boundary string to 120 CHARACTERS, keeping the whole emoji", () => {
    const out = cl.sliceChars(oddBoundary(120), 120);
    assert.equal(out, "a".repeat(119) + EMOJI);
    assert.equal(out.isWellFormed(), true);
    assert.equal(cl.charLength(out), 120);
  });

  it("returns a string within the bound untouched", () => {
    assert.equal(cl.sliceChars("short", 120), "short");
    assert.equal(cl.sliceChars(EMOJI.repeat(120), 120), EMOJI.repeat(120),
      "120 emoji is 240 code units and exactly 120 characters — nothing to cut");
  });

  it("does not launder a lone surrogate that ARRIVED lone — that is the guard's to refuse", () => {
    const out = cl.sliceChars(`ab${HIGH}cd` + "e".repeat(200), 4);
    assert.equal(out, `ab${HIGH}c`);
    assert.equal(cl.unstorableText(out), "lone_surrogate");
  });

  it("for every well-formed input and every bound: a prefix, within the bound, well-formed", () => {
    const pieces = ["a", "ש", EMOJI, CLEF, "é", "é"];
    let seed = 7;
    const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    for (let trial = 0; trial < 400; trial++) {
      let s = "";
      const len = rnd(40);
      for (let i = 0; i < len; i++) s += pieces[rnd(pieces.length)];
      const max = rnd(45);
      const out = cl.sliceChars(s, max);
      assert.ok(s.startsWith(out), "not a prefix");
      assert.ok(cl.charLength(out) <= max, "over the bound");
      assert.equal(out.isWellFormed(), true, `cut ${JSON.stringify(s)} at ${max} into half a character`);
      assert.equal(cl.charLength(out), Math.min(max, cl.charLength(s)), "cut shorter than it had to");
    }
  });
});

describe("validateFleetStreams: the fleet enqueue", () => {
  const stream = (over = {}) => ({
    stream_key: "alpha", goal: "Make the thing", path_prefix: "src/alpha",
    done_when: "npm-test", ...over,
  });
  const pair = (first) => [stream(first), stream({ stream_key: "beta", path_prefix: "src/beta" })];

  it("a goal whose 2000th code unit is half an emoji is cut whole, and accepted", () => {
    const out = fleet.validateFleetStreams(pair({ goal: oddBoundary(2000) }));
    assert.equal(out.ok, true, JSON.stringify(out));
    const goal = out.streams[0].goal;
    assert.equal(goal.isWellFormed(), true, "the cut left half a character in the stored goal");
    assert.equal(goal, "a".repeat(1999) + EMOJI);
  });

  it("a path_prefix whose 400th code unit is half an emoji is cut whole", () => {
    const out = fleet.validateFleetStreams(pair({ path_prefix: "src/" + "p".repeat(395) + EMOJI + "x" }));
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(out.streams[0].path_prefix.isWellFormed(), true);
  });

  it("a goal that ARRIVED with a lone surrogate is refused by name, before any write", () => {
    const out = fleet.validateFleetStreams(pair({ goal: `fix the ${HIGH} parser` }));
    assert.equal(out.ok, false);
    assert.equal(out.status, 400);
    assert.equal(out.reason, "text_not_storable");
    assert.equal(out.field, "goal");
    assert.equal(out.stream_key, "alpha");
    assert.ok(out.blocked && out.blocked.missing && out.blocked.why && out.blocked.do);
  });

  it("a goal with a NUL is refused by name", () => {
    const out = fleet.validateFleetStreams(pair({ goal: "fix\u0000it" }));
    assert.equal(out.reason, "text_not_storable");
    assert.equal(out.field, "goal");
  });

  it("CONTROL: a goal with a well-formed emoji is accepted, emoji intact", () => {
    const out = fleet.validateFleetStreams(pair({ goal: `ship ${EMOJI} today` }));
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(out.streams[0].goal, `ship ${EMOJI} today`);
  });
});

describe("web-push.ts: the subscription row's own bounds, before the insert", () => {
  const ok = { endpoint: "https://push.example/abc", p256dh: "BKey", auth: "secret" };

  it("mirrors the migration's three upper bounds", () => {
    assert.equal(webPush.PUSH_ENDPOINT_MAX_CHARS, 2048);
    assert.equal(webPush.PUSH_P256DH_MAX_CHARS, 256);
    assert.equal(webPush.PUSH_AUTH_MAX_CHARS, 128);
  });

  it("CONTROL: a normal subscription is not refused", () => {
    assert.equal(webPush.checkSubscriptionFields(ok), null);
  });

  it("an endpoint over 2048 characters is refused as too long, with the true count", () => {
    const r = webPush.checkSubscriptionFields({ ...ok, endpoint: "https://" + "e".repeat(2042) });
    assert.equal(r.reason, "subscription_field_too_long");
    assert.equal(r.field, "endpoint");
    assert.match(r.error, /2050 characters/);
    assert.match(r.error, /2048/);
  });

  it("an endpoint of 2048 emoji-bearing characters is NOT refused — the CHECK counts characters", () => {
    const endpoint = "https://" + EMOJI.repeat(2040); // 2048 characters, 4088 code units
    assert.equal(webPush.checkSubscriptionFields({ ...ok, endpoint }), null);
  });

  it("p256dh and auth over their bounds are refused by name", () => {
    assert.equal(webPush.checkSubscriptionFields({ ...ok, p256dh: "k".repeat(257) }).field, "p256dh");
    assert.equal(webPush.checkSubscriptionFields({ ...ok, auth: "s".repeat(129) }).field, "auth");
  });

  it("a lone surrogate in auth is refused as unstorable", () => {
    const r = webPush.checkSubscriptionFields({ ...ok, auth: `s${LOW}` });
    assert.equal(r.reason, "text_not_storable");
    assert.equal(r.field, "auth");
  });
});

/* ───────────── layer 3: the real workspace handler under Deno ───────────── */

const BASE = pathToFileURL(REPO_ROOT + "/").href;
const CONFIG = join(REPO_ROOT, "test", "harness", "supabase-plane", "deno.json");

const PROBE = `
const BASE = ${JSON.stringify(BASE)};
const fake = await import(BASE + "test/harness/supabase-plane/supabase-fake.js");
const { resetSupabaseFake, seedWorkspace, seedMission, dump, createClient } = fake;
globalThis.fetch = (...a) => { throw new Error("unexpected fetch " + a[0]); };
let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(BASE + "supabase/functions/workspace/index.ts?v=half-a-character");
Deno.serve = realServe;
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake");
console.error = () => {};
const OWNER = "founder@example.com";
createClient();
const call = async (body) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + OWNER },
    body: JSON.stringify(body),
  }));
  let j = null; try { j = JSON.parse(await res.text()); } catch {}
  return { status: res.status, body: j || {} };
};
const wf = (s) => typeof s === "string" ? s.isWellFormed() : null;
function company() {
  resetSupabaseFake();
  return seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
}
const EMOJI = "\\u{1F600}";
const HIGH = "\\ud83d";
const odd = (n) => "a".repeat(n - 1) + EMOJI + "tail";
const R = {};
async function hire(fields) {
  const ws = company();
  const r = await call({ action: "hire_agent", workspace_id: ws.id, department_id: "engineering", ...fields });
  const a = dump("agents")[0] || null;
  return {
    status: r.status, reason: r.body.reason ?? null, field: r.body.field ?? null,
    error_wf: wf(r.body.error),
    rows: dump("agents").length,
    display_name: a ? a.display_name : null, display_name_wf: a ? wf(a.display_name) : null,
    role_title_wf: a ? wf(a.role_title) : null, goal_wf: a ? wf(a.primary_mission_goal) : null,
  };
}
R.hire_odd = await hire({ display_name: odd(120), role_title: odd(120), primary_mission_goal: odd(500) });
R.hire_lone = await hire({ display_name: "Dana " + HIGH });
R.hire_nul_role = await hire({ display_name: "Dana", role_title: "Lead\\u0000" });
R.hire_emoji = await hire({ display_name: "Dana " + EMOJI });
async function approval(fields) {
  const ws = company();
  const m = seedMission(ws.id, {});
  const r = await call({ action: "create_approval", workspace_id: ws.id, mission_id: m.id, kind: "judgment", ...fields });
  const a = dump("approvals")[0] || null;
  return {
    status: r.status, reason: r.body.reason ?? null, field: r.body.field ?? null,
    rows: dump("approvals").length,
    question_wf: a ? wf(a.question) : null, question: a ? a.question : null,
    options_wf: a ? a.options.every(wf) : null,
  };
}
R.appr_odd = await approval({ question: odd(1000), options: [odd(80), "deny"] });
R.appr_nul = await approval({ question: "Ship\\u0000it?" });
R.appr_lone_option = await approval({ question: "Which?", options: ["ok" + HIGH, "deny"] });
R.appr_emoji = await approval({ question: "Ship " + EMOJI + "?" });
async function push(fields) {
  const ws = company();
  const r = await call({ action: "register_push", workspace_id: ws.id, p256dh: "BKey", auth: "secret", ...fields });
  return {
    status: r.status, reason: r.body.reason ?? null, field: r.body.field ?? null,
    do: r.body.do ?? null, rows: dump("push_subscriptions").length,
  };
}
R.push_long = await push({ endpoint: "https://" + "e".repeat(2042) });
R.push_lone = await push({ endpoint: "https://fcm.googleapis.com/fcm/send/" + HIGH });
R.push_ok = await push({ endpoint: "https://fcm.googleapis.com/fcm/send/" + EMOJI });
console.log(JSON.stringify(R));
`;

const dir = mkdtempSync(join(tmpdir(), "half-a-character-"));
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

describe("the workspace probe ran at all", () => {
  it("deno is installed, or every assertion below is NOT_MEASURED", () => {
    assert.ok(denoAvailable, "deno is not installed — this layer proved nothing");
    for (const k of ["hire_odd", "hire_lone", "hire_nul_role", "hire_emoji", "appr_odd", "appr_nul",
      "appr_lone_option", "appr_emoji", "push_long", "push_lone", "push_ok"]) {
      assert.ok(R && R[k], `${k} did not run`);
    }
  });
});

describe("hire_agent: the founder's employee name", () => {
  it("a name cut at an odd boundary is stored whole — no half character reaches the insert", () => {
    const r = R.hire_odd;
    assert.equal(r.status, 200, JSON.stringify(r));
    assert.equal(r.display_name_wf, true, "display_name was stored with half an emoji");
    assert.equal(r.role_title_wf, true, "role_title was stored with half an emoji");
    assert.equal(r.goal_wf, true, "primary_mission_goal was stored with half an emoji");
    assert.equal(r.display_name, "a".repeat(119) + "\u{1F600}");
  });
  it("a name that ARRIVED with a lone surrogate is a 400 naming the field, and no employee is made", () => {
    const r = R.hire_lone;
    assert.equal(r.status, 400, JSON.stringify(r));
    assert.equal(r.reason, "text_not_storable");
    assert.equal(r.field, "display_name");
    assert.equal(r.error_wf, true, "the refusal itself carried half a character");
    assert.equal(r.rows, 0);
  });
  it("a role_title with a NUL is a 400 naming role_title", () => {
    assert.equal(R.hire_nul_role.status, 400);
    assert.equal(R.hire_nul_role.reason, "text_not_storable");
    assert.equal(R.hire_nul_role.field, "role_title");
    assert.equal(R.hire_nul_role.rows, 0);
  });
  it("CONTROL: a name with a well-formed emoji is hired, emoji intact", () => {
    assert.equal(R.hire_emoji.status, 200, JSON.stringify(R.hire_emoji));
    assert.equal(R.hire_emoji.display_name, "Dana \u{1F600}");
  });
});

describe("create_approval: the question and its options", () => {
  it("a question and an option cut at odd boundaries are stored whole", () => {
    const r = R.appr_odd;
    assert.equal(r.status, 200, JSON.stringify(r));
    assert.equal(r.question_wf, true, "the question was stored with half an emoji");
    assert.equal(r.options_wf, true, "an option was stored with half an emoji");
  });
  it("a question with a NUL is a 400 naming question, and no card is raised", () => {
    assert.equal(R.appr_nul.status, 400);
    assert.equal(R.appr_nul.reason, "text_not_storable");
    assert.equal(R.appr_nul.field, "question");
    assert.equal(R.appr_nul.rows, 0);
  });
  it("an option with a lone surrogate is a 400 naming that option", () => {
    assert.equal(R.appr_lone_option.status, 400);
    assert.equal(R.appr_lone_option.reason, "text_not_storable");
    assert.equal(R.appr_lone_option.field, "options[0]");
    assert.equal(R.appr_lone_option.rows, 0);
  });
  it("CONTROL: a question with a well-formed emoji raises the card", () => {
    assert.equal(R.appr_emoji.status, 200, JSON.stringify(R.appr_emoji));
    assert.equal(R.appr_emoji.question, "Ship \u{1F600}?");
  });
});

describe("register_push: a value too long is not a missing migration", () => {
  it("a 2050-character endpoint is a 400 naming endpoint — not a 500 telling them to apply a migration", () => {
    const r = R.push_long;
    assert.equal(r.status, 400, JSON.stringify(r));
    assert.equal(r.reason, "subscription_field_too_long");
    assert.equal(r.field, "endpoint");
    assert.equal(r.do, null);
    assert.equal(r.rows, 0);
  });
  it("an endpoint with a lone surrogate is a 400 naming endpoint", () => {
    assert.equal(R.push_lone.status, 400, JSON.stringify(R.push_lone));
    assert.equal(R.push_lone.reason, "text_not_storable");
    assert.equal(R.push_lone.field, "endpoint");
    assert.equal(R.push_lone.rows, 0);
  });
  it("CONTROL: an endpoint carrying a well-formed emoji registers", () => {
    assert.equal(R.push_ok.status, 200, JSON.stringify(R.push_ok));
    assert.equal(R.push_ok.rows, 1);
  });
});
