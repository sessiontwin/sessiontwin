/**
 * A REGISTERED REPOSITORY KEEPS THE DEFAULT BRANCH GITHUB NAMED.
 *
 * Audit F94. `observeRepositoryEdge` reads `/repos/<name>` and follows its
 * `default_branch` to read package.json — so it KNOWS the branch — but the
 * observation had no field for it, and `register_repo` stored its own `"main"`.
 * A public `acme/legacy` on `master` was recorded as `main` under a note saying
 * "registered and observed", and that value flows through twin-fold into every
 * employee's context pack as the base branch.
 *
 * Executed through the real `workspace` handler under Deno, GitHub answered by
 * a fake `fetch` (see the probe's header). The last test holds the two SPA
 * pickers to sending the branch GitHub listed, for a repository the observer
 * cannot read without a token.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { observedDefaultBranchProbeResults } from "./lib/observed-default-branch-probe.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SPA = join(ROOT, "..", "src");

let probe;
before(() => { probe = observedDefaultBranchProbeResults(); });

describe("register_repo stores the branch the observation read", () => {
  it("deno is present, or this file proves nothing and says so", () => {
    assert.ok(probe.denoAvailable, "NOT_MEASURED: deno is not installed, so the real handler never ran.");
  });

  it("HARNESS: the observer really read package.json at the branch GitHub named", () => {
    if (!probe.denoAvailable) return;
    assert.ok(probe.results.contentsRefQueried.some((u) => u.endsWith("package.json?ref=master")));
  });

  it("a first registration of a public repository on master stores master", () => {
    if (!probe.denoAvailable) return;
    const r = probe.results.fresh;
    assert.equal(r.status, 200);
    assert.equal(r.observed, true);
    assert.equal(r.stored_branch, "master", `stored ${r.stored_branch} after GitHub said master`);
    assert.equal(r.returned_branch, "master");
  });

  it("a never-observed row that is observed on re-registration takes the observed branch", () => {
    if (!probe.denoAvailable) return;
    const r = probe.results.backfill;
    assert.equal(r.observed, true);
    assert.equal(r.stored_branch, "master");
  });

  it("control: a repository nothing could read keeps the caller's branch", () => {
    if (!probe.denoAvailable) return;
    const r = probe.results.unread;
    assert.equal(r.observed, false);
    assert.equal(r.stored_branch, "main");
  });

  it("both SPA pickers send the default branch GitHub listed", () => {
    for (const rel of ["pages/OnboardingSetup.jsx", "components/ConnectWorkspacePreview.jsx"]) {
      const src = readFileSync(join(SPA, rel), "utf8");
      const calls = src.split('action: "register_repo"').slice(1);
      assert.ok(calls.some((c) => /default_branch/.test(c.slice(0, 300))),
        `${rel}: the picker's register_repo call drops the listed default_branch`);
    }
  });
});
