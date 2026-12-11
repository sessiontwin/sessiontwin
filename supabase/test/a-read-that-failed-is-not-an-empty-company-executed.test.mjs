/**
 * A READ THAT FAILED IS NOT AN EMPTY COMPANY — THE FIFTEEN FOUNDER-VISIBLE
 * SITES, EXECUTED.
 *
 * docs/open/DECISIONS-2026-09-06.md #2 triaged 81 `const { data } = await …`
 * reads in workspace/index.ts and named fifteen as founder-visible fiction:
 * a false list, number or headline exactly when the control plane is already
 * degraded. `a-read-that-failed-is-not-an-empty-company.test.mjs` holds the
 * first seven by SOURCE SHAPE and says plainly that is weaker than execution.
 * This file holds the fifteen by EXECUTION: `test/harness/supabase-plane/
 * founder-visible-reads-probe.mjs` imports the real handler with
 * `Deno.serve` intercepted and makes one table — or one specific chain on a
 * table — fail, then records what the founder would have been told.
 *
 * MEASURED BEFORE THE FIX (the same probe against the pre-edit handler,
 * 2026-09-17), with only the named read failing:
 *   list_environments        200 {environments: []}       "no Mac has ever linked"
 *   list_repositories        200 {repositories: []}       "register a repo"
 *   list_github_repos        200 {repos: []}
 *   social_accounts          200 every network "disconnected"
 *   start_repo_scan          400 scan_repo_unregistered   about a registered repo
 *   founder_instruct         400 "repository required — register a repo"
 *   start_machine_mission    400 "repository required — register a repo"
 *   start_fleet_mission      400 "repository required — a fleet runs in one checkout"
 *   hire_agent (health)      200 "This Mac is offline — hire does not invent a queue"
 *   hire_agent (repos)       200 "first work needs one owner/name repo"
 *   advance (objectives)     200 {advanced: 0}            a clean tick over an unread table
 *   advance (agents)         200 {advanced: 0}
 *   advance (missions)       200 {advanced: 1}            a tick that could not see what was running
 *   advance (repos)          200 blocked "registered repo" about a registered repo
 *
 * The six repository sites now go through ONE reader, `loadActiveRepositories`,
 * so they cannot drift again; every site refuses with a `reason:` word the
 * plane-wide enumerator can see; and the refusal is the shape the SPA already
 * renders as Unknown (dadc671: `readRepoAction` → null, `use-workspace-health`
 * → null).
 *
 * THIS PARAGRAPH USED TO SAY "the 22 fail-closed 404 lookups were not
 * touched." That was true the day this file was written and stopped being
 * true on 2026-09-18 (`ff55e8f`, `_shared/read-or-refuse.ts`): most of that
 * class DID get converted, because most of it was the same defect as the
 * fifteen above wearing a 404 instead of a 200 — "that repository is not
 * registered", "that network is not connected here" are false statements
 * about the company, made with exactly as much confidence when the read
 * failed as when the row genuinely was not there. Below, this file now holds
 * the TWO SITES that pass argues should NOT convert, and says why they are a
 * different shape from the fifteen above rather than a smaller version of the
 * same one: `create_approval`'s two by-id checks decline to attach a card to
 * a mission or objective id the caller supplied, when that id cannot be
 * confirmed. Nobody reads a headline off a card that was never raised — there
 * is no sentence rendered anywhere that could be false about the company, only
 * an action that did not happen. That is `docs/open/DECISIONS-2026-09-06.md`
 * #2's open question ("converting the class is the founder's call, not a
 * sweep's"), not a defect this file has already found the answer to, and the
 * assertion below grades the DISTINCTION — a company-wide falsehood versus a
 * declined card — rather than counting untouched lookups, because that count
 * is no longer 22 and is not this file's to keep updating by hand.
 *
 * `denoAvailable: false` is NOT_MEASURED for every executed case — said in
 * each assertion, never a quiet pass.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = readFileSync(join(ROOT, "functions/workspace/index.ts"), "utf8");
const { denoAvailable, results: R } = planeProbeResults("founder-visible-reads");
const NOT_MEASURED = "NOT_MEASURED: deno is not installed, so the workspace handler was never executed — this is not a pass";

/** A refused read: 500, named, and the list it would have faked is not in the answer. */
function refused(site, reason, listKey) {
  it(`${site}: a failed read is 500 ${reason}, not an empty ${listKey}`, () => {
    assert.ok(denoAvailable, NOT_MEASURED);
    const r = R[site];
    assert.ok(r, `probe recorded nothing for ${site}`);
    assert.equal(r.control.status, 200, `control must be the ordinary 200: ${JSON.stringify(r.control)}`);
    assert.equal(r.failed.status, 500, JSON.stringify(r.failed));
    assert.equal(r.failed.reason, reason);
    assert.equal(r.failed[listKey], null, `${listKey} must not be rendered as [] on a failed read`);
  });
}

