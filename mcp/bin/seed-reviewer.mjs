#!/usr/bin/env node
/**
 * SAMPLE MISSIONS FOR A CONNECTOR REVIEWER'S DEMO OFFICE — three, labelled.
 *
 * A reviewer's first sign-in through the door creates an empty workspace
 * (SUBMISSION.md, "Test account for reviewers"), so every read tool answers
 * with nothing. This writes a small sample into ONE workspace, through the
 * same `report` actions `morning run` and the MCP write tools use
 * (`src/client.js` `report()`; `packages/morning/lib/cloud.js` cloudStart /
 * cloudSteps / cloudClose):
 *
 *   completed    start, steps, close {status:"completed"}
 *   failed       start, steps, close {status:"failed"}
 *   in-progress  start, steps, no close (stays "running")
 *
 * WHAT IT IS NOT. "completed" is a mission status, not a PASS verdict: `report`
 * never writes `public.verdicts` (report/index.ts, `close`), and only the
 * independent verifier mints one. No work is run; every goal, step and summary
 * says it is sample data. The executor is `sample://seed-reviewer`, not an
 * agent that did not run.
 *
 * IDEMPOTENT BY TAG. Each goal carries `[connector-review-sample:<key>]`. Before
 * writing, the workspace `os` snapshot is read with no window. A sample whose
 * tag is there is skipped. A sample whose tag is absent is created only when
 * the snapshot proves the list is whole (`missions` is an array and
 * `data_limits.missions_truncated === false`); otherwise absence is UNKNOWN and
 * nothing is created for it — a duplicate is worse than a missing sample.
 *
 * Each `start` reserves one run of the workspace's plan (report/index.ts
 * `reserve_mission_run`); on a free plan that is all three.
 *
 * Usage:
 *   STWIN_API_BASE=https://<ref>.supabase.co/functions/v1 STWIN_TOKEN=<cli token> \
 *     node bin/seed-reviewer.mjs [--dry-run] [--i-am-the-founder]
 *
 * Refuses to run without both variables, and refuses a base on sessiontwin.ai
 * (or any subdomain) unless --i-am-the-founder is passed.
 * Exit 0 every sample present or created; 1 a sample could not be written or
 * its absence could not be established; 2 refused before any request.
 */
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { SessionTwinClient } from "../src/client.js";

export const SAMPLE_LABEL = "Sample mission for the connector review";
export const SAMPLE_EXECUTOR = "sample://seed-reviewer";
export const tagOf = (key) => `[connector-review-sample:${key}]`;

const NOTE = "Sample data written by mcp/bin/seed-reviewer.mjs for the connector review. No work was run.";

export const SAMPLES = Object.freeze([
  {
    key: "completed",
    goal: `${SAMPLE_LABEL}: closed as completed ${tagOf("completed")}`,
    title: `${SAMPLE_LABEL} (completed)`,
    steps: [
      { kind: "plan", title: "Sample step: plan", detail: NOTE },
      { kind: "note", title: "Sample step: work recorded", detail: NOTE },
    ],
    close: { status: "completed", summary: `${NOTE} Closed as completed; this is a status, not a PASS verdict.` },
  },
  {
    key: "failed",
    goal: `${SAMPLE_LABEL}: closed as failed ${tagOf("failed")}`,
    title: `${SAMPLE_LABEL} (failed)`,
    steps: [
      { kind: "plan", title: "Sample step: plan", detail: NOTE },
      { kind: "note", title: "Sample step: the work did not finish", detail: NOTE },
    ],
    close: { status: "failed", summary: `${NOTE} Closed as failed.` },
  },
  {
    key: "in-progress",
    goal: `${SAMPLE_LABEL}: still open ${tagOf("in-progress")}`,
    title: `${SAMPLE_LABEL} (in progress)`,
    steps: [{ kind: "plan", title: "Sample step: plan", detail: NOTE }],
    close: null,
  },
]);

/** Is this base the founder's own domain? `sessiontwin.ai` and every subdomain. */
export function isFounderBase(apiBase) {
  let host;
  try { host = new URL(String(apiBase)).hostname.toLowerCase().replace(/\.+$/, ""); } catch { return false; }
  return host === "sessiontwin.ai" || host.endsWith(".sessiontwin.ai");
}

/**
 * Refusal before any request, or null. @returns {string|null}
 */
