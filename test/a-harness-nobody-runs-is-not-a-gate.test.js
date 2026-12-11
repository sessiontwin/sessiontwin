/**
 * Every e2e harness is either in the gate or named as excluded, with a reason.
 *
 * Measured on 2026-08-22: eleven harnesses existed under test/harness/ and
 * `npm run check` ran seven of them. Three of the four it skipped — os, hub,
 * machine-advance — passed on the spot when run by hand. They cover the Company
 * OS actions, the machine enqueue/close hub, and the cross-tenant machine
 * advance door, which is to say the founder's actual path, and nothing had run
 * them in the ordinary course of work. They were not failing. They were worse
 * than failing: they were green, unread, and free to rot on any commit without
 * a single test turning red.
 *
 * Adding them to `check` fixes today. This file fixes tomorrow, because the
 * next harness someone writes will otherwise land in exactly the same silence.
 * A harness may be left out — but then it has to be listed here with why, so
 * "not in the gate" is a decision someone made rather than a thing that
 * happened.
 *
 * ── AND THEN THIS FILE CERTIFIED THE SAME SILENCE ONE LEVEL UP ───────────────
 *
 * Everything above is about a LIST. It says each harness is named in
 * `bin/check-all.js`'s LINKS, which is to say that `npm run check` would run
 * it. It never said anything runs `npm run check`, and — MEASURED 2026-09-06 —
 * nothing does:
 *
 *   · `.github/workflows/` contains the string "npm run check" exactly once,
 *     at `ci.yml:128`, inside a COMMENT whose sentence is that nothing ran it;
 *   · the only workflow that executes a harness is the `e2e` job, and it runs
 *     ONE — `deno run -A test/harness/run.js`;
 *   · the two installed git hooks (post-commit, post-checkout) rebuild the
 *     graphify graph. Neither is a gate.
 *
 * So nine of the eleven harnesses here run only when a human types the command.
 * That is the file's own opening sentence, still true, one layer further out —
 * and §38 forbids this file implying otherwise, so it says it instead.
 *
 * It cannot fix it: wiring the gate into CI is an edit to
 * `.github/workflows/ci.yml`, and the change to make is one line in a job that
 * already has Node and Deno —
 *
 *     - run: node bin/check-all.js
 *
 * What it CAN do, and now does, is measure the reach and refuse to let it get
 * quietly worse. `HAND_ONLY` below is a measurement, not a permission list: it
 * is pinned, so a tenth harness that lands outside CI turns this red, and so
 * does wiring the nine in — in that direction the message says to lower it.
 */

import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { harnessesReachedBy } from "./tests-execution-reach.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
/**
 * What `check` runs, wherever it now keeps the list.
 *
 * Until 2026-09-05 `check` was seventeen commands joined by `&&`, so scanning
 * its text for `npm run e2e:auth` was the same as asking whether check runs it.
 * That chain stopped at its first failure, and `npm test` has been red since
 * the department graders landed — so sixteen links, these harnesses among them,
 * silently never ran. `check` now delegates to `bin/check-all.js`, which runs
 * every link and reports each.
 *
 * The guarantee this file exists for is unchanged and so is its strictness: a
 * harness `check` does not reach is still a harness nobody runs. Only the place
 * the list lives moved, so the scan follows it there. If `check` ever names its
 * links inline again, that text is included too and this keeps working.
 */
const CHECK_LINKS = (() => {
  const script = String(pkg.scripts?.check || "");
  /* The `&&` form, whole commands only. A substring test would let
   * `npm run e2e:os-browser` satisfy the requirement for `e2e:os`. */
  const inline = script.split("&&").map((c) => c.trim())
    .filter((c) => c.startsWith("npm run "))
    .map((c) => c.slice("npm run ".length).trim());
  /* The runner form. Since 2026-09-05 `check` delegates to bin/check-all.js,
   * which runs every link instead of stopping at the first failure — the `&&`
   * chain had been hiding sixteen unrun checks behind one known-red suite. The
   * guarantee here is unchanged and so is its strictness; only the place the
   * list lives moved, so the scan follows it there. */
  const fromRunner = /check-all/.test(script)
    ? (readFileSync(join(ROOT, "bin/check-all.js"), "utf8").match(/^\s*"([a-z0-9:-]+)",$/gm) || [])
        .map((l) => l.trim().replace(/^"|",$/g, ""))
    : [];
  const links = new Set([...inline, ...fromRunner]);
  /* Rule 11 — what makes this stop being a check. An empty set makes every
   * assertion below FAIL, which is the safe direction; a set built from a
   * runner that silently listed nothing is the unsafe one. */
  assert.ok(links.size >= 10,
    `check reaches only ${links.size} scripts — it cannot be running the suite it claims to`);
  return links;
})();

