/**
 * A DISCARDED READ ERROR CANNOT BECOME AN EMPTY COMPANY.
 *
 * `const { data } = await sr.from(...)` drops `error`. A failed SELECT and an
 * empty table then produce the same value, `null`, which `data || []` turns
 * into an empty collection — and the founder is shown a company with nothing
 * in it, or told "not found in this workspace" about a row that is sitting in
 * the table the whole time.
 *
 * `docs/open/DECISIONS-2026-09-06.md` #2 counted the population in
 * `workspace/index.ts` and left the class open. Measured again at the head of
 * this change with the same pattern:
 *
 *     64  sites before
 *     28  sites after
 *     36  converted through `_shared/read-or-refuse.ts`
 *
 * TWO INSTRUMENTS, AND THE FIRST IS THE REAL ONE.
 *
 *   1. EXECUTED. `readRows` / `readRow` / `readRefusal` are imported and run
 *      here, in this process, against a stubbed query that fails. They are
 *      not read — a source-shape assertion proves a guard is written, not
 *      that it fires, and this class of defect was found by execution in the
 *      first place. What is proved: a failed read yields `null`, never `[]`,
 *      and a caller can tell FAILED from EMPTY from FOUND — three answers,
 *      never two.
 *
 *   2. BY SOURCE, bounded per action. The conversions themselves live in a
 *      Deno edge function that builds a live Supabase client at module scope
 *      and cannot be imported into Node, so each converted site is asserted
 *      inside its own action block, where it cannot pass on a neighbour's
 *      code. That is weaker than execution and is said here rather than
 *      implied.
 *
 * WHAT WAS DELIBERATELY NOT CONVERTED, so the count above is not read as a
 * finished job:
 *
 *   · `create_approval`'s two by-id existence checks. They are the two sites
 *     `a-read-that-failed-is-not-an-empty-company-executed.test.mjs` pins by
 *     source as representatives of the 22 fail-closed 404 lookups DECISIONS #2
 *     parked. That decision is the founder's; a sweep does not get to make it.
 *   · `skill_create`'s `revivedGrants` and `skill_retire`'s `inertGrants`.
 *     Already §38-correct by a different route: both are omitted from the
 *     response unless `Array.isArray` holds, so a failed read renders no
 *     number rather than a zero.
 *   · `social_post_create`'s `slotRows` WAS on this list, as "fails CLOSED
 *     on purpose". Closed for the write, and not for the sentence: the 409 it
 *     fell into told them "You have no fixed hours yet" about hours the user had
 *     declared. Converted 2026-09-29 (audit F204), executed in
 *     `an-unreadable-fixed-hour-is-not-no-fixed-hours.test.mjs`.
 *   · `os`'s workspace re-read, which falls back to the row `resolveAuth`
 *     already loaded rather than to an invented one.
 *   · `signup_status`'s `sr.auth.getUser`, where an error IS the answer: an
 *     unverifiable bearer is an anonymous caller. Since 2026-09-27 (C4) the
 *     error is destructured and branched on rather than dropped, so the
 *     plan's decider — the literal `const { data } = await` in this file —
 *     reads 0, and the behaviour is unchanged.
 *
 * The remaining 11 (28 until 2026-09-27, 27 until 2026-09-28, 12 until
 * 2026-09-29) are the pinned
 * sites above plus dedupe/race reads, each named beside `PLANE_CEILING` below.
 * The ceiling at the bottom of this file is what stops that number from going
 * back up.
 *
 * C4, 2026-09-27 — THE LOOKUP THAT DECIDES WHETHER THE USER HAS A COMPANY AT ALL.
 * `_shared/workspace-lookup.ts` `workspacesForEmail` discarded both of its
 * read errors, so a failed SELECT was "this person owns nothing": `list`
 * answered `workspaces: []` (every SPA boot path sends that to /onboarding)
 * and `ensure` minted a second company. It now throws `WorkspaceLookupFailed`
 * and every caller refuses with `workspace_read_failed`. Executed below, and
 * the plane-wide ceiling at the bottom covers every other function directory
 * so the pattern cannot move next door while this file's count falls.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = readFileSync(join(ROOT, "functions/workspace/index.ts"), "utf8");
const HELPER = readFileSync(join(ROOT, "functions/_shared/read-or-refuse.ts"), "utf8");

const { readRows, readRow, readRefusal } = await import(
  pathToFileURL(join(ROOT, "functions/_shared/read-or-refuse.ts")).href
);
const lookup = await import(
  pathToFileURL(join(ROOT, "functions/_shared/workspace-lookup.ts")).href
);
const AUTH = readFileSync(join(ROOT, "functions/_shared/auth.ts"), "utf8");
const BILLING = readFileSync(join(ROOT, "functions/billing/index.ts"), "utf8");

/** What a postgrest builder resolves to when the database refused. */
const failed = (message = "connection reset by peer", code = "08006") =>
  Promise.resolve({ data: null, error: { message, code } });
