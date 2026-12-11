/**
 * A GATE WHOSE SUBJECT IS NOT IN ITS OWN LIST IS NOT A GATE.
 *
 * `iam.ts` says this about itself, in the list it is about:
 *
 *     "These names exist here because `requireOwner` enforces only the actions
 *      it has been TOLD are owner-only — an action name absent from this list
 *      returns ok for every member. A gate whose subject is not in its own list
 *      is not a gate, so an action added to the surface without a line here
 *      fails open."
 *
 * It was right, and it had already happened. ELEVEN mutating handlers in
 * `workspace/index.ts` call `requireOwnerMutation(auth, action, workspace)` —
 * announcing that the action is the founder's — under a name
 * `OWNER_ONLY_WORKSPACE_ACTIONS` had never been told:
 *
 *     social_slot_create · social_slot_retire · social_media_upload_url
 *     social_media_confirm · social_post_create · social_post_reschedule
 *     social_connect_key · social_disconnect · cancel_objective
 *     clarify_objective · close_case
 *
 * Two boundaries collapsed at once, because the early return is above BOTH
 * checks (`requireOwner` at :133, then `requireOwnerMutation` again at :186,
 * before it ever reaches `requireScope`):
 *
 *   · owner/member — an invited teammate's ordinary browser session passes.
 *     `invite` writes `member_emails` AND calls `inviteUserByEmail`, and
 *     `workspaceForEmail` resolves that person into the founder's workspace, so
 *     this is a real principal, not a hypothetical one. They could overwrite the
 *     company's social publishing credential, wipe it, schedule posts that
 *     pg_cron later publishes under the company's accounts, and cancel or
 *     redefine the founder's objectives.
 *   · scope — a service token skips `requireScope("mission:enqueue")` entirely,
 *     so a machine credential reaches all eleven without carrying the scope.
 *
 * THE NAMES ARE THE FIX; THIS TEST IS THE OTHER HALF. A list maintained by hand
 * beside call sites maintained by hand drifts silently and in the dangerous
 * direction — the twelfth action will be added by someone who reasonably assumes
 * the call gates it. So this asserts the property rather than the eleven names:
 * EVERY `requireOwnerMutation` call site's action is in the list. Add a handler
 * without a line in `iam.ts` and this goes red instead of open.
 *
 * DIRECTION MATTERS, and this one is safe: the change only ever DENIES a
 * principal that is not the owner. Nothing is widened, no allowlist grows a
 * capability, and no red gate is being talked out of its refusal.
 *
 * ---
 *
 * THE COMMENT HOLE, AND THE TWO OTHER WAYS THIS STOPPED BEING A CHECK.
 * Measured 2026-09-06.
 *
 * 1. IT READ RAW SOURCE. `consequential(action)` found the handler by
 *    `WORKSPACE.indexOf('action === "' + action + '"')` and sliced forward to
 *    the next literal `if (action === "`. Both anchors matched inside COMMENTS.
 *    Removing an action from OWNER_ONLY_WORKSPACE_ACTIONS on its own went red —
 *    correct. Removing it AND adding one comment line naming the action above
 *    its handler went GREEN: the comment was the first hit, the slice from
 *    there to the next literal contained no `.insert(`, the writing handler
 *    read as a pure read, and the assertion exempted it. One comment line
 *    turned a red guard green over an action open to every member.
 *
 *    The sibling analyzer blanks comments for exactly this reason. This one
 *    never did. It does now, with the string-aware `blankComments` — the naive
 *    stripper has a hole of its own, documented in that helper's header: two
 *    string literals spelling the comment fences silently disabled three
 *    guards, one of them the cage around the founder's data.
 *
 * 2. THE SLICE WAS NOT A HANDLER. Even with comments gone, "from this name to
 *    the next literal `if (action === \"`" is not the handler's body: a
 *    multi-line dispatch condition, or a nested sub-branch, moves the boundary.
 *    The body is now the block between one recognised top-level dispatch head
 *    and the next, parsed the same way the sibling analyzer parses it.
 *
 * 3. THE GATE CALL WAS MATCHED PER LINE. `requireOwnerMutation\(auth, ` had to
 *    fit on one line, so ordinary prettier-style wrapping of that call would
 *    have made the site — and therefore the requirement that its action be in
 *    the list — vanish without a word. The match now spans lines.
 *
 * A consequence worth stating plainly, because it is a fact about the product
 * and not about this file: attributing `requireOwnerMutation(auth, action, …)`
 * to the nearest preceding `action === "…"` on a LINE attributed the five-way
 * CX dispatch at index.ts:6648 to `close_case` alone — the only one of its five
 * names that is in OWNER_ONLY_WORKSPACE_ACTIONS. The other four
 * (sync_gmail_cases, approve_case_reply, send_case_reply, spawn_case_mission)
 * appear nowhere in iam.ts, so `requireOwnerMutation` returns ok for them for
 * every member. They are covered here now, and they do not fail this test only
 * because that handler currently writes nothing and sends nothing — every path
 * through it returns an "omitted" refusal. The day it grows its first
 * `.insert(`, four ungated names fail this file by name.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { blankComments } from "../../test/tests-source-block.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const WORKSPACE = read("functions/workspace/index.ts");

/**
 * The handler with its comments blanked, byte offsets preserved.
 *
 * Everything below scans CODE, never WORKSPACE. Prose in this file is dense
 * enough that a comment quoting a handler is the normal case, not the edge one.
 */
