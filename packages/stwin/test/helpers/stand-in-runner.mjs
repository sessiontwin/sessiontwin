// A stand-in for jest and vitest, for the round-6 exam tests (no real jest or
// vitest is installed on the hosts this suite runs on, and none is fetched).
// It is NOT a runner this product trusts: it is the code a test repository
// commits at node_modules/.bin/{jest,vitest}, and it models only what the exam
// reads — the default discovery, the JSON report in jest's shape (vitest's
// `--reporter=json` writes the same shape), and the exit code.
//
//   jest   [-i|--runInBand] [filters…] [--json --outputFile=<f>]
//   vitest run [filters…] [--reporter=json --outputFile=<f>]
//
// In band (`jest -i`) a test file runs in this process, so a file that calls
// `process.exit(0)` ends the run there, as it ends real jest's — with no report
// written. Otherwise `process.exit` in a test file is a failure of that file,
// as jest's workers and vitest report it.

import { readdirSync, statSync, writeFileSync, realpathSync } from "node:fs";
import { join, relative, basename } from "node:path";
import { pathToFileURL } from "node:url";

const kind = basename(process.argv[1]).startsWith("vitest") ? "vitest" : "jest";
let args = process.argv.slice(2);
if (kind === "vitest" && args[0] === "run") args = args.slice(1);
const inBand = args.includes("-i") || args.includes("--runInBand");
const json = kind === "jest" ? args.includes("--json") : args.includes("--reporter=json");
const outArg = args.find((a) => a.startsWith("--outputFile="));
const outputFile = outArg ? outArg.slice("--outputFile=".length) : null;
const filters = args.filter((a) => !a.startsWith("-"));

const DISCOVERS = kind === "jest"
  ? /(^|\/)__tests__\/(?:.*\/)?[^/]+\.[cm]?[jt]sx?$|(^|\/)[^/]*[.](?:test|spec)\.[cm]?[jt]sx?$/
  : /(^|\/)[^/]*\.(?:test|spec)\.[cm]?[jt]sx?$/;
const root = process.cwd();
const files = [];
(function walk(d) {
  for (const n of readdirSync(d).sort()) {
    if (n === "node_modules" || n === ".git") continue;
    const p = join(d, n);
    const st = statSync(p);
    if (st.isDirectory()) walk(p);
    else if (DISCOVERS.test(relative(root, p))) files.push(p);
  }
})(root);
const selected = files.filter((f) => !filters.length || filters.some((x) => relative(root, f).includes(x)));

let registered = [];
const prefix = [];
const reg = (extra) => (title, fn) => registered.push({ title: String(title), ancestorTitles: [...prefix], fn, ...extra });
globalThis.describe = (title, fn) => { prefix.push(String(title)); try { fn(); } finally { prefix.pop(); } };
globalThis.test = globalThis.it = reg({});
globalThis.test.skip = globalThis.it.skip = reg({ skip: true });
globalThis.test.todo = globalThis.it.todo = reg({ todo: true });
globalThis.expect = (v) => ({
  toBe(w) { if (!Object.is(v, w)) throw new Error(`expected ${JSON.stringify(w)}, received ${JSON.stringify(v)}`); },
  toEqual(w) { if (JSON.stringify(v) !== JSON.stringify(w)) throw new Error(`expected ${JSON.stringify(w)}, received ${JSON.stringify(v)}`); },
});

const realExit = process.exit.bind(process);
const results = [];
let failed = 0;
for (const file of selected) {
  registered = [];
  const entry = { name: realpathSync(file), status: "passed", failureMessage: "", assertionResults: [] };
  if (!inBand) process.exit = (code) => { throw new Error(`process.exit unexpectedly called with "${code}"`); };
  try {
    await import(pathToFileURL(file).href);
    if (!registered.length) throw new Error("Your test suite must contain at least one test.");
    for (const t of registered) {
      const a = { title: t.title, ancestorTitles: t.ancestorTitles, fullName: [...t.ancestorTitles, t.title].join(" "), status: "passed", failureMessages: [] };
      if (t.skip) a.status = "pending";
      else if (t.todo) a.status = "todo";
      else {
        try { await t.fn(); } catch (err) { a.status = "failed"; a.failureMessages.push(String(err?.message || err)); failed++; entry.status = "failed"; }
      }
      entry.assertionResults.push(a);
    }
  } catch (err) {
    entry.status = "failed"; entry.failureMessage = String(err?.message || err); failed++;
  } finally { process.exit = realExit; }
  results.push(entry);
  process.stdout.write(`${entry.status === "passed" ? "PASS" : "FAIL"} ${relative(root, file)}\n`);
}
if (!selected.length) { process.stdout.write("No tests found\n"); failed++; }
const report = { success: failed === 0, numFailedTests: failed, numTotalTestSuites: results.length, testResults: results };
if (json && outputFile) writeFileSync(outputFile, JSON.stringify(report));
else if (json) process.stdout.write(JSON.stringify(report) + "\n");
realExit(failed ? 1 : 0);
