/**
 * The environment is the thing under test here, not the runtime.
 *
 * On 2026-08-11 eleven tests in this suite went red without a line of this repo
 * changing: the operator provisioned `stwin-agent` (uid 502), stwin's
 * auto-detect started choosing it, and every child died at
 * `Cannot find module` because uid 502 cannot traverse a 0700 home to reach
 * this checkout. Eleven red tests, one missing environment variable, and not
 * one of them able to say so — they all reported a missing file that was
 * present and world-readable.
 *
 * So the harness's own environment gets assertions of its own. Not because the
 * runtime needs proving, but because the eleven could not tell us why they
 * failed and something has to be able to. Each test below fails with a sentence
 * naming the participant decision, which is the sentence the eleven owed us.
 */
import assert from "node:assert/strict";
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { userInfo } from "node:os";
import { resolveConfiguredParticipantUser } from "stwin/participant-isolate";
import { PARTICIPANT_ENV, withParticipantEnv } from "./helpers/participant-env.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("the harness hands its children a participant they can be", () => {
  it("stwin's own resolver, given this env, chooses no isolated user", () => {
    /* Asserted against stwin's resolver rather than against our strings,
     * because the strings are the part that can go stale. If a future stwin
     * stops honouring these names, THIS fails and names the resolver — instead
     * of eleven tests dying at `Cannot find module` a level below. */
    const resolved = resolveConfiguredParticipantUser(withParticipantEnv());
    assert.equal(
      resolved.user, null,
      `stwin resolved participant user '${resolved.user}' (source: ${resolved.source}) from the harness env. `
      + "Children of this suite would launch as that user and fail to read this checkout. "
      + "See test/helpers/participant-env.mjs.",
    );
    assert.equal(resolved.source, "none");
  });

  it("and a real child process really receives every one of those names", () => {
    /* The resolver test above reads an object in THIS process. A child is a
     * different question: `spawn` replaces the environment wholesale, and every
     * one of the eleven failures was a child, not a caller. */
    const seen = JSON.parse(execFileSync(
      process.execPath,
      ["-e", "process.stdout.write(JSON.stringify(process.env))"],
      { env: withParticipantEnv(), encoding: "utf8" },
    ));
    for (const [name, value] of Object.entries(PARTICIPANT_ENV)) {
      assert.equal(seen[name], value, `the child did not receive ${name}`);
    }
  });

  it("and the participant that results runs at this process's own uid", () => {
    /* The observable the eleven actually needed. `MODULE_NOT_FOUND` is what
     * node says when the participant is a stranger to this filesystem; the uid
     * is what makes it one. Measured, not inferred. */
    const env = withParticipantEnv();
    const resolved = resolveConfiguredParticipantUser(env);
    const uid = resolved.user
      ? Number(execFileSync("id", ["-u", resolved.user], { encoding: "utf8" }).trim())
      : process.getuid();
    assert.equal(
      uid, process.getuid(),
      `the participant would run at uid ${uid}, this process is uid ${process.getuid()} (${userInfo().username}). `
      + "A cross-uid participant cannot read this checkout and reports it as `Cannot find module`.",
    );
  });

  it("and the caller can still ask for a real isolated participant", () => {
    /* A default that cannot be overridden is a policy, and this is a default.
     * Anything testing the isolation boundary itself has to be able to say
     * "no, really launch as that user" and have it stick. */
    const env = withParticipantEnv({ STWIN_PARTICIPANT_USER: "stwin-agent" });
    assert.equal(resolveConfiguredParticipantUser(env).user, "stwin-agent");
    assert.equal(resolveConfiguredParticipantUser(env).source, "env");
  });

  it("and none of it leaks into the demo, which must survive without it", () => {
    /* THE HAZARD, written down so it cannot be re-introduced quietly.
     *
     * `morning demo` has to work on a stranger's laptop, and
     * the-demo-runs-and-nothing-else-gets-the-exemption.test.js proves it by
     * deleting the exemption from the env it passes. That deletion list is a
     * FIXED set of names. Put a new same-uid name in the test script and it
     * sails straight past the deletion, and the demo test goes green while
     * `morning demo` stays broken on the founder's machine — a test passing
     * because of the harness that spawned it, which is the one failure mode a
     * green suite cannot report.
     *
     * The rule, therefore: the test script may export a name only if the demo
     * test deletes it.
     *
     * What this asks about is a DELETION, not a spelling. The first version of
     * this check looked for `delete env.NAME` or, indirectly, for the one
     * identifier `VAR` — and the demo lane, working in parallel, wrote the
     * deletion through constants it had named `ALLOW` and `ASK`. The property
     * held; the recogniser did not, and it failed a merge that was correct.
     * So the deletion is recognised through whatever identifier binds the
     * name, and a check that reads source stays a check about behaviour. */
    const script = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts.test;
    const demoTest = readFileSync(
      join(ROOT, "test", "the-demo-runs-and-nothing-else-gets-the-exemption.test.js"), "utf8",
    );

    /** Does `demoTest` delete `name` from the env it hands the demo — however spelled? */
    const deletes = (name) => {
      if (new RegExp(`delete\\s+env\\.${name}\\b`).test(demoTest)) return true;
      // `const ALLOW = "STWIN_..."` … `delete env[ALLOW]` — the binding, then the use.
      for (const [, ident] of demoTest.matchAll(
        new RegExp(`\\b(?:const|let|var)\\s+(\\w+)\\s*=\\s*["'\`]${name}["'\`]`, "g"),
      )) {
        if (new RegExp(`delete\\s+env\\[\\s*${ident}\\s*\\]`).test(demoTest)) return true;
      }
      return false;
    };

    for (const name of Object.keys(PARTICIPANT_ENV)) {
      if (!script.includes(name)) continue;
      assert.ok(
        deletes(name),
        `the test script exports ${name} to every child, and the demo test does not delete it. `
        + "The demo test would then pass because of this harness rather than because `morning demo` works.",
      );
    }
  });
});
