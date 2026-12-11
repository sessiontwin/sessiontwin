/**
 * S5 — 15-minute stranger path CODE (THE-COMPANY.md §38 §40).
 *
 * Login → name company → worker green OR one CTA → first Objective →
 * queued or honest block. Craft only — not D1 LIVE.
 *
 * Mutation: ungated GitHub/Gmail/Stripe/worker-online accomplishment copy,
 * Skip-as-Continue, or “AI employees are working” after setup → this file goes red.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "")
    .replace(/([^:'"`\\])\/\/[^\n"'`]*$/gm, "$1");
}

/**
 * Accomplishment phrases must sit near a health/result gate in source.
 * @returns {{ at: number, text: string }[]}
 */
export function findUngated(src, pattern, gates, window = 720) {
  const re = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
  const hits = [];
  let m;
  while ((m = re.exec(src))) {
    const before = src.slice(Math.max(0, m.index - window), m.index);
    const gated = (gates || []).some((g) => before.includes(g) || m[0].includes(g));
    if (!gated) hits.push({ at: m.index, text: m[0] });
  }
  return hits;
}

const SETUP = "src/pages/OnboardingSetup.jsx";
const ONBOARD = "src/pages/Onboarding.jsx";
const FORMATION = "src/pages/Formation.jsx";

const GMAIL_DONE = /\bGmail connected\b/;
const WORKER_DONE = / · worker online\b/;
const GITHUB_AS = /Connected as /;
const STRIPE_LIVE = /\bStripe\b.{0,48}\b(connected|live|working|paid|customer)/i;
const WORKING_EMPLOYEES = /AI employees are working/i;

describe("mutation: ungated accomplishment copy is red", () => {
  it("planted GitHub/Gmail/Stripe/worker-online claims fail the gate", () => {
    const planted = [
      "<p>Gmail connected</p>",
      "<span> · worker online</span>",
      "Connected as octocat (PAT).",
      "Stripe is live for this workspace.",
    ].join("\n");
    assert.ok(findUngated(planted, GMAIL_DONE, ["gmailReady", "gmail_connected"]).length >= 1);
    assert.ok(findUngated(planted, WORKER_DONE, ["workerReady", "worker_online"]).length >= 1);
    assert.ok(findUngated(planted, GITHUB_AS, ["connect_github", "gitReady", "github_connected"]).length >= 1);
    assert.ok(findUngated(planted, STRIPE_LIVE, []).length >= 1);
    const gated = '{gmailReady && (<p className="onboard-ok">Gmail connected</p>)}';
    assert.equal(findUngated(gated, GMAIL_DONE, ["gmailReady"]).length, 0);
  });
});

describe("setup/onboarding/formation do not claim connectors as done when they are not", () => {
  it("Gmail/GitHub/worker-online strings are gated; Stripe is never live", () => {
    const files = {
      [SETUP]: stripComments(read(SETUP)),
      [ONBOARD]: stripComments(read(ONBOARD)),
      [FORMATION]: stripComments(read(FORMATION)),
    };
    for (const [rel, src] of Object.entries(files)) {
      const gmail = findUngated(src, GMAIL_DONE, ["gmailReady", "gmail_connected", "w?.gmail_connected"]);
      assert.equal(gmail.length, 0, `${rel} ungated Gmail connected: ${JSON.stringify(gmail)}`);
      const worker = findUngated(src, WORKER_DONE, ["workerReady", "worker_online"]);
      assert.equal(worker.length, 0, `${rel} ungated worker online: ${JSON.stringify(worker)}`);
      const gh = findUngated(src, GITHUB_AS, ["connect_github", "gitReady", "github_connected", "github_login"]);
      assert.equal(gh.length, 0, `${rel} ungated Connected as: ${JSON.stringify(gh)}`);
      const stripe = findUngated(src, STRIPE_LIVE, []);
      assert.equal(stripe.length, 0, `${rel} Stripe-as-live: ${JSON.stringify(stripe)}`);
    }
  });

  it("Gmail is not a required onboarding step that looks live", () => {
    const setup = stripComments(read(SETUP));
    assert.match(setup, /Gmail \(optional — not a live step\)/);
    assert.doesNotMatch(setup, /dev_gmail_refresh/);
    assert.doesNotMatch(setup, /Gmail connected \(dev\)/);
    assert.doesNotMatch(setup, /3 · Gmail/);
    assert.match(setup, /Gmail is not on tip yet — Customer Ops stays Not staffed/);
  });
});

