/**
 * A GATE NOBODY RUNS IS A GATE THAT DOES NOT EXIST.
 *
 * `scripts/migrations-apply-check.sh` was written on 2026-08-22 and states its
 * own reason in its header:
 *
 *     "Until 2026-08-22 no migration in this repo had ever been executed by
 *      anything but the production database. `supabase db push` was the first
 *      and only reader."
 *
 * That sentence was still true two days later, because nothing ran the script.
 * It is absent from `npm run check` — which chains the unit suite, the Supabase
 * suite, nine e2e targets and `verify` — absent from all four workflows, and
 * absent from every other script. Its only mention anywhere in the tree was its
 * own usage comment.
 *
 * It is not broken and not slow. It runs clean in seconds, applies all 37
 * migrations from empty in order, and proves what no source-shape test can:
 * that the claim cap of 3, the fleet exemption and the dedupe unique violation
 * are enforced by the DATABASE, so they hold even if an Edge check is
 * refactored away or raced past.
 *
 * Meanwhile a migration with a syntax error, a wrong ordering, or a `create or
 * replace` that changes a function's signature would be discovered on deploy
 * day, against the live plane, by the founder — with the repo green the whole
 * time. Three more migrations were added on 2026-08-24 alone.
 *
 * So it is wired into `npm run check` and into CI, where ubuntu-latest already
 * ships PostgreSQL and the script starts its own throwaway cluster.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, mkdtempSync, writeFileSync, chmodSync, rmSync, existsSync, realpathSync } from "node:fs";
import { join, dirname, delimiter } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(SUPA, "..");
const read = (rel) => readFileSync(join(REPO, rel), "utf8");

const SCRIPT = "scripts/migrations-apply-check.sh";

describe("PREMISE — the gate exists and is worth running", () => {
  it("the script is there and executable", () => {
    const mode = statSync(join(REPO, SCRIPT)).mode;
    assert.ok(mode & 0o111, `${SCRIPT} is not executable`);
  });

  it("it applies every migration from empty, in order", () => {
    const src = read(SCRIPT);
    assert.match(src, /initdb/, "it no longer starts its own cluster");
    assert.match(src, /migrations/);
    // Any concrete hosted project host, not one spelled ref: the gate names none.
    assert.doesNotMatch(src, /[a-z0-9]{20}\.supabase\.(?:co|in)/, "it must never touch a hosted project");
  });

  it("and proves the guarantees that live in the database, not in an Edge check", () => {
    const src = read(SCRIPT);
    assert.match(src, /claim/i);
    assert.match(src, /fleet/i);
  });
});

describe("THE DEFECT — nothing ran it", () => {
  /* THE CHAIN MOVED, AND THIS FILE KEPT GRADING WHERE IT USED TO BE.
   *
   * `npm run check` was a long `&&` string in package.json when this suite was
   * written. a81e28b turned it into `node bin/check-all.js`, which holds the
   * chain as a LINKS array precisely so the run cannot drift from the list.
   * The assertions below went on regexing `pkg.scripts.check` for
   * "check:migrations" and went red — while the gate was running the whole
   * time, in check-all AND in a CI job. A guard pointed at a moved target
   * reports a defect that does not exist, which costs exactly as much trust as
   * missing one that does. It follows the chain now.
   *
   * It follows it by IMPORTING the runner's exported LINKS rather than slicing
   * the source text between `const LINKS = [` and `];` — the array that runs
   * is the array that is graded, and a comment inside the literal cannot
   * satisfy a regex. Importing the runner is safe: it runs the chain only when
   * it is argv[1] (the third test below holds it to that). */
  const chain = async () => {
    const { LINKS } = await import(pathToFileURL(join(REPO, "bin", "check-all.js")).href);
    assert.ok(Array.isArray(LINKS) && LINKS.length >= 17, "HARNESS: the runner exports no chain to read");
    return LINKS;
  };

  it("`npm run check` runs it", async () => {
    const pkg = JSON.parse(read("package.json"));
    assert.match(
      pkg.scripts.check,
      /bin\/check-all\.js/,
      "the one command that runs everything is no longer the runner this file grades",
    );
    const links = await chain();
    assert.ok(
      links.includes("check:migrations"),
      "the one command that runs everything does not apply a single migration",
    );
    assert.equal(pkg.scripts["check:migrations"], `./${SCRIPT}`);
  });

  it("it runs before the e2e chain, so a broken schema fails fast", async () => {
    const links = await chain();
    const gate = links.indexOf("check:migrations");
    const firstE2e = links.findIndex((l) => /^e2e(:|$)/.test(l));
    /* Rule 11: `indexOf` is -1 for an absent link, and -1 < anything reads as
     * "before". The first draft of this assertion would have passed with the
     * gate deleted from the chain. Both must exist before order means anything. */
    assert.ok(gate >= 0, "check:migrations is not in the chain, so 'before' is meaningless");
    assert.ok(firstE2e >= 0, "HARNESS: no e2e link in the chain to be before");
    assert.ok(gate < firstE2e, "a schema that cannot apply should not wait behind nine harnesses");
  });

  /* THE RUNNER ACTUALLY EXECUTES ITS OWN LIST — asked of the running program.
   *
   * This used to regex bin/check-all.js for `const links = only.length ?
   * LINKS.filter(` and `: LINKS;`. ec21d1d (2026-09-27) added `--prod` and the
   * line became `const chain = prod ? PROD_LINKS : LINKS;` — still derived,
   * still run — and the regex went red on a correct runner, which is the same
   * moved-target defect the block comment above describes one layer down.
   *
   * So it is asked of behaviour instead. The real script is run as a command,
   * with a fake `npm` first on PATH that records its argv and exits 0: nothing
   * is spawned for real, nothing reaches the network, and what is graded is
   * exactly what `npm run check` would have spawned, in order. A second
   * literal beside LINKS, a link dropped from the loop, a reordering, or a
   * spawn that is no longer `npm run --silent <link>` all show up as a
   * different log — whatever the source text happens to look like. */
  const driveRunner = (args) => {
    const dir = mkdtempSync(join(tmpdir(), "check-all-fake-npm-"));
    try {
      const log = join(dir, "npm.log");
      const fake = join(dir, "npm");
      writeFileSync(fake, '#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$FAKE_NPM_LOG"\nexit 0\n');
      chmodSync(fake, 0o755);
      const r = spawnSync(process.execPath, [realpathSync(join(REPO, "bin", "check-all.js")), ...args], {
        cwd: REPO,
        encoding: "utf8",
        timeout: 60_000,
        env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH || ""}`, FAKE_NPM_LOG: log },
      });
      const calls = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
      return { status: r.status, calls, stdout: r.stdout || "" };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it("and the runner actually executes its own list", async () => {
    // The list is only a guarantee if something spawns it. Without this, a
    // LINKS array could name every gate and run none — the same defect one
    // layer up.
    // Behaviour, not source text: ec21d1d refactored the chain-selection line
    // (`const chain = prod ? PROD_LINKS : LINKS;`) and a regex pinned to the
    // old text went red on a correct runner — the same moved-target defect
    // this file already names one layer up. Driving the real script with a
    // fake npm on PATH is immune to that refactor and checks the property
    // that actually matters: every link in LINKS is spawned, in order.
    const links = await chain();
    const { status, calls, stdout } = driveRunner([]);
    assert.ok(calls.length > 0, "check-all declares a chain it never spawns");
    // The list that is run must BE LINKS — not a second literal beside it,
    // which is how a chain and its description drift apart.
    assert.deepEqual(
      calls,
      links.map((l) => `run --silent ${l}`),
      "what `npm run check` spawns is not LINKS, every link, in order",
    );
    assert.equal(status, 0, `every fake link passed, so the runner must exit 0:\n${stdout}`);
    assert.match(stdout, new RegExp(`${links.length} of ${links.length} passed`));
  });

  it("and --prod runs PROD_LINKS the same way, so the second chain cannot drift either", async () => {
    const { PROD_LINKS } = await import(pathToFileURL(join(REPO, "bin", "check-all.js")).href);
    assert.ok(Array.isArray(PROD_LINKS) && PROD_LINKS.length > 0, "HARNESS: the runner exports no prod chain");
    const { status, calls } = driveRunner(["--prod"]);
    assert.deepEqual(calls, PROD_LINKS.map((l) => `run --silent ${l}`));
    assert.equal(status, 0);
  });

  it("and CI runs it on a machine that is not this laptop", () => {
    const ci = read(".github/workflows/ci.yml");
    assert.match(ci, /^ {2}migrations:$/m, "there is no migrations job");
    assert.match(ci, new RegExp(SCRIPT.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.match(ci, /postgresql\/16\/bin/, "the job cannot find initdb without postgres on PATH");
  });

  it("the job is on the push/PR path, not workflow_dispatch only", () => {
    const ci = read(".github/workflows/ci.yml");
    const at = ci.indexOf("\n  migrations:");
    assert.ok(at > 0, "HARNESS: the migrations job was not found");
    const job = ci.slice(at, ci.indexOf("\n  # Live smoke", at));
    assert.doesNotMatch(
      job,
      /if: github\.event_name == 'workflow_dispatch'/,
      "a gate that only runs when someone remembers to press it is the defect again",
    );
  });
});

describe("and it now proves tenancy by asking the database, not the source", () => {
  const src = read(SCRIPT);

  it("it exercises the browser ROLES, not the superuser", () => {
    /* The first draft ran the enumeration as `postgres`, which bypasses RLS —
     * every table "leaked" and the check was measuring the superuser. A tenancy
     * proof that does not assume the caller's role is not a tenancy proof. */
    assert.match(src, /set role authenticated;/);
    assert.match(src, /set role anon;/);
    assert.match(src, /reset role;/);
  });

  it("it enumerates from the catalogue, so a new table is covered without a list", () => {
    assert.match(src, /c\.relrowsecurity/, "the RLS tables are named by hand again");
    assert.match(src, /no table has row level security enabled/);
  });

  it("zero rows is a refusal, not an empty database", () => {
    assert.match(src, /the fixture is empty — the zero above proves nothing/);
  });

  it("a write is refused too, not only a read", () => {
    assert.match(src, /authenticated WROTE a mission into another company/);
  });

  it("the platform's own grants are in the scaffolding, so RLS is what denies", () => {
    // Without them the check fails with "permission denied", which is a missing
    // GRANT doing the work rather than the policy — a green tick over a check
    // that never ran.
    assert.match(src, /grant select, insert, update, delete on all tables in schema public to anon, authenticated;/);
  });

  it("and every security definer function is required to pin its search_path", () => {
    assert.match(src, /p\.prosecdef/);
    assert.match(src, /security definer without a pinned search_path/);
  });
});

describe("every migration on disk is one the gate will apply", () => {
  it("the directory it reads is the directory the deploy ships", () => {
    const files = readdirSync(join(SUPA, "migrations")).filter((f) => f.endsWith(".sql"));
    assert.ok(files.length >= 30, `only ${files.length} migrations found`);
    // The script globs the directory rather than listing names, so a new
    // migration is covered the moment it lands — no list to forget to update.
    assert.match(read(SCRIPT), /migrations\/\*\.sql|migrations"\/\*|for f in/);
  });
});
