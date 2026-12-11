/**
 * BASE44-ONLY HISTORICAL GUARD — NOT A GUARD OVER THE LIVE PLANE.
 * (security audit 2026-11-13, SEC-23 remainder)
 *
 * Everything below reads `base44/functions/workspace/entry.js` and
 * `base44/shared/access.js`: the plane the product LEFT. Production traffic
 * is served by `supabase/functions/*`, which this file never opens. A green
 * run here says nothing about who may call what on the live plane.
 *
 * The live-plane guards are:
 *   · supabase/test/every-mutating-action-on-this-plane-reaches-a-gate.test.mjs
 *     — this file's enumeration, rebuilt for all eight live entrypoints, with
 *     stricter rules (rpc writes count, `requireScope` alone is not a gate,
 *     writers through helpers are followed) and the audit's plants re-made;
 *   · supabase/test/every-dispatched-action-declares-one-gate.test.mjs
 *     — every workspace action is declared under one gate and an undeclared
 *     one is refused (SEC-24).
 * Re-pointing THIS file at supabase would only duplicate the first of those,
 * with a weaker analyzer, so it was not done.
 *
 * Why it is kept rather than deleted: the base44 code is still in the tree
 * and still has a deploy script (`npm run deploy:base44-legacy`). While that
 * is true, this is the only guard over that code. Delete it together with
 * base44/, not before.
 *
 * Original header follows.
 *
 * ---
 *
 * The invariant that would have caught it: EVERY action handler in
 * `functions/workspace` reaches `iam()`, and every one that writes reaches it
 * BEFORE the write.
 *
 * `set_founder_priorities` shipped with `isMember(ws, email)` and no permission
 * check at all. It was not a typo in a rare branch — it was the one mutating
 * action out of forty-five that nothing asserted anything about. A per-handler
 * fix repairs the instance; only an enumeration repairs the class. So the list
 * of handlers here is DERIVED from the source (the technique
 * `service-account-door.test.js` already uses for the machine allowlist) rather
 * than transcribed, and the exceptions are named one by one with a reason each.
 *
 * Scope of the derivation, stated so it is not mistaken for more than it is:
 *
 *   - "reaches iam()" is a source-level fact. These handlers are Deno functions
 *     and are never executed by the node suite; nothing here proves the deployed
 *     runtime behaves this way. The behavioural half below re-runs the composed
 *     gate against the REAL `access.js`, with the permission string extracted
 *     from the handler source so the two halves cannot drift apart.
 *   - "writes" means a direct `sr.entities.X.create/update/delete(` call inside
 *     the handler block. Handlers that write through an imported helper
 *     (`spawnFounderChain`, `executeHireTransaction`, …) are NOT counted as
 *     writers here — they are covered by the stronger universal rule that every
 *     handler, writer or not, must reach `iam()`.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  can,
  decide,
  sessionPrincipal,
  serviceAccountPrincipal,
  isWorkspaceMember,
} from "../base44/shared/access.js";
import { MACHINE_ALLOWED_ACTIONS } from "../base44/shared/service-token.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WORKSPACE_SRC = readFileSync(join(ROOT, "base44/functions/workspace/entry.js"), "utf8");

/* ── the analyzer ───────────────────────────────────────────────────────── *
 *
 * Top-level dispatch only: four-space indentation is what distinguishes a
 * handler from a nested branch such as `if (action === "brief")` INSIDE the
 * `os` handler. Nested branches are checked separately below, so a future
 * sub-dispatch cannot become a place to hide an ungated action.
 */