const CODE = blankComments(WORKSPACE);

/* THE LISTS ARE READ FROM THE MODULE, NOT FROM ITS TEXT (audit F136). This
 * was a regex over iam.ts called in the describe body; `] as const);` written
 * as `] as const satisfies readonly string[]);` — valid TypeScript, same
 * list — made it throw there, which on Node 22 prints `not ok` and exits 0
 * with "# tests 0". Every assertion in this file vanished, and with two
 * department_subscription_* names dropped from the list a member got
 * {"ok":true} from requireOwnerMutation. The imported value is what
 * requireOwner reads at runtime, whatever the list looks like on the page. */
const iam = await import(pathToFileURL(join(ROOT, "functions/_shared/iam.ts")).href);

function ownerOnlyActions() {
  assert.ok(Array.isArray(iam.OWNER_ONLY_WORKSPACE_ACTIONS), "HARNESS: iam.ts no longer exports OWNER_ONLY_WORKSPACE_ACTIONS");
  return new Set(iam.OWNER_ONLY_WORKSPACE_ACTIONS);
}

/**
 * The top-level dispatch heads of the handler, parsed rather than matched.
 *
 * Duplicated from `every-mutating-action-on-this-plane-reaches-a-gate.test.mjs`
 * deliberately: importing a `*.test.mjs` runs its suites inside whoever imports
 * it, and neither file may create a shared module outside its own territory.
 * The two copies are graded against each other by the source itself — if they
 * disagree about what a handler is, one of them stops finding `hire_agent`.
 *
 * `if (` … balanced `)` … `{`, where the condition, whitespace normalised away,
 * is nothing but a disjunction of `action === "…"`. A wrapped condition is the
 * same condition. A head may name several actions; they share one body.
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

/* Two spaces for the pre-auth doors, four for the dispatch inside the `try`;
 * six or deeper is a sub-branch inside a handler that is already gated. */
const HANDLERS = (() => {
  const heads = dispatchHeads(CODE).filter((h) => h.indent <= 4);
  return heads.map((h, i) => ({
    ...h,
    body: CODE.slice(h.at, i + 1 < heads.length ? heads[i + 1].at : CODE.length),
  }));
})();

const lineOf = (index) => CODE.slice(0, index).split("\n").length;

/**
 * BOTH OWNER ENTRY POINTS, NOT ONE.
 *
 * This matched `requireOwnerMutation` only, and iam.ts's own list carried a
 * comment saying so: "This is a `requireOwner` site, so the list is the ONLY
 * thing holding it; see the handoff for the missing property test."
 * `label_company_map` then shipped through exactly that gap — it calls
 * `requireOwner(auth, action, workspace)` under a name the list had never been
 * told, and `requireOwner` opens with
 * `if (!isOwnerOnlyAction(action)) return { ok: true }`, so it returned ok
 * before any owner branch ran. Executed against _shared/iam.ts: a member and a
 * zero-scope service token both got {"ok":true}, and behind the gate is a paid
 * `callModelLane` on the company's own lane.
 *
 * A property test that covers one of two doors is not a property test.
 *
 * The `\s*` are not decoration. This was `\(auth, ` — one line, one space — so
 * wrapping the call across lines deleted the site from this file's view.
 */
