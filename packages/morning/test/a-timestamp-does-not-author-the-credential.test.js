/**
 * A BOOKKEEPING WRITE MUST NEVER AUTHOR THE CREDENTIAL FILE.
 *
 * Found in production on the founder's own machine, 2026-08-11 19:40.
 * `~/.morning/cloud.json` contained exactly one key:
 *
 *     { "last_success_at": "2026-08-11T19:40:45.809Z" }
 *
 * `workspace_id`, `api_base`, `token_prefix`, `linked_at`, `credential_store` —
 * all gone. `morning doctor` read:
 *
 *     ✗ Cloud link — workspace ? recorded, but the credential is unusable
 *       (missing_credential): not linked — missing workspace_id
 *
 * The machine had unlinked itself. Two `morning watch` launchd workers were
 * polling into nothing, and every mission they could have claimed would have
 * sat Ready forever. The keychain credential was untouched: nothing had been
 * revoked, nothing had expired, nobody had run `morning unlink`. The file was
 * simply overwritten by the one function whose entire job is to write down a
 * timestamp.
 *
 * TWO DEFECTS, of which only the second is a race.
 *
 *   1. `writeMetaFile` used `writeFileSync` — truncate and write as separate
 *      steps. A reader between them sees a fragment; a second writer's O_TRUNC
 *      between them shreds the file.
 *
 *   2. `readMeta` returned `null` both for "no cloud.json here" and for "the
 *      bytes are not JSON", and `patchMeta` said `readMeta() || {}`. That `||
 *      {}` is the incident: it turns a patch — a change TO something — into a
 *      creation. A failed read became an empty config, and the caller wrote
 *      what it knew, which is one timestamp and no credential.
 *
 * The first makes the read fail. The second makes a failed read catastrophic.
 * Fixing only the first would leave a file that any future disk error, hand
 * edit, or older `morning` install could still empty. So both are tested here,
 * and the second is tested WITHOUT concurrency — because the rule is not "reads
 * do not fail any more", it is "a writer that could not read may not write".
 */
import { it, beforeEach, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const HERE = dirname(fileURLToPath(import.meta.url));
const LIB = join(HERE, "..", "lib", "cloud.js");
const WRITER = join(HERE, "helpers", "credential-writer.mjs");

const HOME = process.env.HOME;
let home;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "morning-credrace-"));
  process.env.HOME = home;
  process.env.MORNING_CREDENTIAL_STORE = "file";
  process.env.MORNING_TOKEN_TTL_MS = "0";
});
afterEach(() => {
  process.env.HOME = HOME;
  rmSync(home, { recursive: true, force: true });
});

/* Fresh module per test: the config path is resolved from HOME at call time,
 * but the import cache is not, and these tests each get their own HOME. */
async function freshCloud() {
  return import(`../lib/cloud.js?credrace-${Math.random().toString(36).slice(2)}`);
}

async function link(cloud) {
  cloud.saveCloudConfig({
    workspace_id: "ws-live",
    token: "stwin_test_token_value_padding_1234567890",
    api_base: "https://sessiontwin-ai.base44.app/api/functions",
  });
  return cloud.cloudConfigPath();
}

