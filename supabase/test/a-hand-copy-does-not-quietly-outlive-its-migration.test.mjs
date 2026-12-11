/**
 * A HAND COPY DOES NOT QUIETLY OUTLIVE ITS MIGRATION.
 *
 * `test/harness/supabase-plane/supabase-fake.js` stands in for
 * `@supabase/supabase-js` so `workspace/index.ts` and `report/index.ts` run
 * end to end with no network and no database. Six of its `rpc()` branches are
 * single-threaded JS copies of the WHERE-clauses of `claim_mission_first`,
 * `claim_mission_heartbeat`, `close_mission`, `release_mission_lease`,
 * `release_mission_run` and `reserve_mission_run` — its own header says so.
 * `create or replace function` means a later migration can change any of
 * those clauses without ever touching the fake, and the harness would keep
 * exiting 0 while quietly testing a Postgres function that no longer exists.
 *
 * THIS WAS NOT HYPOTHETICAL. Measured 2026-08-30, writing this guard:
 *
 *   - `claim_mission_first`'s hand copy still matched only `machine_queue`
 *     and `fleet_queue`, and capped only `machine_queue`. The migration that
 *     actually defines it, two migrations later
 *     (`20260829180000_a_company_map_is_derived_on_her_machine_and_only_the_map_comes_up.sql`),
 *     added a third claimable kind, `scan_queue`, and moved the cap so it
 *     excuses only `fleet_queue` — meaning `scan_queue` is now capped too. A
 *     scan mission claimed through the fake would have been refused as an
 *     unclaimable kind; the real database would have claimed it.
 *   - `reserve_mission_run`'s hand copy still read `plan === "founder"` and
 *     never touched `runs_month_key`. The migration that actually defines it
 *     (`20260824140000_the_free_plan_month_actually_ends.sql`) added `'pro'`
 *     to the unlimited plans and a UTC month-key reset. The stale copy did not
 *     just miscount — `runsAllowance()` (`_shared/plan-limits.ts`) reads
 *     `runs_month_key` to decide what period `runs_used` belongs to, so the
 *     end-to-end harness's own "usage" field silently reported `used: 0` for
 *     a workspace that had just spent its first run of the month, because the
 *     fake never wrote the key `runsAllowance` was reading. Nothing asserted
 *     that field's value, so nothing was red.
 *
 * Both were fixed in `supabase-fake.js` the same day this file was written.
 * NEITHER migration was named in the fake's own header, which is why this
 * guard does not pin migration FILENAMES by hand either — that is precisely
 * the list that went stale. It scans every migration, in order, for each
 * RPC's LAST `create or replace function public.<name>(...)` — the same
 * "latest wins, in file order" technique `a-row-of-nulls-is-not-a-yes.test.mjs`
 * and `paying-for-pro-lifts-the-run-cap.test.mjs` already use for one function
 * each — and pins a digest of what it finds. A migration that changes any of
 * these six bodies moves the digest (or the file, or both); a migration that
 * only reformats one does too, on purpose — a false alarm here costs one
 * re-read and a one-line re-pin, and that is cheap next to a silent drift.
 *
 * The failure message always names which RPC and which migration file to
 * re-read, and says where the JS copy that needs updating lives, because a
 * refusal you cannot act on is a dead end.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { latestFunctionDefinition } from "./lib/latest-migration-definition.mjs";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(SUPA, "..");
const FAKE = join(REPO, "test/harness/supabase-plane/supabase-fake.js");

/** The six RPCs supabase-fake.js hand-copies. Order matches its own header. */
const RPCS = [
  "claim_mission_first",
  "claim_mission_heartbeat",
  "close_mission",
  "release_mission_lease",
  "release_mission_run",
  "reserve_mission_run",
  "seat_sync_lease_acquire",
  "seat_sync_lease_release",
];

