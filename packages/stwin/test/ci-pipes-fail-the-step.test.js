// R3.4 — a pipe in CI must not be able to hide the exit code in front of it.
//
// CLAUDE.md, "Instruments that lie on this machine": an exit code captured
// through a pipe lies. `.github/workflows/ci.yml` ran
//
//     FAST=1 STWIN_STEP_MS=40 WHO=$WHO bash demo/run.sh 2>&1 | tee /tmp/demo.log
//
// in a step with no `shell:`, which GitHub runs as `bash -e {0}` — no pipefail.
// The step's status was `tee`'s. The demo could exit 1 and the step was green;
// the same was true of `unattended` and `twin`. Only the grep assertions after
// them stood between a failing demo and a green job, and they read a log.
//
// Three guards here, each at the layer its defect lives at:
//
//   1. every `run:` step containing "|" has an effective shell that is bash
//      with -e and -o pipefail — step `shell:`, else job `defaults.run.shell`,
//      else workflow `defaults.run.shell`. Literal flags: `shell: bash` is not
//      accepted even though GitHub expands it with pipefail, because the guard
//      should not depend on a table that lives outside this repository.
//   2. every job runs the runner preflight (refuse uid 0, short TMPDIR) before
//      any `run:` step — it used to exist in the `test` job only.
//   3. the preflight's root refusal actually refuses: it is executed, under the
//      shell the action names, against a fake `id` (rule 13 — a gate you have
//      not watched refuse is not a gate).
//
// WHAT MAKES THESE STOP BEING CHECKS (rule 11), and what stops that:
//   - a YAML reader that misses steps finds nothing to complain about. The
//     reader below throws on any line it cannot place, its step count is held
//     to a raw line count of `run:` keys, and where python3 + PyYAML exist it is
//     held to PyYAML's reading of the same files.
//   - a detector that never fires. It is run against planted workflows that
//     must be reported, before it is trusted on the real one.
//   - a file that is not there. Both files are read without a fallback.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, rmSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { ran } from "./helpers/spawn.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CI = ".github/workflows/ci.yml";
const PREFLIGHT_USES = "./.github/actions/runner-preflight";
const PREFLIGHT = ".github/actions/runner-preflight/action.yml";

/* ---------------------------------------------------------------------------
 * A reader for the block-style YAML these two files are written in: block
 * mappings, block sequences, plain and quoted scalars, `|` / `>` block
 * scalars. A flow collection (`{ node-version: "22" }`) is kept as its raw
 * text — nothing here needs to look inside one. Anything else throws, naming
 * the line: a reader that skips what it does not understand is how a check
 * stops existing.
 * ------------------------------------------------------------------------- */
const LINE = Symbol("line");

