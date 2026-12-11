/**
 * The runs-exhausted card, as the real handlers write and answer it.
 *
 * Run under Deno by `runsExhaustedCardProbeResults()` below, with the harness
 * import map (`--config test/harness/supabase-plane/deno.json`); it prints one
 * JSON line. One free company with
 * every run spent and one open objective:
 *
 *   1. `workspace` `advance` — the REAL reserve refusal writes the card. The
 *      row is read back from the fake, so the question graded is the one the
 *      handler wrote, not a fixture of it.
 *   2. `answer` approve and deny on that same card's row shape — the bodies the
 *      founder's toast is built from (`src/lib/os-ui.js` answerDidNotDo).
 *
 * Same harness as `test/harness/supabase-plane/answer-probe.mjs`: the fake
 * plane, `Deno.serve` intercepted, real fetch refused.
 */
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const IS_DENO = typeof globalThis.Deno !== "undefined";

let cached = null;

/** Node side: run this file under Deno and parse its one JSON line. */
export function runsExhaustedCardProbeResults() {
  if (cached) return cached;
  const here = dirname(fileURLToPath(import.meta.url));
  const repoRoot = join(here, "..", "..", "..");
  try {
    /* The harness's import map swaps supabase-js for the fake. The other
     * probes get it by living beside that deno.json; this one names it. */
    const config = join(repoRoot, "test", "harness", "supabase-plane", "deno.json");
    const out = execFileSync("deno", ["run", "-A", "--no-lock", "--config", config, join(here, "runs-exhausted-card-probe.mjs")], {
      cwd: repoRoot,
      encoding: "utf8",
      timeout: 120_000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    cached = { denoAvailable: true, results: JSON.parse(out.trim().split("\n").pop()) };
  } catch (err) {
    if (/ENOENT|not found/i.test(String(err?.message))) {
      cached = { denoAvailable: false, results: null };
    } else {
      // A throw inside the probe is a HARNESS defect, not "the gate is missing".
      throw err;
    }
  }
  return cached;
}

if (IS_DENO && import.meta.main) {
  const fake = await import("../../../test/harness/supabase-plane/supabase-fake.js");
  const { resetSupabaseFake, seedWorkspace, seedObjective, seedApproval, dump } = fake;
  const { BILLING_EXHAUSTED_PATTERN } = await import("../../functions/_shared/judgment.ts");
  const { monthKey } = await import("../../functions/_shared/plan-limits.ts");

  const ROOT = new URL("../../", import.meta.url);
  const realFetch = globalThis.fetch;
  globalThis.fetch = (...args) => {
    throw new Error(`runs-exhausted-card-probe: unexpected real fetch — ${args[0]}`);
  };

  const H = new Map();
  const realServe = Deno.serve;
  for (const name of ["answer", "workspace"]) {
    const captured = [];
    Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
    await import(new URL(`functions/${name}/index.ts`, ROOT).href + "?v=runs-exhausted-card-probe");
    Deno.serve = realServe;
    if (!captured.length) throw new Error(`${name} never called Deno.serve`);
    H.set(name, captured[0]);
  }

  Deno.env.set("SUPABASE_URL", "http://fake.local");
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

  const OWNER = "founder@example.com";
  const call = async (fn, body) => {
    const res = await H.get(fn)(new Request(`http://fn/${fn}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
      body: JSON.stringify(body ?? {}),
    }));
    let parsed = null;
    try { parsed = await res.json(); } catch { parsed = null; }
    return { status: res.status, body: parsed || {} };
  };

  const cards = () => dump("approvals").filter((a) => String(a.pattern) === BILLING_EXHAUSTED_PATTERN);
  const company = () => {
    resetSupabaseFake();
    const ws = seedWorkspace({
      owner_email: OWNER, member_emails: [OWNER],
      plan: "free", runs_limit: 3, runs_used: 3, runs_month_key: monthKey(),
    });
    seedObjective(ws.id, { statement: "Ship the billing rewrite", status: "open" });
    return ws;
  };

  const results = { pattern: BILLING_EXHAUSTED_PATTERN };

  /* 1. advance writes the card. */
  {
    const ws = company();
    const tick = await call("workspace", { action: "advance", workspace_id: ws.id });
    const written = cards();
    results.advance = { status: tick.status, cards: written.length };
    const c = written[0] || null;
    results.card = c ? {
      id: c.id, question: c.question, options: c.options, kind: c.kind, risk: c.risk,
      pattern: c.pattern, mission_id: c.mission_id ?? null, objective_id: c.objective_id ?? null,
      answered: c.answered,
    } : null;
  }

  /* 2. the answer door on that card, approve and deny, one company each. */
  for (const answer of ["approve", "deny"]) {
    const ws = company();
    const card = seedApproval(ws.id, {
      kind: "payment", risk: "high", pattern: BILLING_EXHAUSTED_PATTERN,
      question: results.card?.question ?? "HARNESS: advance wrote no card",
    });
    const res = await call("answer", { approval_id: card.id, answer });
    results[answer] = { status: res.status, billing: res.body.billing ?? null };
  }

  globalThis.fetch = realFetch;
  console.log(JSON.stringify(results));
}