export function refusal({ apiBase, token, founder }) {
  if (!String(apiBase || "").trim()) return "STWIN_API_BASE is not set — refusing to guess a plane";
  if (!String(token || "").trim()) return "STWIN_TOKEN is not set — refusing to run without the reviewer workspace's CLI token";
  let u;
  try { u = new URL(String(apiBase)); } catch { return `STWIN_API_BASE is not a URL: ${apiBase}`; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return `STWIN_API_BASE must be http(s): ${apiBase}`;
  if (isFounderBase(apiBase) && !founder) {
    return `STWIN_API_BASE is on sessiontwin.ai (${u.hostname}) — refusing without --i-am-the-founder`;
  }
  return null;
}

function goalsOf(missions) {
  return missions.map((m) => `${m?.goal ?? ""}\n${m?.title ?? ""}`);
}

/**
 * @param {{ apiBase: string, token: string, workspaceId?: string|null, founder?: boolean, dryRun?: boolean, log?: (s: string) => void }} opts
 * @returns {Promise<{ exit: number, results: Array<{ key: string, outcome: string, mission_id?: string, error?: string }> }>}
 */
export async function seedReviewer(opts) {
  const log = opts.log || (() => {});
  const refused = refusal(opts);
  if (refused) return { exit: 2, refused, results: [] };

  const api = new SessionTwinClient({
    cliToken: opts.token,
    apiBase: String(opts.apiBase).replace(/\/+$/, ""),
    workspaceId: opts.workspaceId || null,
  });

  let os;
  try {
    os = await api.workspace("os", opts.workspaceId ? { workspace_id: opts.workspaceId } : {});
  } catch (e) {
    return { exit: 1, refused: `could not read the workspace's missions (${e.message}) — nothing was written`, results: [] };
  }
  const listed = Array.isArray(os?.missions);
  const whole = listed && os?.data_limits?.missions_truncated === false;
  const goals = listed ? goalsOf(os.missions) : [];

  const results = [];
  for (const s of SAMPLES) {
    const tag = tagOf(s.key);
    if (goals.some((g) => g.includes(tag))) {
      results.push({ key: s.key, outcome: "present" });
      log(`${s.key}: present, skipped`);
      continue;
    }
    if (!whole) {
      results.push({
        key: s.key,
        outcome: "UNKNOWN",
        error: listed
          ? "the mission list is truncated, so this sample's absence is not established — not created"
          : "the snapshot carried no missions list, so this sample's absence is not established — not created",
      });
      log(`${s.key}: UNKNOWN, not created`);
      continue;
    }
    if (opts.dryRun) {
      results.push({ key: s.key, outcome: "would_create" });
      log(`${s.key}: would create`);
      continue;
    }
    try {
      const started = await api.report("start", { goal: s.goal, title: s.title, executor: SAMPLE_EXECUTOR });
      const missionId = started?.mission_id;
      const claimToken = started?.claim_token;
      if (!missionId || !claimToken) throw new Error("start answered without mission_id and claim_token");
      await api.report("steps", { mission_id: missionId, claim_token: claimToken, steps: s.steps });
      if (s.close) {
        await api.report("close", {
          mission_id: missionId,
          claim_token: claimToken,
          status: s.close.status,
          summary: s.close.summary,
          executor: SAMPLE_EXECUTOR,
        });
      }
      results.push({ key: s.key, outcome: "created", mission_id: missionId });
      log(`${s.key}: created ${missionId}`);
    } catch (e) {
      results.push({ key: s.key, outcome: "FAIL", error: String(e?.message || e) });
      log(`${s.key}: FAIL ${e?.message || e}`);
    }
  }
  const ok = results.every((r) => r.outcome === "present" || r.outcome === "created" || r.outcome === "would_create");
  return { exit: ok ? 0 : 1, results };
}

async function main(argv) {
  const args = new Set(argv);
  const out = await seedReviewer({
    apiBase: process.env.STWIN_API_BASE,
    token: process.env.STWIN_TOKEN,
    workspaceId: process.env.STWIN_WORKSPACE_ID || null,
    founder: args.has("--i-am-the-founder"),
    dryRun: args.has("--dry-run"),
    log: (s) => process.stderr.write(`${s}\n`),
  });
  if (out.refused) process.stderr.write(`seed-reviewer: ${out.refused}\n`);
  process.stdout.write(`${JSON.stringify(out.results)}\n`);
  process.exitCode = out.exit;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2));
}
