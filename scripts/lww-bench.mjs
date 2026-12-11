#!/usr/bin/env node
/**
 * Bounded local concurrency benchmark for the LWW control plane.
 *
 * WHAT THIS MEASURES: an in-memory simulator with Base44's semantics
 * (get returns a snapshot, update merges a patch unconditionally, no version
 * check) plus injected per-operation latency. It answers "at what writer count
 * does the lost-update race become likely, and does the ControlStore path hold".
 *
 * WHAT THIS IS NOT: a measurement of Base44 itself. Real Base44 latency,
 * ordering and retry behaviour are not reproduced here. Numbers from this file
 * must always be reported as simulator numbers.
 *
 *   node scripts/lww-bench.mjs [trials]
 */
import {
  createControlStore,
  Base44LwwAdapter,
} from "../base44/shared/control-store.js";
import { isClaimableByMachine } from "../base44/shared/machine-claim.js";
import { monthKey, reserveMissionRun, usageForWorkspace, FREE_RUNS_PER_MONTH } from "../base44/shared/billing.js";

const TRIALS = Number(process.argv[2] || 200);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jitter = (max) => (max > 0 ? Math.random() * max : 0);

/** LWW simulator. `latencyMs` is the max uniform jitter added to each op. */
function simStore(seed = {}, latencyMs = 0) {
  const tables = {};
  for (const [name, rows] of Object.entries(seed)) {
    tables[name] = new Map(rows.map((r) => [r.id, { ...r }]));
  }
  let seq = 0;
  function entity(name) {
    if (!tables[name]) tables[name] = new Map();
    const map = tables[name];
    return {
      async get(id) {
        const row = map.get(id);
        const snap = row ? { ...row } : null;
        await sleep(jitter(latencyMs));
        return snap;
      },
      async update(id, patch) {
        await sleep(jitter(latencyMs));
        const cur = map.get(id);
        if (!cur) throw new Error("missing");
        map.set(id, { ...cur, ...patch });
        return { ...map.get(id) };
      },
      async create(row) {
        await sleep(jitter(latencyMs));
        const id = row.id || `${name}-${++seq}`;
        const rec = { created_date: new Date().toISOString(), ...row, id };
        map.set(id, rec);
        return { ...rec };
      },
      async filter(q) {
        await sleep(jitter(latencyMs));
        return [...map.values()]
          .filter((r) => Object.entries(q).every(([k, v]) => r[k] === v))
          .map((r) => ({ ...r }));
      },
    };
  }
  return {
    rows: (n) => [...(tables[n]?.values() || [])].map((r) => ({ ...r })),
    entities: new Proxy({}, { get: (_t, n) => entity(String(n)) }),
  };
}

const wsSeed = () => ({
  Workspace: [{
    id: "w",
    owner_email: "owner@x.co",
    member_emails: ["owner@x.co"],
    acl_epoch: 0,
    plan: "free",
    runs_this_month: 0,
    runs_month_key: monthKey(),
    usage_claim: null,
  }],
});

/** Blind read-modify-write — the shape every LWW invite path starts as. */
async function blindInvite(sr, email) {
  const ws = await sr.entities.Workspace.get("w");
  await sr.entities.Workspace.update("w", {
    member_emails: [...new Set([...(ws.member_emails || []), email])],
    acl_epoch: (Number(ws.acl_epoch) || 0) + 1,
  });
}

/** Pre-fix loop: write, re-read, confirm only my own edit landed. */
async function legacyInvite(sr, email) {
  for (let i = 0; i < 5; i++) {
    const ws = await sr.entities.Workspace.get("w");
    const cur = [...new Set([...(ws.member_emails || []), email])];
    if ((ws.member_emails || []).includes(email)) return;
    await sr.entities.Workspace.update("w", {
      member_emails: cur,
      acl_epoch: (Number(ws.acl_epoch) || 0) + 1,
    });
    const after = await sr.entities.Workspace.get("w");
    if ((after.member_emails || []).includes(email)) return;
  }
}

async function mergeInvite(store, email) {
  return store.casSetUnion("Workspace", "w", "member_emails", {
    add: [email],
    maxAttempts: 12,
    versionField: "acl_epoch",
    seed: (fresh) => [fresh.owner_email, ...(fresh.member_emails || [])],
    extraPatch: (fresh) => ({ acl_epoch: (Number(fresh.acl_epoch) || 0) + 1 }),
  });
}

async function aclTrial(writers, latencyMs, mode) {
  const sr = simStore(wsSeed(), latencyMs);
  const store = createControlStore(sr, { settleMs: 35 });
  const emails = Array.from({ length: writers }, (_, i) => `u${i}@x.co`);
  await Promise.all(emails.map((e) => (
    mode === "blind"
      ? blindInvite(sr, e)
      : mode === "legacy"
        ? legacyInvite(sr, e)
        : mergeInvite(store, e)
  )));
  const members = sr.rows("Workspace")[0].member_emails || [];
  return emails.filter((e) => !members.includes(e)).length; // members lost
}

