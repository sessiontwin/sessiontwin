/**
 * THE CLASS-LEVEL AUTHORIZATION GUARD, POINTED AT THE PLANE THAT SERVES TRAFFIC.
 *
 * `test/every-mutating-action-reaches-iam.test.js` exists because
 * `set_founder_priorities` once shipped with no permission check at all — "a
 * per-handler fix repairs the instance; only an enumeration repairs the class."
 * It is a good file. It reads `base44/functions/workspace/entry.js`.
 *
 * That is the plane the product LEFT. Measured on 2026-09-05:
 *
 *   grep -c "iam(" supabase/functions/workspace/index.ts   -> 0
 *   action names in the live handlers                      -> 97
 *   action names in the base44 handler                     -> 63
 *   live action names with no base44 counterpart           -> 62
 *
 * Sixty-two live actions — employee_create, skill_create/grant/retire,
 * start_fleet_mission, founder_ruling, create_approval, eighteen social_*,
 * schedule_*, register_push, retire_repo, invite_signup — were covered by an
 * enumeration that never looked at them. The class was repaired on a plane
 * nobody calls while the live one grew half again as many doors.
 *
 * This is the same enumeration against supabase/functions/workspace/index.ts.
 * It is deliberately a SOURCE-LEVEL fact, exactly as the original says of
 * itself: these are Deno handlers that the node suite never executes, so this
 * proves a gate is REACHED, not that it refuses. `iam.test.mjs` and
 * `an-owner-gate-not-in-its-own-list-is-not-a-gate.test.mjs` carry the
 * behavioural half by executing _shared/iam.ts directly.
 *
 * ---
 *
 * WHAT MADE THIS STOP BEING A CHECK, AND WHAT NOW MAKES IT FAIL INSTEAD.
 * Measured 2026-09-06.
 *
 * The head matcher was a single-line regex:
 *
 *     /^ {4}if \(action === "([a-z_]+)"(?: \|\| action === "([a-z_]+)")*\) \{$/gm
 *
 * A dispatch condition wrapped over several lines is not a line, so it was not
 * a handler, so its body was never enumerated. That is not hypothetical: the
 * five-way CX dispatch at index.ts:6648 —
 *
 *     if (
 *       action === "sync_gmail_cases"
 *       || action === "approve_case_reply"
 *       ...
 *
 * has been invisible to this file since the day it was written. At HEAD the
 * matcher recognised 64 heads against 81 distinct action names in the source.
 * The proof that this was a hole and not a nuisance: deleting the gate from
 * `founder_ruling` with a one-line `if` went RED, and the SAME deletion with
 * the `if` reformatted across three lines went GREEN, with an ungated writer
 * into `founder_rulings`. The only variable between red and green was
 * whitespace.
 *
 * Two entries in NO_GATE below — `signup_status` and `complete_device_pair` —
 * are indented two spaces, and the four-space anchor could never produce them.
 * They were exemptions for handlers this file did not know existed: an
 * exemption ledger describing coverage it did not have, which reads as
 * deliberate and is worse than no ledger at all.
 *
 * So the matcher no longer reads lines. It finds `if (`, balances the
 * parentheses, normalises the whitespace out of the condition, and accepts it
 * only when the whole condition is a disjunction of `action === "…"` — the same
 * head whether it is written on one line or six. Indentation still separates
 * the top-level dispatch (two or four spaces) from nested sub-branches inside
 * an already-gated handler (six or more).
 *
 * And the count is now asserted. Every `action === "…"` name in the file must
 * be claimed by a recognised head. A handler written in a shape this analyzer
 * cannot parse is therefore a FAILURE that names itself, not a silence — which
 * is the one property the previous version lacked, and the reason a five-way
 * dispatch could sit in the file for a month without being counted.
 *
 * ---
 *
 * SEC-23 (security audit 2026-11-13): THREE WAYS THIS FILE STAYED GREEN OVER A
 * PLANTED HOLE. It counted a handler as writing only on a direct
 * `.insert/.update/.upsert/.delete(`, so an ungated `sr.rpc("…")` write passed;
 * it accepted any `require*` as a gate, and `requireScope` returns ok for every
 * browser session, so `requireScope`-then-`update` passed; and it read only
 * workspace/index.ts, one of eight entrypoints. Now: `.rpc(` is a write unless
 * the RPC is on READ_RPCS (checked against its migration); a call to any
 * function whose body writes (found to a fixpoint across _shared/ and the
 * entrypoints) is a write; only requireOwner / requireOwnerMutation /
 * requireMachineCredential / isWorkspaceOwner count; and every entrypoint is
 * enumerated. The audit's two plants are re-made, in memory, in the last
 * describe block, and go red.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { blankComments } from "../../test/tests-source-block.js";
import { latestFunctionDefinition } from "./lib/latest-migration-definition.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FUNCTIONS = join(ROOT, "functions");

/** Every deployed entrypoint: a directory under functions/ with an index.ts. */
const ENTRYPOINTS = readdirSync(FUNCTIONS, { withFileTypes: true })
  .filter((d) => d.isDirectory() && !d.name.startsWith("_"))
  .map((d) => d.name)
  .filter((n) => { try { readFileSync(join(FUNCTIONS, n, "index.ts")); return true; } catch { return false; } })
  .sort();

