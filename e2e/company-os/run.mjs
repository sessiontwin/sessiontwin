#!/usr/bin/env node
/**
 * The Company OS, walked in a real browser, against a local self-host stack.
 *
 *   node e2e/company-os/run.mjs [--out <dir>] [--reuse] [--keep]
 *
 *   1. refuses, by name (DOCKER_ABSENT, exit 3), when Docker is absent;
 *   2. brings the stack up with `node bin/selfhost.mjs up --vendor-deps`
 *      (skipped with --reuse: an already-running `npm run selfhost`);
 *   3. walks every primary journey (journeys.mjs) and records PASS / FAIL /
 *      NOT_MEASURED per step, with a screenshot, in <out>/results.{md,json};
 *   4. tears the stack down with `node bin/selfhost.mjs reset` (deletes the
 *      local database and .selfhost/) unless --keep or --reuse.
 *
 * Exit: 0 every step PASS · 1 a step FAIL or NOT_MEASURED · 2 harness failure
 * (the stack never came up, or the walk could not start) · 3 Docker absent.
 *
 * The worker is `morning watch --once --demo`: a SCRIPTED executor, never a
 * model. See README.md.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DOCKER_ABSENT, Recorder, dockerAbsence, gitHead } from "./lib.mjs";
import { packageDir } from "../../bin/packages.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const argv = process.argv.slice(2);
const flag = (n) => argv.includes(`--${n}`);
const arg = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };

const OUT = resolve(arg("out", join(ROOT, ".selfhost-e2e", new Date().toISOString().replace(/[:.]/g, "-"))));
const REUSE = flag("reuse");
const KEEP = flag("keep") || REUSE;
const MORNING = resolve(arg("morning", join(packageDir("morning", ROOT), "bin", "morning.js")));

process.stdout.write(`company-os e2e: starting — out ${OUT}\n`);

const absent = dockerAbsence();
if (absent) {
  process.stdout.write(`✗ REFUSED ${DOCKER_ABSENT}: ${absent}.\n  This walk needs Docker: the control plane is a local Supabase stack. Nothing was started.\n`);
  process.exit(3);
}
if (!existsSync(MORNING)) {
  process.stdout.write(`✗ HARNESS: the worker is not on disk at ${MORNING} (clone morning beside this checkout, or pass --morning).\n`);
  process.exit(2);
}

mkdirSync(OUT, { recursive: true });
const selfhost = (cmd, extra = []) => spawnSync(process.execPath, [join(ROOT, "bin", "selfhost.mjs"), cmd, ...extra], { cwd: ROOT, stdio: "inherit", env: process.env });

let code = 2;
try {
  if (!REUSE) {
    process.stdout.write("company-os e2e: bringing the stack up (bin/selfhost.mjs up --vendor-deps)\n");
    const up = selfhost("up", ["--vendor-deps"]);
    if (up.status !== 0) {
      process.stdout.write(`✗ HARNESS: the self-host stack did not come up (selfhost up exited ${up.status}). No journey was walked.\n`);
      throw Object.assign(new Error("stack"), { harness: true });
    }
  } else if (!existsSync(join(ROOT, ".selfhost", "plane.json"))) {
    process.stdout.write("✗ HARNESS: --reuse, but .selfhost/plane.json is absent — no running stack to reuse.\n");
    throw Object.assign(new Error("reuse"), { harness: true });
  }

  const require = createRequire(join(ROOT, "package.json"));
  const playwright = require("playwright");
  const { launchChromium } = await import(join(ROOT, "test", "chromium-build.js"));
  const probe = await launchChromium(playwright, { root: ROOT });
  const executablePath = probe.build.executablePath || undefined;
  await probe.browser.close();

  const rec = new Recorder(OUT);
  const { runJourneys } = await import("./journeys.mjs");
  process.stdout.write(`company-os e2e: walking (chromium ${probe.build.kind} ${probe.build.browserVersion || ""}; executor SCRIPTED — morning --demo, cli://script)\n`);
  await runJourneys({ root: ROOT, morningBin: MORNING, out: OUT, rec, chromium: playwright.chromium, executablePath });
  const counts = rec.write({
    finished_at: new Date().toISOString(),
    heads: { sessiontwin: gitHead(ROOT), morning: gitHead(packageDir("morning", ROOT)), stwin: gitHead(packageDir("stwin", ROOT)) },
    executor: "SCRIPTED — morning watch --once --demo (cli://script). No model ran.",
    chromium: probe.build,
  });
  process.stdout.write(`\ncompany-os e2e: PASS ${counts.PASS} · FAIL ${counts.FAIL} · NOT_MEASURED ${counts.NOT_MEASURED} — ${join(OUT, "results.md")}\n`);
  code = counts.FAIL || counts.NOT_MEASURED ? 1 : (rec.steps.length ? 0 : 2);
} catch (e) {
  if (!e.harness) process.stdout.write(`✗ HARNESS: ${e.stack || e}\n`);
  code = 2;
} finally {
  if (!KEEP) {
    process.stdout.write("company-os e2e: tearing down (bin/selfhost.mjs reset)\n");
    selfhost("reset");
  }
}
process.exit(code);
