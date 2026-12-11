/**
 * Company OS stage 2, the stage gate: `scripts/stranger-journey-check.sh
 * --hosted` walks the stranger's journey with NO Mac at all. Their company mints
 * a hosted worker token with THEIR session; a headless `morning watch --hosted`
 * holding only that environment credential (SESSIONTWIN_WORKER_TOKEN, in an
 * isolated MORNING_HOME, no companion, no launchd/systemd) registers with the
 * plane as a hosted machine, is stopped, is started again with the same env —
 * the restart — and that second process claims their mission and takes it to a
 * PASS Verdict written by the real verify handler.
 *
 * A gate is worth only the defects it has been watched refuse, so this file
 * runs it with each of its two hosted plants as well as clean:
 *
 *   clean                  exit 0 — all six steps measured, a `hosting hosted`
 *                          line, and the hosted PASS line
 *   hosted-founder-token   the FOUNDER mints the token the worker is given: the
 *                          worker is their company's, so the stranger's mission
 *                          is never claimed — red at step 5, never PASS
 *   hosted-purpose-erased  the token row's purpose is set to NULL after the
 *                          mint: the plane must not call that worker hosted —
 *                          red at step 3, never PASS
 *
 * and once more with a stale ST_JOURNEY_HOSTED=1 in the caller's environment
 * and no --hosted: the script must clear it, so the default run stays the Mac
 * journey. `--hosted --real` is a usage error (exit 2): the hosted gate is
 * scripted only.
 *
 * NOT_MEASURED (exit 3 — no postgres, deno, python3 or morning worker on this
 * machine) SKIPS, loudly, and is never read as a pass. What the run does NOT
 * prove — the container recipe, its image, a cloud host, a real model — the
 * script prints on every hosted run.
 */
import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts/stranger-journey-check.sh");

const HOSTED_PASS = /\nPASS \(local, participant-executed, hosted worker \(scripted executor\)\) — every step measured; the container, image and cloud host are UNVERIFIED by this run\.\n/;

function journey(args, extraEnv = {}) {
  const env = { ...process.env };
  delete env.STRANGER_JOURNEY_PLANT;
  delete env.ST_JOURNEY_HOSTED;
  Object.assign(env, extraEnv);
  const r = spawnSync("bash", [SCRIPT, ...args], { cwd: ROOT, env, encoding: "utf8", timeout: 600_000 });
  return { code: r.status, signal: r.signal, out: `${r.stdout || ""}\n${r.stderr || ""}` };
}

/** The account the script prints last: one line per step. */
function stepStates(out) {
  const states = {};
  for (const m of out.matchAll(/^ {2}step (\d) {2}(.+)$/gm)) states[m[1]] = m[2].trim();
  return states;
}

function skipIfNotMeasured(t, r) {
  if (r.code !== 3) return false;
  t.skip(`NOT_MEASURED on this machine — ${r.out.match(/NOT_MEASURED — (.*)/)?.[1] ?? "exit 3"} (never counted as a pass)`);
  return true;
}