/** …and when it succeeded. `null` data is what postgrest hands back for a
 *  `.maybeSingle()` that matched nothing, and for some empty `.in()` reads. */
const ok = (data) => Promise.resolve({ data, error: null });

/** One action's handler body, bounded by the next action's `if`. */
function block(action) {
  const at = SRC.indexOf(`action === "${action}"`);
  assert.ok(at > 0, `action ${action} is gone`);
  const end = SRC.indexOf('if (action === "', at + 10);
  assert.ok(end > at, `HARNESS: could not bound the ${action} block`);
  return SRC.slice(at, end);
}

/**
 * Is `reason: "<code>"` preceded, WITHIN A BOUNDED WINDOW, by the helper call
 * that is supposed to produce it? `hire_agent`'s block alone is over 23,000
 * characters and carries four different converted codes — "the block contains
 * a `readRow(` somewhere" is true of nearly any block that size regardless of
 * which read a given refusal actually came from, so a mutation that severed
 * ONE code from its read (kept the reason literal, kept some OTHER unrelated
 * readRow call elsewhere in the same action) would satisfy that check while
 * the refusal it names had become decoration. 1000 characters is measured,
 * not guessed: the farthest genuine call site in this file today —
 * `social_connect_key`'s write, whose `.upsert({...})` payload sits between
 * the read and its refusal — is 867 characters back; `hire_agent`'s block is
 * roughly 27 times that.
 */