const HEAD = /^ {4}if \(action === "[a-z_]+"(?: \|\| action === "[a-z_]+")*\) \{$/gm;
const WRITE = /entities\.\w+[?]?\.(create|update|delete)\(/g;

/**
 * Blank out comments, keeping every byte offset.
 *
 * THE ANALYZER USED TO READ PROSE AS CODE, and it cost this file its own point.
 * `complete_device_pair` writes a Workspace row and calls no `iam()` at all —
 * so it should have failed "no handler skips iam() without an exemption" the
 * day it landed. It passed, because 8 kB below the handler a comment in the
 * machine-door preamble contains the characters `iam()` while explaining that
 * `iam()` has not run yet. `reachesIam` was true on the strength of a sentence.
 *
 * The same sentence then made the SECOND guard fire — the write came before the
 * comment, so `writesBeforeIam` was true — which is how a guard that had been
 * defeated announced itself as a different failure entirely.
 *
 * Blanking rather than deleting: every index this file reports (`start`,
 * `iamIndex`, write offsets) stays an index into the real source, so a failure
 * message still points at the real line.
 */
export function stripComments(source) {
  return sanitize(source, { strings: false });
}

/**
 * Blank comments — and optionally string bodies — keeping every byte offset.
 *
 * One pass, tracking what it is inside, because the alternatives all get one
 * case wrong: a `//` inside a string, a quote inside a comment, an escaped
 * quote inside a string.
 */
function sanitize(source, { strings = true } = {}) {
  const out = source.split("");
  const blank = (i) => { if (out[i] !== "\n") out[i] = " "; };
  let mode = null;          // null | "line" | "block" | "'" | '"' | "`"
  for (let i = 0; i < source.length; i += 1) {
    const c = source[i];
    const next = source[i + 1];
    if (mode === null) {
      if (c === "/" && next === "/") { mode = "line"; blank(i); blank(i + 1); i += 1; continue; }
      if (c === "/" && next === "*") { mode = "block"; blank(i); blank(i + 1); i += 1; continue; }
      if (strings && (c === "'" || c === '"' || c === "`")) { mode = c; continue; }
      continue;
    }
    if (mode === "line") { if (c === "\n") mode = null; else blank(i); continue; }
    if (mode === "block") {
      blank(i);
      if (c === "*" && next === "/") { blank(i + 1); mode = null; i += 1; }
      continue;
    }
    // inside a string literal
    if (c === "\\") { blank(i); blank(i + 1); i += 1; continue; }
    if (c === mode) { mode = null; continue; }
    blank(i);
  }
  return out.join("");
}

/**
 * The end of a handler is its closing brace, not the start of the next one.
 *
 * Reading "until the next `if (action === …)`" swept everything between two
 * handlers into the first — `complete_device_pair` was credited with the
 * machine door's `ServiceAccountToken.update(` and with an `iam()` that belongs
 * to nothing. Every claim this file makes about a handler is only as tight as
 * this boundary.
 */
function endOfBlock(scan, headIndex) {
  let depth = 0;
  for (let i = scan.indexOf("{", headIndex); i < scan.length && i > -1; i += 1) {
    if (scan[i] === "{") depth += 1;
    else if (scan[i] === "}") { depth -= 1; if (depth === 0) return i + 1; }
  }
  return scan.length;
}

export function analyze(rawSource) {
  const scan = sanitize(rawSource);            // no comments, no string bodies
  const prose = stripComments(rawSource);      // no comments, strings intact
  /* Heads are found in `prose` — the action name IS a string literal, so `scan`
   * has blanked the one thing the pattern matches on. Both sanitizers preserve
   * length, so an index from either is an index into all three. */
  const heads = [...prose.matchAll(new RegExp(HEAD.source, "gm"))];
  return heads.map((m) => {
    const start = m.index;
    const end = endOfBlock(scan, start);
    const body = prose.slice(start, end);
    const code = scan.slice(start, end);
    const iamIndex = code.search(/\biam\(/);
    const writes = [...code.matchAll(new RegExp(WRITE.source, "g"))]
      .map((w) => ({ call: w[0], index: w.index }));
    const permissions = [...body.matchAll(/\biam\("([a-z_:]+)"/g)].map((p) => p[1]);
    return {
      names: [...m[0].matchAll(/"([a-z_]+)"/g)].map((x) => x[1]),
      body,
      start,
      reachesIam: iamIndex >= 0,
      iamIndex,
      permissions,
      writes,
      writesBeforeIam: iamIndex >= 0 && writes.length > 0 && writes[0].index < iamIndex,
    };
  });
}

const BLOCKS = analyze(WORKSPACE_SRC);
const byAction = (name) => BLOCKS.find((b) => b.names.includes(name));

/**
 * The ONLY actions permitted to reach no permission check, each with the reason
 * it is not a hole. An entry here is a claim that must stay true; the tests
 * below re-check the claim rather than trusting the list.
 */
const NO_PERMISSION_CHECK = Object.freeze({
  ensure: "No workspace_id in the request and no target row: it enumerates the "
    + "caller's OWN memberships and returns the first. `decide()` has no workspace "
    + "to decide against and fails closed with `no_workspace_context`, so a check "
    + "here could only ever refuse everyone. Self-filtered by isMember.",
  list: "Same as `ensure` — an un-scoped listing of the caller's own memberships, "
    + "filtered by isMember. There is no workspace context to authorize against.",
  create: "Creates a NEW workspace with the caller as owner_email. There is no "
    + "existing tenant whose matrix could be consulted; the row does not exist "
    + "until this call makes it. Bounded below: it must never update an existing "
    + "row and must name the caller as owner.",
  complete_device_pair: "The redeem half of device pairing, and the one action with "
    + "no session by construction: the CLI on the founder's machine has no browser "
    + "cookie, which is the entire reason pairing exists. The capability IS the "
    + "one-time exchange_token — `decide()` has no principal to decide about and "
    + "would fail closed on every caller including the legitimate one. Authorization "
    + "here is possession of a secret whose digest the row already holds, compared in "
    + "constant time, on a pair that has not expired and has not been used. Bounded "
    + "below: it may only touch the Workspace row the pair names, it must verify the "
    + "digest before it writes, and it must consume the pair in the same call so the "
    + "token is single-use.",
});

/* ── the invariant ──────────────────────────────────────────────────────── */

describe("[base44 only — retired plane] every action in base44/functions/workspace reaches the permission check", () => {
  it("derives a plausible handler set from the source at all", () => {
    // A parser that silently matches nothing turns every assertion below into a
    // vacuous pass. Fail loudly instead.
    assert.ok(BLOCKS.length >= 45, `expected the full dispatch, saw ${BLOCKS.length} handlers`);
    for (const name of ["set_founder_priorities", "invite", "assign_role", "ops_snapshot"]) {
      assert.ok(byAction(name), `handler enumeration missed ${name}`);
    }
  });

  it("no handler skips iam() without an explicit, reasoned exemption", () => {
    const skipped = BLOCKS.filter((b) => !b.reachesIam).flatMap((b) => b.names);
    for (const name of skipped) {
      assert.ok(
        Object.prototype.hasOwnProperty.call(NO_PERMISSION_CHECK, name),
        `action "${name}" performs no permission check and is not in NO_PERMISSION_CHECK. `
        + "Add the iam() gate, or add the action with the reason it needs none.",
      );
      assert.ok(NO_PERMISSION_CHECK[name].length > 40, `${name}'s exemption needs a real reason`);
    }
    // `set_founder_priorities` is the reason this file exists. Name it, so the
    // regression reads as itself and not as an anonymous count.
    assert.ok(
      !skipped.includes("set_founder_priorities"),
      "set_founder_priorities must reach iam() — it writes standing founder direction "
      + "that shared/os-brief.js feeds to the Super Agent",
    );
  });

  it("no exemption is stale — every exempted action still exists", () => {
    for (const name of Object.keys(NO_PERMISSION_CHECK)) {
      const block = byAction(name);
      assert.ok(block, `${name} is exempted but no longer implemented — drop the exemption`);
      assert.equal(block.reachesIam, false,
        `${name} now checks a permission; remove it from NO_PERMISSION_CHECK so the `
        + "exemption list keeps meaning what it says");
    }
  });

  it("an exempted action may not write — except the two whose exemptions are bounded", () => {
    const WRITERS = new Set(["create", "complete_device_pair"]);
    for (const name of Object.keys(NO_PERMISSION_CHECK)) {
      const block = byAction(name);
      if (WRITERS.has(name)) continue;
      assert.deepEqual(
        block.writes.map((w) => w.call), [],
        `${name} is exempted from the permission check and must therefore be read-only`,
      );
    }
    const create = byAction("create");
    // The bound on the one writing exemption: it creates, never updates, and the
    // creator is the owner. That is what makes "no tenant to check" true.
    assert.deepEqual(
      create.writes.map((w) => w.call), ["entities.Workspace.create("],
      "`create` may only create the workspace row — an update would mean an existing tenant",
    );
    assert.match(create.body, /owner_email: email/,
      "`create` must name the caller as owner, or it is writing into someone else's tenant");
  });

  /* The bound on the second writing exemption, asserted rather than trusted.
   * `complete_device_pair` mints a CLI token — the credential a machine uses to
   * claim missions — so "it has no session, therefore no check" is only safe
   * while all four of these hold. */
  it("`complete_device_pair`'s exemption is bounded by the four facts that make it safe", () => {
    const b = byAction("complete_device_pair");

    // 1. One row, named by the pair. Never a create, never a delete, never a
    //    second entity — so there is no tenant to cross.
    assert.deepEqual(
      [...new Set(b.writes.map((w) => w.call))], ["entities.Workspace.update("],
      "the redeem may only update the Workspace row the pair names",
    );
    assert.match(b.body, /Workspace\.update\(ws\.id/,
      "the write must target the row the pair resolved to, not an id from the request");

    // 2. The digest is verified BEFORE the first write. This is the same
    //    ordering the rest of the file asserts against iam(); here the secret
    //    comparison is what stands in for it.
    const verified = b.body.search(/timingSafeEqual\w*\(/);
    assert.ok(verified > -1, "the exchange token must be compared in constant time");
    assert.ok(
      verified < b.writes[0].index,
      "the redeem writes before it verifies the exchange token",
    );

    // 3. The pair the caller names must be the pair the row holds, and it must
    //    still be live. Possession of a stale or foreign pair id is not a
    //    capability.
    assert.match(b.body, /device_pair_id \|\| ""\) !== pair_id/);
    assert.match(b.body, /devicePairIsActive\(ws\)/);

    // 4. Single use: the same call that mints must consume, or the exchange
    //    token is a replayable credential.
    assert.match(b.body, /device_pair_status: "consumed"/);
    assert.match(b.body, /device_pair_secret_hash: null/);
  });

  it("every writing handler checks the permission BEFORE it writes", () => {
    const late = BLOCKS.filter((b) => b.writesBeforeIam).flatMap((b) => b.names);
    assert.deepEqual(late, [],
      `these handlers write before they authorize: ${late.join(", ")}`);
  });

  it("a nested action branch cannot hide inside an ungated handler", () => {
    // `if (action === "brief")` lives inside the `os` handler. Any such nested
    // branch inherits its parent's gate, so the parent must have one.
    const topLevel = new Set(BLOCKS.flatMap((b) => b.names));
    const every = [...WORKSPACE_SRC.matchAll(/action === "([a-z_]+)"/g)];
    for (const m of every) {
      const owner = [...BLOCKS].reverse().find((b) => b.start <= m.index);
      const name = m[1];
      if (topLevel.has(name) && owner?.names.includes(name)) continue; // its own head
      assert.ok(owner, `action branch "${name}" sits outside every handler block`);
      assert.ok(
        owner.reachesIam || Object.prototype.hasOwnProperty.call(NO_PERMISSION_CHECK, owner.names[0]),
        `nested branch "${name}" lives in ungated handler "${owner.names.join("|")}"`,
      );
    }
  });

  it("set_founder_priorities gates on mission:enqueue and refuses by returning forbidden()", () => {
    const block = byAction("set_founder_priorities");
    assert.deepEqual(block.permissions, ["mission:enqueue"],
      "founder direction is gated at the same cell as founder_instruct / create_objective");
    assert.match(block.body, /if \(!iam\("mission:enqueue", ws\)\) return forbidden\(\);/);
    assert.ok(block.writes.length > 0 && block.iamIndex < block.writes[0].index,
      "the gate must precede the Workspace.update");
    // Membership alone was the whole gate before. It stays, ANDed with the role.
    assert.match(block.body, /!isMember\(ws, email\)/, "the row ACL must still be the first door");
  });

  it("the founder-direction actions agree on one permission", () => {
    for (const name of ["set_founder_priorities", "founder_instruct", "create_objective", "cancel_objective", "clarify_objective"]) {
      assert.ok(byAction(name).permissions.includes("mission:enqueue"),
        `${name} steers the company and must sit at the same cell as its neighbours`);
    }
  });

  it("writing founder direction stays closed to every machine principal", () => {
    // Belt and braces with service-account-door.test.js: the action is off the
    // machine allowlist, so the gate below is not the only thing standing there.
    assert.ok(!MACHINE_ALLOWED_ACTIONS.includes("set_founder_priorities"));
  });
});

/* ── the analyzer has teeth ─────────────────────────────────────────────── *
 *
 * A guard that has never refused anything is a guard on paper. These run the
 * same analyzer over synthetic source containing the exact mistakes it exists
 * to catch, so the proof lives in the suite instead of in a commit message.
 */

const SYNTHETIC_HEALTHY = `
    if (action === "healthy_write") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      if (!iam("mission:enqueue", ws)) return forbidden();
      const updated = await sr.entities.Workspace.update(ws.id, { thing: 1 });
      return Response.json({ ok: true });
    }
`;

const SYNTHETIC_UNGATED = `
    if (action === "sneaky_write") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      if (!ws || !isMember(ws, email)) {
        return Response.json({ error: "workspace not found" }, { status: 404 });
      }
      const updated = await sr.entities.Workspace.update(ws.id, { steering: body.steering });
      return Response.json({ ok: true });
    }
`;

const SYNTHETIC_LATE_GATE = `
    if (action === "late_gate") {
      const ws = await sr.entities.Workspace.get(body.workspace_id).catch(() => null);
      const updated = await sr.entities.Workspace.update(ws.id, { steering: body.steering });
      if (!iam("mission:enqueue", ws)) return forbidden();
      return Response.json({ ok: true });
    }
`;

describe("[base44 only — retired plane] the enumeration guard catches the mistake it exists to catch", () => {
  it("flags a new mutating handler that never reaches iam()", () => {
    const [block] = analyze(SYNTHETIC_UNGATED);
    assert.deepEqual(block.names, ["sneaky_write"]);
    assert.equal(block.reachesIam, false, "an ungated handler must be visible to the analyzer");
    assert.equal(block.writes.length, 1, "…and its write must be seen");
    // And the invariant, applied to it, fails — with a message that names it.
    assert.throws(
      () => assert.ok(
        block.reachesIam || Object.prototype.hasOwnProperty.call(NO_PERMISSION_CHECK, block.names[0]),
        `action "${block.names[0]}" performs no permission check and is not in NO_PERMISSION_CHECK.`,
      ),
      /sneaky_write/,
    );
  });

  it("flags a handler that authorizes only after it has already written", () => {
    const [block] = analyze(SYNTHETIC_LATE_GATE);
    assert.equal(block.reachesIam, true, "a late gate is still a gate — presence is not enough");
    assert.equal(block.writesBeforeIam, true, "the ordering must be what fails");
  });

  it("does not flag a correctly gated handler", () => {
    const [block] = analyze(SYNTHETIC_HEALTHY);
    assert.equal(block.reachesIam, true);
    assert.equal(block.writesBeforeIam, false);
    assert.deepEqual(block.permissions, ["mission:enqueue"]);
  });

  it("sees a handler appended to the real source, not just a standalone snippet", () => {
    // The analyzer is run over WORKSPACE_SRC in production; prove it still finds
    // an ungated handler when that handler is buried in the real file's noise.
    const spiked = WORKSPACE_SRC.replace(
      '    if (action === "ops_snapshot") {',
      `${SYNTHETIC_UNGATED}\n    if (action === "ops_snapshot") {`,
    );
    const spikedBlocks = analyze(spiked);
    const sneaky = spikedBlocks.find((b) => b.names.includes("sneaky_write"));
    assert.ok(sneaky, "a handler added to the real file must be enumerated");
    assert.equal(sneaky.reachesIam, false);
    assert.equal(
      spikedBlocks.filter((b) => !b.reachesIam).flatMap((b) => b.names).includes("sneaky_write"),
      true,
      "and must land in the set the invariant refuses",
    );
  });
});

/* ── behavioural: who may actually write founder direction ──────────────── *
 *
 * The permission string is EXTRACTED from the handler source rather than
 * retyped, so deleting or weakening the gate in `entry.js` changes what these
 * tests run. The distinguishing observable is the status code: with the gate
 * present an auditor gets 403; with it removed the same call returns 200 and
 * the Workspace row is written.
 */

const PRIORITIES_PERMISSION = byAction("set_founder_priorities").permissions[0] ?? null;

const OWNER = "founder@acme.test";
const TEAMMATE = "dev@acme.test";
const AUDITOR = "auditor@acme.test";
const STRANGER = "eve@evil.test";
const RIVAL_OWNER = "founder@rival.test";

function acme(extra = {}) {
  return {
    id: "ws-acme",
    owner_email: OWNER,
    member_emails: [OWNER, TEAMMATE, AUDITOR],
    acl_epoch: 2,
    role_assignments: [{ email: AUDITOR, role: "auditor" }],
    ...extra,
  };
}

const rival = () => ({
  id: "ws-rival",
  owner_email: RIVAL_OWNER,
  member_emails: [RIVAL_OWNER],
  acl_epoch: 1,
});

/**
 * `set_founder_priorities`, transcribed from the handler: the 404 row-ACL door,
 * then the role gate, then the write. `PRIORITIES_PERMISSION === null` is the
 * broken shape — the handler as it was before this lane — and reproduces its
 * behaviour exactly, which is what makes the 200/403 difference the observable.
 */
function prioritiesGate(user, ws) {
  if (!ws || !isWorkspaceMember(ws, user.email)) return 404;
  if (PRIORITIES_PERMISSION === null) return 200;
  if (user.role === "admin") return 200; // platform staff bypass, unchanged
  return can(sessionPrincipal(user, ws), PRIORITIES_PERMISSION, { workspace: ws }) ? 200 : 403;
}

describe("[base44 only — retired plane] set_founder_priorities — who may steer the company", () => {
  it("the gate under test is the one the handler actually contains", () => {
    assert.equal(PRIORITIES_PERMISSION, "mission:enqueue",
      "extracted from entry.js — if this is null the handler has no permission check");
  });

  it("an auditor is refused — read-only means it cannot write direction either", () => {
    const ws = acme();
    assert.equal(prioritiesGate({ email: AUDITOR }, ws), 403);
    const verdict = decide(sessionPrincipal({ email: AUDITOR }, ws), PRIORITIES_PERMISSION, { workspace: ws });
    assert.equal(verdict.role, "auditor");
    assert.equal(verdict.cell, "N");
    assert.equal(verdict.reason, "denied_by_matrix");
  });

  it("a non-member is refused, and told nothing about the workspace", () => {
    const ws = acme();
    assert.equal(prioritiesGate({ email: STRANGER }, ws), 404, "404, not 403 — existence is not confirmed");
    assert.equal(
      decide(sessionPrincipal({ email: STRANGER }, ws), PRIORITIES_PERMISSION, { workspace: ws }).reason,
      "no_role_in_workspace",
    );
  });

  it("a member of workspace A is refused on workspace B", () => {
    const a = acme();
    const b = rival();
    assert.equal(prioritiesGate({ email: TEAMMATE }, b), 404, "a role in A is nothing in B");
    assert.equal(prioritiesGate({ email: OWNER }, b), 404, "not even A's owner");
    // …and the principal itself is tenant-pinned, so even a leaked one is refused.
    const pinnedToA = sessionPrincipal({ email: OWNER }, a);
    assert.equal(pinnedToA.workspace_id, a.id);
    assert.equal(
      decide(pinnedToA, PRIORITIES_PERMISSION, { workspace: b }).reason,
      "cross_tenant_principal",
    );
    // B's own owner is unaffected by any of this.
    assert.equal(prioritiesGate({ email: RIVAL_OWNER }, b), 200);
  });

  it("an explicitly assigned Member is refused — the cell is policy-gated", () => {
    const ws = acme({ role_assignments: [{ email: TEAMMATE, role: "member" }] });
    assert.equal(prioritiesGate({ email: TEAMMATE }, ws), 403);
    assert.equal(
      decide(sessionPrincipal({ email: TEAMMATE }, ws), PRIORITIES_PERMISSION, { workspace: ws }).reason,
      "policy_gated_not_implemented",
    );
  });

  it("POSITIVE CONTROL — the roles that should still succeed, do", () => {
    // Without this the suite could be pinning "nothing works".
    const ws = acme();
    assert.equal(prioritiesGate({ email: OWNER }, ws), 200, "the founder");
    assert.equal(prioritiesGate({ email: TEAMMATE }, ws), 200, "legacy unassigned member → operator");
    const withAdmin = acme({ role_assignments: [{ email: TEAMMATE, role: "admin" }] });
    assert.equal(prioritiesGate({ email: TEAMMATE }, withAdmin), 200, "admin");
    const withOperator = acme({ role_assignments: [{ email: TEAMMATE, role: "operator" }] });
    assert.equal(prioritiesGate({ email: TEAMMATE }, withOperator), 200, "operator");
    // Platform staff keep the documented §2 bypass of the tenant matrix — but
    // only past the ROLE gate. The row ACL still runs first, so staff who are
    // not on the workspace get the same 404 as anyone else.
    const staff = { email: "staff@sessiontwin.ai", role: "admin" };
    assert.equal(prioritiesGate(staff, ws), 404, "the row ACL is not bypassed");
    const staffOnRow = acme({
      member_emails: [OWNER, TEAMMATE, AUDITOR, staff.email],
      role_assignments: [{ email: AUDITOR, role: "auditor" }, { email: staff.email, role: "auditor" }],
    });
    assert.equal(prioritiesGate(staff, staffOnRow), 200, "…and then the matrix is bypassed");
    assert.equal(prioritiesGate({ email: staff.email }, staffOnRow), 403,
      "the bypass is the platform role, not the address");
  });

  it("a revoked teammate loses it the moment acl_epoch moves", () => {
    const after = acme({ member_emails: [OWNER, AUDITOR], acl_epoch: 3 });
    assert.equal(prioritiesGate({ email: TEAMMATE }, after), 404);
  });

  it("a service-account principal cannot hold this permission by default", () => {
    const ws = acme();
    // The action is off MACHINE_ALLOWED_ACTIONS, so this never runs — but if the
    // allowlist ever widened, the Super Agent's own default scopes decide.
    const machine = serviceAccountPrincipal(ws, { scopes: ["workspace:read", "mission:read"], email: OWNER });
    assert.equal(can(machine, PRIORITIES_PERMISSION, { workspace: ws }), false);
  });
});
