#!/usr/bin/env node
/**
 * Check the README against the repository.
 *
 * "Prose is code" — a claim in a README is a promise, and one nobody runs is a
 * promise that quietly stops being true. Every check below corresponds to a
 * sentence someone reading this project would take at face value.
 *
 * Written after four of them had already drifted: a test count, an entity list,
 * a diagram promising a scheduler that does not exist, and an example in a form
 * the runtime can no longer produce.
 */
import { readFile, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = async (p) => readFile(join(ROOT, p), "utf8");
const json = async (p) => JSON.parse(await read(p));
const jsonc = async (p) => JSON.parse((await read(p)).replace(/^\s*\/\/.*$/gm, ""));

const readme = await read("README.md");
let bad = 0;
/* The third case of check-folder-docs.sh's contract: "the repo cannot be
 * measured -> says so and exits 2, never 'the docs are fine'". Counted apart
 * from `bad` because "I could not tell" and "the README is wrong" are different
 * findings and must not share an exit code. */
let crashed = 0;
const check = (label, ok, detail = "") => {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) bad++;
};

// the test count in the README is the count the suite reports
//
// THE README DOCUMENTS A COMMAND, SO THIS RUNS THAT COMMAND (fixed 2026-09-01).
//
// It used to measure with `node --test test/*.test.js` — which is NOT what the
// README claims. The README says `npm test  # 3343 tests`, and `npm test` is
// `node bin/prepare.js && node --test test/*.test.js`. Dropping the first half
// made this check measure something adjacent to the documented command and
// report the difference as documentation drift.
//
// MEASURED, same command, same file, no code change between the two runs:
//
//   dist/ present (stale, from an older prepare.js) -> # tests 3340
//   dist/ moved away entirely                       -> # tests 3340
//   after `node bin/prepare.js` rebuilt dist/       -> # tests 3343
//
// The dependency is real and was confirmed by diffing test NAMES, not guessed:
// `test/a-built-bundle-carries-no-demo-cast.test.js` generates one subtest per
// file in `dist/assets/*.js`, and several tests in the door/password file branch
// on what dist/ holds. So the answer depended on what a previous command had
// left on disk.
//
// NOTE THE SECOND LINE ABOVE, WHICH IS THE WORSE HALF AND WAS NOT IN THE REPORT
// THIS FIX CAME FROM: a STALE dist/ — 349 files left by an older configuration —
// produced the same wrong 3340 as no dist/ at all. So this was never only a
// cold-tree problem. A tree that LOOKS built gave the false answer too, which is
// the case nobody would have thought to check.
//
// Both directions cost something. It manufactured false drift against a correct
// README, and the standing end of that story is someone "fixing" a correct
// README to satisfy it. It would equally have gone QUIET at the wrong moment,
// because whether it fires depended on execution order rather than on the
// repository.
//
// THE COMMAND IS DERIVED, NOT COPIED. Hardcoding `node bin/prepare.js && node
// --test ...` here would just be today's version of the same defect: the day
// someone changes what `npm test` means, this check would go on measuring the
// old thing and be confidently wrong again. It reads `scripts.test` out of
// package.json, so it measures `npm test` because it RAN `npm test`.
//
// THIS MAKES THE CHECK BUILD. `prepare.js` runs `npx vite build` and writes
// dist/ and the per-function shared/ copies, so a documentation gate now has a
// side effect on the working tree. That is stated rather than hidden: it is the
// price of measuring the documented command instead of a cheaper neighbour, and
// the alternative — a number that depends on what ran before it — is not a
// measurement at all.
//
// AND IT DISTINGUISHES THREE CASES, the way check-folder-docs.sh's header
// requires: agrees / drifted / COULD NOT BE MEASURED. A build that fails or a
// suite that prints no `# tests` line must never be reported as "the README is
// wrong" — the old code would have thrown on `.match(...)[0]` of null, which is
// a crash wearing a stack trace instead of an answer.
//
// AND IT NO LONGER PASSES WHEN THERE IS NOTHING TO PASS (fixed 2026-09-06).
//
// `claimed.every(...)` on an empty array is `true`. A README with no `# N
// tests` line therefore printed a ✓ that had measured nothing — after running
// the entire suite and a vite build to get a number it then compared against
// nothing at all. That is the shape this repository has paid for more than
// once: a check whose passing input includes "the claim is absent".
//
// It is not silently loosened here; it is made conditional and says so. With a
// count in the README the behaviour is byte-for-byte what it was: run
// `scripts.test`, read `# tests`, compare, and distinguish drifted from
// NOT_MEASURED. With no count in the README there is no claim to grade, the
// line says exactly that, and the suite is not run — because running it to
// compare against nothing was the waste, not the safeguard.
//
// AND "NO CLAIM" MUST MEAN NO CLAIM (QA-25, audit 2026-11-13).
//
// The failing branch that used to be titled AN ABSENT CLAIM IS NOT AN
// AGREEING CLAIM was unreachable: it tested `claimed.length === 0`, the exact
// condition the first branch of the same chain had already taken. So it never
// fired, and the check could be defeated without deleting anything, by writing
// the number in a form the parser does not read. `claimed` reads one form,
// `# <n> tests`; "3,712 tests", "**3712** tests", "Tests: 3712" or "a 3712-test
// suite" made `claimed` empty, printed "no claim to grade", ran nothing and
// exited 0 with a test count in the README that nothing guarded.
//
// Both decisions are kept, each where it is true. A README with no count at
// all (the state since the count was removed on purpose — README, "There is no
// test count in this README on purpose") is an absent claim: it says so and
// is not a failure, the same rule the link check below applies to a README
// with no links. A README that states a count in any form this check cannot
// grade is an UNGUARDED claim, and it fails, whether or not a readable
// `# <n> tests` also appears.
//
// HOW A COUNT IS RECOGNISED — by role, not by spelling (CLAUDE.md rule 9: a
// spelling list is defeated by the next restatement). After markup is removed
// (HTML tags, emphasis, inline code spans, link targets, bare URLs) and digit
// groups are joined ("3,712", "3 712" → 3712), a number is a test count when
//   (a) it quantifies the noun `tests`/`specs`: the number, then up to two
//       modifier words, then the noun — "3712 tests", "3712 passing unit
//       tests". A function word (the, of, runs, and, …), punctuation or
//       another number ends the noun phrase, so "step 3 runs the tests" is
//       not a count;
//   (b) it quantifies a `test case`: "3712 test cases";
//   (c) it is a hyphenated compound: "a 3712-test suite";
//   (d) it is the value of a label: "tests: 3712", "test count = 3712",
//       "suite of 3712" — and stands alone there: "specs — 5 roles" counts
//       roles, and "specs 50 - 90 min" is a range.
// And a number is NOT a test count when
//   · it follows singular `test`/`spec` — "see test 12" is a reference;
//   · it quantifies another noun that `test` modifies — "2 test files" counts
//     files, "2 test suites" counts suites;
//   · it sits in the readable form `# <n> tests` — graded below, not here;
//   · it sits in an inline code span or a link target — a path or an
//     identifier, not prose a reader takes as a claim;
//   · its line carries the marker `<!-- not a test count -->`. That is the
//     exemption, and it is explicit on purpose: "15 department tests are desks
//     by design" IS a count of tests that nothing grades (the desk count went
//     from 3 to 15 while a sentence like it stood still), so it fails unless
//     the writer marks it — a deliberate, visible act, never a silent default.
// Fenced code blocks are NOT exempt: `npm test  # 3,712 tests` in a shell
// block is the exact place the last count lived.
const NOT_A_COUNT = "<!-- not a test count -->";
function unreadableTestCounts(md) {
  let t = md.split("\n").filter((l) => !l.includes(NOT_A_COUNT)).join("\n")
    .replace(/#\s*\d+\s*tests/g, " ")
    .replace(/\]\([^)]*\)/g, "]")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<\/?[A-Za-z][^>\n]*>/g, "")
    .replace(/`[^`\n]+`/g, " ")
    .replace(/[*_~`]/g, "");
  t = t.replace(/(\d)[,.   ](?=\d{3}(?!\d))/g, "$1");
  const toks = t.toLowerCase().match(/\d+(?:-[a-z]+)?|[a-z]+(?:'[a-z]+)?|[.,;:!?()=|—–→-]/g) ?? [];
  const NOUN = new Set(["tests", "specs"]);
  const SING = new Set(["test", "spec"]);
  const CASE = new Set(["case", "cases"]);
  const BREAK = new Set(["the", "a", "an", "of", "and", "or", "to", "in", "into", "for", "with", "on", "at", "by",
    "from", "is", "are", "was", "were", "be", "been", "run", "runs", "ran", "has", "have", "had", "its", "their",
    "these", "those", "this", "that", "our", "your", "all", "see", "each", "every", "per", "than", "as"]);
  const LINK = new Set([":", "=", "of", "is", "are", "—", "–", "-"]);
  const isWord = (w) => w !== undefined && /^[a-z]/.test(w);
  const found = [];
  toks.forEach((tok, i) => {
    if (!/^\d/.test(tok)) return;
    let count = /^\d+-(tests?|specs?)$/.test(tok); // (c)
    for (let k = 1; !count && k <= 3; k++) {       // (a), (b)
      const w = toks[i + k];
      if (!isWord(w)) break;
      if (NOUN.has(w)) count = true;
      else if (SING.has(w)) { count = CASE.has(toks[i + k + 1]); break; }
      else if (BREAK.has(w)) break;
    }
    /* (d) only when the number stands alone as the label's value: a word after
     * it is the noun it counts ("specs — 5 roles"), and a dash or another
     * number after it makes it a range or a ratio ("specs 50 - 90 min"). */
    const next = toks[i + 1];
    const standsAlone = next === undefined || (!isWord(next) && !/^\d/.test(next) && next !== "-" && next !== "\u2013");
    if (!count && standsAlone) {                    // (d)
      const label = LINK.has(toks[i - 1]) ? i - 2 : i - 1;
      const l = toks[label];
      if (NOUN.has(l)) count = true;
      else if ((l === "count" || l === "total") && (NOUN.has(toks[label - 1]) || SING.has(toks[label - 1]))) count = true;
      else if (l === "suite" && label === i - 2) count = true;
    }
    if (count) found.push(toks.slice(Math.max(0, i - 2), i + 4).join(" "));
  });
  return found;
}

const claimed = [...readme.matchAll(/#\s*(\d+)\s*tests/g)].map((m) => Number(m[1]));
const unreadable = unreadableTestCounts(readme);
const testScript = ((await json("package.json")).scripts ?? {}).test ?? "";
let actual = null;
let whyNot = "";
if (unreadable.length > 0) {
  /* AN UNREADABLE COUNT IS AN UNGUARDED COUNT.
   *
   * This branch was first written (2026-09-05) because `[].every(…)` is `true`:
   * with no `# <n> tests` the assertion below passed, so deleting the number
   * defeated the check. Deleting it is now the documented state and takes the
   * "no claim to grade" line instead. What remains is the case that is not an
   * absent claim at all: a count a reader will take at face value, written in
   * a form `claimed` cannot read — a check that stops being a check rather
   * than failing, which is this repository's most-repeated defect. It is not
   * reported as drift, because nothing was measured: the count is unguarded,
   * which is its own finding with its own fix (write it as `# <n> tests`, or
   * mark the line `<!-- not a test count -->` if it is not a suite count).
   *
   * Unreachable until 2026-11-13 (QA-25): it shared its condition with the
   * branch above it. */
  check("README states its test count only in a form this check can read", false,
    `README.md says ${unreadable.map((c) => JSON.stringify(c)).join(", ")} — not \`# <n> tests\`, so the`
    + " count is unguarded, and an unguarded number is how the last one reached 3371 while"
    + " the suite ran 3701");
}
if (claimed.length === 0) {
  if (unreadable.length === 0) {
    console.log("  – the README states no test count — no claim to grade, so the suite was not run");
  }
  /* else: the ✗ above said it; there is no parsed number to compare a run with. */
} else if (!/node\s+--test/.test(testScript)) {
  whyNot = `package.json scripts.test is ${JSON.stringify(testScript)} — no \`node --test\` run to read a count from`;
} else {
  const out = (await import("node:child_process"))
    .execSync(`${testScript} 2>&1 | grep '^# tests' || true`, {
      cwd: ROOT,
      shell: "/bin/bash",
      maxBuffer: 64 * 1024 * 1024,
    })
    .toString();
  const m = out.match(/^#\s*tests\s+(\d+)/m);
  if (m) actual = Number(m[1]);
  else whyNot = `\`${testScript}\` printed no '# tests' line (build or suite failed)`;
}
if (claimed.length === 0) {
  /* nothing graded here: either no claim (said above) or an unreadable one (✗ above) */
} else if (actual === null) {
  crashed++;
  check("README's test count could be measured at all", false, `NOT_MEASURED — ${whyNot}`);
} else {
  check("README's test count matches the suite", claimed.every((c) => c === actual),
    `README ${[...new Set(claimed)].join("/")} vs ${actual} (ran package.json scripts.test)`);
}

// the entity list is the directory
const onDisk = (await readdir(join(ROOT, "base44/entities"))).filter((f) => f.endsWith(".json")).map((f) => f.replace(".json", "")).sort();
const listed = (readme.match(/base44\/entities\/` \| (.+?) — and/)?.[1] ?? "").replace(/`/g, "").trim().split(/\s+/).sort();
check("README's entity list matches the directory", JSON.stringify(onDisk) === JSON.stringify(listed), `${listed.length} listed, ${onDisk.length} on disk`);

// the function list is the directory
const fns = (await readdir(join(ROOT, "base44/functions"), { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name).sort();
const fnListed = (readme.match(/base44\/functions\/` \| (.+?) \|/)?.[1] ?? "").replace(/`/g, "").trim().split(/\s+/).sort();
check("README's function list matches the directory", JSON.stringify(fns) === JSON.stringify(fnListed), `${fnListed.length} listed, ${fns.length} on disk`);

// the claims the whole product rests on
check("the worker agent has no tools", (await jsonc("base44/agents/worker.jsonc")).tool_configs.length === 0);
check("Contract cannot be updated by anyone", (await json("base44/entities/Contract.json")).rls.update === false);
const step = (await json("base44/entities/Step.json")).rls;
check("Step is append-only in the row rules", step.create === false && step.update === false && step.delete === false);
// Site UI uses npm dependencies; Deno functions import only shared/ (no node builtins).
const depCount = Object.keys((await json("package.json")).dependencies ?? {}).length;
const readmeClaimsNoDeps = /#\s*\d+\s*tests,\s*no dependencies/.test(readme);
check("README does not claim zero dependencies when package.json has them", depCount === 0 || !readmeClaimsNoDeps, depCount ? `${depCount} in package.json` : "none");

// shared/ must run in three runtimes, so it may not import node builtins
let builtin = null;
for (const f of await readdir(join(ROOT, "base44/shared"))) {
  const src = await read(`base44/shared/${f}`);
  const m = src.match(/^\s*import[^\n]*["']node:[^"']+["']/m);
  if (m) { builtin = `${f}: ${m[0].trim()}`; break; }
}
check("shared/ imports no node builtins", builtin === null, builtin ?? "runs in Deno, Node and the browser");

// a scheduler is not claimed unless one is configured
// A scheduler may be promised only if one exists. It can live in a function's
// automations block, in a workflow (since Base44 refuses automations on new
// apps), or — since 2026-08-21 — as a pg_cron job scheduled by a supabase
// migration (the live clock: cron.schedule ticking advance every 5 minutes).
const inFunctions = (await Promise.all(fns.map(async (f) => {
  try { return (await read(`base44/functions/${f}/function.jsonc`)).includes("automations"); } catch { return false; }
}))).some(Boolean);
let inWorkflow = false;
try { inWorkflow = /^\s*schedule:/m.test(await read(".github/workflows/tick.yml")); } catch {}
let inPgCron = false;
try {
  for (const f of await readdir(join(ROOT, "supabase/migrations"))) {
    if (/cron\.schedule/.test(await read(`supabase/migrations/${f}`))) { inPgCron = true; break; }
  }
} catch {}
const scheduled = inFunctions || inWorkflow || inPgCron;
const promisesCron = /cron/i.test(readme);
check("no scheduler is promised unless one exists", promisesCron === scheduled,
  scheduled
    ? (inPgCron ? "pg_cron migration" : inWorkflow ? "GitHub Actions cron" : "function automation")
    : "none");

// Every URL the README hands a stranger. This check exists because the site
// moved from Base44 hosting to Cloudflare, the README kept pointing at the old
// address, and it 404'd for hours — the one link a reader actually clicks was
// the one thing nothing verified.
const urls = [...new Set([...readme.matchAll(/https?:\/\/[^\s<>()\[\]"`]+/g)].map((m) => m[0].replace(/[.,)]+$/, "")))]
  .filter((u) => !u.includes("YOUR-USERNAME") && !u.includes("localhost"));

// AND EVERY LINK THAT IS NOT A URL (added 2026-09-06).
//
// The list above is `https?://…` and nothing else, so it read 3 of this
// README's 12 links and reported "all 3 links in the README resolve" — a
// sentence a reader takes as "the README's links resolve". The 9 it could not
// see are the relative ones, and the FIRST link in the file was broken:
//
//   > See [`../docs/NOW.md`](../docs/NOW.md).
//
// `../` from the repository root is ABOVE the repository. That file is not
// tracked (`git ls-files docs/NOW.md` → nothing) and resolved only on the one
// machine whose parent directory happens to hold a docs/ folder — so it 404'd
// for every reader on GitHub and in every fresh clone, which is precisely the
// failure this section's own header says it exists to prevent.
//
// Two ways to fail, and they are different findings: a target that does not
// exist, and a target that escapes the repository. The second is the one that
// looks fine locally forever.
const localTargets = [...new Set(
  [...readme.matchAll(/\]\(([^)]+)\)/g)]
    .map((m) => m[1].trim())
    .filter((t) => !/^(?:https?:|mailto:|#)/.test(t))
    .map((t) => t.split("#")[0].split("?")[0].trim())
    .filter(Boolean),
)];
const escapes = [];
const missing = [];
for (const t of localTargets) {
  /* Resolved against ROOT because README.md sits at ROOT. `relative()` starting
   * with ".." is the escape test — a string test on the link would miss
   * `a/../../b`, which is the same escape written so it does not look like one. */
  const abs = join(ROOT, t);
  const rel = relative(ROOT, abs);
  if (rel.startsWith("..") || rel === "") escapes.push(t);
  else if (!existsSync(abs)) missing.push(t);
}
for (const t of escapes) check(`README link stays inside the repository: ${t}`, false, "resolves above the repository root — it cannot exist in a clone");
for (const t of missing) check(`README link exists: ${t}`, false, "no such file in this repository");
check(`all ${localTargets.length} relative link(s) in the README resolve inside the repository`,
  escapes.length === 0 && missing.length === 0);

// AND A FAILED LINK IS ONLY A FINDING IF THE NETWORK ANSWERED (added 2026-09-18).
//
// THE DEFECT, measured on this container. `check-folder-docs.sh` printed:
//
//     ✗ sessiontwin README:  ✗ link is reachable: https://sessiontwin.ai — 403
//     ✗ sessiontwin README:  ✗ link is reachable: https://base44.com/backend — 403
//     ✗ sessiontwin README:  ✗ link is reachable: https://claude.com/claude-code — 403
//     ✗ sessiontwin/README.md disagrees with its own repository
//
// The README disagreed with nothing. This container's egress proxy refuses every
// host off its allowlist, and it refuses them by ANSWERING the CONNECT with a 403
// and a body of its own:
//
//     403  https://sessiontwin.ai   "Host not in allowlist: sessiontwin.ai. Add this
//                                    host to your network egress settings…"
//     403  https://example.com      same sentence — and example.com exists precisely
//                                    so that it can be reached
//
// So every ✗ above is the proxy's answer about the proxy, reported as a claim
// about the README. That is the third instance today of one shape — a gate that
// could not look reporting a defect in the thing it was looking at — after
// `bin/live-assets-check.js` and `check-folder-docs.sh`'s own delegation.
//
// AND THE TWO CLIENTS DO NOT DISAGREE, which was worth measuring rather than
// assuming: `curl` reports `CONNECT tunnel failed, response 403` and exits 56,
// while `fetch` returns a 403 response. `curl -D -` shows the same
// `HTTP/1.1 403 Forbidden` on the wire. One refusal, two client conventions —
// curl treats a non-200 CONNECT as a failed tunnel, undici surfaces the proxy's
// CONNECT response as the response. BOTH SHAPES ARE HANDLED BELOW anyway,
// because a transport error with no response at all is also real: a host that
// does not resolve throws, with `cause.code` = ENOTFOUND.
//
// THE FIX IS A POSITIVE CONTROL, NOT A GUESS ABOUT WHAT 403 MEANS. A proxy's 403
// and an origin's 403 are the same eight bits; the proxy's body is recognisable
// TODAY, on THIS proxy, which is exactly the kind of tell that rots. So this does
// not read the refusal — it asks a question whose answer is already known:
//
//   Fetch strangers whose reachability is not a claim about this product, the
//   same way, in the same run. If THEY cannot be reached either, then a link's
//   status here is a fact about this network and not about the README.
//
// This repository already owns both the idea and the vocabulary: `check-tree-
// secrets` prints `controls: 15/15 patterns fired in their own fixture`, and the
// reason that line exists is that a scanner which finds nothing and a scanner
// which looked at nothing print the same zero.
//
// WHICH STRANGERS, AND WHY NOT THE OBVIOUS ONES. Measured here, same run as the
// 403s above:
//
//     200  https://registry.npmjs.org/      <- in this container's NO_PROXY
//     200  https://pypi.org/                <- in this container's NO_PROXY
//     403  https://www.wikipedia.org
//     403  https://www.google.com
//
// A package registry is the control a tired person reaches for, and it is the
// WORST available choice: those hosts bypass the proxy entirely, so the control
// would have come back green while every README link was blocked — manufacturing
// the precise false finding this block exists to prevent. The controls must sit
// on the same path as the links. Neither default below is in NO_PROXY, neither is
// operated by anyone who hosts this product (which rules out the CDN the site
// moved to), and they are run by different organisations so that one outage is
// not both.
//
// ALL CONTROLS MUST ANSWER, AND THAT ASYMMETRY IS DELIBERATE. Requiring all of
// them makes a false NOT_MEASURED more likely and a false FINDING less likely,
// and those two costs are not equal. A false NOT_MEASURED costs a human a look;
// a false finding declares a correct README wrong, and this file's own header
// records where that ends — "the standing end of that story is someone 'fixing' a
// correct README to satisfy it". NOT_MEASURED is also not silence: it exits 2,
// prints every link's answer, and `check-folder-docs.sh` and `accept.sh` both
// stay red. Nothing here turns a red gate green.
//
// CONTROLS THAT DISAGREE ARE NOT MEASURED EITHER, and that case is defined here
// rather than left to be discovered: a network that reaches one stranger and not
// another is filtering BY HOST, which is exactly the condition under which a
// link's status is not a fact about the link. It is reported in its own words,
// because disagreement is stronger evidence of filtering than uniform failure.
//
// A SUCCESS NEEDS NO CONTROL. A link that answered under 400 answered; a blocked
// proxy produces 403s, not 200s. So the control gates the interpretation of
// FAILURES only, and a run where every link resolves passes exactly as before,
// even if a control host is having a bad day. That is also what stops a down
// control from silencing anything: with a genuinely dead link present, a failed
// control yields exit 2 and the dead link printed, never exit 0.
//
// WHAT THIS STILL DOES NOT GUARANTEE, stated next to the promise. A per-host
// allowlist that happens to admit BOTH controls and not sessiontwin.ai would
// still produce a false finding. No control can prove reachability of a host you
// are not permitted to reach; two independent strangers make it unlikely, not
// impossible. If that day comes, the answer is `--offline` or a third control,
// not a quieter gate.
const CONTROLS_DEFAULT = ["https://example.com", "https://www.wikipedia.org"];
const controlsFromEnv = (process.env.VERIFY_LINK_CONTROLS ?? "")
  .split(",").map((s) => s.trim()).filter(Boolean);
/* Overridable because a host behind a corporate proxy reaches different
 * strangers — and printed whenever it is not the default, because pointing this
 * at something that always answers is how you would turn this gate off, and that
 * must be visible in the evidence rather than only in someone's shell. */
const controls = controlsFromEnv.length ? controlsFromEnv : CONTROLS_DEFAULT;

/* ONE request, ONE answer — used for a README link and for a control alike. They
 * have to be measured the same way, by the same client, over the same path, in
 * the same run, or the control is evidence about something else. */
const probe = async (u) => {
  try {
    const r = await fetch(u, { redirect: "follow", signal: AbortSignal.timeout(12000) });
    return { u, ok: r.status < 400, status: String(r.status) };
  } catch (e) {
    /* `e.name` alone was "TypeError" for every transport failure — the least
     * actionable word available. The cause is what a reader can do something
     * with, and the three rungs are there because MEASURED, this container:
     * a host that does not resolve gives cause.code ENOTFOUND; a port nothing
     * listens on gives ECONNREFUSED; a port the client itself refuses gives NO
     * code at all and only cause.message "bad port"; a deadline gives neither
     * and only e.name "TimeoutError". Stopping at the first rung printed
     * "TypeError" for two of those four, which this file's own test caught. */
    return { u, ok: false, status: String(e.cause?.code ?? e.cause?.message ?? e.name) };
  }
};

if (process.argv.includes("--offline")) {
  console.log(`  – skipped ${urls.length} link check(s) (--offline)`);
} else {
  const [results, controlResults] = await Promise.all([
    Promise.all(urls.map(probe)),
    Promise.all(controls.map(probe)),
  ]);
  const reached = controlResults.filter((c) => c.ok).length;
  const egressProven = controlResults.length > 0 && reached === controlResults.length;
  const answers = controlResults.map((c) => `${c.u} ${c.status}`).join(", ");
  const src = controlsFromEnv.length ? " (VERIFY_LINK_CONTROLS)" : "";
  console.log(
    `  ${egressProven ? "✓" : "?"} egress controls: ${reached}/${controlResults.length} stranger host(s) reachable${src} — ${answers}`,
  );

  const broken = results.filter((r) => !r.ok);
  if (urls.length === 0) {
    /* A README WITH NO LINKS MUST NOT PRINT A TICK. `broken.length === 0` is
     * true of an empty array, so "all 0 links in the README resolve" was a ✓
     * that had measured nothing — after opening two sockets to strangers to
     * earn the right to say it. Same shape as the test-count check ninety
     * lines above, which this file already fixed once on 2026-09-06 and
     * described in the same words: "a check whose passing input includes 'the
     * claim is absent'".
     *
     * Not a crash and not a failure: a README may legitimately carry no
     * outbound links. It is a line that says so, and it does not count toward
     * the checks that passed. */
    console.log("  – no http(s) link in the README, so there was nothing to reach");
  } else if (broken.length === 0) {
    check(`all ${urls.length} links in the README resolve`, true);
  } else if (egressProven) {
    for (const r of broken) check(`link is reachable: ${r.u}`, false, r.status);
    check(`all ${urls.length} links in the README resolve`, false);
  } else {
    crashed++;
    if (reached > 0) {
      console.log(
        "    THE CONTROLS DISAGREE — this network reached one stranger and not another, which is " +
          "host-level filtering, and a filtered link's status is not a fact about the link.",
      );
    }
    console.log(
      `    ? ${broken.length} of ${urls.length} README link(s) NOT_MEASURED — the strangers above were not ` +
        "reached either, so what follows is this network's answer, not the README's:",
    );
    for (const r of results) console.log(`      ${r.ok ? "✓" : "?"} ${r.u} — ${r.status}`);
    console.log(
      "    Re-run from a host that can reach them, name reachable strangers with " +
        "VERIFY_LINK_CONTROLS, or skip the network with --offline. None of those is this check passing.",
    );
  }
}

if (crashed > 0) {
  console.log(`\n${crashed} claim(s) COULD NOT BE MEASURED — this is not "the README is wrong".`);
  /* And say the other half out loud when there is one. Exit 2 wins over exit 1
   * because "I could not tell" is the more serious answer, but the drift above
   * is still drift and this summary used to swallow it — which mattered little
   * while `crashed` was almost unreachable and matters now that a blocked
   * network reaches it on every run. */
  if (bad > 0) {
    console.log(`${bad} other claim(s) HAVE drifted, and they were measured — see the ✗ lines above.`);
  }
  process.exit(2);
}
console.log(bad === 0 ? "\nREADME agrees with the repository." : `\n${bad} claim(s) have drifted.`);
process.exit(bad === 0 ? 0 : 1);