function readYaml(text, file = "<yaml>") {
  const lines = text.split("\n").map((raw, k) => ({ raw, n: k + 1 }));
  let i = 0;
  const indentOf = (s) => s.match(/^ */)[0].length;
  const blank = (s) => /^\s*(#.*)?$/.test(s);
  const skip = () => { while (i < lines.length && blank(lines[i].raw)) i++; };
  const fail = (why) => { throw new Error(`${file}:${lines[Math.min(i, lines.length - 1)].n}: ${why}`); };
  const KEY = /^("(?:[^"\\]|\\.)*"|'[^']*'|[^\s"'#\-{[][^:#]*?|-[^\s:#][^:#]*?)\s*:(?:\s+(.*)|\s*)$/;

  const scalar = (v) => {
    v = v.trim();
    if (v.startsWith('"')) return JSON.parse(v.match(/^"(?:[^"\\]|\\.)*"/)[0]);
    if (v.startsWith("'")) return v.match(/^'((?:[^']|'')*)'/)[1].replace(/''/g, "'");
    return v.replace(/\s+#.*$/, "");
  };
  const key = (k) => (/^["']/.test(k) ? scalar(k) : k.trim());

  function blockScalar(parentIndent) {
    const out = [];
    let base = null;
    while (i < lines.length) {
      const s = lines[i].raw;
      if (/^\s*$/.test(s)) { out.push(""); i++; continue; }
      const ind = indentOf(s);
      if (ind <= parentIndent) break;
      if (base === null) base = ind;
      out.push(s.slice(base));
      i++;
    }
    while (out.length && out[out.length - 1] === "") out.pop();
    return out.join("\n") + "\n";
  }

  function value(rest, indent) {
    const v = rest === undefined ? "" : rest.trim();
    if (v === "" || v.startsWith("#")) {
      i++;
      skip();
      if (i >= lines.length) return null;
      const ind = indentOf(lines[i].raw);
      const isItem = /^-(\s|$)/.test(lines[i].raw.slice(ind));
      if (ind > indent) return node(ind);
      if (ind === indent && isItem) return seq(ind);
      return null;
    }
    if (/^[|>][+-]?\s*(#.*)?$/.test(v)) { i++; return blockScalar(indent); }
    i++;
    return scalar(v);
  }

  function map(indent) {
    const obj = {};
    Object.defineProperty(obj, LINE, { value: lines[i].n });
    for (;;) {
      skip();
      if (i >= lines.length) return obj;
      const raw = lines[i].raw;
      const ind = indentOf(raw);
      if (ind < indent) return obj;
      if (ind > indent) fail(`unexpected indentation ${ind} inside a mapping at ${indent}`);
      if (/^-(\s|$)/.test(raw.slice(ind))) return obj;
      const m = raw.slice(ind).match(KEY);
      if (!m) fail(`cannot read this line as a mapping entry: ${raw.trim()}`);
      const k = key(m[1]);
      if (Object.hasOwn(obj, k)) fail(`duplicate key ${k}`);
      obj[k] = value(m[2], indent);
    }
  }

  function seq(indent) {
    const arr = [];
    for (;;) {
      skip();
      if (i >= lines.length) return arr;
      const raw = lines[i].raw;
      if (indentOf(raw) !== indent || !/^-(\s|$)/.test(raw.slice(indent))) return arr;
      const content = raw.slice(indent + 1).replace(/^ /, "");
      if (KEY.test(content)) {
        // `- key: v` is a mapping whose first key sits two columns in.
        lines[i] = { ...lines[i], raw: " ".repeat(indent + 2) + content };
        arr.push(map(indent + 2));
      } else if (content.trim() === "") {
        i++;
        skip();
        arr.push(node(indentOf(lines[i].raw)));
      } else {
        arr.push(scalar(content));
        i++;
      }
    }
  }

  function node(indent) {
    skip();
    return /^-(\s|$)/.test(lines[i].raw.slice(indent)) ? seq(indent) : map(indent);
  }

  skip();
  const doc = map(0);
  skip();
  if (i < lines.length) fail("content left over after the top-level mapping");
  return doc;
}

/* ---------------------------------------------------------------------------
 * The rule.
 * ------------------------------------------------------------------------- */

/** bash, with -e and -o pipefail, in any of the spellings bash accepts. */
function failsOnPipe(shell) {
  if (typeof shell !== "string") return false;
  const argv = shell.trim().split(/\s+/);
  if (argv[0] !== "bash") return false;
  let e = false, pipefail = false;
  for (let k = 1; k < argv.length; k++) {
    const a = argv[k];
    if (!/^-[a-zA-Z]+$/.test(a)) continue;
    if (a.includes("e")) e = true;
    if (a.endsWith("o") && argv[k + 1] === "pipefail") pipefail = true;
  }
  return e && pipefail;
}

/** Every `run:` step of a workflow, with the shell it will actually run under. */
function workflowRunSteps(doc) {
  const out = [];
  const wfShell = doc.defaults?.run?.shell ?? null;
  for (const [job, def] of Object.entries(doc.jobs || {})) {
    const jobShell = def?.defaults?.run?.shell ?? null;
    (def?.steps || []).forEach((step, idx) => {
      if (typeof step?.run !== "string") return;
      out.push({
        where: `jobs.${job}.steps[${idx}]${step.name ? ` (${step.name})` : ""}`,
        line: step[LINE], run: step.run,
        shell: step.shell ?? jobShell ?? wfShell,
      });
    });
  }
  return out;
}

/** Every `run:` step of a composite action. Defaults do not reach these. */
function actionRunSteps(doc) {
  return (doc.runs?.steps || []).flatMap((step, idx) => typeof step?.run === "string"
    ? [{ where: `runs.steps[${idx}]${step.name ? ` (${step.name})` : ""}`, line: step[LINE], run: step.run, shell: step.shell ?? null }]
    : []);
}

/** The steps a pipe could lie in. */
function pipeOffenders(steps) {
  return steps.filter((s) => s.run.includes("|") && !failsOnPipe(s.shell))
    .map((s) => `${s.where} line ${s.line}: shell ${JSON.stringify(s.shell)} — a failure before the pipe would not fail the step`);
}

// A `run:` key with a value on its line. `defaults: run:` opens a mapping, has
// no value there, and is not a step.
const rawRunKeys = (text) => text.split("\n").filter((l) => /^\s*(?:-\s+)?run:\s+[^\s#]/.test(l)).length;
const load = (rel) => { const text = readFileSync(join(ROOT, rel), "utf8"); return { text, doc: readYaml(text, rel) }; };

/* ------------------------------------------------------------------------- */

describe("the detector fires on what it is meant to catch (planted workflows)", () => {
  const wf = (top, steps) => readYaml(`name: x\n${top}jobs:\n  j:\n    runs-on: ubuntu-latest\n    steps:\n${steps}`);
  const piped = "      - name: piped\n        run: |\n          bash demo/run.sh 2>&1 | tee /tmp/x.log\n";

  test("a piped step with no shell anywhere is reported", () => {
    assert.equal(pipeOffenders(workflowRunSteps(wf("", piped))).length, 1);
  });
  test("`shell: bash` without the flags spelled out is reported", () => {
    assert.equal(pipeOffenders(workflowRunSteps(wf("", piped + "        shell: bash\n"))).length, 1);
  });
  test("a step that names its own shell overrides a pipefail default, and is reported", () => {
    const top = "defaults:\n  run:\n    shell: bash -eo pipefail {0}\n";
    assert.equal(pipeOffenders(workflowRunSteps(wf(top, piped + "        shell: sh -e {0}\n"))).length, 1);
    assert.equal(pipeOffenders(workflowRunSteps(wf(top, piped + "        shell: bash -e {0}\n"))).length, 1);
  });
  test("an inline `run:` with `||` counts as containing a pipe", () => {
    assert.equal(pipeOffenders(workflowRunSteps(wf("", "      - run: false || true\n"))).length, 1);
  });
  test("pipefail at workflow, job, or step level is accepted", () => {
    assert.deepEqual(pipeOffenders(workflowRunSteps(wf("defaults:\n  run:\n    shell: bash --noprofile --norc -eo pipefail {0}\n", piped))), []);
    const jobLevel = readYaml("jobs:\n  j:\n    defaults:\n      run:\n        shell: bash -e -o pipefail {0}\n    steps:\n" + piped);
    assert.deepEqual(pipeOffenders(workflowRunSteps(jobLevel)), []);
    assert.deepEqual(pipeOffenders(workflowRunSteps(wf("", piped + "        shell: bash -euo pipefail {0}\n"))), []);
  });
  test("failsOnPipe needs both -e and -o pipefail, under bash", () => {
    for (const s of ["bash -o pipefail {0}", "bash -e {0}", "sh -eo pipefail {0}", "bash", "", undefined, "bash -eo {0}"]) {
      assert.equal(failsOnPipe(s), false, JSON.stringify(s));
    }
  });
  test("the reader refuses a line it cannot place rather than skipping it", () => {
    assert.throws(() => readYaml("jobs:\n  j:\n    steps:\n      - run: x\n     stray\n"), /cannot read|unexpected indentation/);
  });
});

describe(`${CI}: no exit code hides behind a pipe`, () => {
  const ci = load(CI);
  const action = load(PREFLIGHT);
  const ciSteps = workflowRunSteps(ci.doc);
  const actionSteps = actionRunSteps(action.doc);

  test("the reader found every run step in both files", () => {
    assert.ok(ciSteps.length > 0, `no run step read out of ${CI}`);
    assert.equal(ciSteps.length, rawRunKeys(ci.text), `the reader missed a run step in ${CI}`);
    assert.equal(actionSteps.length, rawRunKeys(action.text), `the reader missed a run step in ${PREFLIGHT}`);
    assert.ok(ciSteps.some((s) => s.run.includes("| tee")),
      "no step pipes through tee any more — if that is deliberate, this assertion's reason is gone; otherwise the reader is blind");
  });

  test("every run step containing a pipe runs under bash -eo pipefail", () => {
    assert.deepEqual([...pipeOffenders(ciSteps), ...pipeOffenders(actionSteps)], [],
      "add `-eo pipefail` to the effective shell (CLAUDE.md: an exit code captured through a pipe lies)");
  });

  test("the reader agrees with PyYAML about every run step and its shell", (t) => {
    const probe = spawnSync("python3", ["-I", "-c", "import yaml"], { encoding: "utf8" });
    if (probe.error || probe.status !== 0) {
      return t.skip("NOT_MEASURED: python3 with PyYAML is not available here; the raw run-key count above still holds the reader");
    }
    const py = `
import json, sys, yaml
def steps(path):
    d = yaml.safe_load(open(path))
    out = []
    if "jobs" in d:
        wf = (d.get("defaults") or {}).get("run", {}).get("shell")
        for job, j in d["jobs"].items():
            js = (j.get("defaults") or {}).get("run", {}).get("shell")
            for s in j.get("steps", []):
                if isinstance(s.get("run"), str):
                    out.append([s["run"], s.get("shell") or js or wf])
    else:
        for s in d["runs"]["steps"]:
            if isinstance(s.get("run"), str):
                out.append([s["run"], s.get("shell")])
    return out
print(json.dumps([steps(p) for p in sys.argv[1:]]))
`;
    const r = ran("python3", ["-I", "-c", py, join(ROOT, CI), join(ROOT, PREFLIGHT)], {}, "python3 yaml cross-check");
    assert.equal(r.status, 0, `harness failure — the PyYAML cross-check did not run: ${r.stderr}`);
    const [pyCi, pyAction] = JSON.parse(r.stdout);
    assert.deepEqual(ciSteps.map((s) => [s.run, s.shell]), pyCi, `this reader and PyYAML disagree about ${CI}`);
    assert.deepEqual(actionSteps.map((s) => [s.run, s.shell]), pyAction, `this reader and PyYAML disagree about ${PREFLIGHT}`);
  });

  test("every job runs the runner preflight before any run step", () => {
    const jobs = Object.entries(ci.doc.jobs);
    assert.ok(jobs.length > 0, `no job read out of ${CI}`);
    const missing = [];
    for (const [name, def] of jobs) {
      const steps = def.steps || [];
      const pre = steps.findIndex((s) => s.uses === PREFLIGHT_USES);
      const firstRun = steps.findIndex((s) => typeof s.run === "string");
      if (pre < 0) missing.push(`${name}: never runs ${PREFLIGHT_USES}`);
      else if (firstRun >= 0 && firstRun < pre) missing.push(`${name}: a run step precedes the preflight`);
      else if (steps.findIndex((s) => s.uses === "actions/checkout@v4") > pre) missing.push(`${name}: preflight before checkout cannot resolve a local action`);
    }
    assert.deepEqual(missing, [], "every job must refuse root and get a short TMPDIR before it can produce a verdict");
  });

  test("the preflight's TMPDIR step probes the directory and exports it to the job", () => {
    const tmp = actionSteps.find((s) => /TMPDIR=/.test(s.run));
    assert.ok(tmp, `${PREFLIGHT} has no step that sets TMPDIR`);
    assert.match(tmp.run, /mktemp -d "\$d\/probe\.XXXXXX"/, "the TMPDIR is set without probing that it can be created in");
    assert.match(tmp.run, /echo "TMPDIR=\$d" >> "\$GITHUB_ENV"/, "TMPDIR is not exported to the job's later steps");
    // Not executed: it creates /tmp/stwin-ci, which this test would not own (rule 8).
  });

  describe("the preflight's root refusal refuses, run under the shell it names", () => {
    const step = actionSteps.find((s) => /id -u/.test(s.run));
    const runAs = (uid) => {
      const dir = mkdtempSync(join(tmpdir(), "stwin-preflight-"));
      try {
        const fakeId = join(dir, "id");
        writeFileSync(fakeId, `#!/bin/sh\ncase "$1" in -u) printf '%s\\n' "$FAKE_UID" ;; -un) echo fake-user ;; *) exit 2 ;; esac\n`);
        chmodSync(fakeId, 0o755);
        const script = join(dir, "step.sh");
        writeFileSync(script, step.run);
        const argv = step.shell.trim().split(/\s+/).map((a) => (a === "{0}" ? script : a));
        return ran(argv[0], argv.slice(1), {
          env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, FAKE_UID: uid },
        }, `preflight root check with id -u = ${JSON.stringify(uid)}`);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };

    test("the step exists and names a shell containing {0}", () => {
      assert.ok(step, `${PREFLIGHT} has no step that reads id -u`);
      assert.match(step.shell, /\{0\}/);
    });
    test("an unprivileged uid passes, and says which uid it saw", () => {
      const r = runAs("1001");
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.match(r.stdout, /running as uid 1001 \(fake-user\)/);
    });
    test("uid 0 is refused, by name", () => {
      const r = runAs("0");
      assert.equal(r.status, 1, r.stdout + r.stderr);
      assert.match(r.stdout, /::error::.*root \(uid 0\)/);
    });
    for (const garbage of ["", "abc", "0 "]) {
      test(`an id -u of ${JSON.stringify(garbage)} is "cannot tell", not "not root"`, () => {
        const r = runAs(garbage);
        assert.equal(r.status, 1, r.stdout + r.stderr);
        assert.match(r.stdout, /::error::id -u printed .* cannot tell whether this is root/);
      });
    }
  });
});