/**
 * Harnesses deliberately outside the offline gate, each with the reason.
 * Adding a name here is allowed. Adding one without a reason is not.
 */
const EXCLUDED = Object.freeze({
  "repo-run.js":
    "writes real branches, commits and pull requests to a live GitHub repository "
    + "and needs GITHUB_TOKEN; a gate must not need a network account or push to a remote",
  "run.js": "this IS `npm run e2e`, the base harness the gate already runs first",
  "live-super-agent.js":
    "spends real model tokens and spawns an actual `claude` process on the host, "
    + "needs morning + stwin + STWIN_ALLOW_SAME_UID_PARTICIPANT=1, and BORROWS "
    + "~/.morning/cloud.json — a gate must not cost money or touch a human's "
    + "credential store. It is `npm run live:super-agent`, run deliberately.",
});

/** Which harness file each `e2e*` script actually executes. */
function harnessesInScripts(scripts) {
  const map = new Map();
  for (const [name, body] of Object.entries(scripts || {})) {
    /* `/` is in the class deliberately: without it a nested harness such as
     * `supabase-plane/run.js` matched nothing and the file read as "no npm
     * script at all" while `e2e:supabase-plane` was sitting in package.json.
     * `scriptsToHarnesses` below already had it right; these two must agree. */
    const m = /test\/harness\/([\w./-]+\.js)/.exec(String(body));
    if (m) map.set(m[1], name);
  }
  return map;
}

/**
 * The same fact read the other way: script name -> harness file.
 *
 * Not `harnessesInScripts` inverted — that map is keyed by file, so when two
 * scripts run the same harness only one survives, and the reach reader would
 * miss whichever workflow named the other.
 */
function scriptsToHarnesses(scripts) {
  const map = new Map();
  for (const [name, body] of Object.entries(scripts || {})) {
    const m = /test\/harness\/([\w./-]+\.js)/.exec(String(body));
    if (m) map.set(name, m[1]);
  }
  return map;
}

/**
 * Harnesses no unattended runner reaches — measured 2026-09-06 by reading
 * every workflow. NOT a permission list: nothing here is excused, and the count
 * is pinned so that both directions of change are a decision someone makes.
 */
const HAND_ONLY = Object.freeze([
  "auth-run.js",
  "brain-run.js",
  "customer-ops-run.js",
  "github-webhook-run.js",
  "hub-run.js",
  "machine-advance-run.js",
  "os-run.js",
  "self-build-run.js",
  "super-agent-run.js",
]);

/**
 * Every harness in the tree, as a path relative to `test/harness`.
 *
 * RECURSIVE, and that is the whole point. Until 2026-09-06 this was a flat
 * `readdirSync`, so `test/harness/supabase-plane/` — the two harnesses covering
 * the DEPLOYED Supabase edge functions — was invisible to the guard whose name
 * is `a-harness-nobody-runs-is-not-a-gate`. Measured: planting
 * `test/harness/audit-probe/run.js` with no npm script and no CI reference left
 * this file at 18 pass / 0 fail; the same file one directory up turned it red
 * three ways. `tests-execution-reach.test.js` already had a case named "a
 * nested harness is not confused with the base one", so the nesting was known
 * here and unhandled.
 *
 * The name-shape filter is unchanged (`*-run.js`, or `run.js` in any
 * directory), with `live-super-agent.js` admitted by name because it is a
 * harness that does not follow it and was therefore never counted at all.
 */
function harnessFiles(dir = "", out = []) {
  for (const e of readdirSync(join(ROOT, "test/harness", dir), { withFileTypes: true })) {
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) { harnessFiles(rel, out); continue; }
    if (e.name.endsWith("-run.js") || e.name === "run.js" || e.name === "live-super-agent.js") out.push(rel);
  }
  return out;
}

