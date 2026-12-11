#!/usr/bin/env node
/**
 * One failure must not hide sixteen results.
 *
 * THE DEFECT (measured 2026-09-05, by the chief reviewer of a supervised repair
 * fleet — the third layer of review over a session that had been grading its
 * own work).
 *
 * `npm run check` was seventeen commands joined by `&&`. `npm test` is the
 * first. It has been red since the department graders landed — they grade
 * artifacts that have not been delivered, and say so, which is their whole
 * purpose — so every one of the sixteen links after it silently never ran:
 * the Supabase suites, the migrations check, the local-plane check, eleven e2e
 * suites, the MCP tests, and `verify`.
 *
 * Nobody had noticed, because the chain's exit code was correct. It said
 * "something failed", and it was right; it simply could not say that fifteen
 * things had never been asked. A gate that reports the first failure and stops
 * is not wrong — it is uninformative in exactly the case where a known,
 * intended red sits at the front of the queue.
 *
 * THE REPAIR IS NOT A RELAXATION. Every command still runs, every failure is
 * still a failure, and the exit code is still non-zero when any link fails.
 * What changes is that all of them are ASKED. That is strictly more
 * information than `&&` produced, and it costs the wall-clock of the checks
 * that used to be skipped — which is the point, because those are the checks
 * nobody has run in days.
 *
 * WHAT THIS DOES NOT DO: it does not decide whether a permanently-red suite
 * belongs in `npm test`. That is a founder's question and it is recorded in
 * `.claude/proposed/`. This only stops the answer to that question from
 * deciding, silently, whether the e2e suites run.
 */
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

/* The chain, in the order `check` declared it. Kept as data so the table below
 * cannot drift from what actually ran. Exported so a suite that asks "does
 * `npm run check` run X, and before Y" reads the list that runs, not a regex
 * over the package.json line that now merely delegates here. */
export const LINKS = [
  /* First and fastest: measured 1.2 s over 415 MB (1341 tracked files + 354 in
   * dist/) on 2026-09-17, zero dependencies, no network. It carries its own
   * positive controls, so its 0 means "looked, and the looking was proven". */
  "check:tree-secrets",
  /* `test:all`, not `test` (2026-10-24). `npm test` became the stranger's
   * first command (bin/test-here.mjs): it leaves the desks to test:desks and
   * reports a file whose sibling or deno is missing as NOT_MEASURED. This
   * chain asks exactly what it asked before — every test/*.test.js, desks
   * included — and that command is now named test:all. */
  "test:all",
  "test:supabase",
  "check:migrations",
  "check:local-plane",
  /* Beside the local plane, on the same kind of throwaway cluster: a stranger
   * invited by the founder opens their own company, links their Mac through
   * `morning connect`, and a real `morning watch --once` takes their mission to
   * a Verdict on their own repository. Exits 3 (NOT_MEASURED) where postgres,
   * deno or the morning worker beside this checkout are missing. Added
   * 2026-10-07: it existed for a day as a script nothing ran. */
  "check:stranger-journey",
  /* Right after the stranger's journey, on the same kind of throwaway cluster:
   * Stage 1 of docs/loop/COMPANY-OS-PLAN.md. A customer writes, a case opens,
   * the support employee drafts (scripted template), their approval in Needs You
   * is required, nothing leaves without it and exactly one reply leaves after
   * it through a FAKE connector (no email is sent), the case closes with a
   * verdict, and another company is blind. Exits 3 (NOT_MEASURED) where
   * postgres or deno are missing. Added 2026-10-11. */
  "check:support-journey",
  "e2e",
  "e2e:auth",
  "e2e:github-webhook",
  "e2e:super-agent",
  "e2e:brain",
  "e2e:customer-ops",
  "e2e:self-build",
  "e2e:os",
  "e2e:hub",
  "e2e:machine-advance",
  "e2e:supabase-plane",
  "e2e:supabase-plane-os",
  "test:mcp",
  "verify",
  /* THE ONLY LINK THAT LEAVES THE WORKSHOP.
   *
   * Every link above this one measures THIS SOURCE TREE. A chief review on
   * 2026-09-05 named the consequence: `npm run check` could print 17 of 17
   * green while the customer's plane answered a build from a week earlier and
   * no command in this repository could say so. Measured that day — `health`
   * reported `bd08586` while HEAD was 34 commits further on, every suite green.
   *
   * So a green chain now means "the customer has this", and not merely "this
   * tree is correct". That is a deliberately higher bar and it will keep the
   * chain red until someone runs `npm run deploy` — which is the true state,
   * and was true and unsaid before this line existed.
   *
   * It exits 3 for NOT MEASURED (plane unreadable, or a bundle that was never
   * stamped) rather than folding that into failure, so a network blip and a
   * stale deploy stay different findings. The table below prints the code. */
  "check:deployed",
  /* AND THE ONLY LINK THAT ASKS ABOUT A CUSTOMER WHO IS NOT THE FOUNDER.
   *
   * `check:deployed` asks whether the plane runs this commit. It does not ask
   * whether anyone can obtain the thing that does the work. Measured 2026-09-06:
   * the product's install instruction is `cd morning` into a directory a
   * stranger does not have, both worker repos are private and UNLICENSED, and
   * no clone URL, release or installer exists anywhere in the product surface.
   * So eighteen links could go green while nobody outside one Mac could run an
   * employee at all.
   *
   * It has two honest greens and the founder owns which is true: ship an obtain
   * path, or DECLARE the worker undistributed. It refuses only silence. */
  "check:obtainable",
];

