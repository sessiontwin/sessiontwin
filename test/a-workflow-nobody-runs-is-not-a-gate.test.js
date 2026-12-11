/**
 * A WORKFLOW NOBODY RUNS IS NOT A GATE.
 *
 * Lane S6 added two things: a `browser` job in `.github/workflows/ci.yml` that
 * installs playwright and runs the browser-harness suites, and a new
 * `.github/workflows/uptime.yml` that polls the production health endpoint on
 * a schedule. `uptime.yml`'s own header says "The job shape is graded from
 * this file by test/a-workflow-nobody-runs-is-not-a-gate.test.js, not by
 * execution" — GitHub Actions billing is blocked (founder item F1), so no run
 * on a real runner can prove either workflow. This file is that promised grade:
 * it reads both workflow files as text and as YAML shape and checks the exact
 * claims the lane made, the same way `test/the-ci-gate-runs-everything-but-the-
 * desks.test.js` grades `ci.yml`'s existing jobs.
 *
 * NOT VERIFIED ON A RUNNER, same as every other CI-shape test in this suite —
 * the workflow's *shape* is what is graded, never its outcome on a machine
 * nobody here can dispatch.
 */

import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, existsSync, mkdtempSync, writeFileSync, chmodSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const pkg = JSON.parse(read("package.json"));

/**
 * Execute one step's `run: |` block under bash, with a stub `curl` first on
 * PATH. The stub records every URL argument it is handed (one per line) and
 * answers the shape the uptime and advance-live steps read: `-o <file>` gets a
 * healthy JSON body and stdout gets `200`; without `-o` the body is printed
 * followed by the status line. `curlUrls` is what the step actually asked for.
 * A step that is not found is a harness failure, never a pass.
 */
function runStep(yml, stepName, env) {
  const lines = yml.split("\n");
  const at = lines.findIndex((l) => l.trim() === `- name: ${stepName}`);
  assert.ok(at >= 0, `harness failure: no step named "${stepName}"`);
  const runAt = lines.findIndex((l, i) => i > at && /^\s+run: \|\s*$/.test(l));
  assert.ok(runAt > at, `harness failure: step "${stepName}" has no run block`);
  const indent = lines[runAt].match(/^(\s*)/)[1].length + 2;
  const body = [];
  for (let i = runAt + 1; i < lines.length; i++) {
    const l = lines[i];
    if (l.trim() !== "" && l.match(/^(\s*)/)[1].length < indent) break;
    body.push(l.slice(indent));
  }
  const dir = mkdtempSync(join(tmpdir(), "wf-step-"));
  try {
    const log = join(dir, "curl.log");
    const stub = join(dir, "curl");
    writeFileSync(stub, [
      "#!/bin/bash",
      "out=''",
      "while [ $# -gt 0 ]; do",
      '  case "$1" in',
      '    -o) out="$2"; shift 2;;',
      '    -w|-m|--max-time|-X|-H|--data) shift 2;;',
      '    -*) shift;;',
      `    *) echo "$1" >> ${JSON.stringify(log)}; shift;;`,
      "  esac",
      "done",
      `body='{"ok":true,"advanced":[],"signals":{"tick_age_s":12},"db":{"ok":true}}'`,
      'if [ -n "$out" ]; then printf "%s" "$body" > "$out"; printf "200"; else printf "%s\\n200" "$body"; fi',
      "",
    ].join("\n"));
    chmodSync(stub, 0o755);
    const r = spawnSync("bash", ["-e", "-c", body.join("\n")], {
      env: { PATH: `${dir}:${process.env.PATH}`, RUNNER_TEMP: dir, ...env },
      encoding: "utf8",
      timeout: 30_000,
    });
    assert.ok(r.status !== null, `harness failure: the step did not exit (signal ${r.signal})`);
    const curlUrls = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
    return { status: r.status, out: `${r.stdout}${r.stderr}`, curlUrls };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Jobs of a workflow: their `run:` commands in order (block scalars included),
 * and the job's full text — the same shape `the-ci-gate-runs-everything-but-
 * the-desks.test.js` already uses to grade `ci.yml`, rewritten here rather than
 * imported because that file does not export it.
 */
function parseJobs(yml) {
  const lines = yml.split("\n").map((l) => (/^\s*#/.test(l) ? "" : l));
  const start = lines.findIndex((l) => /^jobs:\s*$/.test(l));
  assert.notEqual(start, -1, "no `jobs:` in the workflow");
  const out = new Map();
  let current = null;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (/^\S/.test(line)) break;
    const head = line.match(/^ {2}([A-Za-z0-9_-]+):\s*$/);
    if (head) {
      current = { runs: [], text: "" };
      out.set(head[1], current);
      continue;
    }
    if (!current) continue;
    current.text += `${line}\n`;
    const m = line.match(/^(\s*)(?:-\s+)?run:\s*(.*)$/);
    if (!m) continue;
    const [, indent, rest] = m;
    if (!["|", ">", "|-", ">-"].includes(rest)) { current.runs.push(rest); continue; }
    for (let j = i + 1; j < lines.length; j++) {
      if (lines[j].trim() === "") continue;
      if (lines[j].match(/^\s*/)[0].length <= indent.length) break;
      current.runs.push(lines[j].trim());
    }
  }
  return out;
}

