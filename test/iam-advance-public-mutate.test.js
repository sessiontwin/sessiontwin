/**
 * Regression: `advance` is a MUTATE and must not be gated by a READ check.
 *
 * The bug: advance/entry.js authorized a tick with `canReadMission`, which
 * returns true on `is_public` BEFORE it ever tests membership. The app is
 * publicly visible with open self-signup, and the front-page exhibit is by
 * construction an `is_public` mission with a discoverable id — so any signed-in
 * account could POST /functions/advance {mission_id} against the owner's tenant
 * and burn their model budget, append permanent signed Steps to their ledger,
 * push `attempts` past the contract's repair cap, and for a repo mission open a
 * PR under the platform GitHub identity.
 *
 * The rule this file pins down: PUBLIC READ, PRIVATE WRITE.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  canReadMission,
  canMutateMission,
  can,
  sessionPrincipal,
} from "../base44/shared/access.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const ADVANCE_SRC = readFileSync(join(root, "base44/functions/advance/entry.js"), "utf8");

const OWNER = "owner@exhibit.test";
const TEAMMATE = "teammate@exhibit.test";
const AUDITOR = "auditor@exhibit.test";
const STRANGER = "eve@signed-up-this-morning.test";

function exhibitWorkspace() {
  return {
    id: "ws-exhibit",
    owner_email: OWNER,
    acl_epoch: 2,
    member_emails: [OWNER, TEAMMATE, AUDITOR],
    role_assignments: [{ email: AUDITOR, role: "auditor" }],
  };
}

/** The front-page exhibit: world-readable, owned by a real tenant. */
function publicExhibitMission() {
  return {
    id: "m-exhibit",
    workspace_id: "ws-exhibit",
    owner_email: OWNER,
    workspace_member_emails: [OWNER, TEAMMATE, AUDITOR],
    is_public: true,
    status: "running",
    attempts: 0,
  };
}

/**
 * Mirrors the `only` branch of advance/entry.js for a non-cron caller.
 * `sideEffects` counts anything a tick would do; a denied request must leave
 * it at zero — no ledger Step, no model round trip.
 */
function advanceGate(user, mission, ws, sideEffects) {
  const cronOk = false;
  if (!mission) return { status: 404, error: "mission not found" };
  if (mission.workspace_id && !ws && user?.role !== "admin") {
    return { status: 403, error: "forbidden" };
  }
  if (!cronOk && !canMutateMission(mission, user?.email, ws)) {
    return { status: 403, error: "forbidden" };
  }
  if (
    !cronOk
    && ws
    && user?.role !== "admin"
    && !can(sessionPrincipal(user, ws), "mission:enqueue", { workspace: ws, resource: mission })
  ) {
    return { status: 403, error: "forbidden" };
  }
  // Past the gate === a tick runs. Everything below is a side effect.
  sideEffects.llmCalls += 1;
  sideEffects.steps.push({ mission_id: mission.id, kind: "edit" });
  sideEffects.attempts += 1;
  return { status: 200, ok: true };
}

/** Mirrors the audit/entry.js read gate — the exhibit must stay readable. */
function readGate(user, mission, ws) {
  if (mission?.workspace_id && !ws && user?.role !== "admin") {
    return { status: 404, error: "mission not found" };
  }
  return canReadMission(mission, user?.email, ws)
    ? { status: 200, ok: true }
    : { status: 404, error: "mission not found" };
}

function noEffects() {
  return { llmCalls: 0, steps: [], attempts: 0 };
}