describe("Skip remains honest shadow — not Continue by another name", () => {
  it("unready footer is shadow, ready footer is Continue to first Objective", () => {
    const setup = read(SETUP);
    assert.match(setup, /Skip is honest shadow mode — not Continue by another name/);
    // The button says it in founder words now ("shadow" was engineering's);
    // the code comment above it keeps the old name for the concept.
    assert.match(setup, /Look around without a machine — not Continue/);
    assert.match(setup, /data-skip=\{canForm \? undefined : "shadow"\}/);
    assert.match(
      setup,
      /canForm \? "Continue to Company OS · first Objective" : "Look around without a machine — not Continue"/,
    );
    assert.match(setup, /navigate\(canForm \? FIRST_OBJECTIVE_PATH : "\/os\?shadow=1"\)/);
    const code = stripComments(setup);
    assert.doesNotMatch(
      code,
      /canForm \? "[^"]*" : "Continue to Company OS/,
      "Skip must not be Continue when the worker is not on shift",
    );
  });
});

describe("after setup the next sentence is an Objective (or one Connections CTA)", () => {
  it("never ships a working-employee claim on the stranger path", () => {
    for (const rel of [SETUP, ONBOARD, FORMATION]) {
      const src = stripComments(read(rel));
      assert.doesNotMatch(src, WORKING_EMPLOYEES, rel);
    }
  });

  it("Onboarding names the company then worker-or-CTA then Objective", () => {
    const onboard = stripComments(read(ONBOARD));
    assert.match(onboard, /Name the company|What's the company called/);
    assert.match(onboard, /navigate\("\/onboarding\/setup"\)/);
    // Not "Come in" — that string has never existed in this file (git log -S
    // finds no commit); it lives on a different door, Login.jsx:236. The real
    // door onto this step is Onboarding.jsx:159, "Name the company. Connect
    // this Mac." — asserted here instead of a login-page greeting.
    assert.match(onboard, /Connect this machine/);
    assert.doesNotMatch(onboard, /Connect GitHub and register a repo/);
  });

  it("ConnectWorkspacePreview picks a repo from GitHub and does not advertise Cursor as a runner", () => {
    const preview = stripComments(read("src/components/ConnectWorkspacePreview.jsx"));
    assert.match(preview, /Continue with GitHub|Connect with GitHub/);
    assert.match(preview, /Skip — objective without a repo/);
    // Founder words (2026-09-17). The register spelling lives in the library
    // and is asserted in cursor-blocked-until-live-proven.test.js; this is a
    // screen a stranger reads in fifteen minutes.
    assert.match(preview, /Cursor stays Blocked until it is proven live/);
    assert.match(preview, /createObjective/);
    assert.match(preview, /department_id: "engineering"/);
    assert.doesNotMatch(preview, /Claude Code \/ Cursor/);
    assert.doesNotMatch(preview, /startMachineMission/);
    assert.doesNotMatch(preview, /Simulate offline/);
  });

  it("Setup climax is first Objective; worker green or Open Connections", () => {
    const setup = stripComments(read(SETUP));
    assert.match(setup, /Connect, then state an Objective/);
    assert.match(setup, /2 · First Objective/);
    assert.match(setup, /FIRST_OBJECTIVE_PATH/);
    assert.match(setup, /Record objective → Company OS/);
    assert.match(setup, /Open Connections/);
    assert.match(setup, /Create link token/);
    // Offline is a real block, not a Continue by another name. Asserted on the
    // founder wording: `worker` / `on shift` / `tick` / `Super Agent` are
    // Level-4 Runtime words and must not appear on the default door (AUDIT §8,
    // GO.md §5). The guarantee is unchanged — only the vocabulary is.
    assert.match(setup, /Nothing can start while this machine is offline/);
    assert.match(setup, /real block, not a step you can skip/);
    // Online promises a start; it never claims work already happened.
    assert.match(setup, /This machine is online, so the company can start/);
    assert.doesNotMatch(setup, /Design AI organization/);
  });

  it("the founder never meets a Super Agent on the setup door", () => {
    // Model C: one hireable type; Super Agent is an outcome-ownership role and
    // loop, never a species the founder is introduced to. This holds for the
    // classic hatch too — machine vocabulary is defensible there, a second
    // hireable species is not.
    //
    // Deliberately narrow. Words like "on shift" survive in the classic
    // Terminal hatch's shell snippet, and this file interleaves classic and
    // companion markup, so a whole-file word ban cannot separate the two doors
    // without a false positive. The two `assert.match` cases above already pin
    // the founder wording on the companion door itself.
    assert.doesNotMatch(stripComments(read(SETUP)), /Super Agent/i);
  });
});
