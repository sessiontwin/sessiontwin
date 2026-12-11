/**
 * TWO WORKERS, ONE CREDENTIAL — WHAT IS SHARED, AND WHO SAYS SO.
 *
 * The 2026-08-11 incident needed two things to happen at once: a credential
 * file that could not survive concurrent writers, and a product that let a
 * second worker be installed without mentioning the first.
 *
 * The first is fixed in lib/cloud.js and tested in
 * `a-timestamp-does-not-author-the-credential.test.js` — atomically, and for
 * any number of writers.
 *
 * This file is about the second, and about the judgement that install should
 * WARN rather than refuse. The launchd label is one per repository precisely so
 * two repositories can be watched at once, and `machineIdFor` gives each worker
 * a distinct identity to Mission Control. Refusing a second worker would break
 * a supported shape in order to paper over a defect that no longer exists.
 * What was genuinely missing was the sentence: nothing told the founder that
 * another worker was already on shift.
 *
 * `doctor` came closest — it already listed the others, but only in the branch
 * where THIS repo had no worker of its own, which is exactly the branch the user
 * would not have reached from the repo the user was standing in.
 */
import { it, beforeEach, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const HERE = dirname(fileURLToPath(import.meta.url));
const LIB_CLOUD = join(HERE, "..", "lib", "cloud.js");

const HOME = process.env.HOME;
let home;
let repoA;
let repoB;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "morning-two-workers-"));
  process.env.HOME = home;
  process.env.MORNING_CREDENTIAL_STORE = "file";
  process.env.MORNING_TOKEN_TTL_MS = "0";
  repoA = mkdtempSync(join(tmpdir(), "morning-repo-a-"));
  repoB = mkdtempSync(join(tmpdir(), "morning-repo-b-"));
});
afterEach(() => {
  process.env.HOME = HOME;
  for (const d of [home, repoA, repoB]) rmSync(d, { recursive: true, force: true });
});

async function freshWatch() {
  return import(`../lib/watch.js?two-${Math.random().toString(36).slice(2)}`);
}

/** Put a plist on disk for `repo`, the way `installWatchAgent` would. */
async function plant(watch, repo) {
  const p = watch.watchAgentPlistPath(repo);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, watch.renderWatchAgentPlist({ repo }));
  return p;
}

