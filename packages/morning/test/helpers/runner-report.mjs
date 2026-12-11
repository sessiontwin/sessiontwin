// The machine report a real jest (`--json --outputFile=<f>`) and a real vitest
// (`--reporter=json --outputFile=<f>`) write, for this suite's STAND-IN runners.
//
// Why it exists (MORNING6, 2026-11-05): since stwin round 6 (R1) the verifier
// reads jest and vitest only from that report — a run that leaves none grades
// INCONCLUSIVE, whatever it exits. The stand-ins in this suite model file
// selection (configs, excludes, setupFiles) and then run what is left under
// `node --test`; before R1 nothing read their report, so they wrote none. Real
// jest and vitest DO write it when asked. Without this, every stand-in run is
// INCONCLUSIVE and the tests measure the stand-in's missing feature, not the
// product. The shape is jest's (`testResults[].name` is the file,
// `assertionResults[]` its tests), which vitest's json reporter also writes.
//
// Every test node reports is recorded by a node:test reporter module beside
// this file, attributed by file — the same way stwin's own node reporter does.
// A file node reports nothing for (it exited at import) is a FAILED file.

import { mkdtempSync, readFileSync, writeFileSync, realpathSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const EVENTS_REPORTER = join(HERE, "runner-report-events.mjs");

/**
 * The report flags, removed from a stand-in's argv so its own reading of the
 * arguments is unchanged. `{ args, outputFile }`; `outputFile` is null unless
 * the run asked for the report as the real runner is asked.
 */
export function takeReportFlags(argv, runner) {
  const json = runner === "jest" ? "--json" : "--reporter=json";
  const out = argv.find((a) => a.startsWith("--outputFile="));
  const args = argv.filter((a) => a !== json && !a.startsWith("--outputFile="));
  return { args, outputFile: argv.includes(json) && out ? out.slice("--outputFile=".length) : null };
}

/**
 * `node --test` options that also record every test to a file of our own, and
 * keep TAP on stdout. `{ pre, finish(files, cwd) }`; `finish` writes the report
 * (when one was asked for) for the files the stand-in selected.
 */
export function recordFor(outputFile) {
  if (!outputFile) return { pre: [], finish() {} };
  const dir = mkdtempSync(join(tmpdir(), "standin-report-"));
  const events = join(dir, "events.jsonl");
  writeFileSync(events, "");
  return {
    pre: [`--test-reporter=${EVENTS_REPORTER}`, `--test-reporter-destination=${events}`, "--test-reporter=tap", "--test-reporter-destination=stdout"],
    finish(files, cwd) {
      const real = (p) => { try { return realpathSync(p); } catch { return p; } };
      const byFile = new Map();
      for (const line of readFileSync(events, "utf8").split("\n")) {
        if (!line.trim()) continue;
        let e;
        try { e = JSON.parse(line); } catch { continue; }
        if (!e.file) continue;
        const k = real(e.file);
        if (!byFile.has(k)) byFile.set(k, []);
        byFile.get(k).push(e);
      }
      const testResults = files.map((f) => {
        const name = real(resolve(cwd, f));
        const mine = byFile.get(name) || [];
        // node reports a file that failed at import as one test named by its path.
        const synthetic = (e) => real(resolve(cwd, String(e.name))) === name;
        const assertionResults = mine.filter((e) => !synthetic(e)).map((e) => ({ title: e.name, fullName: e.name, ancestorTitles: [], status: e.status, failureMessages: [] }));
        const failed = mine.some((e) => e.status === "failed") || !assertionResults.length;
        return { name, status: failed ? "failed" : "passed", failureMessage: assertionResults.length ? "" : "no test reported", assertionResults };
      });
      const failedTests = testResults.reduce((n, r) => n + r.assertionResults.filter((a) => a.status === "failed").length + (r.assertionResults.length ? 0 : 1), 0);
      writeFileSync(outputFile, JSON.stringify({ success: failedTests === 0, numFailedTests: failedTests, numTotalTestSuites: testResults.length, testResults }));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
