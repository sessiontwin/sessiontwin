/**
 * TWO COMPANIES CANNOT REACH EACH OTHER — OVER EVERY ACTION, AT RUNTIME.
 *
 * The first stranger to sign up is the first second tenant this plane has
 * ever had, and until this file the tenant boundary was proven by a SOURCE
 * SCAN only: `supabase/test/tenant-boundary-matrix.test.mjs` proves each
 * `.from(...)` chain has a `workspace_id` predicate WRITTEN. Nothing called the
 * handler as one company aimed at another company's rows.
 *
 * That matters more than it sounds, because the database is not the boundary
 * on this path. Every edge function reads and writes with the service_role key
 * (`supabase/functions/_shared/auth.ts` `serviceClient()`), and service_role
 * bypasses row level security — the RLS policies refuse a browser talking to
 * PostgREST directly and refuse nothing a function asks for. The filters in
 * the handler's own code are the whole wall.
 *
 * `test/harness/supabase-plane/every-action-across-two-tenants-probe.mjs`
 * reads the action list out of `workspace/index.ts`, seeds company A and
 * company B on the supabase-fake, and calls every action with B's three
 * credentials aimed at A's ids, with five detectors watching (its header
 * names them). This file runs it and holds the result.
 *
 * WHAT MAKES THIS STOP BEING A CHECK (rule 11), and what refuses each:
 *   · the action list parses to nothing, or to fewer — ACTION_FLOOR;
 *   · the parse invents names the handler does not know — notAnAction;
 *   · the attack bodies go stale and stop reaching the data path, so every
 *     action is "refused" by validation — REACHED_FLOOR on the owner control;
 *   · a detector goes blind — each is shown firing on the owner's own calls
 *     and on a planted row;
 *   · deno is absent — NOT_MEASURED, red, never a pass.
 *
 * KNOWN_LEAKS IS A MEASUREMENT, NOT A PERMISSION, in the shape of `HAND_ONLY`
 * in `a-harness-nobody-runs-is-not-a-gate.test.js`: exact, so a NEW leak turns
 * this red, and so does a fix — then the entry is deleted. It is EMPTY since
 * 2026-10-07: the one leak this probe found on its first run (invite_signup,
 * below) was fixed in `_shared/signup-gate.ts` and its migration, and its
 * entry deleted the same commit — an update to a pinned expectation because
 * the leak it pinned is gone, not a loosening.
 */

import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PROBE = join(ROOT, "test", "harness", "supabase-plane", "every-action-across-two-tenants-probe.mjs");

/* Measured 2026-10-07 at b100898: 100 actions parsed, 100 known to the
 * handler. A floor, not a pin — an action added is covered automatically; an
 * action list that SHRINKS is either a deleted door (lower this on purpose)
 * or a parser that quietly stopped reading the file. */
const ACTION_FLOOR = 100;
/* Measured the same day: 74 of 100 actions reached 2xx for A's own owner with
 * the very bodies B attacks with. Below this, "B was refused" increasingly
 * means "the body was malformed", which proves nothing about tenancy. */
const REACHED_FLOOR = 70;

/**
 * LEAKS MEASURED AND NOT FIXED. Each entry is `action cred arm detector: what`.
 * None today.
 *
 * FIXED 2026-10-07, entry deleted: "invite_signup user own-workspace response:
 * A invite id". Company B's owner invited an address that already held an open
 * signup invite created by company A's owner; `grantSignupInvite` found the
 * open row by email alone and returned it, so the reply carried
 * `created: false` and A's `signup_invites` row id — an existence oracle
 * across tenants and an id B can neither list nor revoke. It now reads only
 * the inviter's own rows, and the open-invite index is per (email, inviter)
 * (`20261007120000_an_open_invite_is_one_per_inviter_not_one_per_address.sql`,
 * modelled in the fake), so B's reply is its own fresh row whether or not A
 * invited. `signup_invites` has no `workspace_id` column, so the source scan
 * in tenant-boundary-matrix.md could never see this; only this probe can.
 */
const KNOWN_LEAKS = Object.freeze([]);

