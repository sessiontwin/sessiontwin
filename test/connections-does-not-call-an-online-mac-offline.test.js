/**
 * THE SCREEN THAT DECIDES WHETHER THEIR MAC CONNECTS CALLED AN ONLINE MAC OFFLINE.
 *
 * `ConnectionsView` builds its "This Mac" rows as
 * `environments.map((e) => executionWorkerStatus(w, e))`, which reaches
 * `companyMacState(health, environment)` and then `fromEnvironment(environment)`.
 * That function branched on ONE field:
 *
 *     const status = String(environment.status || "").toLowerCase();
 *
 * No producer sends it. `public.environments` has no `status` column at all —
 * the table is `id, workspace_id, machine_fingerprint, label, tools,
 * last_seen_at, created_at` — and both `workspace{action:"os"}` and
 * `list_environments` select exactly `id, machine_fingerprint, label, tools,
 * last_seen_at`. So `fromEnvironment` always returned
 * `{ online: false, stale: false }`, every online branch was skipped, and the
 * row fell through to Paused · "Work paused — this Mac is offline" with a
 * Reconnect button.
 *
 * The same payload carries `worker_online: true`, so the screen contradicted
 * itself in two directions at once: the banner guard reads `w.worker_online` and
 * correctly suppressed "This Mac is not online" ABOVE a row saying the Mac is
 * offline — and Settings, which calls `companyMacState(health)` with no
 * environment, said Operational for the same Mac in the same second.
 *
 * It is not an edge case. It holds for every workspace with at least one
 * environment row, i.e. every workspace that has ever connected a Mac.
 *
 * THE HONEST HELPER ALREADY EXISTED AND WAS ALREADY RIGHT.
 * `environmentPresence(env)` in base44/shared/execution-environment.js derives
 * online / stale / offline from `last_seen_at` — the column that IS selected —
 * and `publicEnvironment` stamps its answer as `status`. The producer never runs
 * rows through `publicEnvironment`, so the consumer must ask the derivation
 * rather than read a field that only exists downstream of it. Asking it also
 * makes the consumer correct for BOTH shapes: a `publicEnvironment` row carries
 * `last_seen_at` too.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { companyMacState, executionWorkerStatus } from "../src/lib/company-mac-state.js";
import { environmentPresence } from "../base44/shared/execution-environment.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const NOW = Date.parse("2026-08-24T12:00:00.000Z");

/** A workspace whose worker is beating right now. */
const HEALTHY = Object.freeze({
  cli_linked: true,
  worker_online: true,
  repos_registered: 1,
  claude_code_connected: true,
  watched_repos: ["acme/app"],
  work_claimable: true,
});

/** EXACTLY the columns the `os` and `list_environments` actions select. */
const LIVE_ROW = Object.freeze({
  id: "e1",
  machine_fingerprint: "fp-1",
  label: "Sam's MacBook",
  tools: ["cli://claude-code"],
  last_seen_at: new Date(NOW - 20_000).toISOString(),
});

/* Between ENV_ONLINE_MS (2 min) and ENV_STALE_MS (15 min). The first draft of
 * this fixture used 40 minutes, which the derivation calls OFFLINE, not stale —
 * my harness was wrong about the product's own thresholds, not the product. */
const STALE_ROW = Object.freeze({ ...LIVE_ROW, last_seen_at: new Date(NOW - 6 * 60_000).toISOString() });
const LONG_GONE = Object.freeze({ ...LIVE_ROW, last_seen_at: new Date(NOW - 40 * 60_000).toISOString() });
const NEVER_SEEN = Object.freeze({ ...LIVE_ROW, last_seen_at: null });

