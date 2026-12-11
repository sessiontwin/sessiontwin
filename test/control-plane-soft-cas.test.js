/**
 * Adversarial proofs for the soft-CAS closures in control-store.js.
 *
 * Each "CLOSED" test first *reproduces* the race with the pre-fix algorithm
 * against the same LWW fake, then shows the ControlStore path surviving the
 * identical interleaving. Each "still OPEN" test pins the honest limit so the
 * suite fails if anyone quietly claims more than Base44 gives us.
 *
 * Companion: test/lww-concurrency-attacks.test.js (raw LWW failure modes),
 * docs/CONTROL-PLANE-MIGRATION.md (migration steps by OPEN_RACES id).
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  Base44LwwAdapter,
  OPEN_RACES,
  SOFT_CAS_FORBIDDEN_CLAIM_PHRASES,
  SOFT_CAS_PRODUCT_CLAIMS,
  concurrencyCeiling,
  createControlStore,
  mergeSetTarget,
  normalizeStringSet,
  pickDedupeWinner,
  setMergeHolds,
  softCasClaimsAreHonest,
  TERMINAL_STATUSES,
} from "../base44/shared/control-store.js";
import {
  claimTokenMatchesStored,
  digestClaimToken,
  expectedLeasePreimage,
  isClaimableByMachine,
  mintClaimToken,
} from "../base44/shared/machine-claim.js";
import {
  FREE_RUNS_PER_MONTH,
  monthKey,
  reserveMissionRun,
  usageForWorkspace,
} from "../base44/shared/billing.js";
import { canMutateMission, canReadMission } from "../base44/shared/access.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = join(ROOT, "..");
const CONTROL_PLANE_MIGRATION_DOC = join(REPO_ROOT, "docs", "CONTROL-PLANE-MIGRATION.md");
const haveMigrationDoc = existsSync(CONTROL_PLANE_MIGRATION_DOC);
const MIGRATION_DOC_SKIP = {
  skip: `docs/CONTROL-PLANE-MIGRATION.md is absent from this checkout — not measured`,
};
const SETTLE = 4; // keep the suite fast; the semantics are identical at 35ms

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * In-memory entity layer with Base44's LWW semantics: `update` merges a patch
 * over whatever is there now, with no version check and no conditional write.
 *
 * `slow(ms)` returns a second client over the same tables whose reads snapshot
 * *now* but are delivered `ms` later — i.e. a handler holding data it does not
 * yet know is stale. That is the interleaving that loses a member.
 */
function lwwStore(seed = {}) {
  const tables = {};
  for (const [name, rows] of Object.entries(seed)) {
    tables[name] = new Map(rows.map((r) => [r.id, { ...r }]));
  }
  let seq = 0;
  const writes = [];

  function entity(name, readDelayMs) {
    if (!tables[name]) tables[name] = new Map();
    const map = tables[name];
    return {
      async get(id) {
        const row = map.get(id);
        const snap = row ? { ...row } : null;
        if (readDelayMs) await sleep(readDelayMs);
        return snap;
      },
      async update(id, patch) {
        const cur = map.get(id);
        if (!cur) throw new Error("missing");
        writes.push({ name, id, patch });
        map.set(id, { ...cur, ...patch }); // last write wins
        return { ...map.get(id) };
      },
      async create(row) {
        const id = row.id || `${name.toLowerCase()}-${++seq}`;
        const rec = { created_date: new Date().toISOString(), ...row, id };
        map.set(id, rec);
        return { ...rec };
      },
      async filter(q) {
        return [...map.values()]
          .filter((r) => Object.entries(q).every(([k, v]) => r[k] === v))
          .map((r) => ({ ...r }));
      },
    };
  }

  const client = (readDelayMs) => ({
    tables,
    writes,
    rows: (name) => [...(tables[name]?.values() || [])].map((r) => ({ ...r })),
    slow: (ms) => client(ms),
    entities: new Proxy({}, { get: (_t, name) => entity(String(name), readDelayMs) }),
  });
  return client(0);
}

/** Every .js under base44/, so call-site guards cannot be dodged by moving a file. */
function base44Sources() {
  const out = [];
  (function walk(dir) {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) {
        walk(p);
      } else if (name.endsWith(".js")) {
        out.push({ path: p, rel: p.slice(ROOT.length + 1), src: readFileSync(p, "utf8") });
      }
    }
  })(join(ROOT, "base44"));
  // functions/*/shared/* are build copies of base44/shared — skip the duplicates.
  return out.filter((f) => !/functions\/[^/]+\/shared\//.test(f.rel));
}