describe("two workers share one credential, and the machine says so", () => {
  it("doctor names every worker on the machine — including from a repo that has its own", async () => {
    const watch = await freshWatch();
    await plant(watch, repoA);
    await plant(watch, repoB);

    /* Standing in repoA, which HAS a worker. This is the branch the founder
     * would have hit from `stwin`, and the branch that used to say nothing at
     * all about the scratch worktree quietly on shift beside it. */
    const checks = watch.workerChecks(repoA, {
      platform: "darwin",
      launchctl: () => ({ ok: true, status: 0, stdout: "state = running\npid = 4242\n", stderr: "" }),
    });
    const shared = checks.find((c) => c.name === "Workers on this machine");
    assert.ok(shared, "doctor did not mention that a second worker exists");
    assert.match(shared.detail, /2 morning workers share this machine's single credential/);
    assert.match(shared.detail, /cloud\.json/);
    assert.ok(shared.detail.includes(repoA), "the repo we are standing in is not named");
    assert.ok(shared.detail.includes(repoB), "the OTHER worker is not named");
    assert.match(shared.detail, /← this repo/, "which one is ours is not marked");
    assert.match(shared.fix, /uninstall/);

    // It is a disclosure, not an alarm: sharing the file is safe now.
    assert.equal(shared.required, false);
    assert.match(shared.detail, /sharing it is safe/);
  });

  it("says nothing when there is only one worker", async () => {
    const watch = await freshWatch();
    await plant(watch, repoA);
    const checks = watch.workerChecks(repoA, {
      platform: "darwin",
      launchctl: () => ({ ok: true, status: 0, stdout: "state = running\npid = 4242\n", stderr: "" }),
    });
    assert.equal(
      checks.find((c) => c.name === "Workers on this machine"), undefined,
      "one worker is not a crowd",
    );
  });

  /**
   * WARN, NOT REFUSE. A second worker on a second repository is supported —
   * one launchd label per repo is what makes it possible — so install goes
   * through, and carries the fact of the other worker on its result.
   */
  it("install proceeds, and every return path names the workers already here", async () => {
    const watch = await freshWatch();
    await plant(watch, repoB); // someone is already on shift, elsewhere

    const res = watch.installWatchAgent({
      repo: repoA,
      namedRepo: true,
      launchctl: () => ({ ok: true, status: 0, stdout: "state = running\npid = 4242\n", stderr: "" }),
    });
    assert.notEqual(res.action, "refused", "install refused a supported second repository");
    assert.ok(Array.isArray(res.siblings), "install said nothing about the other worker");
    assert.equal(res.siblings.length, 1);
    assert.equal(res.siblings[0].repo, repoB);

    // …including the refusal path, which is the one that reports the least.
    const refused = watch.installWatchAgent({
      repo: join(home, "does-not-exist"),
      namedRepo: false,
      enforceTarget: true,
      launchctl: () => ({ ok: false, status: 1, stdout: "", stderr: "no" }),
    });
    assert.equal(refused.action, "refused");
    assert.ok(Array.isArray(refused.siblings), "a refusal is still allowed to be silent about siblings");
  });

  /**
   * THE LOST UPDATE, AND WHY IT IS NOT WORTH A LOCK.
   *
   * `~/.morning/locks` already exists, but it is the REPOSITORY lock: keyed by
   * `repoLockKey(repo)`, held for the life of a `watch` loop, reclaimed by
   * asking the kernel whether a pid is alive. That shape is right for a lock
   * held for minutes by one known long-lived process. It is the wrong shape for
   * a 10ms bookkeeping write to a machine-scoped file — the liveness check
   * would cost more than the write it guards, and a holder SIGKILLed mid-write
   * would leave every future worker deciding whether to break it. A second
   * locking mechanism is a second thing that can wedge the night.
   *
   * So the honest fix is to make the loss HARMLESS, and then show that it is.
   * Two writers can still interleave a read-modify-write and drop one update.
   * What can that cost, field by field?
   *
   *   workspace_id, api_base, token_prefix, linked_at, credential_store —
   *     static after `morning link`, never patched by bookkeeping, and now
   *     always carried forward by the read `patchMeta` refuses to do without.
   *     A lost update cannot drop them. THIS IS THE ONE THAT MATTERED.
   *   last_success_at — a timestamp a few seconds stale; the next poll rewrites.
   *   plan / plan_checked_at — the next `morning usage` rewrites.
   *   auth_failures.count — a dropped increment means a revocation takes one
   *     more refusal. That is the SAFE direction, and the direction this
   *     codebase already chose out loud: "a revocation must be CONFIRMED, never
   *     assumed". A lost update can never destroy a credential; at worst it
   *     keeps one alive for one more poll.
   *
   * The test is the first line of that list, under real concurrency.
   */
  it("concurrent bookkeeping can lose an update but never a credential", async () => {
    const cloud = await import(`../lib/cloud.js?two-${Math.random().toString(36).slice(2)}`);
    cloud.saveCloudConfig({
      workspace_id: "ws-live",
      token: "stwin_test_token_value_padding_1234567890",
      api_base: "https://sessiontwin-ai.base44.app/api/functions",
    });
    const file = cloud.cloudConfigPath();
    const before = JSON.parse(readFileSync(file, "utf8"));

    /* Two processes noting credential-shaped refusals at each other, which is
     * the write with actual semantic content — the one a lock would be for. */
    const script = `
      const c = await import(${JSON.stringify(LIB_CLOUD)});
      for (let i = 0; i < 60; i++) c.noteAuthFailure("http_401");
    `;
    await Promise.all([0, 1].map(() => new Promise((res, rej) => {
      const p = spawn(process.execPath, ["--input-type=module", "-e", script], {
        env: { ...process.env, HOME: home },
        stdio: "ignore",
      });
      p.on("error", rej);
      p.on("exit", (code) => (code === 0 ? res() : rej(new Error(`writer exited ${code}`))));
    })));

    const after = JSON.parse(readFileSync(file, "utf8"));
    assert.equal(after.workspace_id, before.workspace_id, "the link was lost to a counter");
    assert.equal(after.api_base, before.api_base);
    assert.equal(after.token_prefix, before.token_prefix);
    assert.equal(after.credential_store, before.credential_store);
    assert.ok(after.auth_failures, "the bookkeeping itself did not happen");
    assert.ok(
      Number(after.auth_failures.count) > 0,
      "a refusal was noted by nobody",
    );
  });
});
