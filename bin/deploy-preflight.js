#!/usr/bin/env node
/**
 * Fail before the push, not after it.
 *
 * THE DEFECT (measured 2026-09-05, by a review of this session's own work).
 * `npm run deploy` ends in `deploy:cf`, which is
 *
 *     wrangler pages deploy … && sleep 25 && npm run live-assets-check
 *
 * and `live-assets-check` answers NOT_MEASURED (exit 3) whenever it cannot get
 * through the site gate — which is every environment where SITE_GATE_PASSWORD
 * is unset. So a deploy that fully succeeded reported failure, after wrangler
 * had already published. The operator is left with a non-zero exit, a live
 * change, and no way to tell from the exit code which of the two happened.
 *
 * The check is right and is not weakened here. Its own header states the rule:
 * "A gate that cannot fail is worse than no gate, because it licenses the
 * action it guards", and NOT_MEASURED is "the correct output, not a
 * workaround". A verification that cannot run must not report success.
 *
 * What was wrong was the ORDER. The requirement is knowable before anything
 * ships, so it is checked before anything ships. A deploy that will not be
 * verifiable is refused at the start, when nothing has happened yet and the
 * operator can fix it in one line.
 *
 * WHAT THIS DOES NOT DO: it does not check that the password is CORRECT. A
 * wrong password still reaches `live-assets-check`, which still answers
 * NOT_MEASURED, which is still the honest verdict — this only closes the case
 * where the operator could have known beforehand.
 *
 * THE SAME DEFECT, ONE VALUE LATER (P3, measured 2026-10-28 on a local
 * replica). Since 2026-10-24 `live-assets-check` has no default origin: it
 * reads LIVE_BASE (deploy:cf passes no argument) and, unset, answers
 * NOT_MEASURED, exit 3. This preflight required only the password, so it
 * exited 0, the deploy published, and only then did the check exit 3 — the
 * exact order this file exists to prevent. LIVE_BASE is now required here too,
 * and must be an http(s) URL: a value that is present but is not an origin
 * fetch can request is the input that would turn this check into no check.
 * Whether it names the RIGHT site is not knowable here, as with the password.
 */
const REQUIRED = [
  {
    name: "SITE_GATE_PASSWORD",
    why:
      "live-assets-check needs it to mint the gate cookie and read the deployed\n" +
      "  assets. Without it the deploy publishes and then exits 3 (NOT_MEASURED),\n" +
      "  which is the honest verdict of the check and a confusing end to a deploy.",
    fix: "export SITE_GATE_PASSWORD='<the same value as the Pages secret>'",
  },
  {
    name: "LIVE_BASE",
    why:
      "live-assets-check reads the deployed site from this origin (deploy:cf passes it\n" +
      "  no argument, and it has no default). Without it the deploy publishes and then\n" +
      "  exits 3 (NOT_MEASURED, no origin to check).",
    fix: "export LIVE_BASE='https://<the site this deploy publishes>'",
    /** Returns why a present value is still unusable, or "" when it is usable. */
    unusable(value) {
      let url;
      try {
        url = new URL(value);
      } catch {
        return "is not a URL";
      }
      return url.protocol === "http:" || url.protocol === "https:" ? "" : `is a ${url.protocol} URL, not http(s)`;
    },
  },
];

const refused = [];
for (const r of REQUIRED) {
  const value = String(process.env[r.name] || "").trim();
  if (!value) {
    refused.push({ r, problem: "is not set" });
    continue;
  }
  const problem = r.unusable ? r.unusable(value) : "";
  if (problem) refused.push({ r, problem: `${problem} (${JSON.stringify(value)})` });
}

if (refused.length === 0) {
  console.log("preflight: ok — every value the deploy verifies itself with is present.");
  process.exit(0);
}

console.error("\nDEPLOY REFUSED — before anything was published.\n");
for (const { r, problem } of refused) {
  console.error(`  ${r.name} ${problem}.`);
  console.error(`  ${r.why}`);
  console.error(`\n  Set it:\n    ${r.fix}\n`);
}
console.error(
  "Nothing has been deployed. This refusal is the whole point: the same run\n" +
  "without it publishes first and fails afterwards, and the exit code cannot\n" +
  "then tell you whether the site changed.\n\n" +
  "To publish WITHOUT the final verification — knowing you will have no evidence\n" +
  "the deployed build is the built one — run the steps by hand:\n" +
  "    npm run deploy:supabase && npx wrangler pages deploy dist \\\n" +
  "      --project-name=sessiontwin --branch=main --commit-dirty=true\n",
);
process.exit(1);
