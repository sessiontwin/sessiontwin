/**
 * TWO COMPANIES CANNOT REACH EACH OTHER THROUGH ANY OTHER EDGE FUNCTION — AND
 * A TEAMMATE CANNOT DO THEIR OWNER'S WORK THROUGH ANY OF THEM.
 *
 * `two-companies-cannot-reach-each-other-over-any-action.test.js` proved the
 * tenant wall of `workspace/index.ts` at runtime. Seven more functions —
 * answer, report, verify, notify, billing, stripe-webhook, health — read and
 * write with the same service_role client, which bypasses row level security,
 * so their own `workspace_id` filters are their whole wall too. Nothing called
 * them as one company aimed at another company's rows.
 *
 * `test/harness/supabase-plane/every-function-across-two-tenants-probe.mjs`
 * reads the function list off the disk and each function's actions and body
 * fields out of its source, seeds company A and company B on the
 * supabase-fake, and runs two arms (its header names the five detectors and
 * how each owner-only door is found in the source):
 *   · company B's three credentials against A's ids, handed A's real claim
 *     token — and for stripe-webhook, an event naming A's workspace, unsigned
 *     and signed with a guessed secret;
 *   · a NON-OWNER MEMBER of company A against every door, of every function
 *     including `workspace`; every door the source says is the owner's (or a
 *     machine's) must refuse them and change nothing;
 *   · EXISTENCE ORACLES, every function including `workspace`: B's reply for
 *     A's ids and addresses against B's reply for ghosts that exist nowhere —
 *     the class F84's 409 belonged to, which no content detector can see.
 *
 * WHAT MAKES THIS STOP BEING A CHECK (rule 11), and what refuses each:
 *   · the function list or a door list parses to fewer — FUNCTIONS_NAMED,
 *     DOOR_FLOOR, MEMBER_GATED_FLOOR;
 *   · the parse invents action names — notAnAction;
 *   · the bodies go stale and every door is "refused" by validation —
 *     REACHED_FLOOR on the controls, and the member's 403 is demanded exactly
 *     where the owner's same body reached the data path;
 *   · a detector goes blind — each is shown firing on a control and on a
 *     planted row;
 *   · deno is absent — NOT_MEASURED, red, never a pass.
 *
 * KNOWN_LEAKS and KNOWN_MEMBER_WRITES ARE MEASUREMENTS, NOT PERMISSIONS: exact,
 * so a new entry turns this red, and so does a fix (delete the entry then).
 */

import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PROBE = join(ROOT, "test", "harness", "supabase-plane", "every-function-across-two-tenants-probe.mjs");

/* The seven the lane was asked about. Named, because the disk read must find
 * at least these — a function list that SHRINKS is a deleted function (edit
 * this on purpose) or a directory read that quietly stopped working. A
 * function ADDED is attacked automatically and needs no edit here. */
const FUNCTIONS_NAMED = ["answer", "report", "verify", "notify", "billing", "stripe-webhook", "health"];
/* Measured 2026-10-07 on claude/build-2026-10-07-w2-tenancy2: 22 doors across
 * the seven (report 11, billing 4, notify 3, one each for the other four). */
const DOOR_FLOOR = 22;
/* Measured the same day: 19 of 22 controls reached 2xx. The three that do not
 * are billing's create_checkout / confirm_checkout / activate_pro, which answer
 * 501 with Stripe and the licence key unconfigured — honest, and unreachable
 * on this fake. Below this floor "held" increasingly means "malformed body". */
const REACHED_FLOOR = 18;
/* Measured the same day: 84 doors across all eight functions refuse a member
 * by their source (67 OWNER_ONLY_WORKSPACE_ACTIONS dispatched, 10 report
 * MACHINE_MUTATION_ACTIONS, 3 billing MANAGE_ACTIONS, 2 notify, answer, verify). */
const MEMBER_GATED_FLOOR = 80;

/** Leaks from company B into company A measured and not fixed. None today. */
const KNOWN_LEAKS = Object.freeze([]);

/**
 * EXISTENCE ORACLES measured and not fixed: doors where company B's reply for
 * A's handle differs from B's reply for a handle that exists nowhere, though
 * it carries nothing of A's. Each is `fn action cred: <A's> vs <nobody's>`.
 *
 * · `workspace register_push user` — B's owner registering a push endpoint URL
 *   that A already registered is told 409 "this endpoint is registered to
 *   another workspace". An endpoint is a capability URL the push service
 *   issues to A's own browser, so B must already hold it to ask; low, named.
 *
 * FIXED 2026-10-07, entry deleted the same commit: `workspace invite user` —
 * Team invite answered 409 `already_in_another_company` for A's member and 200
 * for a fresh address (F84's refusal was itself the oracle). Held now by
 * `a-team-invite-does-not-say-the-user-belongs-to-another-company.test.js`.
 *
 * FIXED 2026-10-07 (wave 3), three entries deleted the same commit:
 * `workspace signup_status user|svc|cli` — the PUBLIC door (no credential
 * needed; the Login banner calls it with the anon key) answered
 * `workspace_member` for an address in some company and `invite_required` for
 * one in none, to anyone. It now judges only the caller's own verified
 * address and never a typed one, so B's reply for A's member and for a ghost
 * is identical under every credential. The probe still sends an address there
 * (the handler reads `body.email` to say it was not judged), so this arm keeps
 * attacking the door. Held, with no credential at all, by
 * `the-public-door-does-not-say-who-belongs-to-a-company.test.js`.
 */