/**
 * The LAST `create or replace function public.<rpcName>(...)` body across all
 * migrations, in filename (== chronological) order — `latestFunctionDefinition`
 * (`test/lib/latest-migration-definition.mjs`), the shared helper this file's
 * own header introduced and `bounded-claims.test.mjs` now imports too, so
 * "find the latest definition" has exactly one implementation instead of a
 * third hand-duplicated copy. `create or replace` means later always wins;
 * none of these six is ever `drop function`-ed (only `claim_mission`, a
 * different name, is — see `a-row-of-nulls-is-not-a-yes.test.mjs`).
 */
function latestDefinition(rpcName) {
  return latestFunctionDefinition(SUPA, rpcName);
}

/** Whitespace-normalized so pure re-indentation cannot fire this — content only. */
function digest(body) {
  return createHash("sha256").update(body.replace(/\s+/g, " ").trim()).digest("hex");
}

/**
 * PINNED 2026-08-30, against the migrations on disk the day both real drifts
 * above were found and fixed. If a case below fails, the migration named is
 * the one to re-read; the fix is `supabase-fake.js`'s matching
 * `if (name === "<rpc>")` branch, not this pin — update the branch first, on
 * the evidence of the new WHERE-clause, then recompute and replace the digest
 * here so the guard is watching the corrected copy, not silencing itself.
 *
 * `close_mission` RE-PINNED 2026-09-01, IN THAT ORDER, AND THIS GUARD IS WHY
 * THE ORDER MATTERS. This is not a hypothetical this file's header is
 * warning a future reader about — it is what happened, the same day, in this
 * session: `20260901130000_a_mission_nothing_measured_is_not_a_failed_mission.sql`
 * added a fourth close status, `inconclusive`, and `test/harness/
 * supabase-plane/supabase-fake.js`'s `close_mission` branch had NO status
 * vocabulary check at all — it would have accepted `'INCONCLUSIVE'`
 * (uppercase) or `'banana'` from a direct `rpc()` caller, silently, and nobody
 * would have known, because `test/harness/supabase-plane/run.js`'s own e2e
 * run only ever closes with `passed: true` → `"completed"`. This suite went
 * red on that gap the same day the migration landed — no hand-run matrix, no
 * scratchpad, a green suite would have hidden it — which is the exact
 * failure mode `a-hand-copy-does-not-quietly-outlive-its-migration.test.mjs`
 * exists to catch, catching an instance of itself.
 *
 * The fix was made FIRST, in `supabase-fake.js` (the four-word vocabulary
 * check, plus the `p_status => NULL` residual reproduced with the SAME
 * divergent message the real function now dies with — both measured against
 * a real cluster the same day, `supabase/test/db-matrices/
 * verdicts-outcomes-employees-close.sql`), and PROVEN, TWICE, by mutating the
 * fixed fake back to the three-word list:
 *
 *   1st mutation (fake fixed, `run.js` NOT yet extended): neither this digest
 *   pin nor `npm run e2e:supabase-plane` went red — the pin never reads
 *   `supabase-fake.js` at all, and the e2e run only ever closed with
 *   `passed: true` → `"completed"`. This pin only proves the JS TEXT matches
 *   the SQL text, never that the JS *behaves* like it; a caller of
 *   `rpc("close_mission", …)` with a status this fake mishandled was watched
 *   by NOTHING. Reported rather than silently repaired.
 *
 *   2nd mutation (after `run.js` was extended with behavioural assertions for
 *   the vocabulary — 'inconclusive' succeeds and is carried, uppercase
 *   'INCONCLUSIVE' and junk are refused, 'completed' still succeeds, and the
 *   NULL residual is pinned against the fake directly): `npm run
 *   e2e:supabase-plane` went red, EXACTLY ONE assertion — "a close with
 *   status 'inconclusive' succeeds and the mission ends carrying it" — with
 *   every other new assertion staying green, because only 'inconclusive' both
 *   clears `report/index.ts`'s own four-word check AND depends on the fake's
 *   own `close_mission` branch accepting it. Restored; `diff` confirmed
 *   byte-identical. That is the guard this drift needed and did not have
 *   until today.
 *
 * Only after both the fix and the new behavioural coverage were proven this
 * way was this pin's `close_mission` entry advanced below — never the other
 * way around.
 *
 * THIS GUARD'S OWN RECORD, FOR THE NEXT PERSON WHO FINDS IT RED: it has never
 * once been advanced without a matching fix landing first. Created 2026-08-30
 * (`87478dc`, "Guard supabase-fake.js's six hand-copied RPCs against
 * migration drift") with all six entries already correct against every
 * migration on disk that day. Touched once since without changing a single
 * digest (`7f9c3be`, "bounded-claims.test.mjs stops checking a migration
 * nobody runs anymore" — pulled the scan into `test/lib/
 * latest-migration-definition.mjs`, `EXPECTED` untouched). Between that
 * creation and today, exactly ONE migration touched any of the six pinned
 * bodies at all: `20260901130000`, `close_mission`, caught and fixed the same
 * day it was written, in this session, on this session's own work — the
 * instance documented above. This guard does not cry wolf.
 */
