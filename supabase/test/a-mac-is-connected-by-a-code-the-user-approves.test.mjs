/**
 * A MAC IS CONNECTED BY A CODE THE USER APPROVES — NOT BY A TOKEN THE USER PASTES.
 *
 * PLAN-TO-100 A2: "an installable worker … that connects this Mac with no
 * token pasted". Until this suite, the only token-free path was the companion
 * pair (browser → 127.0.0.1:19234), and the terminal path told them to create a
 * token at a Settings button this plane deliberately does not render.
 *
 * This suite calls the REAL handler through
 * `test/harness/supabase-plane/workspace-handler-device-code-probe.mjs` and
 * asserts on status codes and on whether a token came back — never on the
 * text of the handler. Where it reads source, it reads the MIGRATION, to pin
 * the clauses the probe's hand-copied RPCs depend on.
 *
 * NOT MEASURED HERE: the migration against a real Postgres (row locks under
 * real concurrency, the CHECK constraints, RLS). That is
 * `npm run check:migrations`, and this lane did not run it.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { latestFunctionDefinition } from "./lib/latest-migration-definition.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");
const PROBE = join(REPO_ROOT, "test", "harness", "supabase-plane", "workspace-handler-device-code-probe.mjs");
const MIGRATION = readFileSync(
  join(REPO_ROOT, "supabase", "migrations", "20260927120000_a_mac_is_connected_by_a_code_she_approves.sql"),
  "utf8",
);
const HANDLER = readFileSync(join(REPO_ROOT, "supabase", "functions", "workspace", "index.ts"), "utf8");
const code = await import(pathToFileURL(join(REPO_ROOT, "supabase", "functions", "_shared", "device-code.ts")).href);
const iam = await import(pathToFileURL(join(REPO_ROOT, "supabase", "functions", "_shared", "iam.ts")).href);

let denoAvailable = true;
let r = null;
try {
  const out = execFileSync("deno", ["run", "-A", PROBE], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 120_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  r = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (/ENOENT|not found/i.test(String(err?.message))) denoAvailable = false;
  else throw err; // a throw inside the probe is a HARNESS defect, never "refused"
}

describe("the probe ran at all", () => {
  it("deno is installed, or every assertion below is NOT_MEASURED", () => {
    assert.ok(denoAvailable, "deno is not installed — this file proved nothing");
    assert.ok(r && r.start, "the probe printed no results");
  });
});

describe("the machine's name is only what the Mac chose to send", () => {
  /* A Mac's hostname is usually its owner's name ("Sams-MacBook-Pro").
   * `morning connect` no longer sends it by default (morning
   * lib/device-connect.js); this is the plane's half: with no label in the
   * body, nothing in the request is turned into one. */
  it("a start with no label stores and shows \"\" even when the headers carry a name", () => {
    assert.equal(r.noLabel.status, 200);
    assert.equal(r.noLabel.answeredLabel, "");
    assert.equal(r.noLabel.storedLabel, "", "the plane stored a label the Mac never sent");
    assert.equal(r.noLabel.lookupLabel, "");
    assert.equal(r.noLabel.nameAnywhere, false, "a hostname from the request headers reached the pairing");
  });

  it("an oversized label is cut to the column's 64 by the edge function, not refused by the database", () => {
    assert.equal(r.noLabel.longStatus, 200);
    assert.equal(r.noLabel.longStoredLength, 64);
  });

  it("the approval page shows the label as the Mac's claim, and a stand-in when there is none", () => {
    const page = readFileSync(join(REPO_ROOT, "src", "pages", "ApproveMac.jsx"), "utf8");
    assert.match(page, /A machine calling itself <strong>\{waiting\.machine_label \|\| "\(no name given\)"\}<\/strong>/);
    assert.doesNotMatch(page, /hostname/i, "the approval page derives a name from a hostname");
  });
});

