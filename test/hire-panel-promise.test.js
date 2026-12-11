/**
 * Q3 — Hire offer must not invent a queue (THE-COMPANY.md §38).
 * Offer, toast, and machine are one world: nothing is queued until a worker
 * is on shift. Cursor/Codex/Gemini are not a live runtime (Edge already 400s).
 *
 * Mutation: put "Queued for Claude" on the offer, drop the unlinked hedge,
 * return cli://cursor|codex|gemini from executorForDept, or treat asLead as
 * a second hireable species.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "src/components/os/HirePanel.jsx"), "utf8");

describe("HirePanel promise is not a queued/running fact", () => {
  it("does not contain Queued for Claude as accomplished fact", () => {
    assert.equal(src.includes("Queued for Claude"), false);
    assert.doesNotMatch(src, /Queued for your linked worker/);
    assert.doesNotMatch(src, /Runs on your machine via Claude/);
  });

  it("mentions nothing is queued yet when cliLinked is false", () => {
    const idx = src.indexOf("if (!cliLinked)");
    assert.ok(idx >= 0, "cliLinked false branch must exist");
    const window = src.slice(idx, idx + 500);
    assert.match(window, /nothing is queued yet/i);
    assert.match(src, /Nothing is queued yet/);
  });

  it("does not offer Cursor/Codex/Gemini as a live runtime", () => {
    assert.doesNotMatch(src, /return ["']cli:\/\/cursor["']/);
    assert.doesNotMatch(src, /return ["']cli:\/\/codex["']/);
    assert.doesNotMatch(src, /return ["']cli:\/\/gemini["']/);
    assert.match(src, /cli:\/\/cursor/);
    assert.match(src, /cli:\/\/codex/);
    assert.match(src, /cli:\/\/gemini/);
    /* Re-anchored 2026-09-17 on the founder's words. The panel is a founder
     * surface, so it says the refusal the way the user reads it; the library
     * constants and the edge's own refusal keep the register (LIVE-PROVEN,
     * UNGOVERNED) and are asserted where they live, in
     * an-ungoverned-vendor-is-not-advertised-as-available and
     * cursor-blocked-until-live-proven. Both halves are still pinned — what
     * changed is which file is asked for which spelling, not whether the
     * refusal must appear. */
    assert.match(src, /Blocked until it is proven live/);
    assert.match(src, /not governed by the company yet/);
    assert.match(src, /not available/);
    assert.match(src, /Not offered as a live runtime/);
    assert.match(src, /n !== "cursor"/);
  });

  it("asLead is outcome ownership, not a second hireable species", () => {
    // The checkbox still decides ownership everywhere it is shown. Social is
    // the one department that does not show it — there the department decides
    // (docs/SOCIAL-SUPER-AGENT.md §2) — so the flag reads `social ? true :
    // asLead` rather than `asLead` alone. Either way it is a field on the one
    // Agent row, never a second hireable type.
    assert.match(src, /outcome_owner: social \? true : asLead/);
    assert.match(src, /owns department outcomes/);
    assert.match(src, /Not every hire is a lead/);
    assert.match(src, /Specialist — owns assigned work/);
    assert.doesNotMatch(src, /hire a Lead type/);
    assert.doesNotMatch(src, /second hireable species/);
  });

  it("Social is hired as the lead, and is never asked to be promoted later", () => {
    // §2 — no "as lead?" checkbox for this role, no repo gate, no CLI runtime.
    assert.match(src, /isSocialDepartment/);
    assert.match(src, /setAsLead\(true\)/);
    assert.match(src, /const repoTrim = social \? "" : repo\.trim\(\);/);
    assert.doesNotMatch(src, /promote/i);
  });
});