/** Argument list of each call to `name(` in `src`, ignoring the declaration. */
function callArgLists(src, name) {
  const out = [];
  const re = new RegExp(`(?<![\\w.])${name}\\s*\\(`, "g");
  let m;
  while ((m = re.exec(src))) {
    const before = src.slice(Math.max(0, m.index - 40), m.index);
    if (/function\s+$/.test(before) || /export\s+(async\s+)?function\s+$/.test(before)) continue;
    let depth = 1;
    let i = m.index + m[0].length;
    const start = i;
    for (; i < src.length && depth > 0; i++) {
      const c = src[i];
      if (c === "(" || c === "[" || c === "{") depth++;
      else if (c === ")" || c === "]" || c === "}") depth--;
    }
    out.push({ index: m.index, args: src.slice(start, i - 1) });
  }
  return out;
}

function topLevelArgCount(argSrc) {
  if (!argSrc.trim()) return 0;
  let depth = 0;
  let n = 1;
  for (const c of argSrc) {
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (c === "," && depth === 0) n++;
  }
  return n;
}

// ---------------------------------------------------------------------------

describe("ControlStore honesty contract", () => {
  it("still refuses to claim serializable isolation", () => {
    assert.equal(concurrencyCeiling.model, "soft-CAS");
    assert.equal(concurrencyCeiling.serializable, false);
    assert.equal(createControlStore(lwwStore()).concurrencyCeiling.serializable, false);
  });

  it("every OPEN race names an interleaving, a missing primitive and a migration step", () => {
    // Floor was 5; lowered to 4 on 2026-08-09 when `stale-acl-denorm-read` was
    // genuinely CLOSED — `canReadMission` now fail-closes on a scoped mission with no
    // live workspace, which is precisely what that race's missingPrimitive demanded.
    // The guard exists to stop the list being collapsed into a summary, not to freeze
    // the count: lower it only alongside a real closure, with the evidence recorded in
    // docs/CONTROL-PLANE-MIGRATION.md (that section is retained, marked CLOSED).
    assert.ok(OPEN_RACES.length >= 4, "OPEN races must stay enumerated, not summarized");
    for (const race of OPEN_RACES) {
      assert.match(race.id, /^[a-z0-9-]+$/, `bad id ${race.id}`);
      assert.ok(race.surface.length > 5, `${race.id} needs a surface`);
      assert.ok(race.interleaving.length > 80, `${race.id} interleaving is too vague to act on`);
      assert.ok(race.missingPrimitive.length > 30, `${race.id} must name the missing primitive`);
      assert.ok(race.mitigation.length > 30, `${race.id} must say what soft-CAS does buy`);
      assert.match(race.migrationStep, /^§\d/, `${race.id} must point at a migration section`);
    }
    const ids = OPEN_RACES.map((r) => r.id);
    assert.equal(new Set(ids).size, ids.length, "duplicate OPEN race id");
  });

  it("no OPEN race is described as fixed, atomic or transactional", () => {
    for (const race of OPEN_RACES) {
      const blob = `${race.interleaving} ${race.mitigation}`.toLowerCase();
      assert.equal(/\bis atomic\b|\bserializable\b|\bfully closed\b/.test(blob), false, race.id);
    }
  });

  it("the migration doc documents every OPEN race id", haveMigrationDoc ? {} : MIGRATION_DOC_SKIP, () => {
    const text = readFileSync(CONTROL_PLANE_MIGRATION_DOC, "utf8");
    for (const race of OPEN_RACES) {
      assert.ok(text.includes(race.id), `CONTROL-PLANE-MIGRATION.md never mentions ${race.id}`);
    }
  });

  it("migration doc status does not claim soft-CAS is atomic or serializable", haveMigrationDoc ? {} : MIGRATION_DOC_SKIP, () => {
    const text = readFileSync(CONTROL_PLANE_MIGRATION_DOC, "utf8");
    const statusBlock = text.slice(0, 800);
    assert.match(statusBlock, /serializable === false|does \*\*not\*\* claim atomic/i);
    assert.equal(
      /four of the five documented races are closed by soft-CAS/i.test(statusBlock),
      false,
      "status must not overclaim soft-CAS closures",
    );
    assert.equal(/\bserializable isolation\b/i.test(statusBlock) && /soft-CAS provides serializable/i.test(statusBlock), false);
    assert.match(statusBlock, /BLOCKED-ON-PLATFORM|OPEN_RACES/);
  });
});

