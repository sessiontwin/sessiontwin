/**
 * THE PARTICIPANT'S ENVIRONMENT IS AN ALLOWLIST, NOT A DENYLIST.
 *
 * Audit v2 (2026-10-20), roadmap item 8, "switch the participant environment
 * from a denylist to an allowlist": `lib/stwin.js` handed every stwin child
 * `...process.env` minus one name, and stwin's own scrub
 * (PARTICIPANT_FORBIDDEN_ENV) strips seventeen more. Every secret nobody had
 * named got through. The M8 verifier, by hand:
 * `scrubParticipantEnv(stwinChildEnv(repo))` still carried
 * AWS_SECRET_ACCESS_KEY, OPENAI_API_KEY and SUPABASE_SERVICE_ROLE_KEY — and the
 * same environment reaches the verifier and the repository's own test
 * commands, which are code the agent may have written.
 *
 * Observable that distinguishes healthy from broken: the NAMES present in what
 * the participant is handed, and in what a real stwin child process reports of
 * its own environment. Broken: the founder's unnamed secrets are there, and so
 * is a name nobody reviewed (`ACME_WIDGET_COLOUR` — an allowlist refuses what
 * it was not told about, whatever it is called). Healthy: neither. The control
 * is what the agent needs to run — PATH, HOME, the executor credential, a
 * toolchain location, stwin's own switches — which must still arrive, and a
 * name the founder lists in MORNING_PASS_ENV, which must arrive too.
 */
import { it, before, after, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scrubParticipantEnv } from "stwin/participant-isolate";
import { stwinChildEnv, stwinAsync } from "../lib/stwin.js";

const PASS_ENV_VAR = "MORNING_PASS_ENV";

const SECRETS = {
  AWS_SECRET_ACCESS_KEY: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYPLANTEDKEY",
  OPENAI_API_KEY: "sk-proj-PLANTED0123456789abcdef",
  SUPABASE_SERVICE_ROLE_KEY: "eyJplanted.service.role",
  DATABASE_URL: "postgres://app:PLANTEDpw@db.internal:5432/app",
  ACME_WIDGET_COLOUR: "teal-planted",
  JAVA_KEYSTORE_PASSWORD_PATH: "/planted/should-not-pass",
};
const NEEDED = {
  CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-executor-fixture",
  JAVA_HOME: "/opt/jdk-fixture",
  LC_ALL: "C.UTF-8",
  STWIN_ALLOW_SAME_UID_PARTICIPANT: "1",
};

let repo;
let saved;
const KEYS = [...Object.keys(SECRETS), ...Object.keys(NEEDED), PASS_ENV_VAR];

describe("the participant environment is an allowlist", () => {
  before(() => {
    repo = realpathSync(mkdtempSync(join(tmpdir(), "morning-env-allow-")));
  });
  after(() => rmSync(repo, { recursive: true, force: true }));

  function plant(extra = {}) {
    saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
    Object.assign(process.env, SECRETS, NEEDED, extra);
  }
  afterEach(() => {
    for (const [k, v] of Object.entries(saved || {})) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("no unnamed secret and no unreviewed name reaches the participant — and what the agent needs does", () => {
    plant();
    assert.equal(process.env.AWS_SECRET_ACCESS_KEY, SECRETS.AWS_SECRET_ACCESS_KEY, "harness: the plant did not take");
    const { env: participant } = scrubParticipantEnv(stwinChildEnv(repo));
    const leaked = Object.keys(SECRETS).filter((k) => k in participant);
    assert.deepEqual(leaked, [], `names the participant was handed that nobody allowed: ${leaked.join(", ")}`);
    const values = JSON.stringify(participant);
    for (const [k, v] of Object.entries(SECRETS)) assert.ok(!values.includes(v), `the value of ${k} reached the participant under another name`);
    for (const [k, v] of Object.entries(NEEDED)) assert.equal(participant[k], v, `${k} — the agent needs it and it did not arrive`);
    assert.ok(participant.PATH && participant.HOME, "PATH and HOME must reach the participant");
    assert.equal(participant.STWIN_REPO, repo, "morning's own explicit values still pass");
  });

  it("a name the founder lists in MORNING_PASS_ENV passes, knowingly — and only that one", () => {
    plant({ [PASS_ENV_VAR]: "DATABASE_URL, ACME_WIDGET_COLOUR" });
    const child = stwinChildEnv(repo);
    assert.equal(child.DATABASE_URL, SECRETS.DATABASE_URL);
    assert.equal(child.ACME_WIDGET_COLOUR, SECRETS.ACME_WIDGET_COLOUR);
    assert.equal("AWS_SECRET_ACCESS_KEY" in child, false, "a listed name let an unlisted one through");
    assert.equal("OPENAI_API_KEY" in child, false, "a listed name let an unlisted one through");
  });

  it("a real stwin child process reports none of them in its own environment", async () => {
    plant();
    const bin = join(repo, "report-env.mjs");
    writeFileSync(bin, `process.stdout.write(JSON.stringify({ probe: "fake-stwin", keys: Object.keys(process.env) }));\n`);
    const r = await stwinAsync(["run"], { repo, inherit: false, bin });
    assert.equal(r.status, 0, `harness: the probe child exited ${r.status}: ${r.stderr}`);
    const seen = JSON.parse(r.stdout);
    assert.equal(seen.probe, "fake-stwin", "harness: the injected probe was not the process spawned");
    const reported = seen.keys;
    const leaked = Object.keys(SECRETS).filter((k) => reported.includes(k));
    assert.deepEqual(leaked, [], `the stwin child (runtime, verifier, participant's parent) holds: ${leaked.join(", ")}`);
    assert.ok(reported.includes("CLAUDE_CODE_OAUTH_TOKEN"), "CONTROL: the executor credential must reach the child");
  });
});