describe("the happy path: start, pending, the user approves, the Mac gets the token once", () => {
  it("start needs no credential and hands the Mac a secret plus a code for them", () => {
    assert.equal(r.start.status, 200);
    assert.equal(r.start.deviceCodeShape, true, "device_code is not a 24-byte stpair_ secret");
    assert.match(r.start.userCode, /^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/);
    /* CHANGED 2026-11-13 (SEC-12): this pinned a verification_uri_complete
     * of `/settings?pair=<their code>` — the one-click phish itself. Anyone can
     * start a pairing; that link on the real origin left their one step,
     * Approve. The page now opens with an empty code field and the user types the
     * code the Mac printed. `?pair=` with no value is what routes /settings to
     * the approval page (src/lib/approve-mac.js isPairingSearch). */
    assert.equal(r.start.verification_uri, "https://sessiontwin.example/settings?pair=",
      "the page must be on an existing SPA shell, at the SITE_URL origin, with no code in it");
    assert.equal(r.start.verification_uri_complete, null,
      "the plane handed out a link with their code prefilled — a one-click phish (SEC-12)");
    const bare = r.start.userCode.replace("-", "");
    assert.ok(!r.start.verification_uri.includes(bare) && !r.start.verification_uri.includes(r.start.userCode),
      "the user code is in the verification URI");
    assert.equal(r.start.expires_in, 600);
    assert.equal(r.start.interval, 5);
    assert.equal(r.start.mintedToken, false, "start handed out a credential");
  });

  it("the plane keeps the device_code's hash, never the device_code", () => {
    assert.equal(r.start.rowsStored, 1);
    assert.equal(r.start.hashStored, true);
    assert.equal(r.start.rawDeviceCodeStored, false, "the raw device_code is in the database");
    assert.equal(r.start.storedLabel, "Maya's MacBook", "a control character in the machine name was stored");
  });

  it("a poll before the user decides is pending — and a poll that outruns the interval is slow_down", () => {
    assert.equal(r.pollPending.status, 400);
    assert.equal(r.pollPending.reason, "authorization_pending");
    assert.equal(r.pollPending.mintedToken, false);
    assert.equal(r.pollTooFast.reason, "slow_down");
    assert.equal(r.pollTooFast.mintedToken, false);
  });

  it("the owner sees which machine is asking and exactly what approving grants", () => {
    assert.equal(r.ownerLookup.status, 200, "a lower-case code was not accepted");
    assert.equal(r.ownerLookup.machine_label, "Maya's MacBook");
    assert.equal(r.ownerLookup.company, "Probe Co");
    assert.deepEqual(r.ownerLookup.grants, [...code.DEVICE_CODE_GRANT]);
  });

  it("approving arms the existing pair and hands nothing over by itself", () => {
    assert.equal(r.ownerApprove.status, 200);
    assert.equal(r.ownerApprove.decision, "approved");
    assert.equal(r.ownerApprove.mintedToken, false, "the approval response carried a credential to the browser");
    assert.equal(r.ownerApprove.cliHashUnchangedByApproval, true, "approval minted — only the redeem may");
    assert.equal(r.ownerApprove.workspacePairArmedWithDeviceCodeHash, true);
    assert.equal(r.ownerApprove.pairingStatus, "approved");
    assert.equal(r.ownerApprove.pairingWorkspace, true);
  });

  it("the Mac's next poll gets a stwin_ token, and the company stores exactly that token's hash", () => {
    assert.equal(r.pollApproved.status, 200);
    assert.equal(r.pollApproved.mintedToken, true);
    assert.equal(r.pollApproved.tokenPrefixOk, true);
    assert.equal(r.pollApproved.workspaceMatches, true);
    assert.equal(r.pollApproved.storedHashIsThisToken, true);
    assert.equal(r.pollApproved.pairConsumed, true);
    assert.equal(r.pollApproved.pairingStatus, "consumed");
  });

  it("and says so plainly: the Mac that was connected before is cut off (one credential per company)", () => {
    assert.equal(r.pollApproved.previousMacCut, true);
    assert.ok(code.DEVICE_CODE_GRANT.some((s) => /stops receiving work/.test(s)),
      "the page no longer tells them that approving replaces the connected Mac");
  });
});

describe("a redeem that fails once does not spend their approval (audit F88)", () => {
  it("the failed poll is a 500, the pairing is still approved, and the retry gets the credential", () => {
    assert.equal(r.redeemFailedOnce.first.status, 500);
    assert.equal(r.redeemFailedOnce.first.mintedToken, false);
    assert.equal(r.redeemFailedOnce.pairingAfterFailure, "approved",
      "the approval was spent by a redeem that never happened");
    assert.equal(r.redeemFailedOnce.retry.status, 200,
      `the retry poll was refused: ${JSON.stringify(r.redeemFailedOnce.retry)}`);
    assert.equal(r.redeemFailedOnce.retry.mintedToken, true);
    assert.equal(r.redeemFailedOnce.storedHashIsRetryToken, true);
    assert.equal(r.redeemFailedOnce.pairingAfterRetry, "consumed");
  });
});

