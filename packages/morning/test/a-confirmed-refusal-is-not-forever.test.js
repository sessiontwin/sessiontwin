/**
 * A CONFIRMED REFUSAL IS NOT FOREVER.
 *
 * The management tick stops calling once two permission answers land inside
 * one staleness window — `refusal_confirmed_at` in the per-workspace journal.
 * Until this suite, that stamp was written in exactly one place and cleared in
 * none:
 *
 *   · a `driven` tick (including the operator's `morning tick --force`, the one
 *     path that still POSTs past the stop) cleared `advance_refusals` and left
 *     `refusal_confirmed_at` standing, so the very next watch cycle skipped again;
 *   · the journal is keyed by WORKSPACE, not by credential, so re-linking the
 *     machine with a fresh token inherited the old token's verdict;
 *   · nothing aged it out, and `managementTickLine` returns null for the
 *     skipped state, so the worker went quiet and stayed quiet.
 *
 * The header of the section being tested records why that matters: production
 * answered a service-account read `401 unknown_token` and healed SEVENTY-EIGHT
 * SECONDS later (2026-08-11 20:24:00Z → 20:25:18Z). Two such minutes inside one
 * window and this machine never drove their objectives again — through a forced
 * tick that worked, and through a re-link.
 *
 * The latch is bound to what it judged: a non-reversible digest of the refused
 * credential, one staleness window of life, and any `driven` result clears it.
 *
 * Every arm carries a CONTROL that shows the latch still stops a tick when it
 * should — so a fix that simply deleted the stop would fail here, not pass.
 *
 * Isolation (docs/loop/PROMPT.md §3): temporary HOME and MORNING_HOME, the file
 * credential store, and a fake fetch. No keychain, no launchd, no network.
 */
import { it, beforeEach, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import {
  driveManagementTick,
  managementJournalPath,
  readManagementJournal,
  managementTickLine,
  MANAGEMENT_REFUSALS_BEFORE_CONFIRMED,
} from "../lib/watch.js";
import { saveCloudConfig, loadCloudConfig } from "../lib/cloud.js";

process.env.MORNING_CREDENTIAL_STORE = "file";

const WS = "ws_refusal_latch_01";
const API = "https://cloud.invalid/api/functions";
const TOKEN_A = "stwin_tokenA_7f3c1e9a2b4d6f80";
const TOKEN_B = "stwin_tokenB_0c2e4a6b8d1f3e57";
const STALE_AFTER_MS = 1_800_000;
const CADENCE_MS = STALE_AFTER_MS / 3;
const T0 = Date.parse("2026-08-11T20:24:00.000Z");

let home;
let saved;
const dirs = [];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "refusal-latch-home-"));
  dirs.push(home);
  saved = { HOME: process.env.HOME, MORNING_HOME: process.env.MORNING_HOME };
  process.env.HOME = home;
  process.env.MORNING_HOME = join(home, ".morning");
  mkdirSync(join(home, ".morning", "locks"), { recursive: true });
});

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