describe("executed: the four list responses refuse instead of rendering an empty company", () => {
  refused("list_environments", "environments_read_failed", "environments");
  refused("list_repositories", "repositories_list_read_failed", "repositories");
  refused("list_github_repos", "github_repos_read_failed", "repos");
  refused("social_accounts", "social_accounts_read_failed", "accounts");

  it("the controls really listed something, so the refusal is not the only answer these actions give", () => {
    assert.ok(denoAvailable, NOT_MEASURED);
    assert.ok(R.list_repositories.control.repositories.length >= 1);
    assert.ok(R.list_github_repos.control.repos.length >= 1);
    assert.ok(R.social_accounts.control.accounts.length >= 1);
    assert.ok(Array.isArray(R.list_environments.control.environments));
  });
});

describe("executed: the six repository-resolution sites go through one reader and refuse by one name", () => {
  for (const site of ["founder_instruct", "start_machine_mission", "start_fleet_mission"]) {
    it(`${site}: an unreadable repository list is 500 repositories_read_failed, never "register a repo"`, () => {
      assert.ok(denoAvailable, NOT_MEASURED);
      const r = R[site];
      assert.equal(r.control.status, 200, JSON.stringify(r.control));
      assert.equal(r.failed.status, 500, JSON.stringify(r.failed));
      assert.equal(r.failed.reason, "repositories_read_failed");
      assert.equal(r.failed.blocked, null, "no 'missing: registered repo' fiction");
    });
  }

  it("start_repo_scan: the same refusal, against a control that really queues a scan", () => {
    assert.ok(denoAvailable, NOT_MEASURED);
    const r = R.start_repo_scan;
    assert.equal(r.failed.status, 500);
    assert.equal(r.failed.reason, "repositories_read_failed");
    // Before the fix this answered 400 scan_repo_unregistered about a repo
    // that was registered. Until 2026-09-29 the control was a harness gap —
    // the fake had no .like(), so the control crashed with 500 and this line
    // asserted the crash. The fake now has .like() (supabase-fake.js header),
    // so the control is the ordinary answer and the refusal above is measured
    // against a door that works.
    assert.equal(r.control.status, 200, JSON.stringify(r.control));
    assert.equal(r.control.reason, null, JSON.stringify(r.control));
  });

  it("hire_agent: the hire stands, first work is not queued, and the health is said to be UNKNOWN", () => {
    assert.ok(denoAvailable, NOT_MEASURED);
    const r = R.hire_health;
    assert.equal(r.control.status, 200);
    assert.equal(r.failed.status, 200, "the agent row already exists — a refusal would hide a hire that happened");
    assert.equal(r.failed.reason, "hire_health_read_failed");
    assert.equal(r.failed.unknown, true);
    assert.equal(r.failed.activity, "standing_by");
    assert.equal(r.failed.first_work, null);
    assert.equal(r.failed.health, null);
    assert.match(String(r.failed.blocked?.why), /could not be read/);
    assert.doesNotMatch(String(r.failed.blocked?.why), /offline|not connected/, "the old fiction");
  });

  it("hire_agent: an unreadable repository list after a readable health is named the same way", () => {
    assert.ok(denoAvailable, NOT_MEASURED);
    const r = R.hire_repos;
    assert.equal(r.control.status, 200);
    assert.equal(r.failed.status, 200);
    assert.equal(r.failed.reason, "repositories_read_failed");
    assert.equal(r.failed.unknown, true);
    assert.equal(r.failed.first_work, null);
    assert.match(String(r.failed.blocked?.why), /could not be read/);
  });

  it("advance: an unreadable repository list is a BLOCKED entry with the read named — the tick goes on", () => {
    assert.ok(denoAvailable, NOT_MEASURED);
    const r = R.advance_repos;
    assert.equal(r.control.status, 200);
    assert.equal(r.control.advanced, 1, "the control tick really enqueued");
    assert.equal(r.failed.status, 200);
    assert.equal(r.failed.advanced, 0);
    assert.equal(r.failed.blocked?.[0]?.reason, "repositories_read_failed");
    assert.equal(r.failed.blocked?.[0]?.missing, "repository list");
    assert.notEqual(r.failed.blocked?.[0]?.missing, "registered repo", "not 'register a repo' about a registered repo");
    assert.doesNotMatch(String(r.failed.blocked?.[0]?.do), /^Register owner\/name/, "the old 'do' told them to register what the user had registered");
  });
});

