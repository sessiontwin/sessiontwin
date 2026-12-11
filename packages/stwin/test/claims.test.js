// The README says: "each one is a sentence in this README. If one fails, this
// file is lying." These are the sentences that had no test — including the one
// that turned out to overstate what the demo shows.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { ADAPTERS } from "../src/adapters.js";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
// Prose wraps. Matching a sentence against the raw file silently fails the
// moment a line break lands inside it — which is how the first version of this
// guard passed while the claim it forbids was sitting in the README.
const RAW = readFileSync(join(ROOT, "README.md"), "utf8");
const README = RAW.replace(/\s+/g, " ");
const DEMO = readFileSync(join(ROOT, "demo", "run.sh"), "utf8");

/** Prose as a reader reads it: ~~struck~~ corrections dropped, markdown
 *  emphasis and code ticks dropped, every run of whitespace one space. A line
 *  wrap, an asterisk or a backtick must not change what a sentence says
 *  (CLAUDE.md rule 9). */
export function prose(md) {
  return md.replace(/~~[\s\S]*?~~/g, " ").replace(/[*_`]/g, "").replace(/\s+/g, " ");
}
/** "stwin is not on npm yet", in the ways it can be said. Read over prose(). */
export const NOT_ON_NPM =
  /\bnot (?:yet )?(?:(?:published|available) )?(?:on|to|in|from) (?:the )?npm\b|\bnot (?:yet )?(?:been )?published\b[^.]{0,40}\bnpm\b|\bnpm\b[^.]{0,40}\bnot (?:yet )?(?:published|there|available)\b/i;

describe("the README does not claim more than the code does", () => {
  test("it does not claim the demo runs a competitor's model", () => {
    // demo/run.sh passes WHO only to `resume --as`, which records a label; the
    // process relaunched afterwards is the same scripted participant.
    assert.match(DEMO, /resume --as/, "the demo hands over by label");
    assert.ok(!/finishes on a \*different company.s model\*/.test(README),
      "the headline must not claim a vendor swap the demo does not perform");
  });

  test("the vendor caveat is stated where the screenshot is shown", () => {
    // W2.3 (public README): the screenshot is the demo transcript, and the
    // caveat that sits under it is "a script, not a model". Pinned to the public
    // wording, in both directions, and to its position: within the stretch of
    // prose that follows the transcript, not in a footnote.
    const shot = README.indexOf("mission_complete()");
    assert.ok(shot >= 0, "HARNESS: the README shows no demo transcript to caveat");
    const after = README.slice(shot, shot + 1500);
    assert.match(after, /The demo's agent is a script, not a model/,
      "the limitation must appear next to the claim, not in a footnote");
    assert.match(after, /No model runs and no API is called/);
    assert.doesNotMatch(README, /the demo (?:runs|calls|uses|launches) (?:a |the )?(?:live |real )?(?:model|LLM|gpt|claude|codex|gemini)/i,
      "the README must not say the demo runs a model; it runs one script under several labels");
  });

  test("it does not imply a second agent reviews the work", () => {
    assert.match(README, /There is no second \*agent\* reviewing the work/);
  });

  test("every capability the README calls out is either built or marked unbuilt", () => {
    // A live-model run has never happened; the README must keep saying so.
    assert.match(README, /proven by construction, not by observation/);
    // The hook installer used to be marked "not built yet". It is built now, so
    // the README documents it — and the guard's job flips with the fact: a claim
    // of `hooks install` is only honest if the CLI actually provides it. This is
    // the point of R9: guard the meaning ("capability claims match the code"),
    // not the sentence. If the README advertises the installer and the CLI has
    // dropped it, or vice versa, one of these two fails.
    const claimsInstaller = /stwin hooks install/.test(README);
    const help = execFileSync("node", [join(ROOT, "bin", "stwin.js"), "--help"], { encoding: "utf8" });
    const hasInstaller = /hooks install/.test(help);
    assert.equal(claimsInstaller, hasInstaller,
      `README ${claimsInstaller ? "claims" : "omits"} the hook installer but the CLI ${hasInstaller ? "provides" : "lacks"} it`);
  });

  test("the trust boundary does not advertise a defeat the code has already closed", () => {
    // This list is the most-quoted section in the repository, and it went stale
    // in the *safe* direction for weeks: it claimed a capability-less resolve
    // still recorded an outcome, months after two commits closed that and
    // test/attack/effect-resolve-authority.test.js started guarding it. An audit
    // product that overstates its own holes is still a product whose prose does
    // not match its code. Guard the meaning, not the sentence (R9): whatever the
    // README says about resolving without a capability must agree with what the
    // CLI actually does when asked to.
    const claimsUnguarded = /no capability at all still records an outcome/i.test(README)
      || /resolve[^.]{0,80}without[^.]{0,40}capability[^.]{0,40}(succeeds|records|is allowed)/i.test(README);
    assert.equal(claimsUnguarded, false,
      "the README describes an open capability hole; the code refuses that call and a test proves it");
    // …and the refusal it now claims must be real, so the claim cannot rot the
    // other way either.
    // W2.3: the public wording drops "now" (a stranger has no "before").
    assert.match(README, /Presenting one is required/);
    assert.match(README, /a resolve without one is refused/i);
  });

  test("Cursor is not advertised as proven without an observation artefact", () => {
    assert.doesNotMatch(README, /LIVE-PROVEN/,
      "README must not write LIVE-PROVEN — that word is a LIVE gate, not a doc status");
    assert.doesNotMatch(README, /Runs on Cursor/,
      "README must not say Runs on Cursor; observation is the only thing that may");
    // W2.3: the public tree drops observed/cursor.json (W2.4, decision D6), so
    // the README can no longer gate Cursor on that artefact by name. What it
    // must say instead is that governed Cursor runs are not claimed, and it
    // must not call Cursor governed in any wording.
    assert.match(README, /Governed Cursor runs are not claimed/,
      "README must say governed Cursor runs are not claimed while no observation ships");
    assert.doesNotMatch(README, /\*\*Cursor:?\*\*:? governed|Cursor (?:is|runs) (?:fully )?governed/i,
      "README must not call Cursor governed without an observation that ships with it");
  });

  test("codex and gemini are not founder-advertised as governed workers", () => {
    // R5 — adapters exist for lab measurement; advertising them as available
    // for governed work is the hole. The phrase must survive line wraps (R9).
    assert.match(README, /ungoverned by construction/,
      "README must name that codex/gemini have no hook path");
    // W2.3: "founder-available" is internal vocabulary; the public README says
    // the same refusal as "not offered as governed workers".
    assert.match(README, /not offered as governed workers/,
      "README must refuse to present ungoverned vendors as product workers");
    assert.doesNotMatch(README, /(?:codex|gemini)[^.]{0,60}\b(?:is|are) governed\b/i,
      "README must not call codex or gemini governed");
    // A benefit bullet that still says `--failover codex,claude-code` as if that
    // were the governed product path is the pre-fix advertising.
    assert.doesNotMatch(README, /finish on a different vendor.s model[^.]{0,40}--failover codex/i,
      "do not advertise codex failover as the vendor-swap benefit");
  });

  test("hook fail-open branches are named in the README, not silent", () => {
    // R3 — closed branches are tested; remaining fail-open must be inventory.
    assert.match(README, /Hook fail-open inventory/,
      "fail-open branches that remain must be a named section, not a comment only in pre-tool.mjs");
    assert.match(README, /forged chain|exit \*\*8\*\*|status exit \*\*8\*\*/,
      "the forged-ledger fail-open must be named");
    assert.match(README, /different repository/,
      "the wrong-repo fail-open must be named");
  });
});

// ── the numbers ────────────────────────────────────────────────────────────
//
// "369 tests" sat in this file's own subject for four sessions while the suite
// ran 503, and nothing here noticed, because this file guarded prose and not
// arithmetic. The absolute test count is checked by `npm run product-check`,
// which can run the suite and compare; everything below is a number that can be
// checked cheaply, against the thing it describes rather than against a copy.
describe("the numbers in the README are the numbers in the repository", () => {
  test("a stranger is told how to obtain the code, before anything else", () => {
    // P1. The first command in the file must be the one that gets you the code.
    // Every previous version of this README opened with `cd stwin`, which
    // assumes the reader already has it — there was no acquisition path at all.
    //
    // W2.3: the public README obtains the code from npm, not from a clone, so
    // the first command must be `npx <this package's name> demo` (the name read
    // from package.json, so a rename (D2) cannot leave the README behind).
    // Whether the registry actually serves it is product-check P1, which needs
    // an unauthenticated 200 and moves to W3.1 with the publish.
    //
    // 2026-10-29 (OSR2): the registry does not serve it (`npm view stwin`:
    // E404), so while package.json is private the first command is the demo
    // run from a clone, `node bin/<name>.js demo`, and the sentence before it
    // says to clone (the test "while the package is not on npm" above). Once
    // the package is published, the first command is `npx <name> demo` again.
    const PKG = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    const firstCmd = ((RAW.match(/^(git clone|cd |npm |npx |node |stwin ).*$/m) || [])[0] || "").trim();
    const want = PKG.private === true ? `node bin/${PKG.name}.js demo` : `npx ${PKG.name} demo`;
    assert.equal(firstCmd, want,
      `the README's first command is "${firstCmd}" — a reader who does not have the package cannot follow it`);
    assert.ok(Object.keys(PKG.bin || {}).includes(PKG.name),
      `npx ${PKG.name} runs the bin named ${PKG.name}, and package.json has none`);
  });

  test("the quickstart documents --done-when, because without it init refuses", () => {
    assert.match(README, /--done-when/,
      "init refuses to write a contract for a healthy repo without --done-when; a quickstart that omits it is the defect that shut the front door");
    assert.match(README, /fails right now and passes when the job is done/,
      "the reader must be told what shape of command to supply, not just the flag name");
  });

  test("every command the CLI offers appears in the README", () => {
    const help = execFileSync("node", [join(ROOT, "bin", "stwin.js"), "--help"], { encoding: "utf8" });
    const cmds = [...new Set((help.match(/^ {4}([a-z]+)/gm) || []).map((s) => s.trim()))];
    assert.ok(cmds.length >= 15, `--help parsed to only ${cmds.length} commands — the matcher is broken, not the README`);
    // Accept either invocation form. Pinning one spelling would guard
    // formatting rather than meaning, which is how three guards here were
    // defeated before (R9).
    const missing = cmds.filter((c) => !new RegExp(`stwin(\\.js)? ${c}\\b`).test(README));
    assert.deepEqual(missing, [], `commands the CLI has but the README never shows: ${missing.join(", ")}`);
  });

  test("the effect-kind count is the number of adapters, not a number someone typed", () => {
    const claimed = Number((README.match(/Coverage is (\d+) effect kinds/) || [])[1]);
    assert.ok(claimed, "the README must state how many effect kinds are covered");
    assert.equal(claimed, Object.keys(ADAPTERS).length,
      "the README's effect-kind count must equal src/adapters.js");
  });

  test("the chaos numbers are the numbers in CI", () => {
    const ci = readFileSync(join(ROOT, ".github", "workflows", "ci.yml"), "utf8");
    const runs = [...ci.matchAll(/chaos\.sh (\d+)/g)].map((m) => Number(m[1]));
    assert.ok(runs.length >= 2, "CI must run chaos at two bars");
    const claimed = (README.match(/chaos bar is (\d+) runs in CI/) || [])[1];
    assert.ok(runs.includes(Number(claimed)),
      `the README says the CI chaos bar is ${claimed}; ci.yml runs ${runs.join(" and ")}`);
  });

  /* THE 200-RUN BAR WAS ONLY REACHABLE BY WAITING FOR 03:00.
   *
   * `chaos-nightly` was gated on `github.event_name == 'schedule'`, and the
   * workflow had no `workflow_dispatch`. So the moment you actually want the bar
   * — right after changing what it guards, or the first time CI can run at all —
   * was the one moment you could not ask for it.
   *
   * Pinned because this is config nobody can prove by running: as of
   * 2026-08-24 `gh run list --status success --limit 200` returns zero rows in
   * this repository's entire history, every scheduled run since 2026-08-12
   * having died in seconds on a billing block. A test is the only thing standing
   * between this and quietly reverting. */
  /* STEP ONE OF THE DOCUMENTED PATH RETURNS 404 TO A STRANGER.
   *
   * The README opened with `git clone …/stwin.git` and said nothing about
   * access. The repository is private — checked 2026-08-24, anonymous request,
   * HTTP 404 — so the first instruction a newcomer follows cannot work, and the
   * "<1 hour to a verified night" claim starts from a command that fails.
   *
   * Publishing is the founder's call and has not been taken. What a README can
   * do meanwhile is not pretend. This guard fails in BOTH directions: if the
   * condition is dropped while the repo is still private, and if the repo goes
   * public while the README still says it is not. */
  /* W2.3: THE PUBLIC README PROMISES NO CLONE AT ALL.
   *
   * The guard above protected strangers from a private clone URL by demanding
   * the caveat beside it. The public README (W1.11, swapped in at W2.3) obtains
   * the code with `npx`, and no private clone URL may appear in it. So the
   * guard's job flips with the fact: no clone command and no clone URL naming
   * this repository, in any wrapping (the check reads the whitespace-collapsed
   * text, and a forbidden URL split across lines still matches). It fails the
   * other way too: the npm route that replaced the clone must be there. */
  test("the README does not promise a clone a stranger cannot make", (t) => {
    const PKG = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    assert.doesNotMatch(README, /\bgit clone\b/, "the public README offers a clone");
    assert.doesNotMatch(README, /git@github\.com:/i, "an ssh clone URL is in the README");
    assert.doesNotMatch(README, /github\.com\/ ?[^\s)<>]*\/ ?stwin(?:\.git)?\b/i,
      "a URL naming this repository is in the README before the repository is public (W3.1)");
    assert.match(README, new RegExp(`npx ${PKG.name}\\b`), "no npm route replaces the clone");
    assert.match(README, new RegExp(`npm install -g ${PKG.name}\\b`), "no install command for the package");
    if (PKG.private === true) {
      t.diagnostic(`NOT_MEASURED: package.json is "private": true, so \`npx ${PKG.name}\` cannot resolve `
        + "from the registry yet (W3.2 publishes it). Reachability is product-check P1, moved to W3.1.");
    }
  });

  /* 2026-10-29 (OSR2): THE NPM ROUTE THAT REPLACED THE CLONE IS NOT THERE EITHER.
   *
   * `npm view stwin` answered E404 on 2026-10-29. The README's first command,
   * `npx stwin demo`, reached a registry where the name is not published, and
   * where anyone could register it. test/the-public-readme-runs.test.js stayed
   * green throughout, because it substitutes the packed tarball for the
   * registry: it proves the package works, not that a stranger can reach it.
   *
   * The founder's decision: while the package is unpublished, the README leads
   * with a path from a clone, which works today, and keeps the npm commands
   * only as what will work once it is published. So, before the README's first
   * shell block, it must say in words that the package is not on npm and offer
   * the clone. The clone carries no URL: the owner is a founder decision not
   * yet taken, the README may carry no placeholder, and the guard above still
   * refuses a URL naming this repository. Both directions: once package.json
   * stops being private, the caveat must go. Read over prose(), so a wrap, an
   * asterisk or a code tick cannot hide it (rule 9; tested below). */
  test("while the package is not on npm, the README says so before its first command, and leads with a clone", () => {
    const PKG = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    const first = RAW.search(/^```(?:bash|sh|shell)\s*$/m);
    assert.ok(first > 0, "HARNESS: the README has no shell block, so 'before its first command' means nothing");
    const head = prose(RAW.slice(0, first));
    const all = prose(RAW);
    if (PKG.private === true) {
      assert.match(head, NOT_ON_NPM,
        "package.json is private (not on npm), and the README does not say so before its first command");
      assert.match(head, /\bclone (?:of )?this repository\b/i,
        "the README's first command is not offered from a clone of this repository");
    } else {
      assert.doesNotMatch(all, NOT_ON_NPM, "the package is published, and the README still says it is not on npm");
    }
  });

  test("the not-on-npm guard reads the sentence, not its formatting (rule 9)", () => {
    const said = [
      "stwin is not on npm yet. Clone this repository",
      "stwin is **not on npm** yet.",
      "stwin is not\n   on npm\n yet.",
      "`stwin` is not on `npm` yet.",
      "stwin is _not yet published to npm_.",
      "stwin has not been published to npm yet.",
      "On npm, stwin is not published yet.",
      "stwin is ~~on npm~~ not on npm yet.",
    ];
    for (const s of said) assert.match(prose(s), NOT_ON_NPM, `missed a restatement: ${JSON.stringify(s)}`);
    const notSaid = [
      "npx stwin demo",
      "Install it from npm: npm install -g stwin",
      "stwin is ~~not on npm yet~~ on npm.",
      "stwin is on npm.",
    ];
    for (const s of notSaid) assert.doesNotMatch(prose(s), NOT_ON_NPM, `matched a sentence that does not say it: ${JSON.stringify(s)}`);
  });

  test("the chaos bar can be asked for, not only waited for", () => {
    const ci = readFileSync(join(ROOT, ".github", "workflows", "ci.yml"), "utf8");
    assert.match(ci, /^\s*workflow_dispatch:/m,
      "there is no Run-workflow button; the 200-run bar can only fire at 03:00");
    const chaos = ci.slice(ci.indexOf("chaos-nightly:"));
    assert.doesNotMatch(chaos.split("\n").slice(0, 4).join("\n"), /event_name == 'schedule'/,
      "chaos-nightly still only accepts the scheduled trigger");
    assert.match(chaos, /if:\s*github\.event_name != 'pull_request'/,
      "a fork's pull request must not be able to spend an hour of compute");
  });

  test("no timing claim that measurement has already falsified", () => {
    // `npm run night` takes ~3 seconds and the README said ninety for the life
    // of the project. A number nobody has timed is decoration.
    assert.doesNotMatch(README, /[Nn]inety seconds each/,
      "measured: demo ~22s, night ~3s, twin ~1s");
  });

  test("no review-time promise a pilot has not measured", () => {
    // "Six minutes, not ninety" sat in this README while zero pilots existed.
    // The triage mechanism is tested; the minutes are not. The number returns
    // only with a timed pilot session behind it.
    assert.doesNotMatch(README, /six\s+minutes/i,
      "a review-time number needs a pilot's timed session behind it");
    assert.doesNotMatch(README, /review\s+is\s+\d+\s*min/i,
      "same claim, reworded with digits — still needs a measurement");
  });

  test("the brief claims its tested property, not a flattering size", () => {
    // Measured floor case: 1,573 bytes — "~1 KB" was 60% off on the smallest
    // possible mission and unbounded above. runtime.test.js asserts the real
    // property: an order of magnitude smaller than the transcript it replaces.
    assert.doesNotMatch(README, /~?\s*1\s*KB/i,
      "state the order-of-magnitude property runtime.test.js enforces, not an untested byte count");
  });
});
