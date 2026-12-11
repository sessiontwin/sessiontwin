#!/usr/bin/env node
/**
 * CAN SOMEONE WHO HAS NEVER BEEN SENT A CHECKOUT RUN AN EMPLOYEE?
 *
 * THE GAP THIS CLOSES, named by a chief review on 2026-09-06 as the single
 * change that prevents the whole class. Every other link in `bin/check-all.js`
 * measures this source tree, and `check:deployed` measures whether the plane
 * runs this commit. NONE of them asks whether the thing that does the work can
 * be obtained by a customer.
 *
 * Measured that day, and the reason this file exists: the product's own install
 * instruction is `cd morning && npm install && npm link`
 * (`src/pages/OnboardingSetup.jsx`) — `cd` into a directory a stranger does not
 * have. `morning` and `stwin` are both `private: true`, `UNLICENSED`. There is
 * no clone URL, no release, no installer anywhere in the product surface. And
 * `src/components/ConnectWorkspacePreview.jsx` says so in its own words: "this
 * helper cannot install the worker … there is no installer for it yet — it is
 * not published."
 *
 * So the chain could print 18 of 18 green while nobody outside this machine
 * could run an employee at all. That is the sentence this check exists to stop
 * being sayable.
 *
 * ── IT CAN PASS, AND THAT IS WHAT MAKES IT A CHECK ──────────────────────────
 *
 * A guard that cannot pass is worse than none: it gets muted. There are TWO
 * honest ways to go green, matching the fork the chief put first on the
 * readiness list, and the founder owns which one is true:
 *
 *   A · SOFTWARE — the product ships a worker a stranger can obtain. Any real
 *       obtain path in the onboarding surface satisfies this: a clone URL, a
 *       published npm package, a release download, an installer.
 *
 *   B · SERVICE — the product is operated by the founder and the worker is
 *       deliberately not distributed. Declared, not inferred, by writing
 *       `docs/THE-WORKER-IS-NOT-DISTRIBUTED.md`. A declaration is a claim a
 *       reader can check and argue with; silence is not.
 *
 * Neither answer is graded here as better. What is refused is leaving the
 * question unanswered while the rest of the suite reports green.
 *
 *   node bin/can-a-stranger-run-the-worker.js
 */
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DECLARATION = "docs/THE-WORKER-IS-NOT-DISTRIBUTED.md";

/** Files a customer actually reads while setting up. */
const SURFACES = [
  "src/pages/OnboardingSetup.jsx",
  "src/components/ConnectWorkspacePreview.jsx",
];

/* An obtain path is something a stranger can ACT on with nothing but a browser
 * and a terminal. `cd <dir>` is deliberately not on this list: it is the
 * instruction that looks like an install and is not one. */
const OBTAIN = [
  { re: /git\s+clone\s+\S+/, what: "a git clone URL" },
  { re: /releases\/download\/\S+/, what: "a release download" },
  { re: /\bnpm\s+i(?:nstall)?\s+-g\s+@?[\w@/-]+/, what: "a global npm install" },
  { re: /\bnpx\s+@[\w-]+\/[\w-]+/, what: "an npx package" },
  { re: /\.(?:dmg|pkg|exe|AppImage)\b/, what: "a downloadable installer" },
  { re: /brew\s+install\s+\S+/, what: "a homebrew formula" },
];

const say = (s) => console.log(s);

/* Read the surfaces that exist. A renamed page must not silently empty the
 * search and turn this into a check of nothing — the count is asserted. */
const present = SURFACES.filter((p) => existsSync(join(ROOT, p)));
if (!present.length) {
  say("? NOT MEASURED — none of the onboarding surfaces exist under their known");
  say(`    paths (${SURFACES.join(", ")}). They were renamed, or this script is`);
  say("    pointed at the wrong tree. It measured NOTHING; it did not pass.");
  process.exit(3);
}

const found = [];
for (const rel of present) {
  const text = readFileSync(join(ROOT, rel), "utf8");
  for (const { re, what } of OBTAIN) {
    const m = text.match(re);
    if (m) found.push({ rel, what, sample: m[0].slice(0, 80) });
  }
}

const declared = existsSync(join(ROOT, DECLARATION));

/* BOTH AT ONCE IS A CONTRADICTION, AND IT IS THE ONE THIS CHECK WOULD OTHERWISE
 * SLEEP THROUGH.
 *
 * The founder ruled "both" on 2026-09-06: operated as a service today, shipped
 * as software later. That makes the declaration TRUE now and FALSE the moment an
 * obtain path lands — and on that day the software route would go green and
 * carry a document still telling every reader the worker is not distributed.
 * A stale declaration under a passing check is exactly the shape this repository
 * keeps finding: a claim nothing re-reads.
 *
 * So the two routes are mutually exclusive by construction. Shipping the
 * installer is the event that requires deleting the file, and this is what makes
 * anyone notice. */
if (found.length && declared) {
  say("✗ CONTRADICTION — the product ships an obtain path AND declares the worker undistributed.");
  for (const f of found) say(`    ${f.rel}: ${f.what} — ${f.sample}`);
  say(`    …while ${DECLARATION} still says it is not distributed.`);
  say("");
  say("    One of them is now false. If distribution shipped, DELETE the");
  say("    declaration — the software route passes on its own. If it did not,");
  say("    the obtain path above is advertising something a customer cannot get.");
  process.exit(1);
}

if (found.length) {
  say("✓ SOFTWARE — the product tells a stranger how to obtain the worker.");
  for (const f of found) say(`    ${f.rel}: ${f.what} — ${f.sample}`);
  process.exit(0);
}

if (declared) {
  const body = readFileSync(join(ROOT, DECLARATION), "utf8").trim();
  /* A declaration has to say something. An empty file created to silence this
   * check is the defeat this branch would otherwise invite, so the floor is
   * asserted and named rather than assumed. */
  if (body.length < 400) {
    say(`✗ ${DECLARATION} exists but is ${body.length} characters.`);
    say("    A declaration that says nothing is a file created to quiet a check.");
    say("    State who operates the worker, and why it is not distributed.");
    process.exit(1);
  }
  say("· SERVICE — the worker is declared as not distributed, and the product is");
  say(`    operated rather than shipped. See ${DECLARATION}.`);
  say("    This check is satisfied by the DECLARATION, not by a measurement that");
  say("    a stranger can run anything.");
  process.exit(0);
}

/* Neither. Report what the product currently tells a stranger, because the
 * instruction that is there is worse than none: it looks like an install. */
say("✗ NOBODY OUTSIDE THIS MACHINE CAN RUN AN EMPLOYEE.");
say("");
for (const rel of present) {
  const text = readFileSync(join(ROOT, rel), "utf8");
  const cd = text.match(/cd\s+morning[^`"'\n]*/);
  if (cd) say(`    ${rel} says: ${cd[0].trim()}`);
}
for (const repo of ["morning", "stwin"]) {
  const pkg = join(ROOT, "..", repo, "package.json");
  if (!existsSync(pkg)) continue;
  try {
    const d = JSON.parse(readFileSync(pkg, "utf8"));
    if (d.private === true || String(d.license).toUpperCase() === "UNLICENSED") {
      say(`    ../${repo}: private=${d.private} license=${d.license} — not publishable as-is`);
    }
  } catch { /* a repo that cannot be read is not evidence either way */ }
}
say("");
say("    The chain can otherwise be green while the product cannot run for");
say("    anyone. Answer the fork — either ship an obtain path, or declare the");
say(`    worker undistributed in ${DECLARATION}. Both go green here; silence`);
say("    does not.");
process.exit(1);
