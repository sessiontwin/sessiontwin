/**
 * THE-COMPANY.md §21 — never manufacture PASS.
 *
 * The D1 proof-note grep is the same command as every other done-when: it
 * grades a clean checkout of HEAD. A token that exists only in the working
 * tree is the actor grading its own write. The brief says uncommitted work
 * does not exist to the verifier.
 *
 * Distinguishing pair: HEAD pending + dirty token → FAIL. Same token committed
 * on HEAD → PASS. Re-introducing a worktree cwd for this exact grep turns the
 * first case green.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { must } from "../helpers/spawn.js";
import { scratch } from "../helpers/scratch.js";
import { verify } from "../../src/verify.js";

const PROOF = "grep -q supabase-participant-ok docs/LIVE-PROOF-NOTE.md";
const AS = { executor: "agent", verifier: "independent-verifier" };

function repoWithNote(body) {
  const repo = scratch("stwin-proof-note-");
  for (const a of [
    ["init", "-q"],
    ["config", "user.email", "t@t.dev"],
    ["config", "user.name", "t"],
    ["config", "commit.gpgsign", "false"],
  ]) must("git", a, { cwd: repo, stdio: "ignore" });
  const path = "docs/LIVE-PROOF-NOTE.md";
  mkdirSync(join(repo, dirname(path)), { recursive: true });
  writeFileSync(join(repo, path), body);
  must("git", ["add", "-A", "-f"], { cwd: repo, stdio: "ignore" });
  must("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });
  return repo;
}

describe("proof-note done-when grades HEAD, never the dirty tree", () => {
  test("token only in the worktree is FAIL — not PASS", () => {
    const repo = repoWithNote("D1-WALKAWAY-PENDING\n");
    writeFileSync(join(repo, "docs/LIVE-PROOF-NOTE.md"), "supabase-participant-ok\n");
    const r = verify(
      { outcomes: [{ id: "done-when", run: PROOF, provenance: "remote" }], invariants: [] },
      repo,
      AS,
    );
    const dw = r.results.find((x) => x.id === "done-when");
    assert.equal(r.verdict, "FAIL", `dirty token minted PASS: ${JSON.stringify(dw)}`);
    assert.equal(dw.status, "FAIL");
    rmSync(repo, { recursive: true, force: true });
  });

  test("the same token on HEAD is PASS", () => {
    const repo = repoWithNote("supabase-participant-ok\n");
    const r = verify(
      { outcomes: [{ id: "done-when", run: PROOF, provenance: "remote" }], invariants: [] },
      repo,
      AS,
    );
    const dw = r.results.find((x) => x.id === "done-when");
    assert.equal(r.verdict, "PASS", dw?.detail);
    assert.equal(dw.status, "PASS");
    rmSync(repo, { recursive: true, force: true });
  });
});