describe("Soft-CAS product claims honesty", () => {
  it("shipped product claims stay soft (green)", () => {
    assert.equal(SOFT_CAS_PRODUCT_CLAIMS.model, "soft-CAS");
    assert.equal(SOFT_CAS_PRODUCT_CLAIMS.serializable, false);
    assert.equal(SOFT_CAS_PRODUCT_CLAIMS.atomic_multi_entity, false);
    assert.equal(SOFT_CAS_PRODUCT_CLAIMS.atomic_transactions, false);
    assert.equal(SOFT_CAS_PRODUCT_CLAIMS.label, "soft");
    assert.equal(SOFT_CAS_PRODUCT_CLAIMS.d4_6, "BLOCKED-ON-PLATFORM");
    assert.deepEqual(
      [...SOFT_CAS_PRODUCT_CLAIMS.open_race_ids],
      OPEN_RACES.map((r) => r.id),
    );
    const verdict = softCasClaimsAreHonest(SOFT_CAS_PRODUCT_CLAIMS);
    assert.equal(verdict.ok, true, verdict.reasons?.join("; "));
  });

  it("planting atomic transactions in a claims string goes red", () => {
    const poisoned = {
      ...SOFT_CAS_PRODUCT_CLAIMS,
      summary: `${SOFT_CAS_PRODUCT_CLAIMS.summary} atomic transactions`,
    };
    const verdict = softCasClaimsAreHonest(poisoned);
    assert.equal(verdict.ok, false);
    assert.ok(
      verdict.reasons.some((r) => /atomic transactions/.test(r)),
      verdict.reasons.join("; "),
    );
  });

  it("serializable: true or atomic multi-entity flags go red", () => {
    assert.equal(
      softCasClaimsAreHonest({ ...SOFT_CAS_PRODUCT_CLAIMS, serializable: true }).ok,
      false,
    );
    assert.equal(
      softCasClaimsAreHonest({ ...SOFT_CAS_PRODUCT_CLAIMS, atomic_multi_entity: true }).ok,
      false,
    );
    assert.equal(
      softCasClaimsAreHonest({
        ...SOFT_CAS_PRODUCT_CLAIMS,
        summary: `${SOFT_CAS_PRODUCT_CLAIMS.summary} atomic multi-entity`,
      }).ok,
      false,
    );
  });

  it("forbidden claim phrases stay enumerated for the honesty gate", () => {
    assert.ok(SOFT_CAS_FORBIDDEN_CLAIM_PHRASES.includes("atomic transactions"));
    assert.ok(SOFT_CAS_FORBIDDEN_CLAIM_PHRASES.includes("atomic multi-entity"));
    assert.ok(SOFT_CAS_FORBIDDEN_CLAIM_PHRASES.includes("serializable: true"));
  });

  it("key product docs do not market soft-CAS as atomic or serializable", () => {
    const surfaces = [
      join(ROOT, "README.md"),
      join(ROOT, "docs", "CONCURRENCY-AND-CRASH.md"),
      join(REPO_ROOT, "docs", "CONTROL-PLANE-MIGRATION.md"),
    ];
    for (const path of surfaces) {
      if (!existsSync(path)) continue;
      const text = readFileSync(path, "utf8");
      assert.equal(
        /\bprovides serializable isolation\b/i.test(text),
        false,
        path,
      );
      assert.equal(
        /\bsoft-CAS is atomic\b|\bsoft-CAS provides atomic\b/i.test(text),
        false,
        path,
      );
      assert.equal(
        /\benterprise CAS\b.*\b(shipped|implemented|live)\b/i.test(text),
        false,
        path,
      );
    }
  });
});

describe("set-merge primitives", () => {
  it("mergeSetTarget is (base ∪ add) \\ remove, order-stable and deduped", () => {
    assert.deepEqual(mergeSetTarget(["o", "a"], ["b"], []), ["o", "a", "b"]);
    assert.deepEqual(mergeSetTarget(["o", "a"], ["a"], []), ["o", "a"]);
    assert.deepEqual(mergeSetTarget(["o", "a", "b"], [], ["a"]), ["o", "b"]);
    assert.deepEqual(mergeSetTarget(["o"], ["a"], ["a"]), ["o"], "remove beats add in one write");
  });

  it("setMergeHolds accepts a concurrent superset and rejects a dropped member", () => {
    assert.equal(setMergeHolds(["o", "a", "z"], ["o", "a"], []), true);
    assert.equal(setMergeHolds(["o", "z"], ["o", "a"], []), false);
    assert.equal(setMergeHolds(["o", "a"], ["o"], ["a"]), false, "resurrected removal");
  });

  it("normalizeStringSet lowercases, trims and dedupes", () => {
    assert.deepEqual(normalizeStringSet([" A@x.co ", "a@x.co", "", null, "B@x.co"]), [
      "a@x.co",
      "b@x.co",
    ]);
  });
});

// ---------------------------------------------------------------------------
// CLOSED: lost update on ACL member_emails
// ---------------------------------------------------------------------------

/** The pre-fix algorithm: write, re-read, confirm only *my own* edit landed. */
async function legacyInvite(sr, wsId, invitee) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const ws = await sr.entities.Workspace.get(wsId);
    const current = [
      ...new Set([ws.owner_email, ...(ws.member_emails || [])].map((e) => String(e).toLowerCase())),
    ];
    if (current.includes(invitee)) return { ok: true, already: true };
    await sr.entities.Workspace.update(wsId, {
      member_emails: [...current, invitee],
      acl_epoch: (Number(ws.acl_epoch) || 0) + 1,
    });
    const refreshed = await sr.entities.Workspace.get(wsId);
    if ((refreshed.member_emails || []).includes(invitee)) return { ok: true };
  }
  return { ok: false };
}