describe("advance — a public mission is readable but not advanceable by strangers", () => {
  it("a signed-in non-member CANNOT advance the public exhibit", () => {
    const fx = noEffects();
    const res = advanceGate({ email: STRANGER, role: "user" }, publicExhibitMission(), exhibitWorkspace(), fx);
    assert.equal(res.status, 403, "is_public must not open the mutate path");
  });

  it("the denied request performs no side effects at all", () => {
    const fx = noEffects();
    advanceGate({ email: STRANGER, role: "user" }, publicExhibitMission(), exhibitWorkspace(), fx);
    assert.equal(fx.llmCalls, 0, "no model round trip may be billed to the owner");
    assert.deepEqual(fx.steps, [], "no Step may be appended to the owner's ledger");
    assert.equal(fx.attempts, 0, "attempts must not move toward the repair cap");
  });

  it("repeating the attempt still costs the owner nothing (no spend-drain)", () => {
    const fx = noEffects();
    for (let i = 0; i < 25; i++) {
      const res = advanceGate({ email: STRANGER, role: "user" }, publicExhibitMission(), exhibitWorkspace(), fx);
      assert.equal(res.status, 403);
    }
    assert.equal(fx.llmCalls, 0);
    assert.equal(fx.steps.length, 0);
  });

  it("a non-member CAN still read the public exhibit — the exhibit is not broken", () => {
    const res = readGate({ email: STRANGER, role: "user" }, publicExhibitMission(), exhibitWorkspace());
    assert.equal(res.status, 200, "public read must stay open");
    assert.equal(canReadMission(publicExhibitMission(), STRANGER, exhibitWorkspace()), true);
  });

  it("a workspace member CAN advance it", () => {
    const fx = noEffects();
    const res = advanceGate({ email: TEAMMATE, role: "user" }, publicExhibitMission(), exhibitWorkspace(), fx);
    assert.equal(res.status, 200, "a teammate must keep working exactly as before");
    assert.equal(fx.llmCalls, 1);
  });

  it("the owner CAN advance it", () => {
    const fx = noEffects();
    const res = advanceGate({ email: OWNER, role: "user" }, publicExhibitMission(), exhibitWorkspace(), fx);
    assert.equal(res.status, 200);
    assert.equal(fx.steps.length, 1);
  });

  it("an auditor is on the ACL and still cannot advance", () => {
    const fx = noEffects();
    const res = advanceGate({ email: AUDITOR, role: "user" }, publicExhibitMission(), exhibitWorkspace(), fx);
    assert.equal(res.status, 403, "read-wide, write-none");
    assert.equal(fx.llmCalls, 0);
  });

  it("a private mission is unreachable by a stranger on both paths", () => {
    const mission = { ...publicExhibitMission(), is_public: false };
    const fx = noEffects();
    assert.equal(advanceGate({ email: STRANGER, role: "user" }, mission, exhibitWorkspace(), fx).status, 403);
    assert.equal(readGate({ email: STRANGER, role: "user" }, mission, exhibitWorkspace()).status, 404);
  });

  it("a cross-tenant member cannot advance the exhibit", () => {
    const fx = noEffects();
    const other = { id: "ws-other", owner_email: STRANGER, acl_epoch: 0, member_emails: [STRANGER] };
    // Presenting the exhibit mission with the attacker's own workspace row.
    assert.equal(advanceGate({ email: STRANGER, role: "user" }, publicExhibitMission(), other, fx).status, 403);
    assert.equal(fx.llmCalls, 0);
  });

  it("the read gate and the mutate gate genuinely disagree on a public mission", () => {
    // This is the exact asymmetry the bug erased. If these two ever agree
    // again, either public read broke or the write hole came back.
    const mission = publicExhibitMission();
    const ws = exhibitWorkspace();
    assert.equal(canReadMission(mission, STRANGER, ws), true, "public read is open by design");
    assert.equal(canMutateMission(mission, STRANGER, ws), false, "public write is not");
  });
});

describe("advance — the handler source uses the mutate gate", () => {
  it("imports canMutateMission and no longer imports canReadMission", () => {
    const importLine = ADVANCE_SRC.match(/import \{[^}]*\} from "\.\/shared\/access\.js";/)?.[0] ?? "";
    assert.match(importLine, /canMutateMission/, "advance must import the mutate check");
    assert.doesNotMatch(importLine, /canReadMission/, "advance must not import the read check");
    // Prose may still name canReadMission to explain the bug; calling it is the sin.
    assert.doesNotMatch(
      ADVANCE_SRC,
      /canReadMission\s*\(/,
      "advance must never call the read check",
    );
  });

  it("authorizes the single-mission path with canMutateMission", () => {
    assert.match(
      ADVANCE_SRC,
      /!cronOk\s*&&\s*!canMutateMission\(mission, user\?\.email, ws\)/,
      "the row-ACL gate must be the mutate check",
    );
  });

  it("grants no is_public exemption in the authorization block", () => {
    // Everything before the first `tick(` call is the gate. No is_public
    // exemption may appear there, in either gate.
    const gateBlock = ADVANCE_SRC.slice(0, ADVANCE_SRC.indexOf("async function tick"));
    assert.doesNotMatch(
      gateBlock,
      /!\s*mission\.is_public/,
      "a public mission must still require membership to mutate",
    );
  });

  it("requires a mutating permission, not mission:read, from the role gate", () => {
    assert.match(ADVANCE_SRC, /can\(sessionPrincipal\(user, ws\), "mission:enqueue"/);
    assert.doesNotMatch(
      ADVANCE_SRC,
      /can\(sessionPrincipal\(user, ws\), "mission:read"/,
      "a read permission must not authorize a tick",
    );
  });

  it("every 403 in the gate is returned before any side effect is reachable", () => {
    const firstTick = ADVANCE_SRC.indexOf("advanced.push(await tick(");
    const lastForbidden = ADVANCE_SRC.lastIndexOf('return Response.json({ error: "forbidden" }, { status: 403 });');
    assert.ok(firstTick > 0 && lastForbidden > 0);
    assert.ok(lastForbidden < firstTick, "authorization must complete before any tick runs");
  });
});