const SRC = readFileSync(join(FUNCTIONS, "workspace/index.ts"), "utf8");

/**
 * Comments blanked, keeping every byte offset.
 *
 * Carried over from the base44 analyzer, and for its reason: that file's own
 * point was once lost because a comment 8 kB below a handler contained the word
 * it was scanning for, so an ungated writer read as gated. This handler is
 * unusually comment-dense — several blocks are longer than the code they
 * explain — so prose-as-code would be a certainty here, not a risk.
 *
 * The shared `blankComments` is string-aware and length-preserving, and its
 * header documents the three guards that a naive stripper's fence strings
 * defeated.
 */
const CODE = blankComments(SRC);

/**
 * A dispatch head, found by parsing rather than by matching a line.
 *
 * `if (` … balanced `)` … `{`, where the condition — with its whitespace
 * normalised away, so a wrapped condition is the same condition — is nothing
 * but a disjunction of `action === "…"`. A head may name several actions; they
 * share one body, and that body is what the rules below are applied to.
 */
const DISPATCH_ONLY = /^action === "[a-z_]+"(?: \|\| action === "[a-z_]+")*$/;

function dispatchHeads(code) {
  const heads = [];
  const opener = /^( *)if \(/gm;
  let m;
  while ((m = opener.exec(code)) !== null) {
    const open = m.index + m[0].length - 1;
    let depth = 0;
    let close = -1;
    for (let j = open; j < code.length; j += 1) {
      if (code[j] === "(") depth += 1;
      else if (code[j] === ")") {
        depth -= 1;
        if (depth === 0) { close = j; break; }
      }
    }
    if (close < 0) continue;
    const condition = code.slice(open + 1, close).replace(/\s+/g, " ").trim();
    if (!DISPATCH_ONLY.test(condition)) continue;
    if (!/^\s*\{/.test(code.slice(close + 1))) continue;
    heads.push({
      at: m.index,
      indent: m[1].length,
      actions: [...condition.matchAll(/action === "([a-z_]+)"/g)].map((x) => x[1]),
    });
  }
  return heads;
}

/* Top-level dispatch only: two or four spaces. Anything deeper is a
 * sub-branch inside a handler that has already been gated. */
const TOP_LEVEL_INDENT = 4;

/** A direct write from a handler body. */
const WRITE = /\.(insert|update|upsert|delete)\(/;

/**
 * THE GATES THAT REFUSE A MEMBER (SEC-23).
 *
 * `requireScope` is NOT one of them: for a browser session (`user_jwt`) it
 * returns ok unconditionally (iam.ts: "User JWT does not use scopes"), so a
 * handler whose only gate is `requireScope` lets every member of the company
 * write. It used to count, and a planted `requireScope`-then-`update` stayed
 * green. It still matters for machine credentials and is still required where
 * it is used; it simply does not satisfy this rule on its own.
 *
 * `isWorkspaceOwner` is the predicate `requireOwner` itself is built on, and
 * answer/billing decide ownership with it directly.
 */
const STRONG_GATE = /\b(requireOwner|requireOwnerMutation|requireMachineCredential|isWorkspaceOwner)\(/;

/**
 * RPCs that only read, by name, each with the reason — and each checked
 * against its latest migration body below, so the list cannot hide a writer.
 * Every other `.rpc(` is a write: every RPC this plane calls runs as the
 * service role, and almost all of them change rows.
 */
const READ_RPCS = new Map([
  ["health_signals", "the public health door's counters: selects only (checked below)"],
]);

/** A `.rpc("name"` that is not a known read. Non-literal names count as writes. */
function writingRpcAt(code) {
  const re = /\.rpc\(\s*(?:"([a-z_0-9]+)"|'([a-z_0-9]+)'|([^"'\s]))/g;
  let m;
  while ((m = re.exec(code)) !== null) {
    const name = m[1] || m[2] || null;
    if (!name || !READ_RPCS.has(name)) return m.index;
  }
  return -1;
}

/* ───────────── which helpers write ───────────── */

/**
 * Function definitions (declarations, and `const x = (…) => {` arrows) in one
 * blanked source, with their bodies found by brace balancing.
 *
 * KNOWN LIMITS (rule 10): an arrow whose parameter list contains parentheses,
 * a method on a class or object literal, and a brace inside a string literal
 * are not parsed. A writer defined that way and called from a handler is
 * invisible here unless the handler also writes directly or through a parsed
 * helper.
 */
function balanced(code, at, openCh, closeCh) {
  let depth = 0;
  for (let j = at; j < code.length; j += 1) {
    if (code[j] === openCh) depth += 1;
    else if (code[j] === closeCh) {
      depth -= 1;
      if (depth === 0) return j;
    }
  }
  return -1;
}

function bodyAfterParams(code, closeParen) {
  /* Skip an optional return type: a `{` at depth 0 right after `:`, `|`, `&`,
   * `<` or `,` is a type literal; the first `{` at depth 0 after anything else
   * is the body. */
  let j = closeParen + 1;
  let depth = 0;
  let prev = ")";
  for (; j < code.length; j += 1) {
    const c = code[j];
    if (/\s/.test(c)) continue;
    if (c === ";" && depth === 0) return null;
    if (c === "{" && depth === 0 && !/[:|&<,]/.test(prev)) {
      const end = balanced(code, j, "{", "}");
      return end < 0 ? null : code.slice(j, end + 1);
    }
    if ("([{<".includes(c)) depth += 1;
    else if (")]}>".includes(c) && !(c === ">" && prev === "=")) depth -= 1;
    prev = c;
  }
  return null;
}

function functionDefs(code) {
  const defs = [];
  const decl = /\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)\s*(?:<[^>()]*>)?\s*\(/g;
  let m;
  while ((m = decl.exec(code)) !== null) {
    const open = m.index + m[0].length - 1;
    const close = balanced(code, open, "(", ")");
    if (close < 0) continue;
    const body = bodyAfterParams(code, close);
    if (body) defs.push({ name: m[1], body });
  }
  const arrow = /\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]+)?=\s*(?:async\s*)?(?:\([^()]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=;{]+)?=>\s*\{/g;
  while ((m = arrow.exec(code)) !== null) {
    const open = m.index + m[0].length - 1;
    const end = balanced(code, open, "{", "}");
    if (end > 0) defs.push({ name: m[1], body: code.slice(open, end + 1) });
  }
  return defs;
}

const SHARED = readdirSync(join(FUNCTIONS, "_shared")).filter((f) => f.endsWith(".ts"));
const ALL_SOURCES = [
  ...SHARED.map((f) => blankComments(readFileSync(join(FUNCTIONS, "_shared", f), "utf8"))),
  ...ENTRYPOINTS.map((n) => blankComments(readFileSync(join(FUNCTIONS, n, "index.ts"), "utf8"))),
];
const DEFS = ALL_SOURCES.flatMap(functionDefs);

/**
 * Names of functions that write, to a fixpoint: a body that writes through a
 * query builder (`.from(` and a write verb), calls a writing RPC, or calls a
 * function already known to write. A name defined twice is a writer if any
 * definition writes — conservative, it can only flag more.
 */
const WRITERS = (() => {
  const w = new Set();
  for (const d of DEFS) {
    if ((/\.from\(/.test(d.body) && WRITE.test(d.body)) || writingRpcAt(d.body) >= 0) w.add(d.name);
  }
  for (let changed = true; changed;) {
    changed = false;
    for (const d of DEFS) {
      if (w.has(d.name)) continue;
      for (const name of w) {
        if (new RegExp(`(?<![.\\w$]|function\\s+)${name.replace(/\$/g, "\\$")}\\(`).test(d.body)) { w.add(d.name); changed = true; break; }
      }
    }
  }
  return w;
})();

/** First offset in `body` of something that writes or spends, or -1. */
function firstConsequence(body) {
  const at = [];
  const w = body.search(WRITE);
  if (w >= 0) at.push(w);
  const r = writingRpcAt(body);
  if (r >= 0) at.push(r);
  const lane = body.search(/\bcallModelLane\(/);
  if (lane >= 0) at.push(lane);
  for (const name of WRITERS) {
    const i = body.search(new RegExp(`(?<![.\\w$]|function\\s+)${name.replace(/\$/g, "\\$")}\\(`));
    if (i >= 0) at.push(i);
  }
  return at.length ? Math.min(...at) : -1;
}

/* ───────────── units: one per dispatch head, in every entrypoint ───────────── */

/**
 * The request handler of one entrypoint, split into units.
 *
 * A unit is a top-level dispatch head's body PLUS the shared prelude from
 * `Deno.serve(` to the first head — a gate the prelude applies (report's
 * `requireMachineCredential` for every machine action, billing's owner check
 * for every manage action) is reached before the head runs. A file with no
 * heads is one unit, `Deno.serve(` to the end. workspace/index.ts's prelude
 * holds no strong gate (asserted below), so for it a unit is its head body,
 * exactly as before.
 */
function unitsOf(name) {
  const code = blankComments(readFileSync(join(FUNCTIONS, name, "index.ts"), "utf8"));
  let serve = code.indexOf("Deno.serve(");
  /* workspace serves `handleWorkspace(req)`, defined above the serve call:
   * the request handler starts at that function, not at Deno.serve. */
  const named = serve < 0 ? null : code.slice(serve, serve + 300).match(/return\s+([A-Za-z_$][\w$]*)\(req\)/);
  if (named) serve = code.indexOf(`function ${named[1]}(`);
  const heads = dispatchHeads(code).filter((h) => h.indent <= TOP_LEVEL_INDENT && h.at > serve);
  if (serve < 0) return { code, serve, prelude: "", heads, units: [] };
  if (!heads.length) return { code, serve, prelude: "", heads, units: [{ file: name, actions: ["(whole handler)"], body: code.slice(serve) }] };
  const prelude = code.slice(serve, heads[0].at);
  return {
    code,
    serve,
    prelude,
    heads,
    units: heads.map((h, i) => ({
      file: name,
      actions: h.actions,
      head: code.slice(h.at, i + 1 < heads.length ? heads[i + 1].at : code.length),
      body: prelude + code.slice(h.at, i + 1 < heads.length ? heads[i + 1].at : code.length),
    })),
  };
}

const FILES = Object.fromEntries(ENTRYPOINTS.map((n) => [n, unitsOf(n)]));
const UNITS = Object.values(FILES).flatMap((f) => f.units);

/** The workspace handler units, as the original analyzer enumerated them. */
const HANDLERS = FILES.workspace.heads.map((h, i, heads) => ({
  ...h,
  action: h.actions[0],
  body: CODE.slice(h.at, i + 1 < heads.length ? heads[i + 1].at : CODE.length),
}));
const HEAD_ACTIONS = new Set(HANDLERS.flatMap((h) => h.actions));
const ACTION_NAMES = new Set(
  [...CODE.matchAll(/(?<![.\w])action === "([a-z_]+)"/g)].map((m) => m[1]),
);

/**
 * WHAT THE RULE IS, AND WHY IT IS NOT "EVERY HANDLER".
 *
 * A read does not need a gate on this plane — the tenant boundary is
 * `workspaceId`, derived from the caller's own identity. A member is SUPPOSED
 * to read their company. The rule is DERIVED: a unit that WRITES or SPENDS —
 * directly, through a writing RPC, or through a helper that writes — must
 * reach a member-refusing gate before the first such call.
 *
 * Only writers may be exempted, and only by `file:action` and reason.
 */
const NO_GATE = new Map([
  ["workspace:ensure", "the door that CREATES the workspace — there is no membership to check yet"],
  ["workspace:signup_status", "pre-auth by design: answers whether an email may sign up at all"],
  ["workspace:complete_device_pair", "pre-auth by design: authenticated by the pair secret itself, "
    + "compared with timingSafeEqualHex and redeemed through an atomic RPC"],
  ["workspace:device_code_start", "pre-auth by design (RFC 8628): the Mac has no credential yet; it only "
    + "opens a pending pairing, capped globally and per source, that the owner must approve"],
  ["workspace:device_code_poll", "pre-auth by design: authenticated by the device_code secret itself; "
    + "a pairing the owner has not approved redeems nothing"],
  ["workspace:company_state", "writes nothing itself: it re-enters handleWorkspace (the whole handler, "
    + "hence 'a writer') only as `os` and `connection_health`, two reads, with the caller's own headers, "
    + "so every gate those keep applies (pinned below)"],
  ["workspace:terms_acceptance", "the PERSON's own agreement to the Terms (legal L-03): every signed-in person, "
    + "owner or member, must be able to agree for themselves, so an owner gate would lock members out. "
    + "It refuses any credential but a browser session (person_required, at the door and in runTermsAction) "
    + "and writes only their own terms_acceptances row, keyed by auth.userId, never a company's"],
  ["workspace:list_connections", "seeds its OWN workspace's provider stubs on read; the rows are fixed "
    + "status placeholders, scoped to the identity-derived workspaceId, and "
    + "`unique (workspace_id, provider)` makes the read-then-insert idempotent at the database"],
]);

/**
 * Doors with no user at all, authenticated by something other than a user
 * gate. Each must show its proof in its own source, or the exemption is void.
 */
const SIGNED_DOORS = new Map([
  ["stripe-webhook", {
    why: "no user: the Stripe signature is the authentication; every write is a callback runStripeWebhook "
      + "makes only after verifying it (held behaviourally by stripe-webhook.test.mjs)",
    proof: /runStripeWebhook\(\{\s*rawBody,\s*signatureHeader,\s*secret,/,
  }],
]);

/**
 * MEASURED, NOT FIXED (SEC-23 remediation, 2026-11-13): units that write and
 * whose only gate is one a member passes. Listed by `file:action` so the list
 * can only shrink, and so a NEW one is red. Each is a finding for the founder:
 * either a member is meant to do this (then it moves to NO_GATE with the
 * reason), or it needs an owner gate.
 */
const KNOWN_MEMBER_WRITES = new Set([
  /* case_list is gated by requireScope("case:read") only — every member
   * passes — and caseList (_shared/support-cases-edge.ts) calls markDenied,
   * which moves a case draft whose approval was denied to `denied`. The write
   * only reconciles a decision the owner already made, but it IS a member's
   * read changing rows. Founder: keep it (move to NO_GATE with that reason)
   * or move the reconcile out of the read. */
  "workspace:case_list",
]);

const key = (u) => u.actions.map((a) => `${u.file}:${a}`);
const exempt = (u) => key(u).every((k) => NO_GATE.has(k)) || SIGNED_DOORS.has(u.file);
const known = (u) => key(u).every((k) => KNOWN_MEMBER_WRITES.has(k));

/** Units that write before (or without) any member-refusing gate. */
function violations(units) {
  const out = [];
  for (const u of units) {
    if (exempt(u)) continue;
    const c = firstConsequence(u.body);
    if (c < 0) continue;
    const g = u.body.search(STRONG_GATE);
    if (g < 0 || g > c) out.push(`${u.file}: ${u.actions.join(" || ")} (${g < 0 ? "no member-refusing gate" : "gate after the first write"})`);
  }
  return [...new Set(out)];
}

const find = (action) => HANDLERS.find((h) => h.actions.includes(action));
const unitOf = (file, action) => UNITS.find((u) => u.file === file && u.actions.includes(action));

describe("the analyzer sees every entrypoint of the live plane", () => {
  it("covers all eight function entrypoints, not only workspace", () => {
    assert.deepEqual(ENTRYPOINTS, ["answer", "billing", "health", "notify", "report", "stripe-webhook", "verify", "workspace"],
      "the set of entrypoints changed — a new one must be covered here, not skipped");
    for (const n of ENTRYPOINTS) {
      assert.ok(FILES[n].serve >= 0, `${n}/index.ts has no Deno.serve( (or the function it serves) — this analyzer reads nothing there`);
      assert.ok(FILES[n].units.length >= 1, `${n} produced no unit`);
    }
  });

  it("finds a plausible number of top-level workspace handlers", () => {
    assert.ok(HANDLERS.length >= 50, `only ${HANDLERS.length} handlers found — the scan is broken`);
  });

  it("every action name in workspace/index.ts is claimed by a recognised dispatch head", () => {
    const unclaimed = [...ACTION_NAMES].filter((a) => !HEAD_ACTIONS.has(a)).sort();
    assert.deepEqual(unclaimed, [],
      "these action names belong to no head this analyzer can parse — widen the head matcher, do not drop the name");
    assert.equal(HEAD_ACTIONS.size, ACTION_NAMES.size);
  });

  it("and it is reading the plane that serves traffic", () => {
    assert.ok(SRC.includes("Deno.serve"), "this is not the deployed handler");
    assert.equal(/\biam\(/.test(CODE), false,
      "the live plane does not call iam(); if it now does, this analyzer's gate regex is stale");
  });

  it("comments are blanked, so prose cannot read as code", () => {
    assert.equal(CODE.length, SRC.length, "offsets shifted — the analyzer would mis-attribute bodies");
    assert.ok(SRC.includes("requireOwner"), "HARNESS: the source lost its gates entirely");
  });

  it("workspace's prelude holds no member-refusing gate, so its units are its head bodies", () => {
    assert.equal(STRONG_GATE.test(FILES.workspace.prelude), false,
      "a strong gate in workspace's prelude would be credited to every handler — check it applies to all of them");
  });

  it("HARNESS — a multi-line dispatch head is recognised as one head", () => {
    const cx = find("sync_gmail_cases");
    assert.ok(cx, "the five-way CX dispatch is not recognised as a handler");
    assert.deepEqual(cx.actions, ["sync_gmail_cases", "approve_case_reply", "send_case_reply", "spawn_case_mission", "close_case"]);
  });

  it("HARNESS — the helper scan finds writers and calls them writers", () => {
    assert.ok(DEFS.length > 200, `only ${DEFS.length} function definitions parsed — the scan is broken`);
    for (const w of ["forgetSubscription", "writeVerdict"].filter((n) => DEFS.some((d) => d.name === n))) {
      assert.ok(WRITERS.has(w), `${w} writes but is not counted as a writer`);
    }
    assert.ok(WRITERS.size >= 20, `only ${WRITERS.size} writing helpers found`);
  });
});

describe("a read RPC on the list really only reads", () => {
  for (const [name, why] of READ_RPCS) {
    it(`${name}: ${why}`, () => {
      const def = latestFunctionDefinition(ROOT, name);
      assert.ok(def, `${name} is not defined by any migration`);
      assert.doesNotMatch(def.body.replace(/--[^\n]*/g, ""), /\b(insert\s+into|update\s+public\.|delete\s+from|truncate|perform)\b/i,
        `${name} writes — it may not be listed as a read`);
    });
  }
});

describe("every unit that writes or spends reaches a member-refusing gate first (all entrypoints)", () => {
  it("no new violation — requireScope alone, an rpc, or a writing helper do not slip past", () => {
    const fresh = violations(UNITS).filter((v) => {
      const [file, rest] = v.split(": ");
      const actions = rest.replace(/ \(.*$/, "").split(" || ");
      return !actions.every((a) => KNOWN_MEMBER_WRITES.has(`${file}:${a}`));
    });
    assert.deepEqual(fresh, [],
      "these units write (directly, by RPC, or through a helper) with no requireOwner / requireOwnerMutation / "
      + "requireMachineCredential / isWorkspaceOwner before it — requireScope passes every member");
  });

  it("the known-member-writes ledger lists only units that still violate (it can only shrink)", () => {
    const now = new Set(violations(UNITS).flatMap((v) => {
      const [file, rest] = v.split(": ");
      return rest.replace(/ \(.*$/, "").split(" || ").map((a) => `${file}:${a}`);
    }));
    const stale = [...KNOWN_MEMBER_WRITES].filter((k) => !now.has(k));
    assert.deepEqual(stale, [], "these are fixed — delete them from KNOWN_MEMBER_WRITES");
  });

  it("every exemption names a unit this analyzer actually enumerates", () => {
    const keys = new Set(UNITS.flatMap(key));
    assert.deepEqual([...NO_GATE.keys()].filter((k) => !keys.has(k)), []);
  });

  it("company_state re-enters the handler only as its two reads", () => {
    const u = unitOf("workspace", "company_state");
    assert.ok(u, "company_state is gone — drop its exemption");
    const asked = [...u.head.matchAll(/askSelf\(\s*"([a-z_]+)"\s*\)/g)].map((m) => m[1]).sort();
    assert.deepEqual(asked, ["connection_health", "os"]);
    assert.equal((u.head.match(/\baskSelf\(/g) || []).length, 2, "askSelf is called with something other than a literal read");
  });

  it("every signed door shows its proof in its own source", () => {
    for (const [file, { proof }] of SIGNED_DOORS) {
      assert.match(FILES[file].code, proof, `${file} is exempt as a signed door but no longer shows the signature check`);
    }
  });
});

describe("HARNESS — the detectors fire, so the rule above is not vacuous", () => {
  it("a direct writer, an rpc writer and a helper writer are each consequential", () => {
    assert.ok(firstConsequence(find("hire_agent").body) >= 0, "hire_agent reads as harmless");
    const claim = unitOf("report", "claim");
    assert.ok(claim && writingRpcAt(claim.head) >= 0, "report claim's sr.rpc(claim_mission_first) is not a write");
    const unreg = find("unregister_push");
    assert.ok(unreg && unreg.body.search(WRITE) < 0 && firstConsequence(unreg.body) >= 0,
      "unregister_push writes only through forgetSubscription(sr, …) and must still read as a writer");
  });

  it("a pure read is not consequential", () => {
    assert.equal(firstConsequence(find("connection_health").body), -1, "a pure read reads as consequential");
  });

  it("requireScope alone is not a gate; requireOwnerMutation is", () => {
    assert.equal(STRONG_GATE.test('const s = requireScope(auth, "mission:enqueue");'), false);
    assert.equal(STRONG_GATE.test('const i = requireOwnerMutation(auth, "x", workspace);'), true);
  });

  it("the plants the audit made go red: an ungated sr.rpc write, and requireScope-then-update", () => {
    const plant = (head) => ({ file: "workspace", actions: ["planted"], body: head });
    const rpc = plant('if (action === "planted") {\n      await sr.rpc("close_mission", { p_id: 1 });\n      return json({ ok: true });\n    }\n');
    const scoped = plant('if (action === "planted") {\n      const s = requireScope(auth, "mission:enqueue");\n      if (!s.ok) return json({}, 403);\n'
      + '      await sr.from("missions").update({ status: "cancelled" }).eq("id", 1);\n    }\n');
    const helper = plant('if (action === "planted") {\n      await forgetSubscription(sr, workspaceId, "x");\n    }\n');
    const gated = plant('if (action === "planted") {\n      const iam = requireOwnerMutation(auth, "planted", workspace);\n'
      + '      if (!iam.ok) return json({}, 403);\n      await sr.rpc("close_mission", {});\n    }\n');
    assert.equal(violations([rpc]).length, 1, "an ungated sr.rpc write reads as fine");
    assert.equal(violations([scoped]).length, 1, "requireScope-then-update reads as gated");
    assert.equal(violations([helper]).length, 1, "a write through a helper that takes sr reads as fine");
    assert.equal(violations([gated]).length, 0, "CONTROL: an owner-gated rpc write is flagged");
  });
});