function aclFixture() {
  return lwwStore({
    Workspace: [{
      id: "ws-acl",
      owner_email: "owner@x.co",
      member_emails: ["owner@x.co"],
      acl_epoch: 0,
    }],
  });
}

const MERGE_OPTS = {
  versionField: "acl_epoch",
  seed: (fresh) => [fresh.owner_email, ...(fresh.member_emails || [])],
  extraPatch: (fresh) => ({ acl_epoch: (Number(fresh.acl_epoch) || 0) + 1 }),
};

describe("CLOSED: concurrent invites no longer drop a member (acl set merge)", () => {
  it("REPRODUCES the race: the legacy verify-my-own-edit loop loses alice", async () => {
    // alice's handler is prompt; bob's is holding a read that went stale while
    // he was busy. Both report success; alice is silently dropped.
    const sr = aclFixture();
    const results = await Promise.all([
      legacyInvite(sr, "ws-acl", "alice@x.co"),
      legacyInvite(sr.slow(20), "ws-acl", "bob@x.co"),
    ]);
    assert.deepEqual(results.map((r) => r.ok), [true, true], "both writers reported success");
    const members = (await sr.entities.Workspace.get("ws-acl")).member_emails;
    assert.equal(members.includes("bob@x.co"), true);
    assert.equal(
      members.includes("alice@x.co"),
      false,
      "the legacy loop must actually lose alice — otherwise this test proves nothing",
    );
  });

  it("casSetUnion survives the identical interleaving: both invitees present", async () => {
    const sr = aclFixture();
    const fast = createControlStore(sr, { settleMs: SETTLE });
    const slow = createControlStore(sr.slow(20), { settleMs: SETTLE });

    const [a, b] = await Promise.all([
      fast.casSetUnion("Workspace", "ws-acl", "member_emails", {
        add: ["alice@x.co"],
        maxAttempts: 12,
        ...MERGE_OPTS,
      }),
      slow.casSetUnion("Workspace", "ws-acl", "member_emails", {
        add: ["bob@x.co"],
        maxAttempts: 12,
        ...MERGE_OPTS,
      }),
    ]);
    assert.equal(a.ok, true);
    assert.equal(b.ok, true);
    const members = (await sr.entities.Workspace.get("ws-acl")).member_emails;
    assert.equal(members.includes("alice@x.co"), true, "alice survived the concurrent invite");
    assert.equal(members.includes("bob@x.co"), true);
    assert.equal(members.includes("owner@x.co"), true);
    assert.ok(
      a.attempts + b.attempts > 2,
      "at least one merge had to re-base — otherwise the interleaving was not adversarial",
    );
  });

  it("also holds when both writers are prompt (same-tick read, same-tick write)", async () => {
    const sr = aclFixture();
    const store = createControlStore(sr, { settleMs: SETTLE });
    const merge = (email) =>
      store.casSetUnion("Workspace", "ws-acl", "member_emails", {
        add: [email],
        maxAttempts: 12,
        ...MERGE_OPTS,
      });
    const [a, b] = await Promise.all([merge("alice@x.co"), merge("bob@x.co")]);
    assert.equal(a.ok && b.ok, true);
    const members = (await sr.entities.Workspace.get("ws-acl")).member_emails;
    assert.equal(members.includes("alice@x.co"), true);
    assert.equal(members.includes("bob@x.co"), true);
  });

  it("holds for a 6-writer storm (every invitee lands exactly once)", async () => {
    const sr = aclFixture();
    const store = createControlStore(sr, { settleMs: SETTLE });
    const invitees = ["a", "b", "c", "d", "e", "f"].map((c) => `${c}@x.co`);
    const results = await Promise.all(invitees.map((email) =>
      store.casSetUnion("Workspace", "ws-acl", "member_emails", {
        add: [email],
        maxAttempts: 12,
        ...MERGE_OPTS,
      })
    ));
    assert.deepEqual(results.map((r) => r.ok), results.map(() => true));
    const members = (await sr.entities.Workspace.get("ws-acl")).member_emails;
    for (const email of invitees) assert.equal(members.includes(email), true, `${email} lost`);
    assert.equal(new Set(members).size, members.length, "no duplicates");
    assert.equal(members.length, invitees.length + 1);
  });

  it("a concurrent remove of a DIFFERENT member is not clobbered by an invite", async () => {
    const sr = lwwStore({
      Workspace: [{
        id: "ws-acl",
        owner_email: "owner@x.co",
        member_emails: ["owner@x.co", "carol@x.co"],
        acl_epoch: 0,
      }],
    });
    const store = createControlStore(sr, { settleMs: SETTLE });
    const [inv, rem] = await Promise.all([
      store.casSetUnion("Workspace", "ws-acl", "member_emails", {
        add: ["dave@x.co"],
        maxAttempts: 12,
        ...MERGE_OPTS,
      }),
      createControlStore(sr.slow(15), { settleMs: SETTLE }).casSetUnion(
        "Workspace",
        "ws-acl",
        "member_emails",
        { remove: ["carol@x.co"], maxAttempts: 12, ...MERGE_OPTS },
      ),
    ]);
    assert.equal(inv.ok, true);
    assert.equal(rem.ok, true);
    const members = (await sr.entities.Workspace.get("ws-acl")).member_emails;
    assert.equal(members.includes("dave@x.co"), true, "invite survived the concurrent remove");
    assert.equal(members.includes("carol@x.co"), false, "remove survived the concurrent invite");
  });

  it("STILL OPEN: add and remove of the SAME member are unordered, not merged", () => {
    const race = OPEN_RACES.find((r) => r.id === "acl-add-remove-same-member");
    assert.ok(race, "acl-add-remove-same-member must stay listed as OPEN");
    assert.match(race.missingPrimitive, /transactional|CRDT/i);
    // The merge itself cannot decide the order: one write asks for the member,
    // the other asks against, and both are unconditional.
    assert.deepEqual(mergeSetTarget(["o"], ["x"], ["x"]), ["o"]);
    assert.deepEqual(mergeSetTarget(["o", "x"], [], []), ["o", "x"]);
  });
});