describe("executed: a tick that could not read its company has not advanced zero of it", () => {
  for (const [site, reason] of [
    ["advance_objectives", "advance_objectives_read_failed"],
    ["advance_agents", "advance_agents_read_failed"],
    ["advance_missions", "advance_missions_read_failed"],
  ]) {
    it(`${site}: 500 ${reason}, so the cron caller retries instead of reading a clean tick`, () => {
      assert.ok(denoAvailable, NOT_MEASURED);
      const r = R[site];
      assert.equal(r.control.status, 200);
      assert.equal(r.control.advanced, 1);
      assert.equal(r.failed.status, 500, JSON.stringify(r.failed));
      assert.equal(r.failed.reason, reason);
      assert.equal(r.failed.advanced, null);
      assert.equal(r.failed.ok, null);
    });
  }
});

describe("by source: one reader, fifteen names, and two 404s parked on purpose", () => {
  it("HARNESS: the parked-decision guard actually fires if create_approval is ever converted", () => {
    /* `supabase/functions/**` is edge-hand's territory, not this file's — a
     * live mutation of the real handler belongs to whoever owns the fix, and
     * this suite refuses one on principle even for its own proof. This is the
     * same check run against a FIXTURE built to look like create_approval
     * AFTER the parked decision was reversed, so the assertion below is
     * proven to fire rather than merely asserted to. */
    const converted = `
    if (action === "create_approval") {
      const wsRead = await readRow(sr.from("missions").select("id").eq("id", missionId).maybeSingle());
      if (wsRead.error) return json(readRefusal({ reason: "mission_read_failed", fault: wsRead.error, sentence: "s" }), 500);
    }
    if (action === "next_action") {}`;
    let threw = null;
    try {
      assert.doesNotMatch(converted, /readRefusal\(/);
    } catch (e) {
      threw = e;
    }
    assert.ok(threw, "HARNESS: the fixture must itself trip the assertion, or it proves nothing about the real one");
  });

  it("loadActiveRepositories is the only active-repositories chain, called at six sites", () => {
    assert.match(SRC, /^async function loadActiveRepositories\($/m);
    const calls = SRC.match(/loadActiveRepositories\(/g) || [];
    assert.equal(calls.length, 7, "one definition + six call sites");
    // The verbatim chain must not come back beside the helper: the only
    // `.eq("status", "active")` repositories chain is inside it
    // (schedules_due's checked read at its own site is the one other, and
    // it is bounded to that block by a-read-that-failed…).
    // Neither copy is capped: both decide ABSENCE ("not registered"), and a
    // `.limit(40)` here refused the 41st registered repository (F199). This
    // assertion pinned that `.limit(40)` until 2026-09-29; the chain is now
    // told apart by its projection (the names it compares) and by carrying no
    // `.order` — the ordered, capped reads are the Settings DISPLAY lists.
    const re = /\.from\("repositories"\)\s*\.select\((columns|"[^"]*full_name[^"]*")\)\s*\.eq\("workspace_id", workspaceId\)\s*\.eq\("status", "active"\)(\s*\.order\([^)]*\))?(\s*\.limit\(\d+\))?/g;
    const matches = [...SRC.matchAll(re)].filter((m) => m[2] === undefined)
      .map((m) => Object.assign([m[0], m[3]], { index: m.index }));
    const verbatim = matches.map((m) => m.index);
    assert.equal(verbatim.length, 2, "the chain exists twice: in the helper, and schedules_due's own CHECKED read");
    for (const m of matches) assert.equal(m[1], undefined, `a registration read that decides absence is capped: ${m[0].slice(-40)}`);
    const helperAt = SRC.indexOf("async function loadActiveRepositories(");
    const helperEnd = SRC.indexOf("\n}\n", helperAt);
    assert.ok(verbatim[0] > helperAt && verbatim[0] < helperEnd, "the first copy is the helper's body");
    // The other copy destructures its error two lines above — the one site
    // dadc671's successor already fixed in place (schedules_due_repos).
    assert.match(SRC.slice(verbatim[1] - 120, verbatim[1]), /error: registeredReposErr/, "the second copy must be the checked schedules_due read");
    assert.match(SRC, /if \(error\) return \{ rows: null, error \};/, "rows: null is UNKNOWN");
    assert.doesNotMatch(SRC, /registered: \w+ \|\| \[\]/, "no caller coerces the helper's answer to []");
  });

  it("every one of the fifteen refusals is a `reason:` literal the enumerator can see", () => {
    for (const code of [
      "environments_read_failed", "repositories_list_read_failed", "github_repos_read_failed",
      "social_accounts_read_failed", "repositories_read_failed", "hire_health_read_failed",
      "advance_objectives_read_failed", "advance_agents_read_failed", "advance_missions_read_failed",
    ]) {
      assert.ok(SRC.includes(`reason: "${code}"`), `${code} is not emitted as a reason: literal`);
    }
  });

  it("create_approval's two by-id checks decline a card, they do not lie about the company", () => {
    /* THIS IS NOT "two leftover instances of the class above." It is the two
     * sites `docs/open/DECISIONS-2026-09-06.md` #2 parked. A later pass
     * (`ff55e8f`, `_shared/read-or-refuse.ts`) converted every OTHER
     * fail-closed 404 that shape appeared in — because each of those stated a
     * false fact about the company ("that repository is not registered",
     * "that network is not connected here") with the same confidence whether
     * the row was truly absent or the read had simply failed — and
     * deliberately reverted these two rather than edit this file's assertion.
     * That commit's own words: "The other 404 conversions stand, because each
     * of those emits a sentence that is FALSE ABOUT THE COMPANY … rather than
     * merely declining to raise a card nobody sees."
     *
     * THE DISTINCTION, GRADED RATHER THAN COUNTED. A failed read here renders
     * no headline, list or number anywhere the founder reads — it only means
     * the approval card the user asked to raise does not get raised. That is a
     * decline, not a falsehood, and it is why these two checks still discard
     * `error` and answer a bare 404 instead of routing through
     * `readRefusal(...)` the way every converted site now does. Whether that
     * should ever change is DECISIONS #2's open question, not one this file
     * has already answered — so the second assertion below fails loudly,
     * rather than silently going stale, the day someone converts it. */
    const block = (action) => {
      const at = SRC.indexOf(`action === "${action}"`);
      assert.ok(at > 0, `HARNESS: action ${action} is gone`);
      const end = SRC.indexOf('if (action === "', at + 10);
      assert.ok(end > at, `HARNESS: could not bound the ${action} block`);
      return SRC.slice(at, end);
    };

    const createApproval = block("create_approval");
    assert.match(
      createApproval,
      /const \{ data: m \} = await sr\.from\("missions"\)\.select\("id"\)\s*\.eq\("id", missionId\)\.eq\("workspace_id", workspaceId\)\.maybeSingle\(\);\s*if \(!m\) return json\(\{ error: "mission not found in this workspace" \}, 404\);/,
    );
    assert.match(
      createApproval,
      /const \{ data: o \} = await sr\.from\("objectives"\)\.select\("id"\)\s*\.eq\("id", objectiveId\)\.eq\("workspace_id", workspaceId\)\.maybeSingle\(\);\s*if \(!o\) return json\(\{ error: "objective not found in this workspace" \}, 404\);/,
    );
    assert.doesNotMatch(
      createApproval,
      /readRefusal\(/,
      "create_approval now calls readRefusal — the parked decision has been converted. "
        + "This test's premise is gone: re-word this file, do not relax this line to keep it green.",
    );

    /* THE CONTRAST, so "declines a card" is not just asserted but shown
     * against a sibling the SAME pass DID convert. social_disconnect's write
     * failure is exactly the other half: an UPDATE that genuinely errored
     * now refuses by name, and only the honest "this was never connected" 404
     * — a write that succeeded and matched nothing — survives beside it. */
    const socialDisconnect = block("social_disconnect");
    assert.match(
      socialDisconnect,
      /reason: "social_disconnect_write_failed"/,
      "the converted sibling must still refuse its genuine write failure by name",
    );
    assert.match(
      socialDisconnect,
      /if \(!row\) return json\(\{ error: "that network is not connected here" \}, 404\);/,
      "the honest 'never connected' 404 — not a failed read — must still be a bare 404 beside it",
    );
  });
});
