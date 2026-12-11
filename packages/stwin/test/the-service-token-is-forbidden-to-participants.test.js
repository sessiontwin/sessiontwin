/**
 * The service token is forbidden to participants.
 *
 * `SESSIONTWIN_SERVICE_TOKEN` (an `stsa_…` bearer) is the credential morning's
 * company clock prefers over the linked CLI token
 * (morning/lib/watch.js, "Prefer `SESSIONTWIN_SERVICE_TOKEN` (stsa_…) over the
 * linked CLI token"). `PARTICIPANT_FORBIDDEN_ENV` in src/participant-isolate.js
 * already named its three siblings — `MORNING_CLI_TOKEN`,
 * `SESSIONTWIN_CLI_TOKEN`, `SESSIONTWIN_TOKEN` — and not this one, so an
 * operator shell that exported it handed it, unchanged, to every same-UID
 * participant `launch()` spawned.
 *
 * This is the second layer for that leak, independent of how morning builds
 * its own environment: whatever morning does, the runtime does not pass the
 * token to the agent it governs.
 *
 * Red on the base for exactly that reason: the name is not in the list, so
 * `scrubParticipantEnv` keeps it and the child reads it.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  scrubParticipantEnv,
  PARTICIPANT_FORBIDDEN_ENV,
} from "../src/participant-isolate.js";
import { launch } from "../src/participant.js";

const TOKEN = "stsa_x";

describe("the service token is forbidden to participants", () => {
  it("is named in PARTICIPANT_FORBIDDEN_ENV beside its sibling tokens", () => {
    for (const key of ["MORNING_CLI_TOKEN", "SESSIONTWIN_CLI_TOKEN", "SESSIONTWIN_TOKEN"]) {
      assert.ok(PARTICIPANT_FORBIDDEN_ENV.includes(key), `sibling ${key} is the baseline`);
    }
    assert.ok(
      PARTICIPANT_FORBIDDEN_ENV.includes("SESSIONTWIN_SERVICE_TOKEN"),
      "SESSIONTWIN_SERVICE_TOKEN is not in PARTICIPANT_FORBIDDEN_ENV",
    );
  });

  it("scrubParticipantEnv drops it, reports it stripped, and keeps PATH", () => {
    const { env, stripped } = scrubParticipantEnv({
      SESSIONTWIN_SERVICE_TOKEN: TOKEN,
      PATH: "/usr/bin",
    });
    assert.equal(env.SESSIONTWIN_SERVICE_TOKEN, undefined, "the token survived the scrub");
    assert.ok(!Object.prototype.hasOwnProperty.call(env, "SESSIONTWIN_SERVICE_TOKEN"),
      "the key must be deleted, not blanked");
    assert.ok(stripped.includes("SESSIONTWIN_SERVICE_TOKEN"),
      `stripped does not report it: ${JSON.stringify(stripped)}`);
    assert.equal(env.PATH, "/usr/bin", "the scrub must not take what is not forbidden");
    assert.ok(!Object.values(env).includes(TOKEN), "the token value is still somewhere in env");
  });

  it("a participant launched same-UID does not receive it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "stwin-svc-token-"));
    try {
      const script = join(dir, "probe.mjs");
      const outFile = join(dir, "out.json");
      writeFileSync(script, `
import { writeFileSync } from "node:fs";
const values = Object.values(process.env);
writeFileSync(process.env.STWIN_PROBE_OUT, JSON.stringify({
  hasServiceToken: Object.prototype.hasOwnProperty.call(process.env, "SESSIONTWIN_SERVICE_TOKEN"),
  valueAnywhere: values.includes(${JSON.stringify(TOKEN)}),
  stripped: process.env.STWIN_STRIPPED_PARTICIPANT_ENV || null,
}));
`);
      const adapter = { id: "script", command: process.execPath, args: [script], brief: "env" };
      const { child } = launch(adapter, {
        repo: dir,
        missionId: "m-svc-token",
        briefPath: "",
        briefText: "",
        goal: "probe",
        script,
        env: {
          SESSIONTWIN_SERVICE_TOKEN: TOKEN,
          STWIN_PROBE_OUT: outFile,
          STWIN_ALLOW_SAME_UID_PARTICIPANT: "1",
          // Stay same-uid so an ambient STWIN_PARTICIPANT_USER cannot route the
          // probe to a foreign uid that cannot write outFile.
          STWIN_PARTICIPANT_USER: "",
          STWIN_PARTICIPANT_SAME_UID: "1",
        },
        stdio: "ignore",
      });
      await new Promise((resolve, reject) => {
        child.on("error", reject);
        child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`probe exit ${code}`))));
      });
      const probe = JSON.parse(readFileSync(outFile, "utf8"));
      assert.equal(probe.hasServiceToken, false, "the participant received SESSIONTWIN_SERVICE_TOKEN");
      assert.equal(probe.valueAnywhere, false, "the token value reached the participant under some name");
      assert.match(String(probe.stripped || ""), /SESSIONTWIN_SERVICE_TOKEN/,
        "the strip was not recorded in STWIN_STRIPPED_PARTICIPANT_ENV");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
