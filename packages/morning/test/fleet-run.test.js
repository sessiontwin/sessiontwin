import assert from "node:assert/strict";
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import { mkdtempSync, writeFileSync, rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { runFleet } from "../lib/fleet.js";
import { applyParticipantEnv } from "./helpers/participant-env.mjs";
import { stwinPath, stwinSkip } from "./helpers/sibling.mjs";

// stwin REQUIRES a separate participant OS user by default. `runFleet` launches
// the same runtime in this process's environment, so this suite has to make the
// same participant decision every other spawn site here makes.
//
// The comment that used to stand here said ALLOW was the opt-out. It was true
// only while `stwin-agent` did not exist: ALLOW permits a same-uid participant,
// it does not choose one, and once the account was provisioned on 2026-08-11
// stwin's auto-detect chose uid 502, which cannot traverse this checkout's
// 0700 home. The fleet then abandoned with `Cannot find module` — and, exactly
// as the old comment warned, the failure read as a fleet bug. It was not one.
// The full account is in test/helpers/participant-env.mjs.
//
// CI/demo only: not a claim that same-UID execution is safe, the statement that
// this harness does not test isolation.
applyParticipantEnv();

/* stwin's two-stream fleet fixture, as morning's own copy: the suite runs it
 * with or without a stwin checkout beside morning. fleet-run.test.js holds the
 * copy byte-equal to stwin's whenever that checkout is there. */
const FLEET_FIXTURE = new URL("./fixtures/fleet/two-streams.json", import.meta.url);

function scaffoldRepo() {
  const repo = mkdtempSync(join(tmpdir(), "morning-fleet-"));
  const g = (...a) => spawnSync("git", a, { cwd: repo, stdio: "ignore" });
  g("init", "-q");
  g("config", "user.email", "f@t.dev");
  g("config", "user.name", "morning");
  g("config", "commit.gpgsign", "false");
  writeFileSync(join(repo, "readme.txt"), "morning fleet\n");
  g("add", "-A");
  g("commit", "-q", "-m", "init");
  const streams = join(repo, "streams.json");
  writeFileSync(streams, readFileSync(FLEET_FIXTURE));
  return { repo, streams, cleanup: () => rmSync(repo, { recursive: true, force: true }) };
}

const STWIN_FIXTURE = ["test", "fixtures", "fleet", "two-streams.json"];

describe("morning's fleet fixture is stwin's", () => {
  // The copy exists so the fleet suites run without a stwin checkout. A copy
  // nothing compares is a fixture that drifts in silence, so wherever stwin
  // IS beside morning the two must be the same bytes.
  it("byte for byte, whenever the stwin source is beside morning", { skip: stwinSkip(...STWIN_FIXTURE) }, () => {
    assert.ok(readFileSync(FLEET_FIXTURE).equals(readFileSync(stwinPath(...STWIN_FIXTURE))),
      "test/fixtures/fleet/two-streams.json is not stwin's test/fixtures/fleet/two-streams.json — copy stwin's over it");
  });
});

describe("morning fleet run", () => {
  it("runs two streams via stwin fleet coordinator", { timeout: 120000 }, async () => {
    const { repo, streams, cleanup } = scaffoldRepo();
    try {
      const result = await runFleet({ repo, streamsFile: streams, cloud: false });
      assert.equal(result.ok, true, result.error || result.report);
      assert.match(result.report || "", /2\/2 streams verified/);
      assert.match(result.report || "", /Parent contract: PASS/);
      const manifest = JSON.parse(readFileSync(join(repo, ".stwin", "fleet", "manifest.json"), "utf8"));
      const integration = `fleet/${manifest.fleet_id}/integration`;
      for (const file of ["alpha.txt", "beta.txt"]) {
        const show = spawnSync("git", ["show", `${integration}:${file}`], { cwd: repo, encoding: "utf8" });
        assert.equal(show.status, 0, show.stderr || show.stdout);
      }
    } finally {
      cleanup();
    }
  });
});