async function enqueueTrial(writers, latencyMs, withKey) {
  const sr = simStore({ Mission: [] }, latencyMs);
  const store = new Base44LwwAdapter(sr, { settleMs: 35 });
  const fields = { workspace_id: "w", goal: "g", source: "cli", kind: "machine_queue", status: "running" };
  await Promise.all(Array.from({ length: writers }, () => (
    store.enqueue("machine_queue", fields, withKey ? { dedupeKey: "k" } : {})
  )));
  return sr.rows("Mission").filter((m) => isClaimableByMachine(m, Date.now())).length;
}

/** The single read-modify-write the reserve used to be, for comparison. */
async function singlePhaseReserve(sr, workspace) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const ws = attempt === 0
      ? workspace
      : await sr.entities.Workspace.get(workspace.id).catch(() => null);
    if (!ws) return { ok: false };
    const usage = usageForWorkspace(ws);
    if (usage.used >= FREE_RUNS_PER_MONTH) return { ok: false };
    const token = `t${Math.random()}`;
    await sr.entities.Workspace.update(ws.id, {
      runs_this_month: usage.used + 1,
      runs_month_key: usage.month_key,
      usage_claim: token,
    });
    const fresh = await sr.entities.Workspace.get(ws.id);
    if (fresh?.usage_claim !== token) continue;
    return { ok: true };
  }
  return { ok: false };
}

async function billingTrial(writers, latencyMs, single = false) {
  const sr = simStore(wsSeed(), latencyMs);
  const ws = await sr.entities.Workspace.get("w");
  const res = await Promise.all(Array.from({ length: writers }, () => (
    single ? singlePhaseReserve(sr, { ...ws }) : reserveMissionRun(sr, { ...ws })
  )));
  const granted = res.filter((r) => r.ok).length;
  const counted = usageForWorkspace(sr.rows("Workspace")[0]).used;
  return { granted, counted };
}

const pct = (n, d) => `${((n / d) * 100).toFixed(0)}%`;

async function main() {
  const latencies = [0, 2, 10];
  const writerCounts = [2, 3, 5, 10];

  console.log(`LWW simulator benchmark — ${TRIALS} trials per cell`);
  console.log(`node ${process.version} · ${new Date().toISOString()}`);
  console.log("");

  console.log("A) ACL invite: trials in which at least one invitee was LOST");
  console.log("latency | writers | blind RMW | legacy verify-own | casSetUnion");
  for (const lat of latencies) {
    for (const w of writerCounts) {
      const counts = { blind: 0, legacy: 0, merge: 0 };
      for (let t = 0; t < TRIALS; t++) {
        for (const mode of ["blind", "legacy", "merge"]) {
          if (await aclTrial(w, lat, mode)) counts[mode]++;
        }
      }
      console.log(
        `${String(lat).padStart(5)}ms | ${String(w).padStart(7)} | `
        + `${pct(counts.blind, TRIALS).padStart(9)} | ${pct(counts.legacy, TRIALS).padStart(17)} | `
        + `${pct(counts.merge, TRIALS).padStart(11)}`,
      );
    }
  }

  console.log("");
  console.log("B) Enqueue: trials leaving MORE THAN ONE claimable row for one work item");
  console.log("latency | writers | no dedupe key | dedupe key");
  for (const lat of latencies) {
    for (const w of writerCounts) {
      let bad = 0;
      let good = 0;
      for (let t = 0; t < TRIALS; t++) {
        if (await enqueueTrial(w, lat, false) > 1) bad++;
        if (await enqueueTrial(w, lat, true) > 1) good++;
      }
      console.log(
        `${String(lat).padStart(5)}ms | ${String(w).padStart(7)} | `
        + `${pct(bad, TRIALS).padStart(13)} | ${pct(good, TRIALS).padStart(10)}`,
      );
    }
  }

  console.log("");
  console.log(`C) Free-tier reserve (cap ${FREE_RUNS_PER_MONTH}): worst-case granted / counted over trials`);
  console.log("latency | writers | single-phase RMW | two-phase soft lock | cap blown (1-phase / 2-phase)");
  for (const lat of latencies) {
    for (const w of writerCounts) {
      let one = { g: 0, c: 0, blown: 0 };
      let two = { g: 0, c: 0, blown: 0 };
      for (let t = 0; t < TRIALS; t++) {
        const a = await billingTrial(w, lat, true);
        one = {
          g: Math.max(one.g, a.granted),
          c: Math.max(one.c, a.counted),
          blown: one.blown + (a.granted > FREE_RUNS_PER_MONTH ? 1 : 0),
        };
        const b = await billingTrial(w, lat, false);
        two = {
          g: Math.max(two.g, b.granted),
          c: Math.max(two.c, b.counted),
          blown: two.blown + (b.granted > FREE_RUNS_PER_MONTH ? 1 : 0),
        };
      }
      console.log(
        `${String(lat).padStart(5)}ms | ${String(w).padStart(7)} | `
        + `${`${one.g} / ${one.c}`.padStart(16)} | ${`${two.g} / ${two.c}`.padStart(19)} | `
        + `${`${pct(one.blown, TRIALS)} / ${pct(two.blown, TRIALS)}`.padStart(29)}`,
      );
    }
  }
}

await main();