function readNearCode(src, code, window = 1000) {
  const at = src.indexOf(`reason: "${code}"`);
  if (at < 0) return false;
  const before = src.slice(Math.max(0, at - window), at);
  return /await readRow\(|await readRows\(/.test(before);
}

describe("executed: a failed read is null, and an empty table is []", () => {
  it("readRows hands back rows: null on a failure — never an empty list", async () => {
    const r = await readRows(failed("relation does not exist", "42P01"));
    assert.equal(r.rows, null, "a failed read must not be an empty collection");
    assert.notDeepEqual(r.rows, [], "[] here is the whole defect");
    assert.equal(r.error.message, "relation does not exist");
    assert.equal(r.error.code, "42P01");
  });

  it("and rows: [] with error: null when the table really was empty", async () => {
    const r = await readRows(ok([]));
    assert.deepEqual(r.rows, []);
    assert.equal(r.error, null);
  });

  it("so FAILED, EMPTY and FOUND are three answers, not two", async () => {
    // This is the whole point restated as the caller experiences it. If the
    // first two ever collapse, the founder is shown an empty company.
    const say = (r) => (r.error ? "unknown" : (r.rows.length ? "found" : "empty"));
    assert.equal(say(await readRows(failed())), "unknown");
    assert.equal(say(await readRows(ok([]))), "empty");
    assert.equal(say(await readRows(ok([{ id: "a" }]))), "found");
  });

  it("readRows treats a null data on a successful read as empty, not as a failure", async () => {
    const r = await readRows(ok(null));
    assert.deepEqual(r.rows, []);
    assert.equal(r.error, null);
  });

  it("readRow keeps 'we could not look' apart from 'it is not there'", async () => {
    const couldNotLook = await readRow(failed("timeout"));
    assert.equal(couldNotLook.row, null);
    assert.equal(couldNotLook.error.message, "timeout");

    const notThere = await readRow(ok(null));
    assert.equal(notThere.row, null);
    assert.equal(notThere.error, null, "an absent row is not a failure");

    const there = await readRow(ok({ id: "m1" }));
    assert.deepEqual(there.row, { id: "m1" });
    assert.equal(there.error, null);
  });
});

describe("executed: the refusal a failed read answers with", () => {
  /* Register E1: this pinned `detail: "could not connect"` — the database's
   * own sentence handed to every caller of 57 workspace sites (browser,
   * member, machine token), while every other failure on the plane had moved
   * to internalError: a code for the caller, the words for the log. Executed
   * with a marker now, the way a-server-failure-names-no-table does it. */
  it("carries the code and the founder's sentence; the database's own words go to the log", () => {
    const MARK = "permission denied for relation public.READREFUSAL_MARK";
    const log = [];
    const realError = console.error;
    console.error = (...a) => { log.push(a.map(String).join(" ")); };
    let body;
    try {
      body = readRefusal({
        reason: "repository_read_failed",
        fault: { message: MARK, code: "42501" },
        sentence: "The registered repositories could not be read.",
      });
    } finally {
      console.error = realError;
    }
    assert.equal(body.reason, "repository_read_failed");
    assert.equal(body.error, "The registered repositories could not be read.");
    assert.equal(body.code, "internal_error");
    assert.ok("detail" in body, "the key stays: the SPA's Unknown state keys on an explicit null");
    assert.equal(body.detail, null);
    assert.ok(!JSON.stringify(body).includes("READREFUSAL_MARK"), `the caller got the database's sentence: ${JSON.stringify(body)}`);
    assert.ok(log.some((l) => l.includes("READREFUSAL_MARK") && l.includes("repository_read_failed")),
      "the database's sentence reached no log line — the detail was lost, not kept");
  });

  it("and never a collection — a refusal that carries [] is the defect again", () => {
    const body = readRefusal({
      reason: "agents_read_failed",
      fault: { message: "x" },
      sentence: "s",
    });
    for (const [k, v] of Object.entries(body)) {
      assert.ok(!Array.isArray(v), `${k} is a list on a refusal body`);
    }
  });

  it("detail is an explicit null when the fault said nothing, never an absent key", () => {
    const body = readRefusal({ reason: "agent_read_failed", fault: null, sentence: "s" });
    assert.ok("detail" in body, "an absent key reads as 'nothing was wrong'");
    assert.equal(body.detail, null);
  });
});

describe("the helper cannot be typed back into the defect", () => {
  it("returns rows: null — not [] — on the failure arm", () => {
    assert.match(HELPER, /return \{ rows: null, error: res\.error \};/);
    assert.match(HELPER, /return \{ row: null, error: res\.error \};/);
  });

  it("and no caller coerces its answer back to an empty list", () => {
    assert.doesNotMatch(SRC, /\.rows \|\| \[\]/, "`|| []` is the default that IS the defect");
    assert.doesNotMatch(SRC, /\.row \|\| \{\}/);
  });

  it("every refusal it builds is a `reason:` literal the plane-wide enumerator can see", () => {
    // `every-refusal-this-plane-can-emit-is-named-somewhere` scans for the
    // literal `reason: "…"`. A positional first argument would hide every
    // refusal built through this helper from that ratchet — a tidier plane
    // with fewer graded refusals, which is a loss dressed as a cleanup.
    assert.doesNotMatch(SRC, /readRefusal\(\s*"/, "readRefusal takes a named `reason:`, never a positional code");
    assert.match(HELPER, /refusal: \{ reason: string; fault\?: ReadFault \| null; sentence: string \}/);
  });
});

/**
 * Every converted site, inside its own action's block. `[action, code]` —
 * the code is emitted there and the read that produces it goes through the
 * helper, so neither half can drift out from under the other.
 */
const CONVERTED = [
  ["complete_device_pair", "workspace_read_failed"],
  ["register_push", "push_registration_read_failed"],
  ["hire_agent", "free_plan_check_unreadable"],
  ["hire_agent", "repository_read_failed"],
  ["hire_agent", "agents_read_failed"],
  ["skill_grant", "skill_read_failed"],
  ["skill_grant", "agent_read_failed"],
  ["employee_create", "free_plan_check_unreadable"],
  ["employee_create", "agents_read_failed"],
  ["social_slot_retire", "social_slot_retire_failed"],
  ["schedule_create", "agent_read_failed"],
  ["schedule_retire", "schedule_retire_failed"],
  ["social_media_confirm", "social_media_read_failed"],
  ["social_media_confirm", "social_media_confirm_failed"],
  ["social_post_create", "social_media_read_failed"],
  ["social_post_create", "agents_read_failed"],
  ["social_post_reschedule", "social_post_read_failed"],
  ["social_connect_key", "social_account_write_failed"],
  ["social_disconnect", "social_disconnect_write_failed"],
  ["create_objective", "agent_read_failed"],
  ["company_map", "repository_read_failed"],
  ["founder_instruct", "agent_read_failed"],
  ["start_machine_mission", "agent_read_failed"],
  ["start_fleet_mission", "agent_read_failed"],
  ["assign_agent_environment", "agent_read_failed"],
  ["assign_agent_environment", "agent_environment_write_failed"],
  ["retire_repo", "repository_read_failed"],
  ["mission_detail", "mission_read_failed"],
];

/**
 * The machine read, converted ONCE (register W5). hire_agent,
 * start_machine_mission, start_fleet_mission and assign_agent_environment were
 * in CONVERTED above with `environment_read_failed`, each emitting it from its
 * own hand-written copy of the by-id check. That check is now
 * `requireListedEnvironment` in _shared/environment-archive.ts, so each door
 * must call it, and the helper must emit the code from its own read. The
 * outcome itself is executed per door in an-archived-machine-is-not-offered-work.
 */
const MACHINE_DOORS = ["hire_agent", "employee_create", "start_machine_mission", "start_fleet_mission", "assign_agent_environment"];
const ENV_HELPER = readFileSync(join(ROOT, "functions/_shared/environment-archive.ts"), "utf8");

describe("by source: the machine read refuses by name, through its one helper", () => {
  for (const action of MACHINE_DOORS) {
    it(`${action} checks its machine through requireListedEnvironment`, () => {
      assert.match(block(action), /await requireListedEnvironment\(sr, workspaceId, /,
        `${action} no longer checks the machine it was handed`);
    });
  }
  it("requireListedEnvironment emits environment_read_failed from the read that failed", () => {
    assert.match(ENV_HELPER, /reason: "environment_read_failed"/);
    assert.ok(readNearCode(ENV_HELPER, "environment_read_failed"),
      "environment_read_failed has no readRow( near it — the refusal is decoration");
  });
});

describe("HARNESS: the coupling check itself can tell tied from merely-nearby", () => {
  it("finds a read that genuinely precedes the refusal", () => {
    const tied = 'const x = await readRow(sr.from("a").select("*").maybeSingle());\n'
      + 'if (x.error) return json(readRefusal({ reason: "a_read_failed", fault: x.error, sentence: "s" }), 500);';
    assert.ok(readNearCode(tied, "a_read_failed"));
  });

  it("does NOT credit a read call that belongs to a different, unrelated refusal", () => {
    /* This is the exact shape the un-windowed check could not distinguish
     * from the one above: a real `readRow(` sits in the text, and the code
     * genuinely appears — but that call feeds a DIFFERENT branch, over 1000
     * characters before this refusal, the way one severed read inside a large
     * multi-code action (hire_agent is 23,000+ characters with four codes)
     * would look after a mutation kept the reason literal and some other
     * read alive elsewhere in the same block. */
    const severed = 'const x = await readRow(sr.from("a").select("*").maybeSingle());\n'
      + "x".repeat(1200)
      + '\nif (someHardcodedTrueThing) return json(readRefusal({ reason: "b_read_failed", fault: null, sentence: "s" }), 500);';
    assert.ok(!readNearCode(severed, "b_read_failed"),
      "HARNESS: a read over 1000 characters away must not count as coupled");
  });
});

describe("by source: every converted site refuses by name, in its own handler", () => {
  for (const [action, code] of CONVERTED) {
    it(`${action} emits ${code}`, () => {
      const b = block(action);
      assert.match(b, new RegExp(`reason: "${code}"`),
        `${action} no longer names ${code} — a failed read there is silent again`);
      // NOT "somewhere in this action's block" — a block this size can carry
      // several converted reads, and a helper call anywhere in it says
      // nothing about which refusal it belongs to. The read must sit within
      // 1000 characters BEFORE this specific `reason:` literal.
      assert.ok(readNearCode(b, code),
        `${action}'s ${code} has no readRow(/readRows( call near it — the refusal `
        + "is decoration, not the read that failed");
    });
  }
});

describe("the sites whose failure was a WRONG WRITE, not a wrong number", () => {
  it("advance stops deciding for an objective whose mission window it could not read", () => {
    // `linked` answers "is anything already running for this objective". A
    // dropped error answered "nothing", and the loop enqueued a SECOND
    // mission into the same checkout — paid for twice.
    const b = block("advance");
    // 2026-09-30 (TECH-DEBT E5): the read is issued through `linkedQuery`,
    // with and without `founder_stopped_at`; both issues go through readRows,
    // and the one result the check below reads is `linkedRead`.
    assert.match(b, /const linkedQuery = \(withMarker: boolean\) => readRows\(sr\s*\n\s*\.from\("missions"\)/);
    assert.match(b, /let linkedRead = await linkedQuery\(true\);\s*if \(linkedRead\.error && isMissingFounderStopColumn\(linkedRead\.error\)\) \{\s*linkedRead = await linkedQuery\(false\);\s*\}/);
    assert.match(b, /if \(linkedRead\.error\) \{[\s\S]{0,400}?skipped\.push\(/);
    assert.match(b, /could not read this objective's missions/);
    assert.match(b, /const linked = linkedRead\.rows;/);
  });

  it("the runs-exhausted card says so when it could not be written", () => {
    // The one card that tells them the company stopped starting work. A
    // dropped error meant it was never raised AND never mentioned.
    const b = block("advance");
    assert.match(b, /const billingWrite = await readRow\(sr\.from\("approvals"\)\.insert\(/);
    assert.match(b, /if \(billingWrite\.error\) \{[\s\S]{0,400}?blocked\.push\(/);
    assert.match(b, /your company has stopped starting work and has not been told/);
  });

  it("schedules_due tells a blocked schedule apart from an unreadable one", () => {
    const b = block("schedules_due");
    /* Changed 2026-09-29 (audit wave 2, F30): this used to pin
     * `await skip("schedule_agent_read_failed")`, and `skip` SPENDS the
     * occurrence — a read that failed moved them 09:00 to tomorrow. An
     * unreadable employee now defers the row (next_due_at untouched, the tick
     * answers 500); executed in a-passing-failure-does-not-spend-their-nine-oclock. */
    assert.match(b, /if \(schedAgent\.error\) \{ defer\("schedule_agent_read_failed", schedAgent\.error\); continue; \}/);
    assert.match(b, /if \(!agent\) \{ await skip\("schedule_agent_missing"\); continue; \}/,
      "the honest 'this employee is gone' must survive beside it");
  });

  it("the free-plan employee cap no longer fails open", () => {
    // An unreadable `agents` table was a company with nobody in it, so a free
    // workspace hired its second employee past the thing the product sells.
    for (const action of ["hire_agent", "employee_create"]) {
      const b = block(action);
      assert.match(b, /if \((capRead|employeeCapRead)\.error\) \{/);
      assert.match(b, /reason: "free_plan_check_unreadable"/);
      /* The refusal is `freeSeatRefusal`'s (register W3), whose literal
       * `reason: "free_agent_cap"` lives in _shared/agent-retire.ts. */
      assert.match(b, /freeSeatRefusal\((capRead|employeeCapRead)\.rows\)/, `${action} must still refuse a real second hire`);
    }
  });

  it("the endpoint-ownership guard on register_push no longer fails open", () => {
    const b = block("register_push");
    assert.match(b, /if \(heldRead\.error\) \{/);
    assert.match(b, /this endpoint is registered to another workspace/,
      "the real 409 must survive beside the refusal");
  });

  it("social_disconnect does not answer 404 over a credential that is still live", () => {
    const b = block("social_disconnect");
    assert.match(b, /if \(cut\.error\) \{/);
    assert.match(b, /reason: "social_disconnect_write_failed"/);
    assert.match(b, /that network is not connected here/,
      "the genuine 'never connected' 404 must survive");
  });
});

describe("the decision this pass did NOT make", () => {
  it("create_approval's two pinned 404 lookups are untouched", () => {
    // They are the two sites a-read-that-failed-is-not-an-empty-company-
    // executed.test.mjs pins as representatives of the 22 fail-closed 404
    // lookups DECISIONS-2026-09-06 #2 parked. Converting the class is the
    // founder's call. If this ever goes red, that decision was taken by a
    // sweep rather than by them.
    const b = block("create_approval");
    assert.match(b, /const \{ data: m \} = await sr\.from\("missions"\)\.select\("id"\)/);
    assert.match(b, /const \{ data: o \} = await sr\.from\("objectives"\)\.select\("id"\)/);
  });

  it("the two counts that were already §38-correct were not churned", () => {
    assert.match(block("skill_create"), /revived = Array\.isArray\(revivedGrants\)/);
    assert.match(block("skill_retire"), /Array\.isArray\(inertGrants\)/);
  });
});

describe("the size of what is left, stated rather than implied", () => {
  /**
   * The same pattern DECISIONS #2 counted: `const { data }` / `const { data:
   * x }`, excluding the lines inside block comments that quote it.
   */
  function discardSites(src) {
    return src.split("\n").filter((l) =>
      /const \{\s*data(?::\s*\w+)?\s*\}\s*=/.test(l) && !l.trim().startsWith("*"),
    ).length;
  }

  it("the scan can still see the pattern it is counting", () => {
    // If this collapses to zero the regex stopped matching and the ceiling
    // below became vacuously true — the shape of self-certification this
    // repository has been bitten by before.
    assert.ok(discardSites(SRC) > 5, "the scan found almost nothing — it is broken, not the file");
    assert.equal(
      discardSites('const { data } = await x;\nconst { data: y } = await z;\nconst { data, error } = await q;'),
      2,
      "HARNESS: the scan must count discards and skip the checked form",
    );
  });

  it("is 11, and is a ceiling rather than a target", () => {
    // 64 before the first pass, 36 converted; 28 → 27 on 2026-09-27 when
    // signup_status's getUser kept its error; 27 → 12 on 2026-09-28 (C4,
    // continued — see the plane table below for what the 11 are); 12 → 11
    // on 2026-09-29 when social_post_create's slotRows kept its error. This number
    // may only go DOWN: a ceiling that stays put while the debt falls stops
    // measuring anything, and a ceiling that rises is an allowance.
    const n = discardSites(SRC);
    assert.ok(
      n <= 11,
      `${n} reads in workspace/index.ts still discard their error; the recorded debt is 11. `
      + "Convert one, or say here why it may stay.",
    );
  });

  it("the plan's decider: the bare `const { data } = await` is gone from workspace/index.ts", () => {
    // docs/PLAN-TO-100-2026-09-24.md C4: `grep -c "const { data } = await"
    // workspace/index.ts` → 0. It was 1 on 09-24 (signup_status). Counted the
    // way grep counts it, comment lines included, so this and the plan's
    // command can never disagree.
    const n = SRC.split("\n").filter((l) => l.includes("const { data } = await")).length;
    assert.equal(n, 0, `${n} bare \`const { data } = await\` in workspace/index.ts — C4 is open again`);
  });
});

/**
 * EVERY OTHER FUNCTION DIRECTORY, measured 2026-09-27 with the same scan.
 *
 * The ceiling above covers one file. Without this the pattern moves next door
 * — into `_shared/`, where one helper serves every handler — and the file-level
 * count falls while the plane's does not. Every entry may only go DOWN, and a
 * file that is not listed has a ceiling of zero: a NEW discard anywhere in
 * `supabase/functions/` fails here until someone writes its number, and why,
 * into this table.
 *
 * 2026-09-28: every entry but workspace/index.ts reached zero. What the
 * triage above called "a refusal, not a company" was worse in one place:
 * `signup-gate.ts`'s bootstrap read answered a failure as "no workspaces
 * exist yet" and ADMITTED the caller as the plane's first founder. The
 * converted sites are executed or pinned in
 * `a-failed-read-is-refused-not-guessed-across-the-plane.test.mjs`.
 */
const PLANE_CEILING = {
  /* 68 across eleven files on 2026-09-27; 12 in one file on 2026-09-28; 11
   * on 2026-09-29 (social_post_create's slotRows, audit F204). The
   * other ten files are at zero, and a file that is not listed has a ceiling
   * of zero, so each of them fails here the day it drops an error again.
   *
   * What the 11 in workspace/index.ts are, each left on purpose:
   *   · 2  create_approval's `m` / `o` — pinned above; the founder's decision.
   *   · 2  skill_create's revivedGrants, skill_retire's inertGrants — already
   *        §38-correct via `Array.isArray`, pinned above.
   *   · 1  `os`'s workspace re-read — falls back to the row resolveAuth loaded.
   *   · 2  dedupe reads AFTER a committed write or inside a schedule tick
   *        (hire_agent's first-work `existingFirst`, schedules_due's
   *        `existing`): refusing there would misreport a committed hire, or
   *        spend a schedule's occurrence; the insert that follows is guarded
   *        by `missions_dedupe_uq`, which is the real check.
   *   · 4  `raced` re-reads after a unique-violation insert: the violation
   *        already proved the row exists, and a failed re-read falls through
   *        to release + 500 — closed, never a second mission. */
  "workspace/index.ts": 11,
};

describe("the size of what is left, across the whole plane", () => {
  function discards(src) {
    return src.split("\n").filter((l) =>
      /const \{\s*data(?::\s*\w+)?\s*\}\s*=/.test(l) && !l.trim().startsWith("*"),
    ).length;
  }
  function walk(dir) {
    return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(join(dir, e.name)) : (e.name.endsWith(".ts") ? [join(dir, e.name)] : []));
  }
  function measure(root) {
    return Object.fromEntries(
      walk(root)
        .map((f) => [relative(root, f).split(sep).join("/"), discards(readFileSync(f, "utf8"))])
        .filter(([, n]) => n > 0),
    );
  }
  const FUNCTIONS = join(ROOT, "functions");
  const measured = measure(FUNCTIONS);

  it("the walk sees the plane (not a vacuous zero)", () => {
    assert.ok(walk(FUNCTIONS).length > 30, "HARNESS: the walk found almost no .ts files");
    /* This read `Object.keys(measured).length >= 5` until 2026-09-28 — a
     * proxy that coupled "the scan works" to "at least five files are still
     * in debt", so it went red the day the debt fell to one file. Replaced by
     * two checks that do not depend on the debt and are stronger than it:
     *
     *   1. on the real tree, the scan still sees the two sites that are PINNED
     *      to stay (create_approval's `m` / `o`, asserted above) — a scan that
     *      cannot see those cannot see anything;
     *   2. on a planted tree, the same walk + scan finds a discard in each of
     *      five files across nested directories, and skips the checked form. */
    assert.ok((measured["workspace/index.ts"] ?? 0) >= 2,
      "HARNESS: the scan no longer sees create_approval's pinned sites — it is broken");
    const planted = mkdtempSync(join(tmpdir(), "discard-scan-"));
    try {
      mkdirSync(join(planted, "_shared"));
      mkdirSync(join(planted, "a", "b"), { recursive: true });
      const files = ["one.ts", "_shared/two.ts", "a/three.ts", "a/b/four.ts", "a/b/five.ts"];
      for (const f of files) {
        writeFileSync(join(planted, f),
          "const { data } = await x;\nconst { data, error } = await y;\n * const { data } = in a comment\n");
      }
      writeFileSync(join(planted, "clean.ts"), "const { data: rows, error } = await z;\n");
      const got = measure(planted);
      assert.deepEqual(Object.keys(got).sort(), [...files].sort(),
        "HARNESS: the scan must find one discard in each planted file and none in the clean one");
      assert.ok(Object.values(got).every((n) => n === 1), "HARNESS: the checked form or a comment line was counted");
    } finally {
      rmSync(planted, { recursive: true, force: true });
    }
  });

  it("no file holds more discarded read errors than its recorded ceiling, and no new file holds any", () => {
    const over = Object.entries(measured)
      .filter(([f, n]) => n > (PLANE_CEILING[f] ?? 0))
      .map(([f, n]) => `${f}: ${n} (ceiling ${PLANE_CEILING[f] ?? 0})`);
    assert.deepEqual(over, [], "a read that drops its error came back: " + over.join("; "));
  });

  it("the workspace lookup is at zero and stays there", () => {
    assert.equal(measured["_shared/workspace-lookup.ts"] ?? 0, 0,
      "workspacesForEmail drops a read error again — a failed read is an empty company");
  });
});

describe("C4 executed: a failed workspace lookup is not 'the user has no company'", () => {
  /** A client whose two workspace reads answer as told. */
  function sr({ owned = { data: [] }, membered = { data: [] } } = {}) {
    return {
      from() {
        let which = null;
        const q = {
          select: () => q,
          eq: () => { which = "owned"; return q; },
          contains: () => { which = "membered"; return q; },
          order: () => q,
          limit: () => Promise.resolve(which === "owned" ? owned : membered),
        };
        return q;
      },
    };
  }
  const fault = { data: null, error: { message: "connection reset by peer", code: "08006" } };

  it("an owner-read failure throws WorkspaceLookupFailed — never []", async () => {
    await assert.rejects(
      () => lookup.workspacesForEmail(sr({ owned: fault }), "a@example.com"),
      (e) => e instanceof lookup.WorkspaceLookupFailed && e.fault.message === "connection reset by peer",
    );
  });

  it("a member-read failure throws too, even when the owner read found nothing", async () => {
    await assert.rejects(
      () => lookup.workspacesForEmail(sr({ membered: fault }), "a@example.com"),
      (e) => e instanceof lookup.WorkspaceLookupFailed,
    );
  });

  it("and a real 'owns nothing' is still [] — the honest empty survives", async () => {
    assert.deepEqual(await lookup.workspacesForEmail(sr(), "a@example.com"), []);
    const found = await lookup.workspacesForEmail(sr({ owned: { data: [{ id: "w1" }], error: null } }), "a@example.com");
    assert.deepEqual(found.map((w) => w.id), ["w1"]);
  });
});

describe("C4 by source: every caller of the lookup refuses by name", () => {
  it("resolveAuth answers 503 workspace_read_failed, and the placeholder is not on that arm", () => {
    const at = AUTH.indexOf("let workspace = await workspaceForEmail(sr, email);");
    assert.ok(at > 0, "resolveAuth no longer resolves the session through the lookup");
    const tail = AUTH.slice(at, AUTH.indexOf("\n}\n", at));
    const catchAt = tail.indexOf("} catch (e) {");
    assert.ok(catchAt > 0, "the lookup is not inside a try — a failure escapes as an empty company or a 500");
    assert.ok(tail.indexOf("_pending_ensure: true") > 0 && tail.indexOf("_pending_ensure: true") < catchAt,
      "HARNESS: the 'no company yet' placeholder moved out of the success arm");
    const failureArm = tail.slice(catchAt);
    assert.doesNotMatch(failureArm, /_pending_ensure|mode: "user_jwt"/,
      "the failure arm lands a session — a failed lookup is 'the user has no company' again");
    assert.match(tail.slice(catchAt), /status: 503,\s*\n\s*reason: "workspace_read_failed"/);
  });

  it("list/ensure and the pending-ensure re-read refuse instead of answering [] or minting", () => {
    const listAt = SRC.indexOf("rows = await workspacesForEmail(sr, email);");
    assert.ok(listAt > 0, "HARNESS: the list branch's lookup moved");
    assert.match(SRC.slice(listAt, listAt + 600), /reason: "workspace_read_failed"[\s\S]{0,200}\}\), 503\);/);
    assert.doesNotMatch(SRC, /\(rows \|\| \[\]\)\.map\(withOwnFacts\)/, "`rows || []` is the empty company again");
    const ensureAt = SRC.indexOf("existing = await workspaceForEmail(sr, email);");
    assert.ok(ensureAt > 0, "HARNESS: the ensure re-read moved");
    assert.match(SRC.slice(ensureAt, ensureAt + 500), /reason: "workspace_read_failed"/);
    assert.match(BILLING, /existing = await workspaceForEmail\(sr, email\);[\s\S]{0,300}reason: "workspace_read_failed"/);
    // A `.catch(() => [])` on the lookup would leave every refusal above in
    // place and unreachable — the empty company again, behind a tidy handler.
    for (const [name, src] of [["workspace", SRC], ["auth", AUTH], ["billing", BILLING]]) {
      assert.doesNotMatch(src, /[wW]orkspaces?ForEmail\(sr, email\)\s*\.catch\(/, `${name} swallows the lookup failure`);
    }
  });

  it("the four user-facing doors answer an auth failure with its own status", () => {
    for (const fn of ["workspace", "billing", "answer", "notify"]) {
      const src = readFileSync(join(ROOT, `functions/${fn}/index.ts`), "utf8");
      const degraded = src.indexOf('if (auth.mode === "none" && auth.status) return json({ error: auth.error, reason: auth.reason }, auth.status);');
      const unauth = src.indexOf('if (auth.mode === "none") return json({ error: auth.error || "Unauthorized" }, 401);');
      assert.ok(degraded > 0 && degraded < unauth,
        `${fn} answers every auth failure 401 — a degraded plane reads as signed out`);
    }
  });
});