const SITE = /require(OwnerMutation|Owner)\(\s*auth\s*,\s*(?:action\b|"([a-z_]+)")/g;

/**
 * Every owner-gate call site in the workspace handler, with the actions it
 * gates. A site passing the `action` variable gates EVERY action its enclosing
 * dispatch head accepts — which is exactly how the handler reads at runtime,
 * and what per-line attribution to the nearest preceding name got wrong.
 */
function ownerMutationCallSites() {
  const sites = [];
  for (const h of HANDLERS) {
    for (const m of h.body.matchAll(SITE)) {
      const at = h.at + m.index;
      sites.push({
        line: lineOf(at),
        kind: m[1],
        actions: m[2] ? [m[2]] : h.actions,
      });
    }
  }
  return sites;
}

/** Owner-gate call sites anywhere in the file, attributed or not. */
const ALL_SITE_COUNT = [...CODE.matchAll(SITE)].length;

describe("every action gated by an owner check is in the owner-only list", () => {
  /* Computed in before(), never in the describe body: a throw here is a
   * failing run, not a file that reports "# tests 0" and exits 0. */
  let owner;
  let sites;
  before(() => {
    owner = ownerOnlyActions();
    sites = ownerMutationCallSites();
  });

  it("HARNESS — the scan finds the list and the call sites", () => {
    assert.ok(owner.size >= 20, `only ${owner.size} owner-only actions found`);
    assert.ok(sites.length >= 30, `only ${sites.length} owner-gate call sites found`);
    // Both doors must be represented, or the widening silently reverted. Asked
    // of the parsed sites rather than of an exact source string, because the
    // exact-string form was itself defeated by reformatting.
    assert.ok(sites.some((s) => s.kind === "Owner"), "no plain requireOwner site left to grade");
    assert.ok(sites.some((s) => s.kind === "OwnerMutation"), "no requireOwnerMutation site left to grade");
    for (const s of sites) {
      assert.ok(s.actions.length > 0, `functions/workspace/index.ts:${s.line} — could not attribute an action`);
    }
    // Two anchors: one that was always in the list, one of the eleven that was not.
    assert.ok(sites.some((s) => s.actions.includes("hire_agent")));
    assert.ok(sites.some((s) => s.actions.includes("social_connect_key")));
  });

  /**
   * NO OWNER GATE MAY SIT WHERE THIS SCAN CANNOT SEE IT.
   *
   * Every `requireOwner`/`requireOwnerMutation` call in the file must fall
   * inside a recognised dispatch head. A gate written outside one — or inside a
   * handler shaped in a way the parser cannot read — would otherwise be a
   * silence: not attributed, not required to be in the list, not reported.
   */
  it("every owner-gate call site in the file was attributed to a handler", () => {
    assert.equal(
      sites.length,
      ALL_SITE_COUNT,
      `${ALL_SITE_COUNT - sites.length} owner-gate call site(s) sit outside every recognised dispatch `
      + "head, so the action they gate is never checked against the owner-only list",
    );
  });

  /**
   * Does this action's own handler body WRITE or SPEND?
   *
   * Derived, never transcribed. Widening the scan to `requireOwner` surfaced
   * eight sites the list did not know, and seven of them are pure reads —
   * skills, social_slots, schedules, social_post_list, social_accounts,
   * company_map, model_lane_status. On a read, `requireOwner` is a deliberate
   * no-op: members are supposed to see those. Adding them to the owner-only
   * list to make this test green would have taken the company's roster and
   * calendar away from every member — a test bullying the product.
   *
   * So the rule is the one that actually matters: an owner gate must be in the
   * list when the thing behind it CHANGES something or COSTS something. That is
   * computed from the handler body here, so a read that later grows an insert
   * is caught the day it does, with no exemption list to keep in sync.
   *
   * The body is the parsed handler block, on comment-blanked source. It used to
   * be a slice of raw text between two literal string searches, and one comment
   * line naming an action was enough to turn any writer into a read.
   */
  function consequential(action) {
    const h = HANDLERS.find((x) => x.actions.includes(action));
    if (!h) return false;
    return /\.(insert|update|upsert|delete)\(/.test(h.body) || /callModelLane\(/.test(h.body);
  }

  it("THE DEFECT: no call site gates an action the list has never been told about", () => {
    const open = sites.flatMap((s) => s.actions
      .filter((a) => !owner.has(a) && consequential(a))
      .map((a) => `${a} (index.ts:${s.line})`));
    assert.deepEqual(
      [...new Set(open)],
      [],
      "these handlers call the owner gate under a name it does not know, so it returns ok for every "
      + "member and every zero-scope service token — while writing or spending the company's money",
    );
  });

  it("HARNESS — `consequential` can tell the two apart", () => {
    // Without this, a broken detector makes the assertion above vacuous: every
    // site would read as a harmless read and nothing could ever fail.
    assert.equal(consequential("hire_agent"), true, "a writing action reads as harmless");
    assert.equal(consequential("model_lane_status"), false, "a pure read reads as consequential");
    assert.equal(consequential("label_company_map"), true, "a paid model call reads as harmless");
  });

  /**
   * HARNESS — a comment cannot move a handler's boundary.
   *
   * The exact shape that took this file from red to green: one comment line
   * naming an action, above its handler. If the analyzer ever reads raw source
   * again, the injected prose becomes the first hit and `hire_agent` — which
   * inserts — starts reading as a pure read.
   */
  it("HARNESS — prose naming an action cannot make its handler read as a read", () => {
    const poisoned = blankComments(
      WORKSPACE.replace(
        '    if (action === "hire_agent") {',
        '    // action === "hire_agent" is handled below\n    if (action === "hire_agent") {',
      ),
    );
    const heads = dispatchHeads(poisoned).filter((h) => h.indent <= 4);
    const i = heads.findIndex((h) => h.actions.includes("hire_agent"));
    assert.ok(i >= 0, "the comment displaced the handler entirely");
    const body = poisoned.slice(heads[i].at, i + 1 < heads.length ? heads[i + 1].at : poisoned.length);
    assert.ok(
      /\.(insert|update|upsert|delete)\(/.test(body),
      "a single comment line naming the action turned a writing handler into a read — the hole is back",
    );
  });

  it("the eleven that were open are named, so a revert is loud", () => {
    for (const action of [
      "social_slot_create",
      "social_slot_retire",
      "social_media_upload_url",
      "social_media_confirm",
      "social_post_create",
      "social_post_reschedule",
      "social_connect_key",
      "social_disconnect",
      "cancel_objective",
      "clarify_objective",
      "close_case",
    ]) {
      assert.equal(owner.has(action), true, `${action} is open to every member again`);
    }
  });

  it("and none of them was quietly handed to a service token instead", () => {
    // Widening SERVICE_TOKEN_OWNER_ACTIONS is the other way to make this test
    // green, and it is the way that opens a hole rather than closing one.
    assert.ok(Array.isArray(iam.SERVICE_TOKEN_OWNER_ACTIONS), "HARNESS: SERVICE_TOKEN_OWNER_ACTIONS was not found");
    const service = new Set(iam.SERVICE_TOKEN_OWNER_ACTIONS);
    assert.deepEqual(
      [...service].sort(),
      ["advance", "founder_instruct", "start_machine_mission"],
      "a machine token was granted a founder action",
    );
    assert.equal(service.has("hire_agent"), false, "the boundary e2e:hub proves is still closed");
  });

  it("a gate call is a CLAIM about every name on its head, writing or not", () => {
    /* THE DECORATIVE GATE. `requireOwnerMutation` and `requireOwner` both open
     * with `if (!isOwnerOnlyAction(action)) return { ok: true }`. So a call
     * sitting on a five-way dispatch head gates only the names the list knows;
     * for the rest it returns ok to a member and to a zero-scope service token,
     * while LOOKING gated at the call site and in review.
     *
     * Found 2026-09-06 at workspace/index.ts:6649-6654, where
     * sync_gmail_cases / approve_case_reply / send_case_reply /
     * spawn_case_mission / close_case share one call and only `close_case` was
     * listed. Three of the four unlisted names send or act on mail in the
     * company's name.
     *
     * `THE DEFECT` above cannot catch this: it asks whether the handler is
     * `consequential`, i.e. whether it WRITES, and that handler writes nothing
     * today — every path returns an `omitted` refusal. So the hole was real,
     * invisible, and would have become live on its first `.insert(`.
     *
     * This rule is stricter and does not depend on what the body does yet: if
     * the author wrote a gate over these names, the list must know all of them,
     * or the gate is a decoration over the ones it forgot. */
    const listed = ownerOnlyActions();
    const decorative = [];
    for (const s of ownerMutationCallSites()) {
      if (s.actions.length < 2) continue; // a single named action is THE DEFECT's job
      const unlisted = s.actions.filter((a) => !listed.has(a));
      if (unlisted.length) decorative.push(`${s.kind} at :${s.line} -> ${unlisted.join(", ")}`);
    }
    assert.deepEqual(
      decorative, [],
      "these dispatch heads call an owner gate over names OWNER_ONLY_WORKSPACE_ACTIONS "
      + "has never been told, so the gate returns ok for them — it reads as "
      + "protection at the call site and is not protection at runtime",
    );
  });

  it("HARNESS — that rule can actually fail", () => {
    /* Rule 11. The assertion above is a filter over a set; if the site model
     * ever stopped attributing a shared head to all its names, `decorative`
     * would be permanently empty and the test would pass for ever. Here the
     * same computation is run against a list with one name removed, and it
     * MUST find it. */
    const listed = ownerOnlyActions();
    const shared = ownerMutationCallSites().filter((s) => s.actions.length >= 2);
    assert.ok(
      shared.length >= 1,
      "no multi-action gate site was found at all — the model stopped seeing shared heads",
    );
    const victim = shared[0].actions.find((a) => listed.has(a));
    assert.ok(victim, `HARNESS: no listed action on the shared head at :${shared[0].line}`);
    const weakened = new Set([...listed].filter((a) => a !== victim));
    const found = shared.flatMap((s) => s.actions.filter((a) => !weakened.has(a)));
    assert.ok(
      found.includes(victim),
      `dropping ${victim} from the list did not register as decorative — the rule is vacuous`,
    );
  });
});