const EXPECTED = {
  claim_mission_first: {
    file: "20260829180000_a_company_map_is_derived_on_her_machine_and_only_the_map_comes_up.sql",
    digest: "246bdc21cd4727cd443cb6dd401149271697abb01350bbd1908024b9ffc320bf",
  },
  claim_mission_heartbeat: {
    file: "20260817040000_claim_knows_the_fleet_kind.sql",
    digest: "331a741beb7f9fcf1f7361377da0aea81b4bd8adab4227b8198f02e27d70f880",
  },
  close_mission: {
    file: "20260901130000_a_mission_nothing_measured_is_not_a_failed_mission.sql",
    digest: "d15effe4dd4adbb8b3c4ff3d638bc250ac67a648c75aea431e5d3c2ead034774",
  },
  release_mission_lease: {
    file: "20260824090000_a_row_of_nulls_is_not_a_yes.sql",
    digest: "b5f89b69247475224ff4c6fe2b159cb7f52450095972caedac2ce9f4d15b504a",
  },
  release_mission_run: {
    file: "20260824090000_a_row_of_nulls_is_not_a_yes.sql",
    digest: "71ddcaa024f6d324a5811363a79fb4d375935c2b34fbd7193fee56472cbde13c",
  },
  reserve_mission_run: {
    file: "20260824140000_the_free_plan_month_actually_ends.sql",
    digest: "396373dc15eec18aaa57dcd37ab1405dfbac23b1e3425ef476eb2a07bb4ccef6",
  },  seat_sync_lease_acquire: {
    file: "20261005090000_one_seat_sync_per_company_at_a_time.sql",
    digest: "734919922f78586b09c316ea5f6ffe5c99c9a95b6e20336a930d0d80211aec84",
  },
  seat_sync_lease_release: {
    file: "20261005090000_one_seat_sync_per_company_at_a_time.sql",
    digest: "1e96c7496305e0e006c233157fa05907d792daa96de1e644b003e0827de38608",
  },
};

describe("HARNESS — the scan itself finds every pinned RPC", () => {
  for (const rpc of RPCS) {
    it(`some migration currently defines public.${rpc}`, () => {
      assert.ok(latestDefinition(rpc), `no migration defines public.${rpc} — nothing for this guard to pin`);
    });
  }
});

describe("every hand-copied RPC's latest migration body is exactly the one pinned here", () => {
  for (const rpc of RPCS) {
    it(`public.${rpc}`, () => {
      const found = latestDefinition(rpc);
      const expected = EXPECTED[rpc];
      const got = digest(found.body);
      const where = `test/harness/supabase-plane/supabase-fake.js`;

      assert.equal(
        found.file,
        expected.file,
        `public.${rpc} is now LAST defined in ${found.file}, not ${expected.file} as pinned here. ` +
          `Re-read ${found.file}'s WHERE-clause, update ${where}'s "${rpc}" branch to match it, ` +
          `then replace this pin's file and digest for ${rpc}.`,
      );
      assert.equal(
        got,
        expected.digest,
        `public.${rpc}'s body in ${found.file} changed (digest ${got}, pinned ${expected.digest}). ` +
          `Re-read ${found.file}'s WHERE-clause, update ${where}'s "${rpc}" branch to match it, ` +
          `then replace this pin's digest for ${rpc}.`,
      );
    });
  }
});