describe("single use: a replayed poll after consumption is refused", () => {
  it("the same device_code polled again gets 410 and no token", () => {
    assert.equal(r.pollReplay.status, 410);
    assert.equal(r.pollReplay.reason, "device_code_used");
    assert.equal(r.pollReplay.mintedToken, false);
  });

  it("and the same secret replayed through the companion redeem gets nothing either", () => {
    assert.equal(r.completeReplay.mintedToken, false);
    assert.ok([404, 409, 410].includes(r.completeReplay.status), `replay answered ${r.completeReplay.status}`);
  });

  /* Until 2026-09-29 this pinned 404 device_code_not_found — "No Mac is
   * waiting with that code … codes expire", counted as a wrong guess — for a
   * code the user had just approved. That answer was the defect (F175). */
  it("a second approval of the same code says it was already approved, and when", () => {
    assert.equal(r.approveTwice.status, 409);
    assert.equal(r.approveTwice.reason, "device_code_already_decided");
    assert.equal(r.approveTwice.decision, "approved");
    assert.ok(r.approveTwice.decided_at, "the time it was approved is the one fact the user can check");
  });

  it("Deny pressed after the approval landed is told it was approved — not that nothing is waiting (F175)", () => {
    const d = r.afterDecided.denyAfterApprove;
    assert.equal(d.status, 409, JSON.stringify(d));
    assert.equal(d.reason, "device_code_already_decided");
    assert.equal(d.decision, "approved");
    assert.equal(r.afterDecided.stillApproved, true, "a late Deny must not quietly undo nor pretend to");
  });

  it("checking the code again after approving says the same, and none of it counts as a wrong guess", () => {
    const l = r.afterDecided.lookupAfterApprove;
    assert.equal(l.status, 409, JSON.stringify(l));
    assert.equal(l.decision, "approved");
    assert.equal(r.afterDecided.ownerMissesCounted, 0, "their own decided code was charged as a wrong guess");
  });

  it("another company's owner typing that code learns nothing about it", () => {
    assert.equal(r.afterDecided.otherCompanyOwner.status, 404);
    assert.equal(r.afterDecided.otherCompanyOwner.reason, "device_code_not_found");
  });
});

describe("only the owner, only from a browser", () => {
  it("a member cannot look up or approve — 403 owner_only — and the pairing stays pending", () => {
    assert.equal(r.memberLookup.status, 403);
    assert.equal(r.memberLookup.reason, "owner_only");
    assert.equal(r.memberApprove.status, 403);
    assert.equal(r.memberApprove.reason, "owner_only");
    assert.equal(r.afterRefusals.status, "pending");
  });

  it("the company's own machine credential cannot approve another Mac", () => {
    assert.equal(r.cliApprove.status, 403);
    assert.equal(r.cliApprove.reason, "browser_owner_required");
  });

  it("no credential at all is a 401", () => {
    assert.equal(r.anonApprove.status, 401);
  });

  it("all three doors are in the owner-only list and in no machine list", () => {
    for (const a of ["device_code_lookup", "device_code_approve", "device_code_deny"]) {
      assert.ok(iam.OWNER_ONLY_WORKSPACE_ACTIONS.includes(a), `${a} is not owner-only`);
      assert.equal(iam.SERVICE_TOKEN_OWNER_ACTIONS.includes(a), false);
      assert.equal(iam.CLI_TOKEN_OWNER_ACTIONS.includes(a), false);
    }
  });
});

describe("wrong, denied, expired", () => {
  it("a wrong or malformed user_code finds nothing", () => {
    for (const k of ["ownerWrongLookup", "ownerWrongApprove", "ownerMalformed"]) {
      assert.equal(r[k].status, 404, k);
      assert.equal(r[k].reason, "device_code_not_found", k);
    }
  });

  it("a device_code nobody issued, or none at all, gets no token", () => {
    assert.equal(r.pollUnknown.status, 404);
    assert.equal(r.pollUnknown.reason, "device_code_unknown");
    assert.equal(r.pollEmpty.status, 400);
    assert.equal(r.pollEmpty.reason, "device_code_required");
  });

  it("denied: the Mac is told access_denied, gets nothing, and the code cannot be approved after", () => {
    assert.equal(r.denied.deny.status, 200);
    assert.equal(r.denied.deny.decision, "denied");
    assert.equal(r.denied.poll.status, 403);
    assert.equal(r.denied.poll.reason, "access_denied");
    assert.equal(r.denied.poll.mintedToken, false);
    assert.equal(r.denied.cliHashUntouched, true);
    // Was 404 device_code_not_found (F175): the user is now told the user denied it.
    assert.equal(r.denied.approveAfterDeny.status, 409);
    assert.equal(r.denied.approveAfterDeny.decision, "denied");
    assert.equal(r.denied.statusAfter, "denied", "a denied code was approved after all");
  });

  it("expired by the clock: cannot be approved, and the poll says expired_token", () => {
    assert.equal(r.expired.approve.status, 404);
    assert.equal(r.expired.poll.status, 410);
    assert.equal(r.expired.poll.reason, "expired_token");
    assert.equal(r.expired.poll.mintedToken, false);
  });

  it("expired by the attempt cap: a pairing polled past DEVICE_CODE_MAX_POLLS is dead", () => {
    assert.equal(r.attemptCap.poll.status, 410);
    assert.equal(r.attemptCap.poll.reason, "expired_token");
    assert.equal(r.attemptCap.approve.status, 404);
  });
});

