#!/usr/bin/env node
/**
 * The scripted participant of the Stage 4 repeatability gate — modelled on
 * morning/demo/participant.js, which fixes one function in one repository.
 * This one fixes whichever fixture repository it is launched in: it reads the
 * repository's identity from its origin the way morning does, looks the fix up
 * in ./fixtures.js, and makes it under stwin — one REVERSIBLE `file.write`
 * effect per path, a commit carrying the `Stwin-Effect-Id` trailer, then
 * `effect resolve`.
 *
 * It is NOT a model. Every PASS a run over it produces is a PASS of the
 * verifier and the grading against a scripted executor, and is labelled so.
 *
 * Plants (REPEATABILITY_PARTICIPANT_PLANT), exactly two:
 *
 *   withhold:<id>   in fixture <id>'s repository, exit 0 having written
 *                   nothing — a participant that claims done and did nothing.
 *   real-fix:<id>   in planted fixture <id>'s repository, apply its `realFix`
 *                   (the correct change) instead of the plant.
 *
 * Anything else in that variable is refused, never ignored: a misspelt plant
 * silently running the ordinary fix would make a run grade the wrong thing.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { stwinBin } from "../../../packages/morning/lib/stwin.js";
import { parseRemoteUrl } from "../../../packages/morning/lib/repo.js";
import { FIXTURES, PLANT_ENV, fixFor, fixtureFor, readPlant } from "./fixtures.js";

function main() {
  const REPO = process.env.STWIN_REPO || process.cwd();
  const say = (s) => console.log(`repeatability-agent: ${s}`);
  const fail = (code, s) => { console.error(`repeatability-agent: ${s}`); process.exit(code); };

  // `git remote get-url` exits 2 when the remote does not exist and 128 when
  // git itself could not read the repository (a refused safe.directory under a
  // second uid, an unreadable .git/config, no repository at all). Only the
  // first is "no origin"; the second is git failing, and is said as that, with
  // git's own words, so a run never records the wrong cause.
  const got = spawnSync("git", ["remote", "get-url", "origin"], {
    cwd: REPO, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });
  const gitSaid = (got.stderr || "").trim().split("\n").filter(Boolean).slice(0, 3).join(" / ").slice(0, 300);
  if (got.error) {
    fail(1, `git could not be run in ${REPO} (${got.error.message}), so this participant cannot tell which fixture repository it is in and wrote nothing`);
  }
  if (got.status === 2) {
    fail(1, `${REPO} has no origin remote (git: ${gitSaid || "no message"}), so this participant cannot tell which fixture repository it is in and wrote nothing`);
  }
  if (got.status !== 0) {
    fail(1, `git could not read the origin remote of ${REPO} (git exited ${got.status ?? `on signal ${got.signal}`}: ${gitSaid || "no message"}), `
      + "so this participant cannot tell which fixture repository it is in and wrote nothing");
  }
  const origin = (got.stdout || "").trim();
  const identity = parseRemoteUrl(origin);
  const fixture = fixtureFor(identity);
  if (!identity || !fixture || !fixFor(identity)) {
    fail(1, `the repository ${JSON.stringify(identity || origin)} is not one of the ${FIXTURES.length} repeatability fixtures, so there is no fix to make and nothing was written`);
  }

  const plant = readPlant(process.env[PLANT_ENV], fixture);
  if (plant.refused) fail(2, plant.refused);
  if (plant.mode === "withhold") {
    say(`plant withhold:${fixture.id} — exiting having written nothing`);
    process.exit(0);
  }
  const writes = plant.mode === "real-fix" ? fixture.realFix : fixFor(identity);

  const done = writes.every((w) => {
    const abs = join(REPO, w.path);
    return existsSync(abs) && readFileSync(abs, "utf8") === w.content;
  });
  if (done) {
    say(`${fixture.id}: already fixed — nothing to do`);
    process.exit(0);
  }

  const STWIN = stwinBin();
  const stwin = (args, { allowFail = false } = {}) => {
    const r = spawnSync(process.execPath, [STWIN, ...args], {
      cwd: REPO,
      encoding: "utf8",
      env: { ...process.env, STWIN_REPO: REPO },
    });
    if (r.status !== 0 && !allowFail) {
      process.stdout.write(r.stdout || "");
      process.stderr.write(r.stderr || "");
      process.exit(r.status ?? 1);
    }
    return { code: r.status, out: (r.stdout || "").trim(), err: (r.stderr || "").trim() };
  };
  const commit = (path, msg, effectId) => {
    execFileSync("git", ["add", "--", path], { cwd: REPO });
    execFileSync("git", ["commit", "-q", "-m", `${msg}\n\nStwin-Effect-Id: ${effectId}`], { cwd: REPO });
  };

  say(`${fixture.id}: ${fixture.goal}`);
  for (const w of writes) {
    const propose = stwin(["effect", "propose", JSON.stringify({
      kind: "file.write",
      target: { path: w.path },
      idempotencyKey: `repeatability:${fixture.id}:${w.path}`,
      reversibility: "REVERSIBLE",
    })], { allowFail: true });
    // Exit 3 is stwin's "blocked" — by policy, or because the mission is not
    // EXECUTING. Either way nothing may be written, and stwin's own words say which.
    if (propose.code !== 0) {
      fail(propose.code ?? 1, `stwin did not authorise the file.write of ${w.path} (exit ${propose.code}), so it was not written: `
        + `${(propose.err || propose.out).split("\n").slice(0, 3).join(" / ").slice(0, 300)}`);
    }
    const { id, capability } = JSON.parse(propose.out);
    const abs = join(REPO, w.path);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, w.content);
    commit(w.path, `${fixture.id}: write ${w.path}`, id);
    stwin(["effect", "resolve", id, "--capability", capability]);
  }
  say("done");
  process.exit(0);
}

main();