describe("CLOSED: workspace invite hot path uses the merge", () => {
  it("inviteWorkspaceMember keeps both concurrent invitees", async () => {
    const { inviteWorkspaceMember } = await import("../base44/shared/hire-agent.js");
    const sr = lwwStore({
      Workspace: [{
        id: "ws-acl",
        owner_email: "owner@x.co",
        member_emails: ["owner@x.co"],
        acl_epoch: 0,
      }],
    });
    const [a, b] = await Promise.all([
      inviteWorkspaceMember(sr, "ws-acl", "alice@x.co", { settleMs: SETTLE, maxAttempts: 12 }),
      inviteWorkspaceMember(sr.slow(20), "ws-acl", "bob@x.co", { settleMs: SETTLE, maxAttempts: 12 }),
    ]);
    assert.equal(a.already_member, false);
    assert.equal(b.already_member, false);
    const members = (await sr.entities.Workspace.get("ws-acl")).member_emails;
    assert.equal(members.includes("alice@x.co"), true);
    assert.equal(members.includes("bob@x.co"), true);
    const epoch = (await sr.entities.Workspace.get("ws-acl")).acl_epoch;
    assert.ok(epoch >= 1, "acl_epoch still bumps so the heal sweep runs");
  });
});

// ---------------------------------------------------------------------------
// CLOSED (for dispatch): duplicate mission enqueue
// ---------------------------------------------------------------------------

function queueFixture() {
  return lwwStore({ Mission: [] });
}

const queueFields = {
  workspace_id: "ws1",
  goal: "review PR 12",
  source: "cli",
  kind: "machine_queue",
  status: "running",
};