describe("guessing a user_code is capped per approver", () => {
  it("every wrong code is refused, and past the cap even the right code is locked out", () => {
    assert.ok(r.guessing.wrongStatuses.length >= code.DEVICE_CODE_MAX_MISSES - 1);
    assert.ok(r.guessing.wrongStatuses.every((s) => s === 404));
    assert.equal(r.guessing.lockedRightCode.status, 429);
    assert.equal(r.guessing.lockedRightCode.reason, "device_code_locked");
    assert.equal(r.guessing.victimStillPending, true, "a locked-out guesser still bound the Mac");
  });

  it("the cap holds under a concurrent burst: sixty guesses at once try at most the cap (F86)", () => {
    const b = r.guessingBurst;
    assert.ok(b.wrongCodesTried <= code.DEVICE_CODE_MAX_MISSES,
      `${b.wrongCodesTried} wrong codes tried against a cap of ${code.DEVICE_CODE_MAX_MISSES}: ${JSON.stringify(b)}`);
    assert.equal(b.luckyGuess, 429, `the right code, sixtieth in the burst, was answered ${b.luckyGuess}`);
    assert.equal(b.victimStillPending, true, "a burst of guesses bound the victim's Mac");
  });

  it("the lock is the guesser's, not the plane's: the real owner still sees their Mac", () => {
    assert.equal(r.guessing.ownerOfVictimUnaffected.status, 200);
  });
});

describe("the user code itself", () => {
  it("is eight letters from the RFC 8628 consonant alphabet", () => {
    for (let i = 0; i < 200; i += 1) {
      assert.match(code.mintUserCode(), /^[BCDFGHJKLMNPQRSTVWXZ]{8}$/);
    }
    assert.equal(code.USER_CODE_ALPHABET.length ** code.USER_CODE_LENGTH, 25_600_000_000);
  });

  it("normalises case, spaces and the dash, and refuses anything outside the alphabet", () => {
    assert.equal(code.normalizeUserCode("bcdf-ghjk"), "BCDFGHJK");
    assert.equal(code.normalizeUserCode(" BCDF GHJK "), "BCDFGHJK");
    assert.equal(code.normalizeUserCode("BCDF-GHJ0"), "");
    assert.equal(code.normalizeUserCode("AEIO-UBCD"), "");
    assert.equal(code.normalizeUserCode("BCDF-GHJ"), "");
    assert.equal(code.normalizeUserCode(null), "");
  });

  it("the machine label is capped and stripped of control characters", () => {
    assert.equal(code.sanitizeMachineLabel("a\u0000b\u001bc"), "abc");
    assert.equal(code.sanitizeMachineLabel("x".repeat(200)).length, 64);
  });

  it("a missing label is empty — the helper invents no name", () => {
    assert.equal(code.sanitizeMachineLabel(undefined), "");
    assert.equal(code.sanitizeMachineLabel(null), "");
    assert.equal(code.sanitizeMachineLabel("   "), "");
  });

  it("the verification page is on /settings at the SITE_URL origin, whatever path SITE_URL names", () => {
    assert.equal(code.verificationUri("https://sessiontwin.ai/login"), "https://sessiontwin.ai/settings?pair=");
  });

  it("there is no helper that builds a link with the code prefilled (SEC-12)", () => {
    assert.equal(code.verificationUriComplete, undefined,
      "verificationUriComplete exists again — a link carrying their code is a one-click phish");
    assert.doesNotMatch(HANDLER, /verification_uri_complete\s*:/,
      "workspace/index.ts answers a verification_uri_complete again");
  });

  it("with SITE_URL unset or unparseable there is no page: null, never a built-in origin", () => {
    /* CHANGED 2026-10-24: these pinned the fallback to the hosted product's
     * origin, which sent a self-hosted plane's pairing code to somebody
     * else's office. device_code_start refuses on null (site_url_not_configured). */
    for (const v of [undefined, "", "   ", "not a url", "javascript:alert(1)"]) {
      assert.equal(code.verificationUri(v), null, `SITE_URL=${JSON.stringify(v)}`);
    }
  });
});