let denoAvailable = true;
let r = null;
try {
  const out = execFileSync("deno", ["run", "-A", PROBE], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 300_000,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  r = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (err?.code === "ENOENT") denoAvailable = false;
  else throw err; // a throw inside the probe is a HARNESS defect, never "held"
}

describe("the probe ran, over the whole action list", () => {
  test("deno is installed and the probe printed a result — otherwise NOT_MEASURED", () => {
    assert.ok(denoAvailable, "NOT_MEASURED: deno is not installed, so no action was called — this file proved nothing");
    assert.ok(r && Array.isArray(r.actions), "NOT_MEASURED: the probe printed no result");
  });

  test(`at least ${ACTION_FLOOR} actions were enumerated from workspace/index.ts`, () => {
    assert.ok(
      r?.actionCount >= ACTION_FLOOR,
      `only ${r?.actionCount} actions enumerated (floor ${ACTION_FLOOR}). Either a door was deleted — `
        + "lower ACTION_FLOOR deliberately — or the parse stopped reading the dispatch, and every "
        + "\"held\" below is over a list that quietly got shorter.",
    );
    for (const anchor of ["get", "mission_detail", "cancel_mission", "settle_approval", "founder_ruling", "os", "invite", "advance"]) {
      assert.ok(r.actions.includes(anchor), `the enumeration lost ${anchor} — the parse is not reading the dispatch`);
    }
  });

  test("every enumerated name is an action the handler knows", () => {
    assert.deepEqual(r?.notAnAction, [], `the handler answered "unknown action" for: ${r?.notAnAction}`);
  });

  test("every action was attacked with all three of B's credentials, in both arms", () => {
    assert.ok(r?.calls >= r?.actionCount * 6, `${r?.calls} calls for ${r?.actionCount} actions — some action was skipped`);
  });
});

describe("the detectors can see a leak — or 'held' means nothing", () => {
  test("the response detector fires on the owner's own reads", () => {
    for (const a of ["mission_detail", "os", "get", "employee_chat_list", "skills", "list_environments"]) {
      assert.ok(r?.detectors?.responseFiresOnOwnerRead.includes(a),
        `A's own ${a} did not carry A's content — the response detector cannot see a read`);
    }
  });

  test("the state detector fires on the owner's own writes", () => {
    for (const a of ["cancel_mission", "retire_agent", "skill_retire", "retire_policy"]) {
      assert.ok(r?.detectors?.stateFiresOnOwnerWrite.includes(a),
        `A's own ${a} changed nothing the state detector saw — it cannot see a write`);
    }
  });

  test("the crossref and people detectors fire on planted rows", () => {
    assert.equal(r?.detectors?.plantedCrossref, true, "a B row citing A's mission went unseen");
    assert.equal(r?.detectors?.plantedPeople, true, "A's member planted into B went unseen");
  });

  test(`the attack bodies reach the data path in at least ${REACHED_FLOOR} actions`, () => {
    assert.ok(
      r?.controlReached?.length >= REACHED_FLOOR,
      `only ${r?.controlReached?.length} actions answered 2xx to A's own owner with the attack bodies `
        + `(floor ${REACHED_FLOOR}); not reached: ${r?.controlNotReached?.join(", ")}`,
    );
  });
});

describe("company B cannot read, change, or cite company A", () => {
  test("a body naming A's workspace is refused 403 by every action behind the token gate", () => {
    assert.ok(r?.foreignWorkspaceCalls >= (r?.actionCount - r?.preGate?.length) * 3,
      "fewer foreign-workspace calls than actions behind the gate × three credentials");
    assert.deepEqual(r?.foreignWorkspaceNot403, [],
      "these answered something other than 403 to a body naming another company's workspace_id:\n"
        + JSON.stringify(r?.foreignWorkspaceNot403, null, 2));
  });

  test("every call held — the only leaks are the ones pinned in KNOWN_LEAKS", () => {
    const found = (r?.leaks || [])
      .flatMap((l) => l.leaks.map((x) => `${l.action} ${l.cred} ${l.arm} ${x.detector}: ${x.what}`))
      .sort();
    assert.deepEqual(
      found,
      [...KNOWN_LEAKS].sort(),
      "The leaks between two companies have changed.\n"
        + `   found: ${JSON.stringify(found, null, 2)}\n`
        + `  pinned: ${JSON.stringify(KNOWN_LEAKS, null, 2)}\n`
        + "  A NEW entry is company B reading, changing or citing company A — the call, the\n"
        + "  credential and the detector are named above. Fix the handler; never pin it here quietly.\n"
        + "  An entry that DISAPPEARED was fixed: delete it from KNOWN_LEAKS.",
    );
    const leakingCalls = (r?.leaks || []).length;
    assert.equal(r?.heldCalls, r?.calls - leakingCalls);
    console.log(`  held ${r?.heldCalls} of ${r?.calls} calls; ${r?.heldActions} of ${r?.actionCount} actions held on every call`);
  });
});

describe("SECURITY.md says where tenancy is actually enforced", () => {
  const security = readFileSync(join(ROOT, "SECURITY.md"), "utf8");

  test("it says the boundary is the functions' own filters, because the functions bypass RLS", () => {
    /* Read as prose: a line break inside a sentence is not a different claim. */
    const prose = security.replace(/\s+/g, " ");
    assert.match(prose, /Tenancy is enforced by the edge functions, not by the database\./);
    assert.match(prose, /service-role key, which bypasses row level security\./);
    assert.match(prose, /they refuse nothing a function asks for/);
    assert.match(prose, /supabase\/functions\/_shared\/auth\.ts/);
  });

  test("the sentence it makes is still true of the code it names", () => {
    const auth = readFileSync(join(ROOT, "supabase/functions/_shared/auth.ts"), "utf8");
    assert.match(auth, /SUPABASE_SERVICE_ROLE_KEY/, "auth.ts no longer builds its client from the service-role key — re-read SECURITY.md");
    const ws = readFileSync(join(ROOT, "supabase/functions/workspace/index.ts"), "utf8");
    assert.match(ws, /String\(body\.workspace_id\) !== workspaceId/, "the workspace_id-matches-token refusal SECURITY.md names is gone");
    assert.match(security, /every-action-across-two-tenants-probe\.mjs/, "SECURITY.md no longer names the runtime proof");
  });
});