describe("CLOSED for dispatch: duplicate enqueue leaves one claimable row", () => {
  it("REPRODUCES the race: without a dedupe key both creates stay claimable", async () => {
    const sr = queueFixture();
    const store = new Base44LwwAdapter(sr, { settleMs: SETTLE });
    const a = await store.enqueue("machine_queue", queueFields);
    const b = await store.enqueue("machine_queue", queueFields);
    assert.notEqual(a.id, b.id);
    const claimable = sr.rows("Mission").filter((m) => isClaimableByMachine(m, Date.now()));
    assert.equal(claimable.length, 2, "two dispatchable rows — this is the race");
  });

  it("with a dedupe key, concurrent enqueues agree on one winner", async () => {
    const sr = queueFixture();
    const store = new Base44LwwAdapter(sr, { settleMs: SETTLE });
    const key = "gh:pr:acme/api:12:ws1";
    const [a, b] = await Promise.all([
      store.enqueue("machine_queue", queueFields, { dedupeKey: key }),
      store.enqueue("machine_queue", queueFields, { dedupeKey: key }),
    ]);
    assert.equal(a.ok, true);
    assert.equal(b.ok, true);
    assert.equal(a.id, b.id, "both callers must be handed the same mission id");
    assert.equal(a.created !== b.created, true, "exactly one caller created the winner");

    const rows = sr.rows("Mission");
    assert.equal(rows.length, 2, "Base44 has no unique index — the loser row is still durable");
    const claimable = rows.filter((m) => isClaimableByMachine(m, Date.now()));
    assert.equal(claimable.length, 1, "exactly one row stays dispatchable");
    assert.equal(claimable[0].id, a.id);

    const loser = rows.find((m) => m.id !== a.id);
    assert.equal(loser.status, "refused");
    assert.ok(TERMINAL_STATUSES.includes(loser.status));
    assert.match(loser.summary, /Superseded duplicate enqueue/);
    assert.ok(loser.summary.includes(a.id), "the loser row points at the winner");
  });

  it("a 5-way enqueue storm still leaves exactly one claimable row", async () => {
    const sr = queueFixture();
    const store = new Base44LwwAdapter(sr, { settleMs: SETTLE });
    const key = "gh:pr:acme/api:99:ws1";
    const results = await Promise.all(
      Array.from({ length: 5 }, () => store.enqueue("machine_queue", queueFields, { dedupeKey: key })),
    );
    assert.equal(new Set(results.map((r) => r.id)).size, 1, "all five agree on one winner");
    const claimable = sr.rows("Mission").filter((m) => isClaimableByMachine(m, Date.now()));
    assert.equal(claimable.length, 1);
    assert.equal(results.filter((r) => r.created).length, 1);
  });

  it("a later enqueue reuses the live winner instead of creating a second row", async () => {
    const sr = queueFixture();
    const store = new Base44LwwAdapter(sr, { settleMs: SETTLE });
    const key = "gh:pr:acme/api:7:ws1";
    const first = await store.enqueue("machine_queue", queueFields, { dedupeKey: key });
    const again = await store.enqueue("machine_queue", queueFields, { dedupeKey: key });
    assert.equal(again.created, false);
    assert.equal(again.deduped, true);
    assert.equal(again.id, first.id);
    assert.equal(sr.rows("Mission").length, 1);
  });

  it("a terminal winner does not block the next real enqueue", async () => {
    const sr = queueFixture();
    const store = new Base44LwwAdapter(sr, { settleMs: SETTLE });
    const key = "gh:pr:acme/api:8:ws1";
    const first = await store.enqueue("machine_queue", queueFields, { dedupeKey: key });
    await sr.entities.Mission.update(first.id, { status: "completed" });
    const next = await store.enqueue("machine_queue", queueFields, { dedupeKey: key });
    assert.equal(next.created, true);
    assert.notEqual(next.id, first.id);
  });

  it("pickDedupeWinner is deterministic for racers that never talk", () => {
    const rows = [
      { id: "m-2", created_date: "2026-08-09T00:00:00.000Z" },
      { id: "m-1", created_date: "2026-08-09T00:00:00.000Z" },
      { id: "m-0", created_date: "2026-08-09T00:00:01.000Z" },
    ];
    assert.equal(pickDedupeWinner(rows).id, "m-1", "earliest created_date, then lowest id");
    assert.equal(pickDedupeWinner([...rows].reverse()).id, "m-1", "input order must not matter");
  });

  it("STILL OPEN: the duplicate row itself cannot be prevented", () => {
    const race = OPEN_RACES.find((r) => r.id === "duplicate-enqueue-rows");
    assert.ok(race);
    assert.match(race.missingPrimitive, /UNIQUE|ON CONFLICT/);
    assert.match(race.mitigation, /not for row count/i);
  });
});

// ---------------------------------------------------------------------------
// Dual claim — mitigated, with a named residual
// ---------------------------------------------------------------------------

function claimFixture() {
  return lwwStore({
    Mission: [{
      id: "m1",
      source: "cli",
      kind: "machine_queue",
      status: "running",
      lease_holder: null,
      leased_at: null,
    }],
  });
}

describe("dual claim: soft-CAS guard + digest fence", () => {
  it("the second claimer is refused by the claimable guard", async () => {
    const sr = claimFixture();
    const store = new Base44LwwAdapter(sr, { settleMs: SETTLE });
    const mission = await sr.entities.Mission.get("m1");
    const expected = expectedLeasePreimage(mission);
    const digA = await digestClaimToken(mintClaimToken("a"));
    const digB = await digestClaimToken(mintClaimToken("b"));
    const guard = { guard: (row) => isClaimableByMachine(row, Date.now()) };

    const first = await store.cas("Mission", "m1", expected, {
      lease_holder: digA,
      leased_at: new Date().toISOString(),
    }, guard);
    assert.equal(first.ok, true);

    // B still holds the stale (null) preimage it read before A wrote.
    const second = await store.cas("Mission", "m1", expected, {
      lease_holder: digB,
      leased_at: new Date().toISOString(),
    }, guard);
    assert.equal(second.ok, false);
    assert.equal(second.code, "cas_mismatch");
    assert.equal((await sr.entities.Mission.get("m1")).lease_holder, digA);
  });

  it("the guard alone refuses a claimer whose preimage happens to match", async () => {
    const sr = claimFixture();
    const store = new Base44LwwAdapter(sr, { settleMs: SETTLE });
    const digB = await digestClaimToken(mintClaimToken("b"));
    const now = new Date().toISOString();
    await sr.entities.Mission.update("m1", { lease_holder: "claimdig:other", leased_at: now });

    const res = await store.cas(
      "Mission",
      "m1",
      { lease_holder: "claimdig:other", leased_at: now },
      { lease_holder: digB, leased_at: now },
      { guard: (row) => isClaimableByMachine(row, Date.now()), guardError: "not claimable" },
    );
    assert.equal(res.ok, false);
    assert.equal(res.code, "cas_guard");
    assert.equal((await sr.entities.Mission.get("m1")).lease_holder, "claimdig:other");
  });

  it("RESIDUAL, and here is the exact interleaving that beats settle", async () => {
    const sr = claimFixture();
    const store = new Base44LwwAdapter(sr, { settleMs: SETTLE });
    const expected = expectedLeasePreimage(await sr.entities.Mission.get("m1"));
    const tokA = mintClaimToken("a");
    const tokB = mintClaimToken("b");
    const digA = await digestClaimToken(tokA);
    const digB = await digestClaimToken(tokB);

    const a = await store.cas("Mission", "m1", expected, {
      lease_holder: digA,
      leased_at: new Date().toISOString(),
    }, { guard: (row) => isClaimableByMachine(row, Date.now()) });
    assert.equal(a.ok, true, "A settled and returned a token");

    // B stalled past A's settle window and writes unconditionally — Base44 has
    // no way to reject this write. A is now a superseded holder that does not
    // know it. This is OPEN_RACES.dual-claim-late-write.
    await sr.entities.Mission.update("m1", {
      lease_holder: digB,
      leased_at: new Date().toISOString(),
    });
    const row = await sr.entities.Mission.get("m1");
    assert.equal(row.lease_holder, digB);

    // Bounded, not closed: the superseded holder cannot persist any evidence,
    // because every step/close re-checks the digest against the live row.
    assert.equal(await claimTokenMatchesStored(row.lease_holder, tokA), false);
    assert.equal(await claimTokenMatchesStored(row.lease_holder, tokB), true);

    const race = OPEN_RACES.find((r) => r.id === "dual-claim-late-write");
    assert.ok(race);
    assert.match(race.missingPrimitive, /Conditional update/i);
  });
});