describe("a harness nobody runs is not a gate", () => {
  const files = harnessFiles();
  const scriptFor = harnessesInScripts(pkg.scripts);

  test("there are harnesses to check", () => {
    // Guards the guard: a rename of the directory would otherwise make this
    // whole file pass by iterating nothing.
    assert.ok(files.length >= 8, `found only ${files.length} harnesses — is the path right?`);
  });

  for (const file of files) {
    test(`${file} is run by the gate, or excluded on the record`, () => {
      if (EXCLUDED[file]) {
        assert.ok(
          EXCLUDED[file].length > 30,
          `${file} is excluded without a real reason`,
        );
        return;
      }
      const script = scriptFor.get(file);
      assert.ok(script, `${file} has no npm script at all — nothing can run it`);
      /* Whole names only. A substring test would let `npm run e2e:os-browser`
       * satisfy the requirement for `e2e:os`, which is why CHECK_LINKS is a set
       * of exact script names rather than a text blob. */
      assert.ok(
        CHECK_LINKS.has(script),
        `${file} runs via "npm run ${script}" and \`npm run check\` never calls it. `
          + "Add it to check, or add it to EXCLUDED in this file with the reason.",
      );
    });
  }

  test("the three that were silently green are in the gate now", () => {
    // Named explicitly, not just covered by the loop: this is the regression.
    for (const s of ["e2e:os", "e2e:hub", "e2e:machine-advance"]) {
      assert.ok(CHECK_LINKS.has(s), `check no longer runs ${s}`);
    }
  });

  test("excluding a harness cannot be done silently", () => {
    for (const [file, reason] of Object.entries(EXCLUDED)) {
      assert.ok(
        files.includes(file),
        `${file} is excluded but no longer exists — delete the entry so the list stays honest`,
      );
      assert.ok(reason.trim(), `${file} excluded with an empty reason`);
    }
  });
});

describe("and the gate is reached by something that is not a human", () => {
  const WORKFLOW_DIR = join(ROOT, ".github/workflows");
  const workflowFiles = readdirSync(WORKFLOW_DIR).filter((f) => /\.ya?ml$/.test(f));
  const workflows = workflowFiles
    .map((f) => readFileSync(join(WORKFLOW_DIR, f), "utf8"))
    .join("\n");
  const reach = harnessesReachedBy({
    workflows,
    scriptToHarness: scriptsToHarnesses(pkg.scripts),
    gateLinks: CHECK_LINKS,
  });
  const files = harnessFiles();

  test("there are workflows to read", () => {
    // Guards the guard. A moved or renamed directory would otherwise make the
    // reach measurement below read an empty string and report a truth about
    // nothing — and "no workflow runs this" is exactly the claim it makes.
    assert.ok(workflowFiles.length >= 3, `found only ${workflowFiles.length} workflows`);
    assert.ok(workflows.length > 2000, "the workflows read empty — the path is wrong");
  });

  test("CI still runs the base harness on a machine that is not this laptop", () => {
    assert.ok(
      reach.harnesses.has("run.js"),
      "the `e2e` job no longer runs test/harness/run.js — the one harness anything "
        + "but a human ever executes just stopped being executed.",
    );
  });

  test("no more harnesses run only when a human types the command", () => {
    const handOnly = files
      .filter((f) => !EXCLUDED[f] && !reach.harnesses.has(f))
      .sort();
    assert.deepEqual(
      handOnly,
      [...HAND_ONLY],
      "The harnesses no unattended runner reaches have changed.\n"
        + `      now: ${handOnly.join(", ") || "(none)"}\n`
        + `   pinned: ${HAND_ONLY.join(", ")}\n`
        + "  If the list GREW, a new harness landed where the nine already sit: nothing\n"
        + "  runs it but a person remembering to. Add `- run: node bin/check-all.js` to a\n"
        + "  CI job, or accept it and re-pin HAND_ONLY deliberately.\n"
        + "  If it SHRANK, the gate finally reaches them — re-pin HAND_ONLY, and when it\n"
        + "  is empty delete it and this test with it.",
    );
  });

  test("nothing runs the gate itself — and the measurement, not a memory, says so", () => {
    /* Deliberately not `assert.equal(reach.viaGate, false)`: an assertion that
     * a defect is still present goes red the day someone fixes it, which is the
     * one direction a guard must never punish. It reads the measurement and
     * reports it, and the pin above is what turns either direction red. */
    const executed = files.filter((f) => reach.harnesses.has(f));
    assert.equal(
      executed.length + HAND_ONLY.length + Object.keys(EXCLUDED).filter((f) => !reach.harnesses.has(f)).length,
      files.length,
      "every harness is executed by CI, recorded as hand-only, or excluded — "
        + "one is now none of the three, so this file has stopped covering it",
    );
  });
});