describe("usage: the hosted gate is scripted only, and the script says what it knows", () => {
  test("--hosted together with --real is a usage error (exit 2), before anything is built", () => {
    for (const args of [["--hosted", "--real"], ["--real", "--hosted"]]) {
      const r = spawnSync("bash", [SCRIPT, ...args], {
        cwd: ROOT, env: { PATH: "/usr/bin:/bin", HOME: tmpdir(), TMPDIR: tmpdir() }, encoding: "utf8", timeout: 60_000,
      });
      const out = `${r.stdout || ""}\n${r.stderr || ""}`;
      assert.equal(r.status, 2, `${args.join(" ")}: exit ${r.status}\n${out.slice(-800)}`);
      assert.match(out, /--hosted.*--real|--real.*--hosted/);
      assert.doesNotMatch(out, /the cluster, via the gate/, "a cluster was built for a usage error");
      assert.doesNotMatch(out, /\nPASS \(/);
    }
  });

  test("an unknown argument names both arguments the script knows", () => {
    const r = spawnSync("bash", [SCRIPT, "--hostd"], {
      cwd: ROOT, env: { PATH: "/usr/bin:/bin", HOME: tmpdir(), TMPDIR: tmpdir() }, encoding: "utf8", timeout: 60_000,
    });
    const out = `${r.stdout || ""}\n${r.stderr || ""}`;
    assert.equal(r.status, 2, `exit ${r.status}\n${out.slice(-800)}`);
    assert.match(out, /unknown argument: --hostd/);
    assert.match(out, /--real/);
    assert.match(out, /--hosted/);
  });
});

describe("a hosted worker reaches a verified mission with no Mac", () => {
  test("clean --hosted: every step measured, the worker is hosted, and the run exits 0", (t) => {
    const r = journey(["--hosted"]);
    if (skipIfNotMeasured(t, r)) return;
    const states = stepStates(r.out);
    assert.equal(r.code, 0, `exit ${r.code}${r.signal ? ` (${r.signal})` : ""}\n${r.out.slice(-5000)}`);
    assert.deepEqual(Object.keys(states).sort(), ["1", "2", "3", "4", "5", "6"], "the account must name all six steps");
    for (const [n, s] of Object.entries(states)) assert.equal(s, "measured, held", `step ${n}: ${s}`);
    assert.match(r.out, HOSTED_PASS);
    assert.match(r.out, /^ {6}hosting hosted · label stranger-hosted · machine \S+/m, "no `hosting hosted` line");
    assert.match(r.out, /executor: hosted worker \(scripted executor\)/);
    assert.match(r.out, /container, image and cloud host: UNVERIFIED by this run/);
    // The Mac's door is never used, and the scripted label is never dropped.
    assert.doesNotMatch(r.out, /`morning connect` asks the plane for a code/);
    assert.match(r.out, /VERDICT {2}PASS \(participant-executed\)/);
    assert.match(r.out, /SURVIVES RESTART/);
    assert.doesNotMatch(r.out, /\nPASS \(local, participant-executed, scripted executor\)/, "the hosted run printed the Mac journey's PASS line");
  });

  for (const [plant, step, line] of [
    ["hosted-founder-token", "5", /✗ 5\. every report claim came with THEIR hosted token/],
    ["hosted-purpose-erased", "3", /✗ 3\. the plane calls their worker hosted/],
  ]) {
    test(`planted ${plant}: refused at step ${step}, never PASS`, (t) => {
      const r = journey(["--hosted"], { STRANGER_JOURNEY_PLANT: plant });
      if (skipIfNotMeasured(t, r)) return;
      assert.equal(r.code, 1, `a planted run must exit 1 — got ${r.code}\n${r.out.slice(-4000)}`);
      assert.match(r.out, line, `the refusal must be at the step the defect names\n${r.out.slice(-4000)}`);
      assert.match(r.out, new RegExp(`planted ${plant}: REFUSED at step ${step}, as it must be`));
      assert.match(stepStates(r.out)[step] || "", /^RED/, `step ${step} must be RED`);
      assert.doesNotMatch(r.out, /\nPASS \(/, "a planted run printed PASS");
      assert.doesNotMatch(r.out, /THE JOURNEY DID NOT REFUSE/);
    });
  }

  test("a hosted plant is unknown without --hosted, and a Mac plant is unknown with it — neither runs as a pass", (t) => {
    const r = journey([], { STRANGER_JOURNEY_PLANT: "hosted-founder-token" });
    if (skipIfNotMeasured(t, r)) return;
    assert.equal(r.code, 1, `exit ${r.code}\n${r.out.slice(-1500)}`);
    assert.match(r.out, /unknown STRANGER_JOURNEY_PLANT=hosted-founder-token — known: founder-credential, founder-repo, interventions-every-answer/);
    const h = journey(["--hosted"], { STRANGER_JOURNEY_PLANT: "founder-credential" });
    assert.equal(h.code, 1, `exit ${h.code}\n${h.out.slice(-1500)}`);
    assert.match(h.out, /unknown STRANGER_JOURNEY_PLANT=founder-credential — known: hosted-founder-token, hosted-purpose-erased/);
    for (const o of [r.out, h.out]) assert.doesNotMatch(o, /\nPASS \(/);
  });

  test("a stale ST_JOURNEY_HOSTED=1 in the caller's environment does not make the default run the hosted one", (t) => {
    const r = journey([], { ST_JOURNEY_HOSTED: "1" });
    if (skipIfNotMeasured(t, r)) return;
    assert.equal(r.code, 0, `exit ${r.code}\n${r.out.slice(-3000)}`);
    assert.match(r.out, /\nPASS \(local, participant-executed, scripted executor\) — every step measured\.\n/);
    assert.match(r.out, /`morning connect` asks the plane for a code and prints it/);
    assert.doesNotMatch(r.out, /hosted worker \(scripted executor\)/);
  });
});