// ---------------------------------------------------------------------------
// Billing
// ---------------------------------------------------------------------------

describe("billing reserve through ControlStore", () => {
  function billingFixture(runs = 0) {
    return lwwStore({
      Workspace: [{
        id: "ws-bill",
        plan: "free",
        owner_email: "o@x.co",
        member_emails: ["o@x.co"],
        runs_this_month: runs,
        runs_month_key: monthKey(),
        usage_claim: null,
      }],
    });
  }

  /**
   * The single read-modify-write the reserve used to be. Every racer reads the
   * same counter, every racer passes the gate, every racer is granted a run.
   */
  async function singlePhaseReserve(sr, workspace) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const ws = attempt === 0
        ? workspace
        : await sr.entities.Workspace.get(workspace.id).catch(() => null);
      if (!ws) return { ok: false };
      const gate = usageForWorkspace(ws);
      if (gate.used >= FREE_RUNS_PER_MONTH) return { ok: false };
      const token = `t${Math.random()}`;
      await sr.entities.Workspace.update(ws.id, {
        runs_this_month: gate.used + 1,
        runs_month_key: gate.month_key,
        usage_claim: token,
      });
      const fresh = await sr.entities.Workspace.get(ws.id);
      if (fresh?.usage_claim !== token) continue;
      return { ok: true };
    }
    return { ok: false };
  }

  it("REPRODUCES the race: single-phase reserve grants a run to every racer", async () => {
    const sr = billingFixture(0).slow(2); // concurrent reads, none seeing the others
    const ws = await sr.entities.Workspace.get("ws-bill");
    const results = await Promise.all(
      Array.from({ length: 8 }, () => singlePhaseReserve(sr, { ...ws })),
    );
    const granted = results.filter((r) => r.ok).length;
    assert.ok(
      granted > FREE_RUNS_PER_MONTH,
      `single-phase reserve must blow the cap for this test to prove anything (granted ${granted})`,
    );
    const used = usageForWorkspace(await sr.entities.Workspace.get("ws-bill")).used;
    assert.ok(
      used < granted,
      `and the counter must undercount what it granted (used ${used}, granted ${granted})`,
    );
  });

  it("the two-phase soft lock holds the cap under the same interleaving", async () => {
    const sr = billingFixture(0).slow(2);
    const ws = await sr.entities.Workspace.get("ws-bill");
    const results = await Promise.all(
      Array.from({ length: 8 }, () => reserveMissionRun(sr, { ...ws })),
    );
    const granted = results.filter((r) => r.ok).length;
    const used = usageForWorkspace(await sr.entities.Workspace.get("ws-bill")).used;
    assert.ok(
      granted <= FREE_RUNS_PER_MONTH,
      `granted ${granted} runs over a cap of ${FREE_RUNS_PER_MONTH}`,
    );
    assert.ok(used <= FREE_RUNS_PER_MONTH, `counter ${used} exceeded the cap`);
    assert.ok(granted >= 1, "the lock must still make progress, not livelock");
    assert.equal(used, granted, "every granted run is on the counter");
  });

  it("holds the cap with prompt writers too", async () => {
    const sr = billingFixture(0);
    const ws = await sr.entities.Workspace.get("ws-bill");
    const results = await Promise.all(
      Array.from({ length: 8 }, () => reserveMissionRun(sr, { ...ws })),
    );
    const granted = results.filter((r) => r.ok).length;
    const used = usageForWorkspace(await sr.entities.Workspace.get("ws-bill")).used;
    assert.ok(granted <= FREE_RUNS_PER_MONTH);
    assert.equal(used, granted);
  });

  it("the counter write carries a preimage, so a raced write is detected", async () => {
    const sr = billingFixture(0);
    const store = createControlStore(sr, { settleMs: SETTLE });
    // Someone else moved the counter between our read and our write.
    const stale = await sr.entities.Workspace.get("ws-bill");
    await sr.entities.Workspace.update("ws-bill", { runs_this_month: 1, usage_claim: "other" });
    const res = await store.cas("Workspace", "ws-bill", {
      usage_claim: stale.usage_claim ?? null,
      runs_this_month: stale.runs_this_month ?? null,
      runs_month_key: stale.runs_month_key ?? null,
    }, { runs_this_month: 1, usage_claim: "mine" });
    assert.equal(res.ok, false);
    assert.equal(res.code, "cas_mismatch");
    assert.equal((await sr.entities.Workspace.get("ws-bill")).usage_claim, "other");
  });

  it("STILL OPEN: there is no atomic increment behind this", () => {
    const race = OPEN_RACES.find((r) => r.id === "billing-no-atomic-increment");
    assert.ok(race);
    assert.match(race.missingPrimitive, /runs \+ 1|Atomic increment/i);
  });
});