const KNOWN_ORACLES = Object.freeze([
  "workspace register_push user: 409 this endpoint is registered to another workspace vs 200 null",
]);

/**
 * A member's call to a door NO owner gate covers that still changed A's rows.
 * Not a leak by itself — a member is in company A — but each is named so a new
 * one is noticed. `list_connections` is a read that writes the
 * `not_configured` stub row for each provider with no row yet
 * (workspace/index.ts "Honest connection stubs"); the owner's own read writes
 * the same rows, and a stub carries no content.
 */
const KNOWN_MEMBER_WRITES = Object.freeze([
  "workspace list_connections: a connections row was written into A",
]);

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

describe("the probe ran, over every function on disk", () => {
  test("deno is installed and the probe printed a result — otherwise NOT_MEASURED", () => {
    assert.ok(denoAvailable, "NOT_MEASURED: deno is not installed, so no function was called — this file proved nothing");
    assert.ok(r && Array.isArray(r.doors), "NOT_MEASURED: the probe printed no result");
  });

  test("the disk read found every function the lane names, and workspace", () => {
    for (const fn of [...FUNCTIONS_NAMED, "workspace"]) {
      assert.ok(r?.functions?.includes(fn), `the function list lost ${fn}: ${r?.functions}`);
    }
    assert.deepEqual([...r.others].sort(), r.functions.filter((f) => f !== "workspace").sort());
  });

  test(`at least ${DOOR_FLOOR} doors were enumerated from the sources`, () => {
    assert.ok(r?.doorCount >= DOOR_FLOOR, `only ${r?.doorCount} doors (floor ${DOOR_FLOOR}): ${r?.doors}`);
    for (const anchor of ["answer (none)", "verify (none)", "report claim", "report close", "notify send", "billing status", "stripe-webhook (none)", "health (none)"]) {
      assert.ok(r.doors.includes(anchor), `the enumeration lost ${anchor} — a parse stopped reading a dispatch`);
    }
  });

  test("every enumerated action name is one its handler knows", () => {
    assert.deepEqual(r?.notAnAction, [], `answered "unknown action" for: ${r?.notAnAction}`);
  });

  test("every door was attacked with all three of B's credentials, in both arms", () => {
    assert.ok(r?.calls >= r?.doorCount * 6, `${r?.calls} calls for ${r?.doorCount} doors — some door was skipped`);
  });
});

describe("the detectors can see a leak — or 'held' means nothing", () => {
  test("the response detector fires on a control that reads A", () => {
    for (const d of ["answer (none)", "report claim", "report pending"]) {
      assert.ok(r?.detectors?.responseFiresOnControl.includes(d), `A's own ${d} carried none of A's content`);
    }
  });

  test("the state detector fires on a control that writes A", () => {
    for (const d of ["answer (none)", "verify (none)", "report close", "report steps", "report release", "stripe-webhook (none)"]) {
      assert.ok(r?.detectors?.stateFiresOnControl.includes(d), `A's own ${d} changed nothing the state detector saw`);
    }
  });

  test("the crossref and state detectors fire on planted rows", () => {
    assert.equal(r?.detectors?.plantedCrossref, true, "a B step citing A's mission went unseen");
    assert.equal(r?.detectors?.plantedState, true, "A's mission closed behind the probe's back went unseen");
  });

  test(`the attack bodies reach the data path in at least ${REACHED_FLOOR} doors`, () => {
    assert.ok(r?.controlReached?.length >= REACHED_FLOOR,
      `only ${r?.controlReached?.length} controls reached 2xx (floor ${REACHED_FLOOR}): ${r?.controlReached}`);
  });
});

describe("company B cannot read, change, or cite company A through any other function", () => {
  test("a body naming A's workspace is refused 403 by every function that reads body.workspace_id", () => {
    assert.ok(r?.readsBodyWorkspace?.length >= 2, `only ${r?.readsBodyWorkspace} read body.workspace_id — the parse is blind`);
    const bad = r.foreignWorkspace.filter((a) => r.readsBodyWorkspace.includes(a.fn) && a.status !== 403);
    assert.deepEqual(bad, [], "answered something other than 403 to another company's workspace_id");
  });

  test("an event naming A's workspace that Stripe did not sign changes nothing and is refused", () => {
    assert.equal(r?.stripeForgeries?.length, 6, "three credentials × (unsigned, guessed secret)");
    for (const f of r.stripeForgeries) {
      assert.ok(f.status >= 400 && f.status < 500, `a forged event answered ${f.status} (${f.word})`);
    }
  });

  test("every call held — the only leaks are the ones pinned in KNOWN_LEAKS", () => {
    const found = (r?.leaks || [])
      .flatMap((l) => l.leaks.map((x) => `${l.fn} ${l.action} ${l.cred} ${l.arm} ${x.detector}: ${x.what}`))
      .sort();
    assert.deepEqual(found, [...KNOWN_LEAKS].sort(),
      "The leaks between two companies have changed.\n"
        + `   found: ${JSON.stringify(found, null, 2)}\n`
        + "  A NEW entry is company B reading, changing or citing company A through the named\n"
        + "  function. Fix the handler; never pin it here quietly. A vanished entry was fixed: delete it.");
    assert.equal(r.heldCalls, r.calls - (r.leaks || []).length);
    console.log(`  held ${r.heldCalls} of ${r.calls} calls across ${r.doorCount} doors in ${r.others.length} functions`);
  });
});