process.on("exit", () => {
  for (const d of dirs) {
    try { rmSync(d, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

/** A fresh env per call: `resolveMachineAdvanceToken` fills it in place. */
function tickEnv() {
  return { MORNING_CREDENTIAL_STORE: "file", HOME: home, MORNING_HOME: join(home, ".morning") };
}

/** Link the machine the way `morning link` does — through the real store. */
function link(token) {
  saveCloudConfig({ workspace_id: WS, api_base: API, token }, tickEnv());
  // The harness proves the link took, so a later "B was used" is not vacuous.
  assert.equal(loadCloudConfig(tickEnv())?.token, token, "harness: the file store holds the linked token");
}

/** No `config` — the driver loads the link exactly as the watch loop does. */
const tick = (cloud, nowMs, extra = {}) =>
  driveManagementTick({ env: tickEnv(), fetchImpl: cloud.fetchImpl, nowMs, ...extra });

/**
 * A cloud whose `advance` answers from a script, one status per POST; past
 * the end of the script it repeats the last entry. A 200 moves the company's
 * own stamp, as the real backend does, so `driven` is earned.
 */
function scriptedCloud(advanceStatuses) {
  const advances = [];
  let stampMs = Date.parse("2026-08-11T18:04:05.228Z");
  const management = () => ({
    state: "stale",
    last_tick_at: new Date(stampMs).toISOString(),
    stale_after_ms: STALE_AFTER_MS,
    work_waiting: true,
  });
  const fetchImpl = async (url, opts) => {
    const body = JSON.parse(opts?.body || "{}");
    if (body.action === "advance") {
      const status = advanceStatuses[Math.min(advances.length, advanceStatuses.length - 1)];
      advances.push({ status, authorization: opts?.headers?.Authorization });
      if (status !== 200) {
        return jsonRes(status, { error: "Unauthorized — service-account token rejected", reason: "unknown_token" });
      }
      stampMs += 60_000;
      return jsonRes(200, { ok: true, advanced: [] });
    }
    return jsonRes(200, { management: management() });
  };
  return { fetchImpl, advances };
}

function jsonRes(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: `HTTP ${status}`,
    json: async () => payload,
  };
}

/** Two 401s inside one window: the latch, confirmed, on the CURRENT link. */
async function confirmRefusal(cloud) {
  const first = await tick(cloud, T0);
  assert.equal(first.state, "refused");
  assert.equal(first.confirmed, false, "harness: one refusal is never confirmed");
  const second = await tick(cloud, T0 + CADENCE_MS + 1);
  assert.equal(second.state, "refused");
  assert.equal(second.confirmed, true, "harness: the second refusal in the window confirms");
  assert.equal(MANAGEMENT_REFUSALS_BEFORE_CONFIRMED, 2);
  return T0 + CADENCE_MS + 1;
}

const sha256 = (s) => createHash("sha256").update(s).digest("hex");

describe("a confirmed refusal is bound to what it judged", () => {
  it("R1 a driven tick clears the latch — the next ordinary tick is not skipped", async () => {
    link(TOKEN_A);
    // 401, 401 (confirmed), then the platform heals — the 78-second 401.
    const cloud = scriptedCloud([401, 401, 200]);
    const confirmedAt = await confirmRefusal(cloud);

    // CONTROL: the stop is real. An ordinary tick right now makes no POST.
    const held = await tick(cloud, confirmedAt + 1);
    assert.equal(held.state, "skipped_refusal_confirmed");
    assert.equal(cloud.advances.length, 2, "control: a confirmed refusal is not re-litigated every cycle");

    // The operator's one-shot gets through and the company's stamp moves.
    const forced = await tick(cloud, confirmedAt + 2, { force: true });
    assert.equal(forced.state, "driven", "harness: the forced tick was answered and verified");

    // One cadence later, an ordinary watch cycle. The credential that was
    // "refused" has just driven the company: the verdict is contradicted.
    const next = await tick(cloud, confirmedAt + 2 + CADENCE_MS + 1);
    assert.notEqual(next.state, "skipped_refusal_confirmed",
      "a driven tick must clear the confirmed refusal — or the worker stays stopped after the platform healed");
    assert.equal(next.state, "driven");
    assert.equal(cloud.advances.length, 4, "the ordinary tick POSTed advance");
    const j = readManagementJournal(WS);
    assert.equal(j.refusal_confirmed_at, undefined, "driven leaves no confirmed refusal behind");
    assert.equal(j.advance_refusals, undefined);
  });

  it("R2 a re-link with a different token is not judged by the old token's refusals", async () => {
    link(TOKEN_A);
    const cloud = scriptedCloud([401]);
    const confirmedAt = await confirmRefusal(cloud);

    // CONTROL: same token, one cadence on — still stopped, no POST.
    const held = await tick(cloud, confirmedAt + CADENCE_MS);
    assert.equal(held.state, "skipped_refusal_confirmed");
    assert.equal(cloud.advances.length, 2);

    // The user re-links this machine with a fresh credential. Still inside the
    // window (CADENCE_MS + 2 < STALE_AFTER_MS), so expiry is not what lets it through.
    link(TOKEN_B);
    const next = await tick(cloud, confirmedAt + CADENCE_MS + 1);
    assert.ok(confirmedAt + CADENCE_MS + 1 - confirmedAt < STALE_AFTER_MS, "harness: inside the window");
    assert.notEqual(next.state, "skipped_refusal_confirmed",
      "a new credential must be asked, not refused on its predecessor's record");
    assert.equal(cloud.advances.length, 3, "the next tick POSTed advance");
    assert.equal(cloud.advances[2].authorization, `Bearer ${TOKEN_B}`, "with the NEW token");
    // B was refused too — but that is B's FIRST refusal, never A's third.
    assert.equal(next.state, "refused");
    assert.equal(next.confirmed, false, "one refusal of a new credential is not a confirmed verdict");
  });

  it("R3 the latch expires after one staleness window — the tick asks again", async () => {
    link(TOKEN_A);
    const cloud = scriptedCloud([401]);
    const confirmedAt = await confirmRefusal(cloud);

    // CONTROL: one millisecond inside the window — still stopped.
    const held = await tick(cloud, confirmedAt + STALE_AFTER_MS - 1);
    assert.equal(held.state, "skipped_refusal_confirmed");
    assert.equal(cloud.advances.length, 2);

    const later = await tick(cloud, confirmedAt + STALE_AFTER_MS + 1);
    assert.notEqual(later.state, "skipped_refusal_confirmed",
      "a refusal verdict older than one staleness window must be re-asked, not honoured forever");
    assert.equal(cloud.advances.length, 3, "the tick POSTed advance");
    assert.equal(later.state, "refused");
    assert.equal(later.confirmed, false, "the old pair aged out: this is refusal one again");
  });

  it("R4 the journal binds the latch with a digest and never holds the token", async () => {
    link(TOKEN_A);
    const cloud = scriptedCloud([401]);
    await confirmRefusal(cloud);
    assert.ok(existsSync(managementJournalPath(WS)));
    const raw = readFileSync(managementJournalPath(WS), "utf8");
    assert.equal(raw.includes(TOKEN_A), false, "the refused credential must never be written to the journal");
    assert.equal(raw.includes(TOKEN_A.slice(6)), false, "nor its secret part");
    const full = sha256(TOKEN_A);
    assert.equal(raw.includes(full), false, "a prefix, not the whole digest");
    const values = Object.values(JSON.parse(raw)).filter((v) => typeof v === "string");
    assert.ok(
      values.some((v) => /^[0-9a-f]{12,32}$/.test(v) && full.startsWith(v)),
      `the latch carries a sha256 prefix of the refused credential — journal: ${raw}`,
    );
  });

  it("R5 a paused tick says so once, and names the way out — it does not go silent", async () => {
    link(TOKEN_A);
    const cloud = scriptedCloud([401]);
    const confirmedAt = await confirmRefusal(cloud);
    const held = await tick(cloud, confirmedAt + 1);
    assert.equal(held.state, "skipped_refusal_confirmed");
    assert.equal(held.expires_at, new Date(confirmedAt + STALE_AFTER_MS).toISOString(), "the pause has an end, and says when");
    const line = managementTickLine(held);
    assert.ok(line, "a stopped tick must not be silent in the watch log");
    assert.match(line, /HTTP 401/);
    assert.match(line, new RegExp(held.expires_at.replace(/[.]/g, "\\.")));
    assert.match(line, /re-link/);
    assert.match(line, /morning tick/);
    assert.doesNotMatch(line, /driven/);
    // Stable for the life of one verdict, so the loop's dedupe prints it once.
    assert.equal(managementTickLine(await tick(cloud, confirmedAt + 2)), line);
  });

  it("R6 on a service-token machine the line names the way out that works — a re-link is not it", async () => {
    // The incident's own configuration: a service-account token, loaded the
    // way launchd gets it — from ~/.morning/sessiontwin-service.env — and
    // used AHEAD of the linked token (resolveMachineAdvanceToken).
    const SERVICE_A = "stsa_serviceA_4b1d9e2c7a6f0835";
    const SERVICE_B = "stsa_serviceB_e8a03c5d1f7b2946";
    const serviceFile = join(home, ".morning", "sessiontwin-service.env");
    const setService = (t) => writeFileSync(serviceFile, `SESSIONTWIN_SERVICE_TOKEN=${t}\n`, { mode: 0o600 });
    link(TOKEN_A);
    setService(SERVICE_A);
    const cloud = scriptedCloud([401]);
    const confirmedAt = await confirmRefusal(cloud);
    assert.equal(cloud.advances[0].authorization, `Bearer ${SERVICE_A}`, "harness: the service token is the one refused");

    const held = await tick(cloud, confirmedAt + 1);
    assert.equal(held.state, "skipped_refusal_confirmed");
    const line = managementTickLine(held);
    assert.ok(line, "a stopped tick must not be silent in the watch log");
    assert.match(line, /SESSIONTWIN_SERVICE_TOKEN/, "the line names the credential that is paused");
    assert.doesNotMatch(line, /after a re-link/,
      "a re-link does not change the credential this machine sends — offering it as the way out is false");
    assert.match(line, /morning tick/);

    // The line's claim, checked against the code: a re-link leaves the pause standing ...
    link(TOKEN_B);
    const stillHeld = await tick(cloud, confirmedAt + 2);
    assert.equal(stillHeld.state, "skipped_refusal_confirmed", "re-linking does not replace a service token in use");
    assert.equal(cloud.advances.length, 2, "and no POST was made");
    assert.equal(managementTickLine(stillHeld), line, "same verdict, same line — said once");

    // ... and a changed SESSIONTWIN_SERVICE_TOKEN ends it at the next cadence
    // point, still inside the window (so expiry is not what lets it through).
    setService(SERVICE_B);
    assert.ok(CADENCE_MS + 1 < STALE_AFTER_MS, "harness: inside the window");
    const next = await tick(cloud, confirmedAt + CADENCE_MS + 1);
    assert.notEqual(next.state, "skipped_refusal_confirmed",
      "the way out the line names must be a way out");
    assert.equal(cloud.advances.length, 3, "the tick POSTed advance");
    assert.equal(cloud.advances[2].authorization, `Bearer ${SERVICE_B}`, "with the NEW service token");
    assert.equal(next.confirmed, false, "one refusal of a new credential is not a confirmed verdict");
  });
});