describe("PREMISE — no producer sends `status`, and the derivation of it exists", () => {
  it("the environments table has no status column", () => {
    const sql = read("supabase/migrations/20260812190000_control_plane.sql");
    const table = sql.slice(sql.indexOf("create table if not exists public.environments"));
    const body = table.slice(0, table.indexOf(");"));
    assert.doesNotMatch(body, /\bstatus\b/, "the table grew a status column — re-read this file");
  });

  it("and neither select asks for one", () => {
    const src = read("supabase/functions/workspace/index.ts");
    for (const m of src.matchAll(/\.from\("environments"\)\s*\n\s*\.select\("([^"]+)"\)/g)) {
      assert.doesNotMatch(m[1], /status/, `an environments select claims a status column: ${m[1]}`);
      assert.match(m[1], /last_seen_at/, "the column the derivation reads is not selected");
    }
  });

  it("the honest helper answers from last_seen_at, which IS selected", () => {
    assert.equal(environmentPresence(LIVE_ROW, NOW).status, "online");
    assert.equal(environmentPresence(STALE_ROW, NOW).status, "stale");
    assert.equal(environmentPresence(LONG_GONE, NOW).status, "offline");
    assert.equal(environmentPresence(NEVER_SEEN, NOW).status, "offline");
  });
});

describe("THE DEFECT — a beating Mac read as Paused", () => {
  it("a live environment row reads as operational, not paused", () => {
    const state = companyMacState(HEALTHY, LIVE_ROW, NOW);
    assert.notEqual(state.id, "paused", "the Connections row said the Mac was offline while it was beating");
    assert.equal(state.id, "operational");
    assert.doesNotMatch(state.detail, /offline/i);
  });

  it("and Connections stops contradicting Settings about the same Mac", () => {
    // Settings passes no environment; Connections passes the row. One Mac, one
    // second, and they disagreed.
    const settings = companyMacState(HEALTHY, null, NOW);
    const connections = companyMacState(HEALTHY, LIVE_ROW, NOW);
    assert.equal(connections.id, settings.id);
    assert.equal(connections.label, settings.label);
  });

  it("executionWorkerStatus — what the view actually calls — agrees", () => {
    const st = executionWorkerStatus(HEALTHY, LIVE_ROW, NOW);
    assert.ok(st, "executionWorkerStatus returned nothing for a live row");
    assert.doesNotMatch(JSON.stringify(st), /paused/i);
    assert.equal(st.connected, true, "the Connections row still reads not-connected");
  });
});

describe("and the words that were right stay right", () => {
  it("a stale heartbeat is degraded, not operational", () => {
    const state = companyMacState(HEALTHY, STALE_ROW, NOW);
    assert.notEqual(state.id, "operational", "a Mac last seen 40 minutes ago is not simply working");
  });

  it("a machine that has never checked in is not called online", () => {
    assert.notEqual(companyMacState(HEALTHY, NEVER_SEEN, NOW).id, "operational");
    assert.notEqual(companyMacState(HEALTHY, LONG_GONE, NOW).id, "operational");
  });

  it("a genuinely offline worker still reads paused", () => {
    const state = companyMacState({ ...HEALTHY, worker_online: false }, NEVER_SEEN, NOW);
    assert.equal(state.id, "paused");
  });

  it("no environment at all is still answerable — Settings' own call", () => {
    assert.equal(typeof companyMacState(HEALTHY, null, NOW).id, "string");
    assert.equal(typeof companyMacState(null, null, NOW).id, "string");
  });

  it("a row that already carries a derived status is still read correctly", () => {
    // `publicEnvironment` stamps `status`; such a row carries `last_seen_at`
    // too, so one derivation answers for both shapes.
    const stamped = { ...LIVE_ROW, status: "online", status_label: "Online" };
    assert.equal(companyMacState(HEALTHY, stamped, NOW).id, "operational");
  });
});

describe("the derivation is asked, not a field that only exists downstream of it", () => {
  it("company-mac-state reads the one presence helper", () => {
    const src = read("src/lib/company-mac-state.js");
    assert.match(src, /environmentPresence/, "the consumer invented its own idea of online again");
    const at = src.indexOf("function fromEnvironment");
    assert.ok(at > 0, "HARNESS: fromEnvironment was not found");
    const body = src.slice(at, src.indexOf("\n}", at));
    assert.match(body, /environmentPresence\(/);
  });
});