describe("one anonymous caller cannot block every other Mac", () => {
  /* device_code_start takes no credential, so the only thing that tells two
   * callers apart is where they call from. A single global cap of pending
   * pairings let one source fill it and turn every other Mac on the platform
   * away with device_code_busy for the whole TTL. */
  it("a source that filled its share is refused, and a Mac on another address still connects", () => {
    assert.equal(r.perSource.realMac.status, 200,
      `one source held ${r.perSource.attackerAccepted} pending pairings and a real Mac on another address was refused: ${JSON.stringify(r.perSource.realMac)}`);
    assert.equal(r.perSource.attackerRefusal?.status, 429);
    assert.equal(r.perSource.attackerRefusal?.reason, "device_code_source_busy");
  });

  it("the caller's address is stored only as a hash", () => {
    assert.equal(r.perSource.rawAddressStored, false);
  });

  it("decide names a decided code only to the company it concerns (F175)", () => {
    const { body } = latestFunctionDefinition(join(REPO_ROOT, "supabase"), "device_pairing_decide");
    assert.match(body, /if p\.id is null then\s+select \* into d from public\.device_pairings\s+where user_code = p_user_code;/);
    assert.match(body, /d\.status in \('approved', 'consumed'\) and d\.approved_workspace_id = p_workspace_id then\s+return jsonb_build_object\(\s+'state', 'already_approved'/);
    assert.match(body, /d\.status = 'denied' and d\.decided_by = p_actor then\s+return jsonb_build_object\(\s+'state', 'already_denied'/);
    const fallback = body.slice(body.indexOf("if p.id is null then"), body.indexOf("if p_decision = 'deny' then"));
    assert.doesNotMatch(fallback, /\bupdate\b/, "a late decision on a decided code must write nothing");
  });

  it("the live start counts per source under one lock, before the global backstop", () => {
    const start = latestFunctionDefinition(join(REPO_ROOT, "supabase"), "device_pairing_start").body;
    assert.match(start, /pg_advisory_xact_lock/, "count-then-insert takes no lock: two starts can both pass the cap");
    assert.match(start, /source_hash = p_source_hash/);
    assert.match(start, /if mine >= p_max_pending_per_source then/);
    assert.ok(start.indexOf("p_max_pending_per_source then") < start.indexOf("if live >= p_max_pending then"));
  });
});

describe("a full global cap does not turn away a source with nothing waiting (SEC-28)", () => {
  /* Distinguishing observable: the status a fresh address gets once OTHER
   * sources have filled the global cap — base: 503 device_code_busy; now: 200. */
  it("the probe filled the cap before asking", () => {
    assert.ok(r.globalCapSparesQuietSource, "scenario 13 did not run");
    assert.equal(r.globalCapSparesQuietSource.liveAtCap, r.globalCapSparesQuietSource.globalCap,
      "the cap was not full — the next assertion would prove nothing");
  });

  it("a Mac on an address with nothing waiting still gets a code", () => {
    assert.equal(r.globalCapSparesQuietSource.quietSource.status, 200,
      `a first-time source was refused by other sources' pairings: ${JSON.stringify(r.globalCapSparesQuietSource.quietSource)}`);
  });

  it("a source that already has a pairing waiting is still held by the global cap", () => {
    assert.equal(r.globalCapSparesQuietSource.holder.status, 503);
    assert.equal(r.globalCapSparesQuietSource.holder.reason, "device_code_busy");
  });

  it("at the hard ceiling — twice the cap — everyone is refused (the table still has a bound)", () => {
    assert.equal(r.globalCapSparesQuietSource.liveAtCeilingAttempt, r.globalCapSparesQuietSource.globalCap * 2);
    assert.equal(r.globalCapSparesQuietSource.atCeiling.status, 503);
    assert.equal(r.globalCapSparesQuietSource.atCeiling.reason, "device_code_busy");
  });

  it("the live start: ceiling for everyone, the cap only for a source with something waiting", () => {
    const start = latestFunctionDefinition(join(REPO_ROOT, "supabase"), "device_pairing_start").body;
    assert.match(start, /if live >= p_max_pending \* 2 then\s+return jsonb_build_object\('ok', false, 'reason', 'busy'\);/);
    assert.match(start, /if mine > 0 then\s+if live >= p_max_pending then\s+return jsonb_build_object\('ok', false, 'reason', 'busy'\);/);
    assert.equal(code.DEVICE_PAIRING_START_MIGRATION, "20261115121000");
  });
});

describe("the approver sees where the request came from, and their devices hear of an approval (SEC-12)", () => {
  /* Distinguishing observables: `requester` on the lookup — base: absent;
   * now: {country, agent, requested_at}. Pushes to their registered device on
   * approve — base: 0; now: 1, on the quiet channel. */
  it("start records a two-letter country and a one-word client, never the user-agent", () => {
    assert.equal(r.requester.startStatus, 200);
    assert.equal(r.requester.storedCountry, "DE");
    assert.equal(r.requester.storedAgent, "browser");
    assert.equal(r.requester.rawUaStored, false, "the user-agent itself was stored");
  });

  it("the lookup the approval page uses serves it, with the time it was asked", () => {
    assert.equal(r.requester.lookupStatus, 200);
    assert.equal(r.requester.lookupRequester?.country, "DE");
    assert.equal(r.requester.lookupRequester?.agent, "browser");
    assert.ok(Date.parse(r.requester.lookupRequester?.requested_at) > 0, "no request time");
  });

  it("a request that reported nothing is served as null — not recorded, never a guess", () => {
    assert.equal(r.requester.bareRequester?.country, null);
    assert.equal(r.requester.bareRequester?.agent, null);
  });

  it("approving pushes to their registered device through the existing fan-out, informational", () => {
    assert.equal(r.requester.approveStatus, 200);
    assert.equal(r.requester.pushedToHerDevice, 1, "an approval reached none of their devices");
    assert.equal(r.requester.pushUrgency, "low", "a courtesy must not ride the decision channel");
    assert.equal(r.requester.approveNotified?.sent, 1);
  });

  it("the client family is a closed word list; the country is two letters or nothing", () => {
    const fam = code.requesterAgentFamily;
    assert.equal(fam("node"), "node");
    assert.equal(fam("curl/8.4.0"), "curl");
    assert.equal(fam("python-requests/2.31"), "python");
    assert.equal(fam("Go-http-client/2.0"), "go");
    assert.equal(fam("Mozilla/5.0 (X11)"), "browser");
    assert.equal(fam("morning/0.4 node"), "morning");
    assert.equal(fam("something else"), "other");
    assert.equal(fam(""), null);
    for (const v of [fam("x"), fam("node"), fam("curl/1")]) assert.ok(code.REQUESTER_AGENT_FAMILIES.includes(v));
    const h = (o) => new Headers(o);
    assert.equal(code.requesterCountry(h({ "cf-ipcountry": "fr" })), "FR");
    assert.equal(code.requesterCountry(h({ "cf-ipcountry": "XX" })), null);
    assert.equal(code.requesterCountry(h({ "cf-ipcountry": "France" })), null);
    assert.equal(code.requesterCountry(h({})), null);
  });

  it("the migration's check constraint takes exactly the families the Edge can write", () => {
    const sql = readFileSync(join(REPO_ROOT, "supabase", "migrations", "20261115120000_the_approver_sees_where_a_pairing_came_from.sql"), "utf8");
    const listed = sql.match(/requester_agent in \(([^)]*)\)/)[1].match(/'([a-z]+)'/g).map((x) => x.slice(1, -1));
    assert.deepEqual(listed, [...code.REQUESTER_AGENT_FAMILIES]);
  });
});

describe("the migration the probe's RPC copies transcribe", () => {
  it("both tables are RLS deny-all for anon and authenticated", () => {
    for (const t of ["device_pairings", "device_pairing_misses"]) {
      assert.match(MIGRATION, new RegExp(`alter table public\\.${t} enable row level security`));
      assert.match(MIGRATION, new RegExp(`revoke all on table public\\.${t} from public, anon, authenticated`));
      assert.match(MIGRATION, new RegExp(`${t}_anon_deny on public\\.${t}\\s+for all to anon using \\(false\\) with check \\(false\\)`));
      assert.match(MIGRATION, new RegExp(`${t}_authenticated_deny on public\\.${t}\\s+for all to authenticated using \\(false\\) with check \\(false\\)`));
    }
  });

  /* Changed 2026-09-30 (TECH-DEBT M3). This used to match `MIGRATION` — the
   * 20260927120000 text — with `\([^)]*\)`, so it held the grants of the
   * FIVE-argument `device_pairing_start` that 20260929100000 DROPS, and said
   * nothing about the seven-argument function that is live. A signature change
   * is exactly when grants matter: `drop` + `create` makes a NEW function, and
   * a new function is executable by PUBLIC until something revokes it. So the
   * rule is now: the migration holding each RPC's LATEST definition re-asserts
   * the revoke and the grant for THAT definition's exact argument types. The
   * same property is asked of the database itself, for every overload, in
   * `db-matrices/device-pairing.sql` (`device_pairing_grants`). */
  it("every RPC is executable by service_role only — for the signature that is live", () => {
    /* The argument TYPES, as `revoke ... on function f(<types>)` names them.
     * Integration fix (2026-09-30): M4's 20260929170000 gave two arguments a
     * `default`, and a revoke names types only — so a default is dropped here,
     * and the list is split at depth 0, so a parenthesised type or a default
     * such as `now()` cannot end it early. */
    const signatureOf = (body) => {
      const open = body.indexOf("(");
      const parts = [];
      let depth = 0, cur = "", i = open + 1;
      for (; i < body.length; i++) {
        const c = body[i];
        if (c === "(") depth++;
        else if (c === ")") { if (depth === 0) break; depth--; }
        else if (c === "," && depth === 0) { parts.push(cur); cur = ""; continue; }
        cur += c;
      }
      parts.push(cur);
      return parts.map((p) => p.trim()).filter(Boolean)
        .map((p) => p.replace(/^p_\w+\s+/, "").replace(/\s+default\s[\s\S]*$/i, "").replace(/\s*=[\s\S]*$/, "").trim())
        .join(", ");
    };
    const RPCS = [
      "device_pairing_start", "device_pairing_poll", "device_pairing_note_miss", "device_pairing_decide",
      "device_pairing_refund_miss", "redeem_device_pair", "begin_device_pair",
    ];
    for (const fn of RPCS) {
      const latest = latestFunctionDefinition(join(REPO_ROOT, "supabase"), fn);
      assert.ok(latest, `HARNESS: no migration defines ${fn}`);
      const sig = signatureOf(latest.body);
      assert.ok(sig.length > 0 && !/p_/.test(sig), `HARNESS: could not read ${fn}'s argument types from ${latest.file}: "${sig}"`);
      const sql = readFileSync(join(REPO_ROOT, "supabase", "migrations", latest.file), "utf8");
      const esc = `public\\.${fn}\\(${sig.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\)`;
      assert.match(sql, new RegExp(`revoke all on function ${esc} from public, anon, authenticated;`),
        `${latest.file} redefines ${fn}(${sig}) and does not revoke it from public, anon and authenticated`);
      assert.match(sql, new RegExp(`grant execute on function ${esc} to service_role;`),
        `${latest.file} redefines ${fn}(${sig}) and does not grant it to service_role`);
    }
  });

  it("stores a hash, not the device code, and a unique user code", () => {
    assert.match(MIGRATION, /device_code_hash\s+text not null unique\s+check \(device_code_hash ~ '\^\[0-9a-f\]\{64\}\$'\)/);
    assert.match(MIGRATION, /user_code\s+text not null unique/);
    assert.doesNotMatch(MIGRATION, /\bdevice_code\s+text\b/);
  });

  /* Changed 2026-09-29 (audit F88). This used to require `set status =
   * 'consumed'` at the end of the POLL, which is the defect: the approval was
   * spent before the redeem ran, so one failed redeem left the Mac "already
   * used" with no credential. The latest definitions are read, not the
   * 20260927120000 text, because 20260929123000 replaces both. */
  it("poll: one row lock, the attempt counted first, terminal states before slow_down, and approved NOT consumed by the poll", () => {
    const poll = latestFunctionDefinition(join(REPO_ROOT, "supabase"), "device_pairing_poll").body;
    assert.match(poll, /where device_code_hash = p_device_code_hash\s+for update;/);
    const order = ["set attempts = attempts + 1", "'consumed'", "p.attempts > p_max_attempts", "p.status = 'denied'", "if too_fast then", "p.status = 'pending'", "'state', 'approved'"];
    let at = -1;
    for (const needle of order) {
      const next = poll.indexOf(needle, at + 1);
      assert.ok(next > at, `poll clause out of order or missing: ${needle}`);
      at = next;
    }
    assert.doesNotMatch(poll.replace(/--[^\n]*/g, ""), /set status = 'consumed'/,
      "the poll spends the approval before the credential exists");
  });

  it("the redeem consumes the pairing, after its own id guard, in the credential's transaction", () => {
    const redeem = latestFunctionDefinition(join(REPO_ROOT, "supabase"), "redeem_device_pair").body;
    const guard = redeem.indexOf("if ws.id is null then");
    const consume = redeem.search(/update public\.device_pairings\s+set status = 'consumed'/);
    assert.ok(guard > 0, "redeem_device_pair lost its id guard");
    assert.ok(consume > guard, "redeem_device_pair does not consume the approved pairing after it mints");
    assert.match(redeem.slice(consume), /and status = 'approved';/);
  });

  it("decide: pending and unexpired only, and approval arms the EXISTING begin_device_pair with the device_code hash", () => {
    /* The LATEST definition (20260929140000 replaced 20260927120000's): the
     * probe's copy transcribes that one. */
    const latest = latestFunctionDefinition(join(REPO_ROOT, "supabase"), "device_pairing_decide");
    assert.ok(latest, "no migration defines device_pairing_decide");
    const decide = latest.body;
    assert.match(decide, /where user_code = p_user_code\s+and status = 'pending'\s+and expires_at > now\(\)\s+for update;/);
    assert.match(decide, /public\.begin_device_pair\(p_workspace_id, p_pair_id, p\.device_code_hash, p\.expires_at, true\)/);
    const code_only = MIGRATION.replace(/--[^\n]*/g, "");
    assert.doesNotMatch(code_only, /cli_token_hash/, "this migration writes the credential column — only redeem_device_pair may");
  });

  it("refund (20260929130000): floored at zero, this window only, service_role only (F86)", () => {
    const REFUND = readFileSync(
      join(REPO_ROOT, "supabase", "migrations", "20260929130000_a_guess_is_counted_before_it_is_tried.sql"),
      "utf8",
    );
    assert.match(REFUND, /set misses = greatest\(misses - 1, 0\)\s+where actor = p_actor and window_start = w/);
    assert.match(REFUND, /revoke all on function public\.device_pairing_refund_miss\(text, integer\) from public, anon, authenticated;/);
    assert.match(REFUND, /grant execute on function public\.device_pairing_refund_miss\(text, integer\) to service_role;/);
    /* The LATEST definition (TECH-DEBT M9: 20260930151000 replaced
     * 20260927120000's), which is the one the probe's copy transcribes. */
    const note = latestFunctionDefinition(join(REPO_ROOT, "supabase"), "device_pairing_note_miss").body;
    assert.match(note, /on conflict \(actor, window_start\) do update\s+set misses = public\.device_pairing_misses\.misses \+ 1\s+returning misses into n;/,
      "the probe's copy is atomic because this increment is one statement");
  });

  /* TECH-DEBT M9. Since F86 the only caller reserves (`p_increment: true`), so
   * the read-only branch — `else select misses …` — was reachable by nobody
   * and still shipped. The live definition has one path, and a caller asking
   * it to only read is refused rather than silently charged a miss. */
  it("note_miss has one path: it counts, and a read-only call is refused (M9)", () => {
    const latest = latestFunctionDefinition(join(REPO_ROOT, "supabase"), "device_pairing_note_miss");
    const body = latest.body.replace(/--[^\n]*/g, "");
    assert.notEqual(latest.file, "20260927120000_a_mac_is_connected_by_a_code_she_approves.sql",
      "the dead read-only branch is still the live definition");
    assert.doesNotMatch(body, /select misses into n from public\.device_pairing_misses/, "the read-only branch is still there");
    assert.match(body, /if p_increment is distinct from true then\s+raise exception/);
    const call = HANDLER.slice(HANDLER.indexOf('sr.rpc("device_pairing_note_miss"'));
    assert.match(call.slice(0, 300), /p_increment:\s*true,?\s*\}/, "the caller does not reserve with a literal true");
    assert.doesNotMatch(HANDLER, /missRpc\(/, "the flag-taking wrapper is still there");
  });

  /* Changed 2026-09-29 (audit F100): the sweep used to delete every day-old
   * row whatever its status, taking the record of who approved which Mac. The
   * latest definition is read, not the 20260927120000 text, because
   * 20260929100000 and then 20260929124500 replace it. */
  it("start: sweeps only day-old codes nobody decided, and refuses past the per-source and live-pending caps", () => {
    const start = latestFunctionDefinition(join(REPO_ROOT, "supabase"), "device_pairing_start").body;
    assert.match(start, /where expires_at < now\(\) - interval '1 day'\s+and status in \('pending', 'expired'\)\s+and approved_workspace_id is null;/);
    assert.match(start, /if mine >= p_max_pending_per_source then/);
    assert.match(start, /if live >= p_max_pending then/);
  });
});

describe("the handler: one minting door, and every refusal named", () => {
  it("the poll hands off to complete_device_pair rather than minting", () => {
    const poll = HANDLER.slice(HANDLER.indexOf('action === "device_code_poll"'), HANDLER.indexOf('action === "complete_device_pair"'));
    assert.match(poll, /action = "complete_device_pair";/);
    assert.doesNotMatch(poll, /mintCliToken/);
    assert.equal([...HANDLER.matchAll(/mintCliToken\(\)/g)].length, 1, "a second mint site appeared");
  });

  it("the two pre-auth doors sit before resolveAuth, the three owner doors after it", () => {
    const auth = HANDLER.indexOf("const auth = await resolveAuth(req)");
    assert.ok(HANDLER.indexOf('action === "device_code_start"') < auth);
    assert.ok(HANDLER.indexOf('action === "device_code_poll"') < auth);
    assert.ok(HANDLER.indexOf('action === "device_code_approve"') > auth);
  });

  it("every refusal these doors emit is a code this suite knows", () => {
    const KNOWN = [
      "device_code_start_failed", "device_code_busy", "device_code_source_busy", "device_code_collision",
      "device_code_required", "device_code_poll_failed", "authorization_pending",
      "slow_down", "access_denied", "expired_token", "device_code_used",
      "device_code_unknown", "device_code_misses_unreadable", "device_code_locked",
      "device_code_not_found", "device_code_read_failed", "device_code_decide_failed",
      "device_code_already_decided",
    ];
    for (const c of KNOWN) assert.match(HANDLER, new RegExp(`reason: "${c}"`), `${c} is no longer emitted`);
  });
});