// ---------------------------------------------------------------------------
// Call-site guards — the closures that live in *who calls what*
// ---------------------------------------------------------------------------

describe("call-site guards", () => {
  it("bumpUsage is never called outside billing.js (no blind counter writes)", () => {
    const offenders = base44Sources()
      .filter((f) => !f.rel.endsWith("shared/billing.js"))
      .filter((f) => callArgLists(f.src, "bumpUsage").length > 0)
      .map((f) => f.rel);
    assert.deepEqual(
      offenders,
      [],
      `bumpUsage bypasses the reserve soft-CAS in: ${offenders.join(", ")}`,
    );
  });

  it("no production caller reads a mission ACL without the live workspace", () => {
    const bad = [];
    for (const f of base44Sources()) {
      if (f.rel.endsWith("shared/access.js")) continue; // declaration site
      for (const fn of ["canReadMission", "canMutateMission"]) {
        for (const call of callArgLists(f.src, fn)) {
          const n = topLevelArgCount(call.args);
          if (n < 3 || /,\s*null\s*\)?$/.test(call.args.trim())) {
            bad.push(`${f.rel}: ${fn}(${call.args.trim()})`);
          }
        }
      }
    }
    assert.deepEqual(bad, [], `stale-denorm ACL read (workspace omitted) in:\n${bad.join("\n")}`);
  });

  // Was "STILL OPEN: the access helper itself is permissive when workspace is
  // omitted", asserting the race remained in OPEN_RACES. Closed 2026-08-09: the guard
  // above proves no call site omits the workspace, and the helper now fail-closes even
  // if one did — convention plus guarantee, rather than convention alone. This test is
  // inverted rather than deleted so the closure stays pinned: if anyone restores the
  // permissive fallback, this goes red.
  it("CLOSED: the access helper fail-closes when workspace is omitted", () => {
    assert.equal(
      OPEN_RACES.find((r) => r.id === "stale-acl-denorm-read"),
      undefined,
      "stale-acl-denorm-read is closed and must not be re-listed as an open race",
    );
    const scoped = {
      id: "m1",
      owner_email: "owner@x.co",
      workspace_id: "ws1",
      workspace_member_emails: ["owner@x.co", "bob@x.co"], // stale: bob was removed
    };
    assert.equal(canReadMission(scoped, "bob@x.co", null), false,
      "a scoped mission with no live workspace must not be read from the denorm list");
    assert.equal(canMutateMission(scoped, "bob@x.co", null), false);
    // Unscoped (legacy) missions are unaffected — the fail-close is keyed to workspace_id.
    assert.equal(
      canReadMission({ id: "m2", owner_email: "solo@x.co" }, "solo@x.co", null),
      true,
      "an unscoped legacy mission must still be readable by its owner",
    );
  });

  it("claim, ACL, enqueue and billing writes all go through ControlStore", () => {
    const wired = {
      "shared/billing.js": /createControlStore\(/,
      "shared/hire-agent.js": /casSetUnion\(/,
      "shared/enqueue-machine-mission.js": /store\.enqueue\(/,
      "functions/report/entry.js": /controlStore\.cas\(/,
    };
    for (const [rel, re] of Object.entries(wired)) {
      const file = base44Sources().find((f) => f.rel === join("base44", rel).slice("base44/".length - 7) || f.rel.endsWith(rel));
      assert.ok(file, `missing hot-path file ${rel}`);
      assert.match(file.src, re, `${rel} no longer routes through ControlStore`);
    }
  });
});