describe("a timestamp does not author the credential it was writing beside", () => {
  /**
   * THE REPRODUCTION. Two real processes, one credential file.
   *
   * Sized off measurement, not guesswork: against the pre-fix `writeFileSync`
   * implementation, two workers of 100 writes each corrupted the config on
   * 3 runs out of 3, and 15% of concurrent reads came back unparseable. 150 is
   * that threshold with margin. Post-fix this costs about 1.6s — one fsync per
   * write, 10.67ms measured — against a poll interval of 15 SECONDS, so the
   * duty cycle this buys safety at is 0.07%.
   */
  it("two workers writing at once cannot empty the config between them", async () => {
    const cloud = await freshCloud();
    const file = await link(cloud);
    const before = JSON.parse(readFileSync(file, "utf8"));
    assert.equal(before.workspace_id, "ws-live", "fixture did not link");

    let stop = false;
    const seen = { reads: 0, unparseable: 0, no_workspace: 0 };
    /* A third observer, reading as fast as it can for as long as they write.
     * This is the launchd worker's own next cycle, and `morning doctor`, and
     * `morning license` — every reader of this file, all of which used to be
     * able to land on a fragment. */
    (function observe() {
      if (stop) return;
      for (let i = 0; i < 200; i++) {
        let raw;
        try {
          raw = readFileSync(file, "utf8");
        } catch {
          continue; // ENOENT during rename is not a torn read
        }
        seen.reads++;
        let obj;
        try {
          obj = JSON.parse(raw);
        } catch {
          seen.unparseable++;
          continue;
        }
        if (!obj.workspace_id) seen.no_workspace++;
      }
      setImmediate(observe);
    })();

    await Promise.all([0, 1].map(() => new Promise((res, rej) => {
      const p = spawn(process.execPath, [WRITER, LIB, "150"], {
        env: { ...process.env, HOME: home },
        stdio: "ignore",
      });
      p.on("error", rej);
      p.on("exit", (code) => (code === 0 ? res() : rej(new Error(`writer exited ${code}`))));
    })));
    stop = true;

    assert.ok(seen.reads > 1000, `observer got only ${seen.reads} reads — it did not race anything`);
    assert.equal(
      seen.unparseable, 0,
      `${seen.unparseable} of ${seen.reads} concurrent reads saw a half-written config`,
    );
    assert.equal(
      seen.no_workspace, 0,
      `${seen.no_workspace} of ${seen.reads} concurrent reads saw a config with no workspace_id`,
    );

    const after = JSON.parse(readFileSync(file, "utf8"));
    assert.equal(after.workspace_id, "ws-live", "the machine unlinked itself");
    assert.equal(after.api_base, before.api_base, "api_base was lost");
    assert.equal(after.token_prefix, before.token_prefix, "token_prefix was lost");
    assert.equal(after.credential_store, before.credential_store, "credential_store was lost");
    assert.ok(after.last_success_at, "the bookkeeping this whole race exists for did not happen");
  });

  /**
   * THE CLASS, not the instance.
   *
   * No concurrency here at all — the file is simply damaged, as a reader
   * mid-write used to see it, and as a disk error or a hand edit could still
   * leave it. The pre-fix code writes `{ auth_failures: {…} }` over this and
   * the machine is unlinked by a DIAGNOSTIC. `noteAuthFailure` is the exact
   * sibling defect that was fixed this morning from the other side.
   */
  it("refuses to patch a config it could not parse — the fragment survives", async () => {
    const cloud = await freshCloud();
    const file = await link(cloud);
    // Exactly what a reader landing between truncate and write used to hold.
    const fragment = '{\n  "workspace_id": "ws-live",\n  "api_ba';
    writeFileSync(file, fragment);

    const noted = cloud.noteAuthFailure("http_401");
    assert.equal(noted, false, "an unrecorded refusal must never confirm a revocation");
    assert.equal(readFileSync(file, "utf8"), fragment, "a damaged config was overwritten");

    const ok = cloud.noteCloudSuccess();
    assert.equal(ok.ok, false);
    assert.equal(ok.reason, "unreadable");
    assert.equal(readFileSync(file, "utf8"), fragment, "a timestamp overwrote a damaged config");
  });

  it("refuses to create a config that was never there", async () => {
    const cloud = await freshCloud();
    const file = await link(cloud);
    rmSync(file);

    assert.equal(cloud.noteAuthFailure("http_401"), false);
    assert.equal(cloud.noteCloudSuccess().reason, "absent");
    assert.equal(
      existsSync(file), false,
      "bookkeeping created a cloud.json on a machine that is not linked",
    );
  });

  /**
   * `refreshCloudPlan` is the third door, and the widest: the gap between its
   * read and its write is a whole HTTP round trip, and what it calls on the far
   * side is `saveCloudConfig` — the full author, not a patch. On a failed read
   * it used to write a config with `workspace_id: undefined`, which
   * `JSON.stringify` drops. `morning license` reaches this path, so the founder
   * could have unlinked the machine by asking a question about their subscription.
   *
   * The corruption is injected by the fetch stub, which is precisely faithful:
   * the other worker writes WHILE the network call is in flight.
   */
  it("a plan refresh will not rewrite a config that changed under it", async () => {
    const cloud = await freshCloud();
    const file = await link(cloud);
    const fragment = '{ "workspace_id": "ws-liv';

    const realFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      writeFileSync(file, fragment); // the other worker, mid-flight
      return { ok: true, status: 200, statusText: "OK", json: async () => ({ plan: "pro" }) };
    };
    try {
      const res = await cloud.refreshCloudPlan();
      assert.equal(res.ok, false, "a plan refresh rewrote a config it could not read");
      assert.equal(res.reason, "unreadable_config");
    } finally {
      globalThis.fetch = realFetch;
    }
    assert.equal(readFileSync(file, "utf8"), fragment, "the damaged config was overwritten");
  });

  /**
   * And the diagnostic must not talk over the damage. Four checks used to say
   * "not linked" here, each offering `morning link` as the fix — which replaces
   * the only surviving record of the link.
   */
  it("doctor says the config is unreadable, not that the machine was never linked", async () => {
    const cloud = await freshCloud();
    const file = await link(cloud);
    writeFileSync(file, '{ "workspace_id": "ws-liv');

    const { cloudChecks } = await import(`../lib/doctor.js?credrace-${Math.random()}`);
    const checks = await cloudChecks({ env: { ...process.env, MORNING_DOCTOR_NO_NETWORK: "1" } });
    const link_ = checks.find((c) => c.name === "Cloud link");
    assert.ok(link_, "no Cloud link check was produced");
    assert.equal(link_.state, "fail");
    assert.match(link_.detail, /could not be read/i);
    assert.doesNotMatch(link_.detail, /not linked/i);
    assert.match(link_.fix, /copy .*cloud\.json .*safe|somewhere safe/i);
    for (const c of checks) {
      assert.doesNotMatch(
        String(c.detail || ""), /^not linked/i,
        `check "${c.name}" claimed the machine was never linked`,
      );
    }
  });

  /** The state itself, since doctor and every future reader depend on it. */
  it("tells absent from unreadable from ok", async () => {
    const cloud = await freshCloud();
    assert.equal(cloud.cloudMetaState().state, "absent");

    const file = await link(cloud);
    assert.equal(cloud.cloudMetaState().state, "ok");
    assert.equal(cloud.cloudMetaState().meta.workspace_id, "ws-live");

    writeFileSync(file, "{ not json");
    const bad = cloud.cloudMetaState();
    assert.equal(bad.state, "unreadable");
    assert.equal(bad.meta, null);
    assert.ok(bad.error, "unreadable with no reason is still an unknown");
    assert.equal(bad.path, file);

    // A JSON scalar parses but is not a config, and must not read as one.
    writeFileSync(file, "3");
    assert.equal(cloud.cloudMetaState().state, "unreadable");
    writeFileSync(file, "null");
    assert.equal(cloud.cloudMetaState().state, "unreadable");
  });

  /** The write leaves nothing behind. A temp file that survived would be a
   *  0600 copy of the link metadata accumulating in ~/.morning forever. */
  it("leaves no scratch files in ~/.morning", async () => {
    const cloud = await freshCloud();
    await link(cloud);
    for (let i = 0; i < 5; i++) cloud.noteCloudSuccess();
    const { readdirSync } = await import("node:fs");
    const left = readdirSync(join(home, ".morning")).filter((n) => n.includes(".tmp"));
    assert.deepEqual(left, [], `atomic write left scratch files: ${left.join(", ")}`);
  });
});