/*
 * `check:prod` — THE SAME DEFECT, STILL OPEN, IN A SECOND CHAIN.
 *
 * When `check` was repaired on 2026-09-05, `check:prod` was left as five
 * commands joined by `&&`:
 *
 *   check:leaks && check:tree-secrets && check-secrets && live-smoke:supabase
 *     && live-assets-check
 *
 * MEASURED on this machine, 2026-09-18: `bin/check-leaks.sh` exits 1 at its
 * first branch because gitleaks is not installed ("gitleaks not installed …
 * This is a REFUSAL, not a skip", 8 ms, zero files read). That refusal is
 * CORRECT and must stay — the header of that file argues at length why a
 * missing scanner must never become a green. But under `&&` it also hides the
 * four links behind it, and those four are the ones that ask about production:
 * the tree-secret scan, the live secret presence probe, the Supabase smoke and
 * the deployed-asset check. So on any machine without one `brew install`, the
 * command whose name means "is production all right" answers by never asking.
 *
 * A SECOND LIST, DELIBERATELY. `check` asks "is this tree correct"; this asks
 * "is the deployed plane correct". They have different members, different
 * costs, and different reasons to be run, so folding them into one list would
 * make `npm run check` reach the network. Two lists for two questions is not
 * the stwin/hooks/lib.mjs:2432 defect (which was two lists for ONE question);
 * the thing that would make it that defect is a link living in one list and
 * silently not the other, which is why the order below is byte-for-byte the
 * order `check:prod` declared and why `check:prod-chain-legacy` should be kept
 * in package.json as the record this is pinned against.
 */
export const PROD_LINKS = [
  "check:leaks",
  "check:tree-secrets",
  "check-secrets",
  "live-smoke:supabase",
  "live-assets-check", "check:deployed", // is the plane running THIS commit: a chain that never asks passes on a stale deploy
];

/**
 * Run every link and return what each one did. Never stops early — that is the
 * whole repair, and it is the one property worth testing.
 *
 * `spawn` is injected so the loop can be driven with a fake. A test that proved
 * this by spawning the real `npm test` would be spawning the suite it runs
 * inside, which is how the first version of that test came back green while the
 * runner was returning 0 for a failing link.
 *
 * @param {string[]} toRun
 * @param {(link: string) => {status: number|null, error?: unknown}} spawn
 */
export function runLinks(toRun, spawn) {
  const out = [];
  for (const link of toRun) {
    const r = spawn(link);
    /* A command that never started reports a null status, which is not a pass
     * and is not a failure — it is a broken harness, and saying so is the
     * difference between "the e2e suite is red" and "the e2e suite was never
     * asked". */
    out.push({ link, code: r.error ? null : r.status });
  }
  return out;
}

/* Only when run as a command. Imported — by the suite that grades this runner —
 * it must define `runLinks` and do nothing else, or importing it would execute
 * the very chain it is supposed to describe. */
function main() {
  const argv = process.argv.slice(2);
  /* Which question is being asked. `--prod` selects the production chain; with
   * no flag it is the tree chain, exactly as before. Unknown flags are refused
   * rather than ignored: a mistyped `--prd` that silently ran the tree chain
   * would answer a question nobody asked and print a green for it. */
  const flags = argv.filter((a) => a.startsWith("-"));
  const bad = flags.filter((f) => f !== "--prod");
  if (bad.length) {
    console.error(`check-all: unknown flag(s): ${bad.join(", ")}`);
    console.error("known flags: --prod");
    process.exit(2);
  }
  const prod = flags.includes("--prod");
  const chain = prod ? PROD_LINKS : LINKS;
  const name = prod ? "check:prod" : "check";

  const only = argv.filter((a) => !a.startsWith("-"));
  const links = only.length ? chain.filter((l) => only.includes(l)) : chain;
  if (only.length && links.length !== only.length) {
    const unknown = only.filter((o) => !chain.includes(o));
    console.error(`check-all: unknown link(s) for ${name}: ${unknown.join(", ")}`);
    console.error(`known: ${chain.join(", ")}`);
    process.exit(2);
  }

  const results = runLinks(links, (link) => {
    process.stdout.write(`\n───── ${link} ─────\n`);
    return spawnSync("npm", ["run", "--silent", link], { stdio: "inherit" });
  });

  const width = Math.max(...results.map((r) => r.link.length));
  console.log(`\n\n═════ ${name} ═════\n`);
  for (const { link, code } of results) {
    const label = code === 0 ? "pass" : code === null ? "DID NOT RUN" : `FAIL (${code})`;
    console.log(`  ${link.padEnd(width)}  ${label}`);
  }

  const failed = results.filter((r) => r.code !== 0);
  const never = results.filter((r) => r.code === null);
  console.log("");
  if (failed.length === 0) {
    console.log(`  ${results.length} of ${results.length} passed.\n`);
    process.exit(0);
  }
  console.log(
    `  ${results.length - failed.length} of ${results.length} passed; ` +
    `${failed.length} failed${never.length ? `, ${never.length} could not be started` : ""}.\n\n` +
    "  Every link was run. Under the `&&` chain this replaced, the first failure\n" +
    "  stopped the rest, so a known-red link at the front hid every result behind\n" +
    (prod
      ? "  it — four of them, measured 2026-09-18, behind check:leaks refusing for\n" +
        "  want of a gitleaks binary. The refusal is correct; hiding the other four\n" +
        "  behind it was not.\n"
      : "  it — sixteen of them, measured 2026-09-05.\n"),
  );
  process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
