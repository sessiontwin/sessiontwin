#!/usr/bin/env node
/**
 * Product gate — React SPA at site root so /app and /login clean URLs work.
 */
import { existsSync, readFileSync, readdirSync, unlinkSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";
import { createRequire } from "node:module";
import { launchChromium, describeBuild, ABSENT_EXECUTABLE } from "../test/chromium-build.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/*
 * ── WHICH node SUITES THIS GATE RUNS, AND WHY IT CAN NOW PASS ──────────────
 *
 * THE DEFECT (measured 2026-10-07). The test chain below ran
 * `node --test test/*.test.js`, and that glob includes the department graders
 * listed in test/desk-graders.txt. Those are RED BY DESIGN — each grades a
 * document under docs/ that is absent at HEAD until a mission writes it (the
 * header of desk-graders.txt says so). So "all automated tests pass" could
 * never be ✓, the gate could never exit 0, and a gate that cannot pass decides
 * nothing: a real regression and an empty desk printed the same ✗.
 *
 * THE RULE is the one `npm run test:ci` already uses (package.json:
 * `ls test/*.test.js | grep -vxFf test/desk-graders.txt`): every test file
 * runs EXCEPT a path listed, whole and exactly, in desk-graders.txt. One list,
 * read here — never a second copy of it in this file. Two deliberate
 * differences from the grep: a `#` line is a comment (it could never equal a
 * path anyway), and a blank line excludes nothing (with `grep -f` an empty
 * pattern excludes EVERY file, which would make this gate pass on zero tests).
 * A missing desk-graders.txt excludes nothing, so the desks run and the gate
 * fails closed rather than passing on an unread list.
 *
 * BROWSER SUITES — THE THIRD STATE. The suites that import test/browser-harness.js
 * and need a chromium the harness can launch. With none on the machine they
 * throw "HARNESS FAILURE — chromium could not be launched, so nothing here was
 * measured", which this gate used to fold into "tests failed". Not measured is
 * not failed, and it is never passed either: when the harness's own launch
 * cannot find a browser binary, those suites are NOT RUN, each is named as
 * NOT MEASURED with the reason, and the gate exits 3 — the code
 * .claude/oracles/style-oracle.mjs uses for the same absence — and never
 * prints PRODUCT READY. Any OTHER launch failure (a binary that is there and
 * crashes) is not an absence: the suites run and go red on their own words.
 *
 * PINNED OR FALLBACK, NAMED (2026-10-07). The pinned playwright launches one
 * chromium build (1187 for 1.55.0); a machine holding only another build
 * (1234) used to be NOT MEASURED although the suites pass on it. The probe
 * and the harness now share launchChromium() in test/chromium-build.js: the
 * pinned build first, and only when its executable is ABSENT, another
 * installed chromium build by explicit executablePath. Which one ran is
 * PRINTED — here before the chain and again in the summary, and by every
 * browser suite itself — as PINNED or FALLBACK with both build numbers. A
 * fallback run is measured; it is never printed as if it were a pinned one.
 * No chromium build at all is still the absence above: NOT MEASURED, exit 3.
 *
 * `node bin/product-check.js --list-test-selection [--root DIR]` prints this
 * selection as JSON and exits before any check runs. It grades nothing; it is
 * the seam test/product-check-runs-everything-but-the-desks.test.js drives to
 * prove the selection in both directions (a planted red non-desk test turns
 * the command red; a red desk does not).
 */
export function deskGraderPaths(text) {
  return new Set(String(text ?? "").split("\n")
    .map((l) => l.replace(/\r$/, ""))
    .filter((l) => l !== "" && !l.startsWith("#")));
}

/** test/*.test.js, as `ls` prints them (relative, sorted). */
function listTestFiles(root) {
  let names;
  try { names = readdirSync(join(root, "test")); } catch { return []; }
  return names.filter((n) => n.endsWith(".test.js")).sort().map((n) => `test/${n}`);
}

/** The same test package.json `test:browser` uses: a line that imports the harness. */
export const importsBrowserHarness = (src) => /^import.*browser-harness/m.test(String(src));

/**
 * Can the harness launch a browser here, and WHICH build? Not a mirror of
 * test/browser-harness.js launchBrowser() but the same function:
 * launchChromium() from test/chromium-build.js, which both call — the pinned
 * build first, a named FALLBACK build by explicit executablePath when the
 * pinned one is absent. So "resolvable" means exactly "the suites would get a
 * browser", and `build` is the build they would get.
 */
async function probeBrowser(root) {
  if (!process.env.PLAYWRIGHT_BROWSERS_PATH && existsSync("/opt/pw-browsers")) {
    process.env.PLAYWRIGHT_BROWSERS_PATH = "/opt/pw-browsers";
  }
  process.env.PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = "1";
  let playwright;
  try {
    playwright = createRequire(join(root, "package.json"))(join(root, "node_modules/playwright"));
  } catch (e) {
    return { resolvable: false, reason: `playwright is not in node_modules (${String(e?.message || e).split("\n")[0]})`, build: null };
  }
  let launched;
  try {
    launched = await launchChromium(playwright, { root });
  } catch (e) {
    const first = String(e?.message || e).split("\n")[0];
    const build = e?.build ? { ...e.build, label: describeBuild(e.build) } : null;
    if (e?.absent || ABSENT_EXECUTABLE.test(first)) {
      return { resolvable: false, reason: `no browser binary the harness can launch — ${first}`, build };
    }
    return { resolvable: true, reason: `a browser binary is present but launch failed (${first}); the suites run and say so themselves`, build };
  }
  try { await launched.browser?.close?.(); } catch { /* closing a probe is not a verdict */ }
  const build = { ...launched.build, label: describeBuild(launched.build) };
  return { resolvable: true, reason: `chromium launched — ${build.label}`, build };
}

/**
 * Pure: every test file, minus the desks; browser suites run only when a
 * browser resolves, otherwise they are NOT MEASURED — never run, never passed.
 */
export function selectNodeSuites({ files, desks, browserSuites, browser }) {
  const run = [];
  const excludedDesks = [];
  const browserNotMeasured = [];
  for (const f of files) {
    if (desks.has(f)) excludedDesks.push(f);
    else if (browserSuites.has(f) && !browser.resolvable) browserNotMeasured.push(f);
    else run.push(f);
  }
  return { run, excludedDesks, browserNotMeasured, browserReason: browser.reason, browserBuild: browser.build ?? null };
}

/** The exact command the chain runs. Paths are quoted; an empty list runs nothing. */
export const nodeSuiteCommand = (run) =>
  (run.length ? `node --test ${run.map((f) => JSON.stringify(f)).join(" ")}` : "true");

async function testSelection(root) {
  const files = listTestFiles(root);
  let deskText = "";
  let deskListRead = true;
  try { deskText = readFileSync(join(root, "test", "desk-graders.txt"), "utf8"); } catch { deskListRead = false; }
  const browserSuites = new Set(files.filter((f) => {
    try { return importsBrowserHarness(readFileSync(join(root, f), "utf8")); } catch { return false; }
  }));
  const browser = browserSuites.size ? await probeBrowser(root) : { resolvable: true, reason: "no browser suites", build: null };
  const sel = selectNodeSuites({ files, desks: deskGraderPaths(deskText), browserSuites, browser });
  return { ...sel, deskListRead, command: nodeSuiteCommand(sel.run) };
}

if (process.argv.includes("--list-test-selection")) {
  const at = process.argv.indexOf("--root");
  const root = at > 0 && process.argv[at + 1] ? resolve(process.argv[at + 1]) : ROOT;
  console.log(JSON.stringify(await testSelection(root)));
  process.exit(0);
}

/*
 * ── A MISSING INPUT IS A FAILED CHECK, NOT A DEAD GRADER ───────────────────
 *
 * THE DEFECT (reproduced 2026-09-18, by moving one file aside and running this
 * gate). Line 417 was a top-level `await readFile(… EmployeeOffice.jsx …)`
 * with nothing around it. With that file absent the output was:
 *
 *     ✓ os-api startMachineMission
 *     Error: ENOENT: no such file or directory, open '…/EmployeeOffice.jsx'
 *         at async …/bin/product-check.js:417:19
 *
 * That is not a failed check. The PROCESS DIED. Every check after it — 41 of
 * the 120 this file declares, including the whole §38.1 price guard, the SPA
 * shell copy guard and the entire test chain — stopped being measured, and the
 * exit code said "failed" rather than "I graded 79 of 120 assertions". 36 of
 * this file's 37 top-level reads were unguarded the same way, so the gate was
 * one `rm` away from silently grading a fraction of what it claims while its
 * summary line still printed a whole-looking verdict.
 *
 * THE CHEAP WRONG FIX is a `.catch(() => "")`. It stops the crash and buys a
 * worse defect: every NEGATIVE assertion here ("the shell makes no overnight
 * claim", "the landing advertises no price figure") is SATISFIED by an empty
 * string, so deleting index.html would have turned those checks green. An
 * assertion you can satisfy by deleting a file is the shape this file's own
 * §38.1 comment was written to forbid.
 *
 * WHAT THIS DOES INSTEAD. `input()` returns an AbsentInput for a file it could
 * not read. AbsentInput answers every string operation the checks use, and the
 * moment a check TOUCHES one it poisons that check: whichever branch the
 * ternary lands on, ok() and bad() both convert it into NOT MEASURED, named.
 * So a missing file can neither crash the run nor satisfy an assertion — the
 * two ways this gate could lie about its own coverage.
 *
 * THREE STATES, NEVER TWO (the shape check-folder-docs.sh:14-21 requires):
 *
 *   ✓  measured, and it held
 *   ✗  measured, and it did not hold          — includes "INPUT MISSING: <path>"
 *   ?  NOT MEASURED — named, never silent, and it still fails the run closed
 *
 * The summary reports measured-of-declared, so a partial grading can never be
 * read as a whole one. And because an unforeseen crash would still skip that
 * summary, an exit hook says so when the summary was never reached.
 *
 * ONE DOOR, with one stated exception. All 37 content reads go through
 * input(). The exception is the `dist/<route>/index.html` loop below, which
 * keeps its existsSync form because its own failure text already names the
 * exact missing path and both of its assertions are positive-only — an empty
 * string cannot satisfy either, so it is not a second answer to the same
 * question (which is the defect at stwin/hooks/lib.mjs:2432). Any read whose
 * assertion is, or becomes, NEGATIVE must go through input(): a negated test
 * is precisely what an absent file passes.
 */
let pass = 0;
let fail = 0;
let unmeasured = 0;

/* Set by AbsentInput when a check reads a file that is not there. Consumed —
 * and cleared — by the very next ok()/bad(), which is the check that touched
 * it. Every poison site in this file sits inside the expression of the ternary
 * that immediately reports; input() refuses to stay quiet if one is ever left
 * hanging, because a stale poison would mislabel an unrelated check. */
let absentInput = null;

const ok = (l) => { if (absentInput) return notMeasured(l); pass++; console.log(`  ✓ ${l}`); };
const bad = (l) => { if (absentInput) return notMeasured(l); fail++; console.log(`  ✗ ${l}`); };
/* NOT MEASURED BECAUSE THE MACHINE HAS NO BROWSER — a different sentence from
 * an absent input. An absent input is a defect in the tree and fails the run
 * (exit 1). A missing browser binary is an absence on this machine: those
 * suites were not run, the run says so by name, and it exits 3 — neither the
 * 0 of PRODUCT READY nor the 1 of a failed check. */
let browserUnmeasured = 0;
/* Which chromium the browser suites ran on (PINNED or FALLBACK, with build
 * numbers) — repeated in the summary so the verdict line carries it. */
let browserBuildLine = null;
function browserNotMeasured(l, why) {
  browserUnmeasured++;
  console.log(`  ? ${l} — NOT MEASURED: ${why}`);
}
function notMeasured(l) {
  unmeasured++;
  console.log(`  ? ${l} — NOT MEASURED: its input ${absentInput} could not be read`);
  absentInput = null;
}

/* A stand-in for a file that is not there. It is deliberately NOT "" : it
 * answers every operation with the falsy/empty result AND records that it was
 * touched, so the assertion over it is reported unmeasured instead of being
 * graded against nothing. */
class AbsentInput {
  constructor(rel) { this.rel = rel; }
  touch() { absentInput = this.rel; return this; }
  includes() { this.touch(); return false; }
  match() { this.touch(); return null; }
  split() { this.touch(); return []; }
  toString() { this.touch(); return ""; }
  [Symbol.toPrimitive]() { this.touch(); return ""; }
}

/**
 * Read a file whose CONTENT the checks below assert over.
 *
 * Present  -> its text.
 * Absent   -> one named FAILED check ("INPUT MISSING: <path>"), the run
 *             CONTINUES, and every assertion that reads it is reported NOT
 *             MEASURED by name. Never a crash. Never a skip. Never a pass.
 */
async function input(rel) {
  if (absentInput) {
    /* Unreachable by design; if it ever fires, a poison was set that no check
     * reported, and some later check would have worn the wrong label. */
    console.log(`  ✗ HARNESS: a missing input (${absentInput}) was touched by no check — the labelling below cannot be trusted`);
    fail++;
    absentInput = null;
  }
  try {
    return await readFile(join(ROOT, rel), "utf8");
  } catch (e) {
    bad(`INPUT MISSING: ${rel} (${e.code || e.message}) — the checks that read it are NOT MEASURED`);
    return new AbsentInput(rel);
  }
}

/* A grader that dies mid-run must not be able to stay quiet about it. If the
 * summary at the bottom is never reached, this is the only thing that says how
 * much of the file actually ran. */
let reachedSummary = false;
process.on("exit", (code) => {
  if (reachedSummary) return;
  console.log(`\n  ✗ product-check DID NOT REACH ITS SUMMARY — it exited (code ${code}) after ${pass + fail} measured check(s).`);
  console.log(`    Everything after that point was NOT MEASURED. This is a HARNESS FAILURE, not a product verdict:`);
  console.log(`    a run that graded part of this file must never be read as a run that graded all of it.`);
});

console.log("\nproduct-check\n" + "=".repeat(40));

const pages = [
  "Login.jsx", "Magic.jsx", "Onboarding.jsx", "OnboardingSetup.jsx",
  "Dashboard.jsx", "Settings.jsx", "OS.jsx", "BillingSuccess.jsx", "GmailCallback.jsx", "GithubCallback.jsx", "Runtime.jsx", "ResetPassword.jsx",
];
const cleanRoutes = [
  "app", "login", "magic", "onboarding", "dashboard", "os",
  "settings", "billing-success", "reset-password", "gmail/callback", "github/callback",
];
const webJs = ["web/session.js", "web/api.js", "web/store.js", "web/shell.css", "web/connect.js"];
/* The base44 entity each Supabase table replaced — graded against the
 * migrations that create it, not the base44/entities JSON nobody serves. The
 * three entities with no table are in RETIRED_WITH_BASE44. */
const tables = [
  ["workspaces", "entity Workspace.json"],
  ["missions", "entity Mission.json"],
  ["repositories", "entity Repository.json"],
  ["connections", "entities GitConnection.json + MailConnection.json"],
];

existsSync(join(ROOT, "src", "main.jsx")) ? ok("src/main.jsx (React entry)") : bad("missing src/main.jsx");
existsSync(join(ROOT, "vite.config.js")) ? ok("vite.config.js") : bad("missing vite.config.js");
for (const p of pages) {
  existsSync(join(ROOT, "src", "pages", p)) ? ok(`page ${p}`) : bad(`missing src/pages/${p}`);
}

const STEALTH = process.env.STEALTH === "1" || existsSync(join(ROOT, ".stealth"));
/* ONE read of the shipped landing, for every check that asserts over it. It
 * used to be read three times, in three shapes, with three different answers
 * to "what if it is not there" — two lists (three, here) for one question. */
const distIndex = await input("dist/index.html");
if (STEALTH) {
  distIndex.includes("noindex") && !distIndex.includes("/assets/")
    ? ok("dist / is stealth placeholder (local .stealth — not a public landing)")
    : bad("stealth mode but dist index.html is not the stealth stub");
} else {
    // Until 2026-09-17 this demanded `wireLandingAuth` in the shipped landing —
    // the hook that fetched the abandoned plane's SDK from a CDN on every visit.
    // The v4 landing is identified by its headline and by carrying no SPA bundle;
    // the hook's ABSENCE is now part of what makes it the v4 landing.
    /The company\. Not the model/.test(distIndex) && !distIndex.includes("wireLandingAuth") && !distIndex.includes("/assets/")
      ? ok("dist / is v4 landing HTML (no SDK hook)")
      : bad("dist index.html is not the v4 landing, or the SDK hook came back");
}

for (const r of cleanRoutes) {
  const shell = existsSync(join(ROOT, "dist", r, "index.html"))
    ? await readFile(join(ROOT, "dist", r, "index.html"), "utf8")
    : "";
  if (STEALTH) {
    shell.includes("location.replace(\"/\")") && shell.includes("noindex")
      ? ok(`dist /${r} stealth-blocked`)
      : bad(`stealth missing block for /${r}`);
  } else {
    shell.includes("root") && shell.includes("assets/")
      ? ok(`dist /${r} (SPA shell)`)
      : bad(`missing SPA shell dist/${r}/index.html`);
  }
}

/*
 * THE BUILT BUNDLE, NOT THE SOURCE.
 *
 * On 2026-08-16 an audit found the local demo cast — "Sarah", "Senior Backend
 * Engineer" — inside dist/assets/index-*.js on a build that is supposed to
 * contain no fabricated staff at all. `src/lib/dev-bypass.js` is the structural
 * fix (production pages import the gate alone, so Rollup never pulls
 * dev-client.js's cast into a production entry), and it holds. But NOTHING
 * tested the artifact: the checks above read dist/index.html and the SPA shells
 * and never open dist/assets/*.js, so the leak was caught by a human reading a
 * minified file, and the next one would be too.
 *
 * The markers below are chosen to be unambiguous. Role titles alone are NOT
 * usable — "Creative Director", "Chief of Staff", "SEO Specialist" all appear
 * legitimately in base44/shared/formation-recommend.js, and "Northstar Labs" is
 * the Onboarding company-name placeholder. What cannot appear in a production
 * bundle is a demo PERSON, the demo store's key, or the exact string the audit
 * found. `test/a-built-bundle-carries-no-demo-cast.test.js` holds this list
 * against src/lib/dev-client.js and src/lib/dev-state.js so it cannot rot.
 */
const DEMO_ARTIFACT_MARKERS = Object.freeze([
  { label: "demo cast role", re: /Senior Backend Engineer/ },
  { label: "demo cast name Sarah", re: /\bSarah\b/ },
  { label: "demo cast name Blake", re: /\bBlake\b/ },
  { label: "demo cast name Maya", re: /\bMaya\b/ },
  { label: "demo cast name Quinn", re: /\bQuinn\b/ },
  { label: "demo store key", re: /stwin_dev_state_v1/ },
  { label: "demo workspace Brightwell", re: /\bBrightwell\b/ },
  { label: "demo workspace Ashgrove", re: /\bAshgrove\b/ },
]);

const assetsDir = join(ROOT, "dist", "assets");
const bundleFiles = existsSync(assetsDir)
  ? (await readdir(assetsDir)).filter((f) => f.endsWith(".js")).sort()
  : [];
if (!bundleFiles.length) {
  bad("no dist/assets/*.js to scan — the built bundle is unguarded (run npm run build)");
} else {
  const leaks = [];
  for (const file of bundleFiles) {
    const code = await input(`dist/assets/${file}`);
    for (const marker of DEMO_ARTIFACT_MARKERS) {
      if (marker.re.test(code)) leaks.push(`dist/assets/${file} contains ${marker.label} (${marker.re.source})`);
    }
  }
  if (leaks.length) {
    bad(`DEMO CAST LEAKED INTO THE BUILT BUNDLE (${leaks.length} hit(s)) — this ships fabricated staff to strangers`);
    for (const leak of leaks) console.log(`      → ${leak}`);
  } else {
    ok(`built bundle carries no demo cast / dev store (${bundleFiles.length} file(s) scanned)`);
  }
}

const sessionJs = await input("web/session.js");
sessionJs.includes("/login?next=") && !sessionJs.includes("login.html")
  ? ok("session uses clean /login path")
  : bad("session still links to login.html");
sessionJs.includes("bindSessionUser") && sessionJs.includes("stwin_session_email") && sessionJs.includes("goAfterAuth")
  ? ok("session binds workspace to user email + hard auth redirect")
  : bad("session missing per-user workspace binding");

/* RESHAPED 2026-09-17. This check used to assert that web/connect.js pointed
 * auth at app.base44.com via `appBaseUrl` — the property of a plane the product
 * has left. Decision #3 (docs/open/DECISIONS-2026-09-06.md) closed the other
 * way: the static site's connect() is refused and loads nothing. The check now
 * guards THAT, in the file that ships it and in the built landing, so a future
 * "helpful" re-import of the SDK goes red here. */
const connectJs = await input("web/connect.js");
!/esm\.sh|import\(/.test(connectJs) && /refused:/.test(connectJs)
  ? ok("web/connect.js loads no SDK and refuses with a named reason")
  : bad("web/connect.js reaches for a CDN again — the Base44 plane is superseded");
/* Reuses the single `distIndex` read. The explicit "dist/index.html missing"
 * branch is gone because input() now says exactly that, once, for all four
 * checks — and, unlike the branch, it cannot be confused with an empty file. */
!/esm\.sh|base44|web\/session\.js/i.test(distIndex)
  ? ok("built landing carries no esm.sh / base44 / session.js reference")
  : bad("built landing still names esm.sh, base44 or web/session.js — a third-party request on every visit");

const loginJsx = await input("src/pages/Login.jsx");
loginJsx.includes("Email me a magic link") && loginJsx.includes("auth-link") && !loginJsx.includes("resetPasswordRequest")
  ? ok("login offers magic link via auth-link backend")
  : bad("login missing auth-link magic flow");
loginJsx.includes("loginWithProvider") && loginJsx.includes("loginViaEmailPassword") && loginJsx.includes("goAfterAuth")
  ? ok("login has Google + password + hard redirect")
  : bad("login missing Google/password persistence path");

/*
 * ── THE SERVER CHECKS GRADE THE PLANE THAT SHIPS (2026-10-01) ─────────────
 *
 * Every server-behaviour check below used to read base44/ — 18 reads, 0 of
 * supabase/. The live plane has been Supabase since 2026-08-22, and
 * base44/functions/workspace/entry.js was last touched 2026-08-16. Measured in
 * a scratch clone: deleting ALL of supabase/functions/workspace and
 * supabase/functions/_shared (86 files) moved no line of this gate — 99 pass,
 * 18 fail before and after. "✓ workspace hire auto-dispatch + billing release
 * + idempotency" was a sentence about code nobody runs, and it could not go
 * red because of a regression in the code that is deployed.
 *
 * Each check now reads the Supabase file that carries the property, by the
 * names that code uses. Where the deployed plane has NO counterpart, the check
 * is retired by name in RETIRED_WITH_BASE44 below and printed as retired every
 * run — not graded against a plane that serves nothing.
 * test/product-check-grades-the-plane-that-ships.test.js deletes each Supabase
 * file named here from a mirror and requires every check that claims it to
 * stop printing ✓.
 */
const RETIRED_WITH_BASE44 = Object.freeze([
  ["auth-link sends branded mail, mints a session, emails /magic, consumes once",
    "there is no auth-link function on Supabase; Supabase Auth sends and consumes the link (src/lib/supabase-os-client.js: signInWithOtp)"],
  ["chat billing reserve + release + mission router",
    "no chat function is deployed (supabase/functions has no chat/; package.json deploy:supabase does not ship one)"],
  ["functions auth-link, chat, gmail-oauth, github-oauth",
    "base44 function directories; none is in package.json deploy:supabase (GitHub OAuth is a workspace action, graded below; gmail-oauth has no deployed counterpart)"],
  ["workspace route_mission",
    "the Supabase workspace has no route_mission action"],
  ["advance: contract-less grace, CLI skip, 2-minute lease TTL, workspace diversify, holder-only lease clear",
    "Supabase runs no cloud executor; `advance` plans objectives, and the mission lease lives in the claim seam (graded below via _shared/claim.ts + report)"],
  ["OS load probes stale ACL before full heal; hire Checkpoint ACL heal; checkpoint stamps acl_epoch",
    "entity ACL epochs were a base44 mechanism; Supabase isolates by RLS, and no checkpoint function is deployed"],
  ["OS brief labels graph token savings as an estimate",
    "the Supabase brief (_shared/os-brief-edge.ts) reports no graph token savings at all"],
  ["mission-router shared module (buildMissionRoute / resolveVerifier)",
    "no mission router exists on Supabase; the done-when bar is doneWhenGate in the workspace"],
  ["internalAuthorized fails closed (ALLOW_OPEN_INTERNAL)",
    "Supabase has no internal-secret door (ALLOW_OPEN_INTERNAL appears nowhere under supabase/functions)"],
  ["founder orchestrator chain (spawnFounderChain)",
    "no founder chain is spawned server-side on Supabase; the founder approval gate is graded below via _shared/judgment.ts"],
  ["github-webhook function + shared verify/dispatch",
    "no GitHub webhook receiver is deployed on Supabase"],
  ["entities MagicLink.json, CustomerCase.json, CaseMessage.json",
    "no Supabase table carries them (magic links are Supabase Auth's; no customer-case table is migrated)"],
]);
console.log("  retired with the base44 plane — not checks: no deployed code carries these properties");
for (const [what, why] of RETIRED_WITH_BASE44) console.log(`    – ${what}: ${why}`);
/** The import clause an edge source must contain to use `_shared/<mod>`, built
 *  by concatenation: written as one literal it reads as an import FROM bin/ to
 *  test/every-import-resolves.test.js, which then reports it as unresolvable. */
const sharedFrom = (mod) => "from " + '"../_shared/' + mod + '"';


const wsFn = await input("supabase/functions/workspace/index.ts");
const signupGate = await input("supabase/functions/_shared/signup-gate.ts");
const inviteRedirectTs = await input("supabase/functions/_shared/invite-redirect.ts");
wsFn.includes('action === "signup_status"') && wsFn.includes("isInviteOnly()")
  && wsFn.includes(sharedFrom("signup-gate.ts")) && signupGate.includes("export function isInviteOnly")
  && wsFn.includes(sharedFrom("invite-redirect.ts")) && wsFn.includes("inviteRedirect(body.redirect_to")
  && inviteRedirectTs.includes("export function inviteRedirect") && inviteRedirectTs.includes('"redirect_not_allowed"')
  ? ok("sign-in plane: invite-only signup_status + invite redirect pinned to the site origin")
  : bad("workspace lost signup_status / isInviteOnly, or an invite redirect is no longer pinned to the site origin");

const magicJsx = await input("src/pages/Magic.jsx");
magicJsx.includes('action: "consume"') && magicJsx.includes("Continue to SessionTwin")
  ? ok("Magic page confirms before consume (scanner-safe)")
  : bad("Magic page auto-consumes or missing confirm");

for (const f of webJs) existsSync(join(ROOT, f)) ? ok(f) : bad(`missing ${f}`);
const migrationsDir = join(ROOT, "supabase", "migrations");
const migrationReads = [];
if (!existsSync(migrationsDir)) {
  bad("INPUT MISSING: supabase/migrations — no table below can be graded");
} else {
  for (const f of (await readdir(migrationsDir)).filter((n) => n.endsWith(".sql")).sort()) {
    migrationReads.push(await input(`supabase/migrations/${f}`));
  }
}
/* A function, like landing() below: every check joins every read, so an
 * unreadable migration poisons each check over the set, not only the first. */
const migrations = () => migrationReads.join("\n");
for (const [t, was] of tables) {
  new RegExp(`create table (if not exists )?public\\.${t}\\b`, "i").test(migrations())
    ? ok(`table public.${t} (was ${was})`)
    : bad(`no migration creates public.${t} (was ${was})`);
}
/* The functions that ship are the ones the deploy script deploys — one list,
 * read from where the deploy reads it, so this cannot grade a function that is
 * never deployed (it used to grade base44's chat, auth-link, gmail-oauth). */
const pkg = await input("package.json");
const deployed = ((pkg.match(/"deploy:supabase":\s*"supabase functions deploy ([^"]+?) --no-verify-jwt"/) || [, ""])[1])
  .split(/\s+/).filter(Boolean);
deployed.length
  ? ok(`package.json deploy:supabase names ${deployed.length} function(s)`)
  : bad("package.json deploy:supabase names no functions — the deployed plane cannot be graded");
for (const fn of deployed) {
  existsSync(join(ROOT, "supabase", "functions", fn, "index.ts")) ? ok(`function ${fn}`) : bad(`missing function ${fn} (supabase/functions/${fn}/index.ts)`);
}

const legacyLanding = await input("legacy/html/index.landing.html");
/* A FUNCTION, not a joined string. Joined once, a missing half would poison
 * only the FIRST check over the pair, and the second would then be graded
 * against the surviving half alone — "landing has v4 hero" printing ✓ because
 * the legacy source still has it while the shipped artifact is gone. Coercing
 * per check means every check over the pair touches both files. */
const landing = () => `${legacyLanding}\n${distIndex}`;
landing().includes("/login") || landing().includes("login.html")
  ? ok("landing CTAs → login")
  : bad("landing missing login CTA");
/Bring Claude/.test(landing()) && /The company\. Not the model/.test(landing())
  ? ok("landing has v4 hero + company sentence")
  : bad("landing missing v4 hero / company sentence");
existsSync(join(ROOT, "legacy", "html", "index.landing.html"))
  ? ok("legacy original landing source present")
  : bad("missing legacy/html/index.landing.html");

/* `wsFn` is the one read of supabase/functions/workspace/index.ts (above, beside
 * the sign-in check). Each check also reads the _shared module it names, so
 * deleting that module is a change this gate sees. */
const githubOAuthTs = await input("supabase/functions/_shared/github-oauth-edge.ts");
const connHealthTs = await input("supabase/functions/_shared/connection-health-edge.ts");
wsFn.includes('action === "github_oauth_start"') && wsFn.includes('action === "register_repo"')
  && wsFn.includes('action === "list_repos"') && wsFn.includes('action === "connection_health"')
  && wsFn.includes(sharedFrom("github-oauth-edge.ts")) && githubOAuthTs.includes("export async function exchangeGithubCode")
  && wsFn.includes(sharedFrom("connection-health-edge.ts")) && wsFn.includes("buildSupabaseWorkspaceHealth(")
  && connHealthTs.includes("export function buildSupabaseWorkspaceHealth")
  ? ok("workspace GitHub OAuth + register_repo + list_repos + connection_health")
  : bad("workspace missing GitHub OAuth / register_repo / list_repos / connection_health");

/* Hire on Supabase: the first-work decision is resolveHireFirstWork, the run
 * is reserved and handed back by withReservedRun (released in `finally` unless
 * the mission row exists and run.spend() kept it), and a retried hire finds
 * its first mission by the dedupe key instead of queuing a second. */
const reservedRunTs = await input("supabase/functions/_shared/reserved-run.ts");
const hireFirstWorkTs = await input("supabase/functions/_shared/hire-first-work-edge.ts");
const osSnapshotTs = await input("supabase/functions/_shared/os-snapshot.ts");
wsFn.includes('action === "hire_agent"')
  && wsFn.includes(sharedFrom("hire-first-work-edge.ts")) && wsFn.includes("resolveHireFirstWork({")
  && hireFirstWorkTs.includes("export function resolveHireFirstWork")
  && wsFn.includes(sharedFrom("reserved-run.ts")) && wsFn.includes("withReservedRun(sr, workspaceId, `${action}.first_work`")
  && reservedRunTs.includes("export async function withReservedRun") && /finally\s*\{\s*if \(!spent\) await releaseReservedRun/.test(reservedRunTs)
  && wsFn.includes("`hire:${agent.id}:first`") && wsFn.includes("idempotent: true")
  && wsFn.includes("isUniqueDedupeViolation(insErr)") && osSnapshotTs.includes("export function isUniqueDedupeViolation")
  ? ok("workspace hire first-work dispatch + reserved-run release + dedupe idempotency")
  : bad("workspace hire path missing first-work dispatch / reserved-run release / dedupe idempotency");

/* One loader of company state, shared — and a guard that nobody re-inlines a
 * second copy into the workspace that could drift from it. */
wsFn.includes(sharedFrom("os-snapshot.ts"))
  && osSnapshotTs.includes("export function publicWorkspaceRow") && osSnapshotTs.includes("export function briefStatsFromMissions")
  && wsFn.includes("publicWorkspaceRow(row)") && wsFn.includes("briefStatsFromMissions(missions)")
  && !/function (publicWorkspaceRow|briefStatsFromMissions)\s*\(/.test(wsFn)
  ? ok("workspace reads company state through _shared/os-snapshot.ts")
  : bad("workspace has its own company-state shaping again, or _shared/os-snapshot.ts lost publicWorkspaceRow / briefStatsFromMissions");

const settingsJsx = await input("src/pages/Settings.jsx");
settingsJsx.includes("connect_github") && settingsJsx.includes("register_repo")
  && settingsJsx.includes("connect_gmail")
  && settingsJsx.includes("github-oauth")
  && settingsJsx.includes("gmail-oauth")
  && settingsJsx.includes("MachineToolConnectors")
  && settingsJsx.includes("connection_health")
  && (settingsJsx.includes("ConnectionChecklist") || existsSync(join(ROOT, "src", "components", "ConnectionChecklist.jsx")))
  ? ok("settings OAuth + local BYOK tool connectors + health panel")
  : bad("settings missing OAuth / MachineToolConnectors / health UI");

existsSync(join(ROOT, "src", "components", "MachineToolConnectors.jsx"))
  ? ok("MachineToolConnectors component")
  : bad("missing MachineToolConnectors.jsx");
/* The catalog MachineToolConnectors imports (src/lib/machine-tools.js); the
 * base44/shared copy this used to check is imported by nothing that ships. */
existsSync(join(ROOT, "src", "lib", "machine-tools.js"))
  ? ok("machine-tools shared catalog")
  : bad("missing src/lib/machine-tools.js");

const onboardSetupJsx = await input("src/pages/OnboardingSetup.jsx");
onboardSetupJsx.includes("github-oauth") && onboardSetupJsx.includes("gmail-oauth")
  ? ok("onboarding setup uses OAuth for GitHub + Gmail")
  : bad("OnboardingSetup missing github-oauth / gmail-oauth");

existsSync(join(ROOT, "src", "components", "CompanySwitcher.jsx"))
  ? ok("CompanySwitcher component")
  : bad("missing CompanySwitcher.jsx");
existsSync(join(ROOT, "src", "components", "ConnectionChecklist.jsx"))
  ? ok("ConnectionChecklist component")
  : bad("missing ConnectionChecklist.jsx");
existsSync(join(ROOT, "src", "lib", "dev-state.js"))
  ? ok("dev-state module for local preview")
  : bad("missing dev-state.js");

const devState = await input("src/lib/dev-state.js");
devState.includes("createWorkspace") && devState.includes("createCliToken") && devState.includes("connectGithub")
  ? ok("dev-state supports create + connector mutators")
  : bad("dev-state missing create / connector mutators");
/*
 * Invite copy must report what actually happened — 2026-08-22.
 *
 * This used to require the literal "No email is sent", which was true while the
 * plane had no `invite` handler at all (the button 400'd). It now calls
 * `auth.admin.inviteUserByEmail`, so an email IS sent when the address has no
 * account — and pinning the old sentence would have forced the UI back to a
 * claim that had become false. The rule the gate is actually protecting is
 * "never assert a send that may not have happened", so it now checks that the
 * screen renders the SERVER's own outcome sentence instead of hardcoding
 * either answer.
 */
settingsJsx.includes("Add teammate")
  && settingsJsx.includes("{inviteOk}")
  && settingsJsx.includes("res?.note")
  && !settingsJsx.includes("No email is sent")
  ? ok("settings invite copy reports the server's own outcome, not a fixed claim")
  : bad("settings invite copy asserts an email outcome instead of reporting the server's");
const stripeCheckoutTs = await input("supabase/functions/_shared/stripe-checkout.ts");
stripeCheckoutTs.includes('{ name: "HMAC", hash: "SHA-256" }') && stripeCheckoutTs.includes('licenseSecret: "LICENSE_SIGNING_SECRET"')
  && stripeCheckoutTs.includes("export async function checkLicenseKey")
  ? ok("license keys are HMAC (not public checksum)")
  : bad("license still forgeable (_shared/stripe-checkout.ts lost the HMAC key check)");
const billingTs = await input("supabase/functions/billing/index.ts");
billingTs.includes('action === "create_checkout" || action === "confirm_checkout"')
  && billingTs.includes(sharedFrom("stripe-checkout.ts"))
  ? ok("stripe checkout flow")
  : bad("billing missing stripe actions");
existsSync(join(ROOT, "supabase/functions/stripe-webhook/index.ts")) ? ok("stripe-webhook function") : bad("missing supabase/functions/stripe-webhook");
existsSync(join(ROOT, "supabase/functions/health/index.ts")) ? ok("health function") : bad("missing supabase/functions/health");
existsSync(join(ROOT, "supabase/functions/_shared/connection-health-edge.ts")) ? ok("connection-health shared module") : bad("missing _shared/connection-health-edge.ts");
/* These two stay on base44/shared because the SPA imports them (isFounderInstruct,
 * ANSWERED_BY_HUMAN) — they ship in the bundle, so their existence is real. */
existsSync(join(ROOT, "base44/shared/founder-orchestrator.js")) ? ok("founder-orchestrator shared module") : bad("missing founder-orchestrator.js");
existsSync(join(ROOT, "base44/shared/customer-ops.js")) ? ok("customer-ops shared module") : bad("missing customer-ops.js");
existsSync(join(ROOT, "src/components/CustomerOpsPanel.jsx")) ? ok("CustomerOpsPanel component") : bad("missing CustomerOpsPanel");

/* The payment/judgment gate that decides what wakes them, where it runs: one
 * definition in _shared/judgment.ts, used by the workspace and by notify, and
 * failing toward waking them when an approval's kind is unknown. */
const judgmentTs = await input("supabase/functions/_shared/judgment.ts");
const notifyTs = await input("supabase/functions/notify/index.ts");
judgmentTs.includes('FOUNDER_BLOCKING_APPROVAL_KINDS = Object.freeze(["payment", "judgment"])')
  && /export function isFounderBlockingApproval[\s\S]*?\/\/ Missing or unknown kind[^\n]*\n\s*return true;/.test(judgmentTs)
  && wsFn.includes(sharedFrom("judgment.ts")) && wsFn.includes("isFounderBlockingApproval")
  && notifyTs.includes('import { isFounderBlockingApproval } ' + sharedFrom("judgment.ts"))
  ? ok("founder-blocking approval gate (payment + judgment, unknown kind blocks) shared by workspace + notify")
  : bad("founder-blocking approval gate missing, fails open on an unknown kind, or workspace/notify stopped sharing it");

const chatCore = await input("src/components/FounderChatCore.jsx");
chatCore.includes("fetchFounderInstruct") && chatCore.includes("INSTRUCT_CHIPS")
  ? ok("Founder Chat instruct mode")
  : bad("FounderChatCore missing instruct mode");


const storeJs = await input("web/store.js");
const runtime = await input("src/pages/Runtime.jsx");
storeJs.includes("fnBody") ? ok("store unwraps SDK envelope") : bad("store missing fnBody");
runtime.includes("ensureWorkspace") && storeJs.includes("resume")
  ? ok("runtime auth + resume wired")
  : bad("runtime missing workspace/resume");
/morning/.test(runtime) && /your repo/.test(runtime) && /create_cli_token/.test(runtime)
  ? ok("app centers morning CLI on a real repo")
  : bad("app still sells cloud chat as the product without a repo");
runtime.includes('mode === "gate"') && runtime.includes("bindSessionUser")
  ? ok("app auth gate + per-user session bind")
  : bad("app missing auth gate / session bind");
storeJs.includes("payload.repo") && storeJs.includes("payload.path")
  ? ok("store can start cloud missions with repo+path")
  : bad("store cannot attach a GitHub repo to chat");
!/Fix the tax rounding bug/.test(runtime)
  ? ok("app removed fake repo starters without repo/path")
  : bad("app still offers fake 'fix my codebase' starters");

/* The machine-queue seam on Supabase: the queue is CLI missions only, a run is
 * reserved through reserve_mission_run, a claim stores only the DIGEST of the
 * token it mints, release hands the lease back only to that digest's holder,
 * and no mission leaves this function carrying its lease_holder. */
const reportTs = await input("supabase/functions/report/index.ts");
const claimTs = await input("supabase/functions/_shared/claim.ts");
reportTs.includes('.eq("source", "cli")') && reportTs.includes('sr.rpc("reserve_mission_run"')
  && reportTs.includes('action === "status"') && reportTs.includes('action === "pending"')
  && reportTs.includes('action === "claim"') && reportTs.includes('action === "release"') && reportTs.includes('action === "close"')
  && reportTs.includes(sharedFrom("claim.ts"))
  && reportTs.includes("mintClaimToken(") && reportTs.includes("digestClaimToken(") && reportTs.includes("claimTokenMatchesStored(")
  && reportTs.includes("lease_holder: holderDigest")
  && reportTs.includes('sr.rpc("release_mission_lease"') && reportTs.includes("p_lease_digest: digest")
  && reportTs.includes("mission: publicMission(claimed)")
  && /export function publicMission[\s\S]*?lease_holder: _lh/.test(claimTs)
  && !/lease_holder:\s*mission\.lease_holder/.test(reportTs)
  && !/lease_holder:\s*claimToken\b/.test(reportTs)
  ? ok("report claim seam: CLI-only queue, digest lease, claim-token release, reserve, no lease leak")
  : bad("report missing claim harden (CLI-only queue / digest lease / claim-token release / reserve / no lease leak)");
const morningCloud = await input("packages/morning/lib/cloud.js");
const morningLic = await input("packages/morning/lib/license.js");
morningCloud.includes("refreshCloudPlan") && morningLic.includes("cloudProActive")
  && morningCloud.includes("cloudClaim") && morningCloud.includes("cloudPending")
  && morningCloud.includes("cloudRelease")
  ? ok("morning unifies Pro + machine claim/release client")
  : bad("morning missing cloud Pro unify or cloudClaim/cloudRelease");
const morningWatch = await input("packages/morning/lib/watch.js");
const morningBin = await input("packages/morning/bin/morning.js");
morningWatch.includes("watchOnce") && morningWatch.includes("releaseClaim") && morningWatch.includes("acquireWatchLock")
  && morningBin.includes('cmd === "watch"')
  ? ok("morning watch claims OS Start with release + lock")
  : bad("morning missing watch harden (release/lock)");
const morningRun = await input("packages/morning/lib/run.js");
morningRun.includes("resolveRepoIdentity") && morningRun.includes("claimedMissionId")
  && morningRun.includes("claimed incomplete")
  ? ok("morning run binds claimed cloud missions safely")
  : bad("morning still basename-only or unsafe claimed flush");
/* `claimTs` is read once, above, beside the report seam. The lease expiry is
 * what lets a mission held by a killed worker be claimed again — the property
 * the base44 advance's 2-minute LEASE_MS stood for, on the plane that runs. */
claimTs.includes("export function isClaimableByMachine") && claimTs.includes("export function normalizeRepoId")
  && claimTs.includes("export function repoMatchesMission") && claimTs.includes("MACHINE_QUEUE_KIND")
  && /export const MACHINE_CLAIM_TTL_MS = \d/.test(claimTs) && /export function leaseIsActive\([\s\S]*?ttlMs = MACHINE_CLAIM_TTL_MS/.test(claimTs)
  ? ok("machine-claim helpers restrict queue + exact repo + expire a dead worker's lease")
  : bad("machine-claim missing machine_queue / exact repo match / lease expiry");
/* The /os Start door, its block only: the done-when gate before any write, a
 * reserved run, and a CLI mission on the machine queue. */
const startBlock = (wsFn.match(/if \(action === "start_machine_mission"\) \{([\s\S]*?)if \(action === "start_fleet_mission"\)/) || [, ""])[1];
startBlock.includes("doneWhenGate(body.done_when)") && startBlock.includes('sr.rpc("reserve_mission_run"')
  && startBlock.includes('source: "cli"') && startBlock.includes("kind: MACHINE_QUEUE_KIND")
  ? ok("workspace start_machine_mission for /os Start")
  : bad("workspace missing start_machine_mission (done-when gate / reserve / machine-queue CLI mission)");
const osApi = await input("src/lib/os-api.js");
osApi.includes("startMachineMission")
  ? ok("os-api startMachineMission")
  : bad("os-api missing startMachineMission");

/*
 * THIS CHECK GRADED A FICTION, and replacing it is what unblocks a deletion
 * (ruled 2026-09-18).
 *
 * It read src/components/os/EmployeeOffice.jsx and asserted a "Start →" CTA
 * existed in it. Measured: that component has ZERO importers anywhere in src/
 * — `grep -rn EmployeeOffice src/` returns its own export line and one stale
 * comment in src/lib/departments.js — and its own header says so at line 4:
 * "Not mounted by OS.runtime.jsx (EmployeeDetailView is the live path)". The
 * string "Start →" appears in that file and NOWHERE else in src/. So the gate
 * asserted that a button exists on a screen no user can reach; it stayed green
 * while the reachable Start button could have been deleted; and it was the one
 * line that would have gone red if anybody tried to delete the dead file.
 * test/d55-kill-unused-surfaces.test.js and test/hub-trust-wave1.test.js
 * already name that path as an unused surface.
 *
 * The replacement is STRICTLY STRONGER, not a retirement. Same claim, held
 * against the surface that actually ships it, PLUS the reachability the old
 * check never asked for: the view must carry the CTA, and OS.runtime.jsx must
 * both mount that view and hand it a handler that reaches startMachineMission.
 * Deleting EmployeeOffice.jsx is now a change this gate has no opinion about,
 * which is the correct opinion about a file nothing renders.
 */
const osRuntime = await input("src/pages/OS.runtime.jsx");
const empDetail = await input("src/components/os/views/EmployeeDetailView.jsx");
empDetail.includes("onStartMachine")
  && /"Start"|Queue on machine/.test(empDetail)
  && osRuntime.includes("components/os/views/EmployeeDetailView.jsx")
  && osRuntime.includes("onStartMachine={handleStartMachine}")
  && osRuntime.includes("startMachineMission")
  ? ok("Start-on-machine CTA lives in the view OS.runtime.jsx mounts, wired to startMachineMission")
  : bad("Start-on-machine CTA missing from EmployeeDetailView, or OS.runtime.jsx no longer mounts/wires it");

!/Models bill to your Anthropic account · we verify the work/.test(loginJsx)
  && !/our models/.test(loginJsx)
  && !/cloud witness/.test(loginJsx)
  && !/Overnight on your machine/.test(loginJsx)
  ? ok("login copy does not falsely claim cloud BYOK or overnight")
  : bad("login still claims cloud BYOK, our models, or overnight");

/*
 * The same claims, in the file that actually ships them.
 *
 * The check above read Login.jsx only. `index.html` is the Vite template that
 * becomes EVERY SPA shell, and on 2026-08-16 it was measured live at
 * https://sessiontwin.ai/login/ carrying "Overnight on your machine: morning
 * CLI on your Claude" — while this check was green. Guarding the component and
 * not the shell is how a banned claim reached production unnoticed.
 */
const shellHtml = await input("index.html");
!/Overnight on your machine/i.test(shellHtml)
  && !/our models/i.test(shellHtml)
  && !/cloud witness/i.test(shellHtml)
  && !/close your laptop/i.test(shellHtml)
  && !/morning CLI/i.test(shellHtml)
  ? ok("SPA shell meta makes no overnight / walk-away claim")
  : bad("index.html (every SPA shell) still claims overnight, our models, or close-your-laptop");

/*
 * §38.1 — no surface advertises a price we do not charge.
 *
 * Until 2026-09-17 the landing carried "$29" in its nav and "The office is $29."
 * as a headline, while the checkout reads its amount from Stripe at runtime and
 * production Stripe is unconfigured. The law prescribes the anchor sentence
 * with no figure. Guarded in the source AND in the shipped artifact, because
 * guarding the component and not the shell is how a banned claim reached
 * production unnoticed (see the index.html guard above).
 */
const priceFigure = /\$\s?\d|\d+\s?(?:USD|usd|dollars)\b|\/mo\b/;
const landingSrc = await input("public/clearline-landing-v4.html");
/* A MISSING ARTIFACT IS NOT A CLEAN ARTIFACT (found by review, 2026-09-17).
 * This fell back to the SOURCE when dist/index.html was absent, so the
 * artifact half of the check evaluated the source twice and still printed ok —
 * an assertion satisfiable by deleting a file, which is precisely the shape
 * the comment above exists to prevent. The shell is either read or the check
 * says it could not look. */
/* `distIndex` is the one read of dist/index.html (top of this file). When it is
 * absent it is an AbsentInput, so `priceFigure.test` on it does not answer
 * "clean" — it marks this check NOT MEASURED, which is exactly the property
 * the paragraph above demands, and is why the explicit existsSync branch that
 * used to live here is gone rather than duplicated. */
!priceFigure.test(landingSrc) && !priceFigure.test(distIndex)
  ? ok("landing advertises no price figure (§38.1), in the source AND in the shipped artifact")
  : bad("landing advertises a price figure the code does not charge (§38.1 — production Stripe is unconfigured)");
/The user pays for the workers already\. This is the company they work in\./.test(landingSrc)
  ? ok("landing carries the §38.1 anchor sentence")
  : bad("landing lost the §38.1 anchor sentence");

/* `pkg` is read once, above, beside the deployed-function list. */
pkg.includes("vite") && pkg.includes("react")
  ? ok("package.json has Vite + React")
  : bad("missing Vite/React dependencies");

const appJsx = await input("src/App.jsx");
appJsx.includes("HardNav") && appJsx.includes("GmailCallback")
  && appJsx.includes("GithubCallback") && appJsx.includes("/github/callback")
  && appJsx.includes('path="/app"') && appJsx.includes('path="/dashboard"')
  && appJsx.includes("LegacyToOs")
  ? ok("App.jsx hard-redirects /app and /dashboard to /os")
  : bad("App.jsx missing HardNav, LegacyToOs, GmailCallback, or GithubCallback");
const osJsx = await input("src/pages/OS.jsx");
/* osRuntime is read once, above, beside the Start-CTA reachability check. */
/* THE ROOMS THAT MUST DRAW, not the chips that happen to point at them.
 *
 * This asked for `id: "overview"` in the nav model, and the soft look removed
 * that chip on purpose — Brief is the one floor, and a second dashboard door
 * beside it was the two-doors-one-template complaint in miniature. So the gate
 * had been red on every tree since, for a change that was correct, while
 * saying "still iframe HTML or missing approved IA", which was true of
 * nothing. `overview` is still a section and every old deep link reaches it;
 * what the gate should require is that each room RENDERS, which is the claim
 * "cursor-grade shell, not an HTML iframe" actually rests on. RENDERED_SECTIONS
 * is the list the shell itself uses to decide whether anything will appear. */
/* The Set's own body, not "somewhere after the word RENDERED_SECTIONS": a
 * scan that runs to the end of the file would find any of these ids in an
 * unrelated switch branch and call the room present. (`\b"` does not work
 * either — there is no word boundary between a space and a quote, which is
 * how the first version of this line answered false for every room.) */
const renderedSectionsBody = (osRuntime.match(/const RENDERED_SECTIONS = new Set\(\[([\s\S]*?)\]\)/) || [, ""])[1];
const rendersRoom = (id) => new RegExp(`"${id}"`).test(renderedSectionsBody);
osJsx.includes("OS.runtime.jsx") && !osJsx.includes("VISION_OS_URL")
  && ["brief", "overview", "missions", "decisions", "memory"].every(rendersRoom)
  && osRuntime.includes("MissionsView") && osRuntime.includes("os-cursor.css")
  && appJsx.includes('Navigate to="/os"')
  ? ok("Company OS /os is React cursor-grade shell (not HTML iframe), and every room in the approved IA renders")
  : bad("Company OS still iframe HTML, or a room in the approved IA no longer renders");

console.log("\n  running unit + harness tests…");
try {
  // Deno often lives in Homebrew / ~/.deno but not in a minimal PATH (CI agents,
  // Cursor sandboxes). Resolve it explicitly so "deno not found" is not reported
  // as a product failure.
  const deno = (() => {
    try {
      return execSync("command -v deno", { encoding: "utf8", shell: "/bin/bash" }).trim();
    } catch {
      for (const p of ["/opt/homebrew/bin/deno", "/usr/local/bin/deno",
                       `${process.env.HOME || ""}/.deno/bin/deno`]) {
        if (p && existsSync(p)) return p;
      }
      return null;
    }
  })();
  if (!deno) {
    bad("deno not found on PATH (install Deno to run harnesses)");
  } else {
    // THIS GATE HAD NEVER ONCE BEEN ABLE TO PASS (found and measured 2026-08-30).
    //
    // The chain used to run through one `execSync(..., {stdio:"pipe"})` with
    // node's DEFAULT maxBuffer of 1 MiB. Isolated measurement of that exact
    // call, this machine, nothing else running:
    //
    //   default maxBuffer -> throws code=ENOBUFS signal=SIGTERM,
    //                        1,048,733 bytes captured, child killed
    //   64 MiB maxBuffer  -> exit 0, 1,056,306 bytes of TAP
    //
    // The five suites pass (3118 + 1130 + three Deno harnesses, chain exit 0
    // measured directly). Node killed the runner for being too talkative by
    // ~7.7 KB and the catch below reported it as "automated tests failed" —
    // a harness death rendered as a product verdict, and the one thing
    // accept.sh's header says never to do. Every historical "product-check
    // 5/5" therefore rested on a gate that could not be re-run.
    //
    // THE FIX IS NOT A BIGGER maxBuffer. A constant the suite can grow past
    // rebuilds the identical defect with a later trigger date, and this
    // workspace has watched a test count go 1096 -> 1932 -> 2242 while the
    // number guarding it stood still (accept.sh:33-55). So the buffer is
    // removed rather than raised: the chain's output goes to a FILE, which has
    // no ceiling, and the verdict is the process EXIT CODE alone. The
    // diagnostics survive — on failure the log is named and its tail printed.
    //
    // Wired check, per the three-way shape at check-folder-docs.sh:14-21 — a
    // nonzero exit (tests failed) and a death by signal or spawn error (the
    // runner never delivered a verdict) are DIFFERENT sentences, and neither
    // is ever silence. Both still fail closed.
    const log = join(tmpdir(), `product-check-tests-${process.pid}.log`);
    /* The desks are excluded and an unlaunchable browser's suites are named
     * NOT MEASURED — see testSelection() at the top of this file. */
    const selection = await testSelection(ROOT);
    if (!selection.deskListRead) {
      bad("test/desk-graders.txt could not be read — no desk was excluded, so the red-by-design graders run and this gate fails closed");
    }
    console.log(`  ${selection.run.length} node suite(s) selected; ${selection.excludedDesks.length} desk grader(s) excluded `
      + "(red by design until a mission writes the desk — `npm run test:desks` grades them)");
    for (const f of selection.browserNotMeasured) browserNotMeasured(`browser suite ${f}`, selection.browserReason);
    if (selection.browserBuild?.label) {
      browserBuildLine = selection.browserBuild.label;
      console.log(`  browser suites: ${selection.browserNotMeasured.length ? "NOT RUN" : "run"} — BROWSER BUILD: ${browserBuildLine}`);
    }
    const chain = `${selection.command} && node --test supabase/test/*.test.mjs && "${deno}" run -A test/harness/run.js && "${deno}" run -A test/harness/auth-run.js && "${deno}" run -A test/harness/os-run.js`;
    try {
      execSync(`( ${chain} ) > ${JSON.stringify(log)} 2>&1`, {
        cwd: ROOT,
        stdio: "ignore", // nothing is buffered, so nothing can overflow
        shell: "/bin/bash",
      });
      ok("all automated tests pass");
      try { unlinkSync(log); } catch { /* a leftover log in tmp is not a product failure */ }
    } catch (e) {
      const tail = (() => {
        try { return readFileSync(log, "utf8").split("\n").slice(-40).join("\n"); }
        catch { return "(no output captured — the runner produced no log)"; }
      })();
      if (typeof e.status === "number" && e.status > 0) {
        bad(`automated tests failed (exit ${e.status}) — full output: ${log}`);
      } else {
        // No exit status means no verdict was ever produced. Report it as a
        // harness failure by name, never as "the tests failed".
        bad(`HARNESS FAILURE: the test runner never returned a verdict `
          + `(signal=${e.signal ?? "none"}, code=${e.code ?? "none"}) — full output: ${log}`);
      }
      console.error(tail);
    }
  }
} catch (e) {
  bad(`HARNESS FAILURE: could not start the test chain — ${e.message}`);
}

/* MEASURED OF DECLARED. The old summary printed a failure count and nothing
 * else, so a run that died at check 79 of 120 and a run that graded all 120
 * produced the same shape of verdict. These three numbers are the whole point:
 * a partial grading must not be readable as a whole one. */
const measured = pass + fail;
const declared = measured + unmeasured + browserUnmeasured;
reachedSummary = true;
console.log(`\n  ${measured} of ${declared} checks measured — ${pass} passed, ${fail} failed`
  + (unmeasured ? `, ${unmeasured} NOT MEASURED` : "")
  + (browserUnmeasured ? `, ${browserUnmeasured} browser suite(s) NOT MEASURED` : ""));
if (browserBuildLine) console.log(`  BROWSER BUILD: ${browserBuildLine}`);

if (fail || unmeasured) {
  console.log(`\n${fail} CHECK(S) FAILED`
    + (unmeasured ? `, ${unmeasured} NOT MEASURED (an input was absent — an unmeasured check is not a passing one)` : "")
    + (browserUnmeasured ? `, ${browserUnmeasured} browser suite(s) NOT MEASURED (no browser binary)` : "")
    + "\n");
  process.exit(1);
}
if (browserUnmeasured) {
  console.log(`\nNOT_MEASURED — every measured check passed, but ${browserUnmeasured} browser suite(s) were not run `
    + "because no browser binary the harness can launch is on this machine. This is not PRODUCT READY: "
    + "install the chromium build the pinned playwright expects (or any complete chromium build in the "
    + "playwright browsers directory, which runs as a labelled FALLBACK), then run this gate again.\n");
  process.exit(3);
}
reachedSummary = true;
/* A fallback run is PRODUCT READY on what it measured, and the verdict line
 * itself says the browser suites ran on a build other than the pinned one. */
const onFallback = /^chromium FALLBACK/.test(browserBuildLine || "")
  ? " — browser suites measured on a FALLBACK chromium build, not the pinned one (BROWSER BUILD above)"
  : "";
if (STEALTH) {
  console.log(`\nPRODUCT READY (STEALTH)${onFallback} — local .stealth is on. Public landing and /os are blocked until you remove it, then npm run deploy\n`);
} else {
  console.log(`\nPRODUCT READY${onFallback} — deploy with npm run deploy\n`);
}