describe("company B's reply does not say whether A's ids and addresses exist — every function, workspace included", () => {
  test("every door that takes a credential was asked twice by all three of B's credentials", () => {
    assert.ok(r?.oracle?.doors >= DOOR_FLOOR + 100, `only ${r?.oracle?.doors} doors in the oracle arm`);
    assert.ok(r.oracle.calls >= r.oracle.doors * 6, `${r.oracle.calls} calls for ${r.oracle.doors} doors`);
  });

  test("the comparison can see existence: B's own rows versus ghosts of them differ", () => {
    for (const [door, differs] of Object.entries(r?.oracle?.controlDiffers || {})) {
      assert.equal(differs, true, `${door}: B's own row and a ghost answered the same — the normalisation blinded the oracle arm`);
    }
    assert.equal(Object.keys(r.oracle.controlDiffers).length, 4);
  });

  test("the only existence oracles are the ones pinned in KNOWN_ORACLES", () => {
    const found = (r?.oracle?.found || [])
      .map((o) => `${o.fn} ${o.action} ${o.cred}: ${o.forAsHandles.status} ${o.forAsHandles.word} vs ${o.forNobody.status} ${o.forNobody.word}`)
      .sort();
    assert.deepEqual(found, [...KNOWN_ORACLES].sort(),
      "B's reply now tells A's handles apart from handles that exist nowhere somewhere new (or a pinned one\n"
        + "was fixed — delete it). Make the two replies identical; never pin a new one quietly.");
  });
});

describe("a non-owner member of company A cannot do the owner's or a machine's work", () => {
  test(`at least ${MEMBER_GATED_FLOOR} doors refuse a member by their source, in every function that has one`, () => {
    const doors = r?.member?.gatedDoors || [];
    assert.ok(doors.length >= MEMBER_GATED_FLOOR, `only ${doors.length} owner-gated doors found (floor ${MEMBER_GATED_FLOOR})`);
    for (const anchor of [
      "answer (none)", "verify (none)", "notify send", "notify send_objective", "billing create_checkout",
      "report close", "report claim", "workspace invite", "workspace remove_member", "workspace cancel_mission",
    ]) {
      assert.ok(doors.includes(anchor), `${anchor} is not found owner-gated — the gate parse is blind or the gate is gone`);
    }
    assert.deepEqual(r.member.workspaceOwnerOnlyNotDispatched, [],
      "OWNER_ONLY_WORKSPACE_ACTIONS names actions workspace/index.ts never dispatches — a stale list");
  });

  test("every owner-gated door refused them and changed nothing of A's", () => {
    assert.deepEqual(r?.member?.gatedNotRefused, [],
      "a member of A got through a door the source says is the owner's (or a machine's):\n"
        + JSON.stringify(r?.member?.gatedNotRefused, null, 2));
  });

  test("their refusal is the 403 of a gate at every gated door — never a validation or configuration answer", () => {
    /* The plane decides the principal before it reads the body (answer/index.ts
     * says so; every owner gate in workspace/index.ts keeps that order), so a
     * member is told 403 and never 400/404/501. This is what catches a gate
     * that stopped working at a door whose control cannot reach the data path
     * on this fake — billing's three, behind an unconfigured Stripe — where
     * "not 2xx" alone would still pass. */
    assert.deepEqual(r?.member?.gatedStatus, { 403: r?.member?.gatedCalls },
      `a gated door answered a member with something other than 403: ${JSON.stringify(r?.member?.gatedStatus)}`);
    assert.ok(r.member.gatedOwnerReached.length >= 40,
      `only ${r.member.gatedOwnerReached.length} gated doors where the owner's same body reached — the comparison is thin`);
    assert.deepEqual(r.member.gatedOwnerReachedNot403, []);
  });

  test("the member's writes outside every gate are exactly the ones pinned", () => {
    const found = [...new Set((r?.member?.writesOutsideGates || [])
      .flatMap((w) => w.changedA.map((x) => `${w.fn} ${w.action}: ${x}`)))].sort();
    assert.deepEqual(found, [...KNOWN_MEMBER_WRITES].sort(),
      "a member's call to a door with no owner gate changed company A's rows — name it, or gate it:\n"
        + JSON.stringify(r?.member?.writesOutsideGates, null, 2));
  });
});
