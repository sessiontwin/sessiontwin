/**
 * AN ACCEPTED SUBSCRIPTION CAN FIRE (F33).
 *
 * The create door says a subscription that cannot fire is worse than none,
 * and then bounded goal_template in UTF-16 units (4000) while the card
 * `advance` raises from it lands in `approvals.proposal`, whose CHECK
 * `approvals_proposal_bounded` is 8192 BYTES. About 3,900 Hebrew characters
 * — or 4000 CJK — were accepted and then failed that CHECK on every propose.
 *
 * The probe drives the real create handler; this file renders each ACCEPTED
 * row into the proposal exactly as `advance` builds it (through the real
 * `matchSubscriptions`) and measures it the way Postgres does: the jsonb
 * text form, in UTF-8 bytes. The bound is read from the migration, not
 * restated. `denoAvailable: false` is NOT_MEASURED, never a pass.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const subs = await import(pathToFileURL(join(ROOT, "functions/_shared/department-subscriptions.ts")).href);

/** The latest migration's approvals_proposal_bounded, in bytes. */
function proposalByteBound() {
  const dir = join(ROOT, "migrations");
  let bound = null;
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) {
    const sql = readFileSync(join(dir, f), "utf8");
    const m = sql.match(/approvals_proposal_bounded\s+check\s*\(\s*proposal is null or octet_length\(proposal::text\)\s*<=\s*(\d+)\s*\)/i);
    if (m) bound = Number(m[1]);
  }
  assert.ok(bound, "no migration defines approvals_proposal_bounded — the bound this file measures against is unknown");
  return bound;
}

/** jsonb's text output: `{"k": v, "k2": v2}` — a space after each colon and comma. */
function jsonbText(v) {
  if (Array.isArray(v)) return `[${v.map(jsonbText).join(", ")}]`;
  if (v && typeof v === "object") {
    return `{${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${jsonbText(x)}`).join(", ")}}`;
  }
  return JSON.stringify(v ?? null);
}

/** The card `advance` inserts for this subscription and a realistic delta. */
function proposalBytes(row) {
  const delta = {
    kind: "product_changed",
    subject_id: "00000000-0000-4000-8000-000000000001",
    facts: {
      mission_id: "00000000-0000-4000-8000-000000000002",
      repo: "acme-corporation/a-repository-name-that-is-long-but-real",
      department_id: "product", department_source: "declared",
      evidence_count: 12, head_authenticated: true,
    },
  };
  const { proposals } = subs.matchSubscriptions([delta], [row]);
  assert.equal(proposals.length, 1, "the stored row did not match its own delta — the fixture is wrong");
  const p = proposals[0];
  const proposal = {
    kind: "department_subscription",
    subscription_id: p.subscription_id,
    department_id: p.department_id,
    on_delta: p.on_delta,
    title: p.title,
    goal: p.goal,
    done_when: p.done_when,
    delta: p.delta,
  };
  return new TextEncoder().encode(jsonbText(proposal)).length;
}

let probe;
before(() => { probe = planeProbeResults("subscription-template-bytes"); });

describe("department_subscription_create accepts only what advance can store", () => {
  it("deno is present, or this file proves nothing and says so", () => {
    assert.ok(probe.denoAvailable,
      "UNVERIFIED: deno is not installed, so the real handler never ran. This is not a pass.");
  });

  for (const name of ["hebrew_3900", "cjk_4000", "emoji_2000", "ascii_4000", "hebrew_2900"]) {
    it(`${name}: accepted means its card fits approvals_proposal_bounded; too large is refused by name`, () => {
      if (!probe.denoAvailable) return;
      const bound = proposalByteBound();
      const r = probe.results[name];
      if (r.status === 200) {
        assert.ok(r.stored, `accepted but no row was stored: ${JSON.stringify(r).slice(0, 300)}`);
        const bytes = proposalBytes(r.stored);
        assert.ok(bytes <= bound,
          `ACCEPTED, CANNOT FIRE: ${name} was stored and its card is ${bytes} bytes against the ${bound}-byte CHECK`);
      } else {
        assert.equal(r.status, 400, JSON.stringify(r));
        assert.equal(r.reason, "goal_template_too_large");
        assert.equal(r.stored, null, "a refused subscription wrote no row");
      }
    });
  }

  it("CONTROL: a goal that fits in any script is still accepted", () => {
    if (!probe.denoAvailable) return;
    assert.equal(probe.results.ascii_4000.status, 200, JSON.stringify(probe.results.ascii_4000).slice(0, 300));
    assert.equal(probe.results.hebrew_2900.status, 200, JSON.stringify(probe.results.hebrew_2900).slice(0, 300));
  });
});
