/**
 * THE STAGE 1 GATE IS ONE SOMETHING RUNS — AND ITS CHECKS CAN FAIL.
 *
 * `docs/loop/COMPANY-OS-PLAN.md` names `npm run check:support-journey` → 0 as
 * the exit code that decides Stage 1: a customer writes, a case opens, the
 * support employee drafts, their approval is required, nothing leaves without
 * it, exactly one reply leaves after it, the case closes with a verdict, and
 * another company is blind. The stranger's journey taught two lessons the day
 * it landed (`a-stranger-journey-nobody-runs-is-not-a-gate.test.js`): a script
 * nothing runs is not a gate, and a check no input can make false is not a
 * check. This file holds both for the support journey.
 *
 *   1. WIRED. An npm script runs the executable script, and `bin/check-all.js`
 *      lists it right after the stranger's journey, so `npm run check` asks.
 *   2. FALSIFIABLE. Three planted defects are declared against the steps they
 *      must turn red (5, 5, 7) and the script a person runs names each one.
 *      "Exactly one send" and "nothing sent" are DATABASE counts, not only the
 *      fake connector's own array, so a recorder that lost a send cannot make
 *      the gate green alone.
 *   3. HONEST ABOUT WHAT IT IS. Every run prints that the drafter is the
 *      scripted template and the connector is the fake — no email is sent.
 *
 * WHAT THIS FILE DOES NOT PROVE: that the journey passes. That takes a
 * Postgres cluster and the server half of the support cases, and is the gate's
 * own run (`npm run check:support-journey`), not this file's.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { accessSync, constants, existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const SCRIPT = join(ROOT, "scripts", "support-journey-check.sh");
const JOURNEY_PATH = join(ROOT, "test", "harness", "support-journey", "journey.js");
const DENO_JSON = join(ROOT, "test", "harness", "support-journey", "deno.json");
const read = (p) => (existsSync(p) ? readFileSync(p, "utf8") : "");
const JOURNEY = read(JOURNEY_PATH);
const SCRIPT_TEXT = read(SCRIPT);
const { LINKS } = await import(pathToFileURL(join(ROOT, "bin", "check-all.js")).href);

describe("the support journey is wired into the gate", () => {
  it("an npm script runs it, by the path the executable script lives at", () => {
    assert.equal(pkg.scripts["check:support-journey"], "./scripts/support-journey-check.sh",
      "no npm script runs scripts/support-journey-check.sh — the Stage 1 gate is a command nobody can type by name");
    accessSync(SCRIPT, constants.X_OK);
  });

  it("`npm run check` asks it, right after the stranger's journey", () => {
    assert.ok(Array.isArray(LINKS) && LINKS.length >= 10, `check-all lists ${LINKS?.length} links — the parse is wrong`);
    const at = LINKS.indexOf("check:support-journey");
    assert.ok(at >= 0, "bin/check-all.js does not list check:support-journey, so npm run check never runs it");
    assert.equal(LINKS[at - 1], "check:stranger-journey",
      "the support journey borrows the same throwaway cluster as the stranger's journey; keep it right after it");
    assert.equal(LINKS[LINKS.indexOf("check:stranger-journey") - 1], "check:local-plane",
      "inserting the support journey moved the stranger's journey off check:local-plane");
  });

  it("it composes the stranger journey's plane client instead of forking one", () => {
    const map = JSON.parse(read(DENO_JSON) || "{}");
    assert.equal(map.imports?.["https://esm.sh/@supabase/supabase-js@2.49.1"], "../stranger-journey/plane-client.js",
      "test/harness/support-journey/deno.json does not map supabase-js to the stranger journey's plane-client.js");
    assert.match(SCRIPT_TEXT, /ST_KEEP_CLUSTER="\$CLUSTER_ENV" bash "\$ROOT\/scripts\/migrations-apply-check\.sh"/,
      "the script does not borrow its cluster from migrations-apply-check.sh in full");
    assert.match(SCRIPT_TEXT, /trap cleanup EXIT/, "the script leaves its cluster and mktemp behind");
  });
});

describe("the support journey's checks can fail, and the gate proves it", () => {
  const plants = (() => {
    const m = JOURNEY.match(/const PLANTS = Object\.freeze\(\{([\s\S]*?)\}\);/);
    assert.ok(m, "journey.js does not declare PLANTS — the planted defects cannot be listed");
    return Object.fromEntries([...m[1].matchAll(/"([a-z-]+)":\s*(\d+)/g)].map(([, k, n]) => [k, Number(n)]));
  })();

  it("three planted defects are registered against steps 5, 5 and 7", () => {
    assert.deepEqual(plants, {
      "deny-instead-of-approve": 5,
      "answered-by-twin": 5,
      "tenant-b-borrows-a-bearer": 7,
    });
    assert.match(JOURNEY, /Deno\.env\.get\("SUPPORT_JOURNEY_PLANT"\)/, "journey.js does not read SUPPORT_JOURNEY_PLANT");
    assert.match(JOURNEY, /SUPPORT_JOURNEY_LIST_PLANTS/, "journey.js cannot list its plants");
  });

  it("each plant perturbs what it names", () => {
    assert.match(JOURNEY, /PLANT === "deny-instead-of-approve" \? "deny" : "approve"/,
      "deny-instead-of-approve no longer makes A answer deny");
    assert.match(JOURNEY, /answered = true, answer = 'approve', answered_by = 'twin'/,
      "answered-by-twin no longer writes a machine's yes by raw SQL");
    assert.match(JOURNEY, /PLANT === "tenant-b-borrows-a-bearer" \? A : B/,
      "tenant-b-borrows-a-bearer no longer hands B's step-7 calls A's bearer");
  });

  it("a planted run never passes", () => {
    assert.match(JOURNEY, /if \(PLANT\) \{[\s\S]*?Deno\.exit\(1\);\s*\}/, "a planted run can reach the PASS line");
  });

  it("a planted run always exits 1, and its last line says whether the plant was caught", () => {
    /* The verifier's finding of 2026-10-11: with step 2 already red, every plant
     * exited 1 and "the plant exits 1" held vacuously. The branch answered with
     * exit 4, outside the 0/1/2/3 contract; the ruling (#143) keeps the
     * contract and moves the verdict to the last line. A plant counts as caught
     * only when it was armed on a run with no red before it, and its own step
     * then went red by a check. */
    const block = (JOURNEY.match(/\nif \(PLANT\) \{([\s\S]*?)\n\}\n/) || [])[1] || "";
    assert.ok(block, "journey.js has no planted-run account");
    assert.match(JOURNEY, /function arm\(\) \{\s*redAtArming = failures;\s*if \(failures !== 0\) return;\s*armedAt = current;/,
      "a plant arms on a run that was already red, so a red that came first could be read as the plant's");
    assert.match(block, /const caught = armed && !rigThrew && \(failedIn\.get\(want\) \|\| 0\) > 0;/,
      "a plant counts as caught without being armed, or when the rig crashed");
    assert.match(block, /if \(caught\) \{[\s\S]*?say\(`PLANT \$\{PLANT\}: CAUGHT at step \$\{want\}`\);\s*Deno\.exit\(1\);\s*\}/,
      "a caught plant does not end on `PLANT <name>: CAUGHT at step <n>` and exit 1");
    assert.equal((block.match(/CAUGHT at step/g) || []).length, 1, "a second path prints CAUGHT");
    assert.match(block, /plantNotCaught\(why\);\s*$/, "a missed plant does not end on its NOT CAUGHT line");
    assert.match(JOURNEY, /function plantNotCaught\(why\) \{\s*console\.log\(`PLANT \$\{PLANT\}: NOT CAUGHT — \$\{why\}`\);\s*Deno\.exit\(1\);\s*\}/,
      "a missed plant's last line is not `PLANT <name>: NOT CAUGHT — <why>`, or it does not exit 1");
    const reasons = JOURNEY.match(/const NOT_CAUGHT = Object\.freeze\(\{([\s\S]*?)\}\);/);
    assert.ok(reasons, "journey.js does not declare the NOT CAUGHT reasons");
    assert.deepEqual([...reasons[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort(),
      ["never armed", "planting failed", "the product let it through"].sort(),
      "the NOT CAUGHT reasons are not exactly: never armed, planting failed, the product let it through");
    assert.match(JOURNEY, /if \(!ok\) plantingFailed = true;/, "a refused planted write is not told apart as planting failed");
    assert.ok(JOURNEY.indexOf("\nif (PLANT) {") < JOURNEY.indexOf("PASS (local"), "a planted run can reach the PASS line");
    for (const [plant, re] of [
      ["answered-by-twin", /plantMust\("PLANTED — raw SQL marks the approval answered approve with answered_by 'twin'", twin\.ok, j\(twin\.error\)\);\s*arm\(\);/],
      ["deny-instead-of-approve", /if \(PLANT === "deny-instead-of-approve"\) arm\(\);/],
      ["tenant-b-borrows-a-bearer", /CONTROL — A's own case_list[\s\S]*?if \(PLANT === "tenant-b-borrows-a-bearer"\) arm\(\);/],
    ]) assert.match(JOURNEY, re, `${plant} is not armed where it takes effect`);
    /* The script: under a plant every exit is 1 (usage's 2 aside), and a
     * journey that died before its account still ends on a PLANT line. */
    assert.match(SCRIPT_TEXT, /^#\s+PLANT <name>: CAUGHT at step <n>$/m, "the script does not show the CAUGHT line");
    assert.match(SCRIPT_TEXT, /^#\s+PLANT <name>: NOT CAUGHT — <never armed \| planting failed \| the product let it through>$/m,
      "the script does not show the NOT CAUGHT line");
    assert.match(SCRIPT_TEXT, /finish\(\) \{\s*if \[ -n "\$PLANT" \]; then\s*\[ -n "\$\{2:-\}" \] && echo "PLANT \$PLANT: NOT CAUGHT — \$2"\s*exit 1\s*fi\s*exit "\$1"\s*\}/,
      "the script's exits do not all become 1 under a plant");
    assert.match(SCRIPT_TEXT, /if \[ -f "\$WORK\/plant-armed" \]; then finish 1 "the product let it through"; fi\s*finish 1 "never armed"/,
      "a journey that died before its account leaves a planted run with no PLANT line");
  });

  it("nothing in the gate can exit outside 0/1/2/3 — exit 4 is gone", () => {
    for (const [name, text] of [["scripts/support-journey-check.sh", SCRIPT_TEXT], ["journey.js", JOURNEY]]) {
      assert.ok(text.length > 0, `${name} is missing`);
      assert.ok(!/exit 4|Deno\.exit\(4\)/.test(text), `${name} can still exit 4`);
    }
    const literal = [
      ...[...SCRIPT_TEXT.matchAll(/(?:^|[\s;{(])exit\s+(\d+)\b/gm)].map((m) => Number(m[1])),
      ...[...SCRIPT_TEXT.matchAll(/\bfinish\s+(\d+)\b/g)].map((m) => Number(m[1])),
      ...[...JOURNEY.matchAll(/Deno\.exit\((\d+)\)/g)].map((m) => Number(m[1])),
    ];
    assert.ok(literal.includes(0) && literal.includes(1) && literal.includes(2) && literal.includes(3),
      `the scan found ${JSON.stringify(literal)} — it is not reading the exits`);
    assert.deepEqual([...new Set(literal)].filter((n) => ![0, 1, 2, 3].includes(n)), [],
      "a literal exit code outside {0, 1, 2, 3}");
    assert.ok(!/Deno\.exit\((?!\d+\))/.test(JOURNEY), "journey.js exits with a computed code");
    assert.ok(SCRIPT_TEXT.includes('case $rc in 0|1|3) ;; *) echo "✗ journey exited $rc, outside 0/1/2/3"; rc=1;; esac'),
      "a deno crash or a stray code from the journey is not mapped to 1");
    assert.match(SCRIPT_TEXT, /--allow-run=psql/, "the ruled deno permission is gone");
    assert.match(SCRIPT_TEXT, /DENO PERMISSIONS — THE RULED SET/, "the script does not say --allow-run=psql is the ruled permission");
  });

  it("every plant maps to a step the journey has", () => {
    const steps = JOURNEY.match(/const STEPS = \{([\s\S]*?)\n\};/);
    assert.ok(steps, "journey.js does not declare STEPS");
    const stepNumbers = [...steps[1].matchAll(/^\s*(\d+):/gm)].map((m) => Number(m[1]));
    assert.deepEqual(stepNumbers, [1, 2, 3, 4, 5, 6, 7], "the journey does not have exactly the seven steps");
    for (const [k, n] of Object.entries(plants)) {
      assert.ok(stepNumbers.includes(n), `plant ${k} names step ${n}, which the journey does not have`);
      assert.ok(SCRIPT_TEXT.includes(`SUPPORT_JOURNEY_PLANT=${k} `) && new RegExp(`must go red at step ${n}\\b`).test(
        SCRIPT_TEXT.split("\n").find((l) => l.includes(`SUPPORT_JOURNEY_PLANT=${k} `)) || ""),
      `the script does not name ${k} with its step ${n}`);
    }
  });

  it("the wave-2 contract is what the steps hold", () => {
    assert.ok(JOURNEY.includes('"With no delay you will be refunded."'), "step 3 does not try #137's sentence");
    assert.match(JOURNEY, /lie\.status === 422 && lie\.body\.reason === "draft_refused_by_check"/,
      "a dishonest body is not required to be refused 422 draft_refused_by_check");
    assert.match(JOURNEY, /closed\.verdict === "PASS"/, "step 6 does not read the verdict PASS from the database");
    assert.match(JOURNEY, /close2\.status === 409/, "a second close is not required to be 409");
    assert.match(JOURNEY, /late\.status === 409 && late\.body\.reason === "case_closed"/,
      "a send on the closed case is not required to be 409 case_closed");
    assert.match(JOURNEY, /outAfterLate\.n === outBeforeLate\.n/, "the late send's outbound rows are not counted in the database");
    assert.match(JOURNEY, /fake\.sent\.length === sentBeforeLate && fake\.attempts\.length === attemptsBeforeLate/,
      "the late send's fake sends are not counted");
    assert.match(JOURNEY, /select coalesce\(string_agg\(distinct verdict, ','\), ''\) from public\.customer_cases/,
      "the case verdict vocabulary is not read from the database");
    assert.match(JOURNEY, /select coalesce\(string_agg\(distinct status, ','\), ''\) from public\.case_drafts/,
      "the draft status vocabulary is not read from the database");
    assert.ok(JOURNEY.includes('const CASE_VERDICTS = Object.freeze(["PASS", "FAIL", "UNVERIFIED"]);'),
      "the verdict vocabulary is not exactly PASS / FAIL / UNVERIFIED");
    assert.ok(JOURNEY.includes(
      'const DRAFT_STATUSES = Object.freeze(["refused", "awaiting_approval", "denied", "sending", "sent", "send_failed"]);'),
    "the draft statuses are not exactly the six the panel renders");
    assert.ok(!/INCONCLUSIVE/.test(JOURNEY), "the journey names INCONCLUSIVE, a verdict word the contract does not have");
  });

  it("every planted defect is named in the script a person runs", () => {
    for (const k of Object.keys(plants)) {
      assert.ok(SCRIPT_TEXT.includes(`SUPPORT_JOURNEY_PLANT=${k} `),
        `scripts/support-journey-check.sh does not show how to plant ${k}`);
    }
  });

  it("sends are counted in the DATABASE, not only in the fake connector's own array", () => {
    assert.match(JOURNEY, /fake\.sent\.length === 0/, "nothing-sent is not read from the fake");
    assert.match(JOURNEY, /fake\.sent\.length === 1/, "exactly-one-send is not read from the fake");
    const outboundCounts = JOURNEY.match(/from public\.case_messages where [^`]*direction = 'outbound'/g) || [];
    assert.ok(outboundCounts.length >= 2,
      "the outbound case_messages rows are not counted by SQL both before approval and after the sends");
    assert.match(JOURNEY, /out4\.n === 0/, "0 outbound rows before approval is not a database count");
    assert.match(JOURNEY, /out5\.n === 1/, "exactly 1 outbound row after approval is not a database count");
    assert.match(JOURNEY, /select 1 from public\.customer_cases where workspace_id = \$\{sqlText\(wsA\)\}/,
      "the case opened by intake is not counted in the database");
    for (const table of ["customer_cases", "case_drafts", "case_messages"]) {
      assert.ok(JOURNEY.includes(`from public.${table} where workspace_id = \${sqlText(wsB)}`),
        `B's ${table} is not counted in the database`);
    }
    assert.match(JOURNEY, /Promise\.all\(\[sendOnce\(\), sendOnce\(\)\]\)/, "the two sends are not concurrent");
    assert.match(JOURNEY, /proposal->>'body_sha256'/, "the sent body is not compared with what the user approved");
  });

  it("the blindness check has a control, so an empty read cannot pass it", () => {
    assert.match(JOURNEY, /CONTROL — A's own case_list/, "B's empty case_list would pass with nothing to compare it to");
  });

  it("every run prints the scripted drafter and the fake connector", () => {
    assert.ok(JOURNEY.includes(
      'const DRAFTER_LINE = "drafter: scripted template · connector: fake://support-outbox — no email is sent";'),
    "journey.js no longer says what drafted and what sent");
    assert.ok((JOURNEY.match(/say\(`\s*\$\{DRAFTER_LINE\}`\)/g) || []).length >= 2,
      "the drafter and connector line is not printed both at the start and in the account");
    assert.match(JOURNEY, /installSupportConnector\(fake\)/, "the fake connector is not installed through the one door");
    assert.match(JOURNEY, /functions\/_shared\/support-connector\.ts/,
      "the connector door is not imported from the module the handler resolves");
    assert.match(JOURNEY, /outbound fetch refused/, "the handlers' outbound fetch is not refused and counted");
  });

  it("no file in this harness is named like a *-run.js harness", () => {
    for (const p of [JOURNEY_PATH, DENO_JSON]) assert.ok(!/-run\.js$/.test(p), p);
  });
});