/**
 * THE ONE TRIGGER THE FAKE COPIES — `agents_free_plan_one_live`, as
 * `freePlanOneLive()` in supabase-fake.js. It is not an `rpc()` branch, so it
 * is kept out of RPCS (whose list the dispatch check below compares against
 * `rpc()`), but it is the same drift: a later `create or replace` could change
 * what the free plan's one seat means and the fake would keep answering the
 * old rule. Pinned 2026-10-10 the same way as the six above — LATEST
 * definition in migration order, file and digest — and the fake's own comment
 * must cite the file that latest definition lives in, so the citation a
 * reader follows from the fake is the body actually in force. Whether the
 * body refuses at all is asked of a real cluster in
 * a-live-cluster-proves-what-source-shape-cannot.test.mjs.
 */
const TRIGGER_COPIES = {
  agents_free_plan_one_live: {
    file: "20260929150000_a_free_company_has_one_employee_however_many_hires_arrive.sql",
    digest: "103fd232e91674990d9673ac26c0b254c9ec1bae2f7bd73f81d78c986d2765cf",
    copy: "freePlanOneLive",
  },
};

describe("the hand-copied trigger's latest migration body is exactly the one pinned here", () => {
  for (const [fn, expected] of Object.entries(TRIGGER_COPIES)) {
    it(`public.${fn}`, () => {
      const found = latestDefinition(fn);
      assert.ok(found, `no migration defines public.${fn} — the fake's ${expected.copy}() copies a function that does not exist`);
      const got = digest(found.body);
      const where = "test/harness/supabase-plane/supabase-fake.js";
      assert.equal(
        found.file,
        expected.file,
        `public.${fn} is now LAST defined in ${found.file}, not ${expected.file} as pinned here. ` +
          `Re-read it, update ${where}'s ${expected.copy}() to match, then replace this pin's file and digest.`,
      );
      assert.equal(
        got,
        expected.digest,
        `public.${fn}'s body in ${found.file} changed (digest ${got}, pinned ${expected.digest}). ` +
          `Re-read it, update ${where}'s ${expected.copy}() to match, then replace this pin's digest.`,
      );
      const fake = readFileSync(FAKE, "utf8");
      assert.ok(fake.includes(`function ${expected.copy}(`), `${where} no longer defines ${expected.copy}()`);
      assert.ok(
        fake.includes(found.file),
        `${where} does not cite ${found.file}, the migration whose ${fn} body is in force — its comment points a reader at a stale body`,
      );
    });
  }
});

describe("the fake implements exactly the RPCs this file pins — no silent extra", () => {
  it("supabase-fake.js's rpc() dispatches on exactly RPCS, nothing added or dropped", () => {
    const whole = readFileSync(FAKE, "utf8");
    /* The body of `rpc()` and nothing else — which is what this guard's own
     * sentence names. Until 2026-09-17 it scanned the whole file, and the
     * query builder above rpc() acquired a `name === "workspaces"` of its own
     * (the one referential cascade the fake copies, on a table delete, not an
     * RPC), which read here as a seventh RPC. The builder's copy is pinned by
     * a-deleted-company-leaves-one-row-saying-so.test.mjs against the
     * migrations' `on delete cascade` clauses; this guard pins RPC bodies. */
    const start = whole.indexOf("async function rpc(");
    assert.ok(start > 0, "HARNESS: supabase-fake.js no longer defines `async function rpc(`");
    const src = whole.slice(start);
    const implemented = new Set([...src.matchAll(/name === "(\w+)"/g)].map((m) => m[1]));
    const pinned = new Set(RPCS);
    for (const name of implemented) {
      assert.ok(
        pinned.has(name),
        `supabase-fake.js's rpc() now answers "${name}", which this guard does not pin. ` +
          `Add it to RPCS in this file and pin its latest migration body.`,
      );
    }
    for (const name of pinned) {
      assert.ok(
        implemented.has(name),
        `this guard pins "${name}" but supabase-fake.js's rpc() no longer answers it — ` +
          `either it was removed on purpose (drop it from RPCS here too) or the branch was lost by accident.`,
      );
    }
  });
});
