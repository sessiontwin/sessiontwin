// A suite only the author ran is not CI.
//
// SESSIONTWIN_AUDIT-v2-2026-10-20: "`morning` CI | NOT IMPLEMENTED — no
// `.github` directory in `morning`". Its tests had been green on one Mac, as
// one non-root user, beside one pair of sibling checkouts. Run on Linux as a
// user with no git identity, no provisioned `stwin-agent` and no `claude` on
// PATH (2026-10-20, node 22), twenty-two of them were red because the tests
// leaned on the author's machine: fixture repos with no committer identity of
// their own, `morning run` spawned without the participant env the suite
// documents, and a doctor gate that passed only because the host had a CLI.
//
// This file grades .github/workflows/ci.yml from its text (nothing here can
// dispatch a runner) and EXECUTES scripts/ci-preflight.sh and the workflow's
// own toolchain, canary and test steps, the parts whose behaviour can be
// watched locally.
//
// WHAT MAKES THESE STOP BEING CHECKS (rule 11), and what stops that:
//   - a missing workflow file: read with no fallback, so absence is red.
//   - a reader that skips what it does not understand finds nothing wrong.
//     The first version of this file did exactly that: a step written as a
//     YAML flow mapping (`- {run: "npm test | tee log", shell: "bash {0}"}`)
//     was invisible to it and graded clean. The reader below accepts a strict
//     subset of YAML and REFUSES everything else (flow mappings, anchors,
//     aliases, tags, folded or continued scalars, duplicate keys, tabs, odd
//     indentation); a workflow it cannot read is a problem, never a pass.
//   - a grader that checks what is present but not what was added. Every
//     key at every level is held to an allowlist, so `continue-on-error`,
//     `if`, `shell`, a job-level `defaults`, a matrix `exclude` or a
//     `BASH_ENV` in env is reported by name; and every step is held to the
//     exact step the audit asked for, so `npm test || true`,
//     `set +o pipefail`, `sh -c '... | cat'` and a `--test-name-pattern` that
//     matches nothing are reported too. Each of those was a measured bypass
//     of the first version; each is planted below and must be reported.
//   - a grader that only pins formatting (rule 9): the real workflow,
//     re-indented, stripped of comments and re-quoted, must still grade clean.
//   - a preflight that cannot refuse. It is executed against a fake `id` that
//     answers 0 and must refuse; a gate never watched refusing is not a gate.
//     It runs with the variables a runner sets (GITHUB_ACTIONS, CI), because
//     a preflight that writes BASH_ENV to $GITHUB_ENV only when GITHUB_ACTIONS
//     is set beat the first version of these tests, which never set it.
//   - an exit code that leaves through a door ci.yml does not contain. The
//     kinds measured by the verifier 2026-10-20 and 2026-10-21, and what
//     answers each:
//       · the repository's own files — package.json's test script ending in
//         `| cat` or `| tee` (npm runs it under sh: no pipefail), a wrapper
//         script that runs the suite and exits 0 whatever it said, a project
//         .npmrc with `script-shell=/bin/true`. The canary step runs `npm test`
//         with the runner made to fail and refuses unless npm says so; it is
//         EXECUTED here against this checkout and against each of these
//         planted in a copy.
//       · the environment an earlier step leaves behind through $GITHUB_ENV
//         and $GITHUB_PATH — a BASH_ENV, an exported function, NODE_OPTIONS,
//         npm_config_*, HOME, a PATH with a fake `npm`. The canary alone lost
//         to this: a BASH_ENV that pipes `npm test` only when NODE_OPTIONS
//         lacks the canary passed the canary and turned a red suite green
//         (the verifier's AT4c). Code that looks for the canary is adversarial,
//         not an accident, so what answers AT4c is defence in depth, outside
//         the THREAT MODEL. No verdict step inherits that environment:
//         every step runs under `/bin/bash -p` (no BASH_ENV, no imported
//         functions, no SHELLOPTS), the canary and the suite run under
//         `/usr/bin/env -i` with an allowlist this file holds exactly, and the
//         one value taken from the job — the node directory — is a step output
//         recorded before install. Both steps are EXECUTED here against a red
//         suite under each of those environments, and the red suite must stay
//         red.
//       · a file an earlier step leaves where the verdict steps look (N5,
//         2026-10-21): the suite's HOME was a fixed path under runner.temp,
//         and an .npmrc planted there, zeroing the exit code only when the
//         canary was absent, beat both steps. That form is adversarial
//         again, so it is outside the THREAT MODEL. Each step now makes
//         its HOME and TMPDIR with mktemp and removes them; executed here with
//         that .npmrc planted, and probed for a new, private, short directory.
//   - a threat model that claims more than it holds. CTO decision 2026-10-21,
//     recorded in ci.yml's THREAT MODEL: anyone who can commit a malicious
//     package-lock, .npmrc or git dependency can also edit ci.yml, so CI
//     cannot and does not defend against a hostile commit to this repository;
//     the canary is for ACCIDENTAL masking. The previous round said a
//     loader written into $GITHUB_ENV was stopped by the order of the steps,
//     and the verifier's round 3 measured `npm ci --ignore-scripts` running a
//     git dependency's `prepare` and a project .npmrc's `git=` program, both
//     before the verdict. This file pins that sentence in ci.yml, and refuses
//     a claim to have stopped that threat in ci.yml, the preflight and this
//     header, read as meaning (re-wrapped, re-cased, emphasised), not as
//     formatting.
//   - defence in depth, held as such: the order (the preflight and
//     vendor:check, repository code, run after the verdict), the refusal of
//     LD_PRELOAD, LD_LIBRARY_PATH, LD_AUDIT, NODE_OPTIONS and BASH_ENV in a
//     verdict step's own environment, and the toolchain digest (every file's
//     hash, every executable bit, every link's target) recorded before
//     install. Each is executed here with the mistake or bypass it answers
//     planted; none is claimed to stop a hostile commit.
//   - a matrix that drifts from `engines`: the lowest lane is the floor.
//   - a verdict that needs a secret to exist: no step names a secret, a
//     token or a sibling repository. The suite runs with morning checked out
//     alone and MORNING_TEST_SIBLINGS=absent, under which only the tests that
//     read a sibling skip, each by name (test/helpers/sibling.mjs).

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const THIS_FILE = "test/a-suite-only-the-author-ran-is-not-ci.test.js";
const WORKFLOW = join(ROOT, ".github", "workflows", "ci.yml");
const PREFLIGHT = join(ROOT, "scripts", "ci-preflight.sh");
const STRICT_SHELL = "/bin/bash --noprofile --norc -p -eo pipefail {0}";
const PREFLIGHT_TMPDIR = "/tmp/morning-ci";

/* ---------------------------------------------------------------------------
 * A reader for a strict subset of YAML: block mappings, block sequences,
 * plain / single- / double-quoted scalars, flow sequences of scalars, and `|`
 * literal blocks. Scalars stay strings. Anything outside the subset throws
 * Unreadable — it is never skipped, because a skipped line is a line nothing
 * graded.
 * ------------------------------------------------------------------------- */
class Unreadable extends Error {}

function readYamlSubset(text) {
  const lines = text.split("\n");
  let i = 0;
  let at = 0; // the line a refusal names
  const refuse = (why) => {
    throw new Unreadable(`${why} (line ${at + 1}: ${JSON.stringify(lines[at] ?? "")})`);
  };
  const indentOf = (l) => l.match(/^ */)[0].length;
  const skip = () => {
    while (i < lines.length && /^ *(#.*)?$/.test(lines[i])) i++;
    at = i;
  };
  const KEY = /^([A-Za-z_][\w-]*):(?: +(.*))?$/;

  function block(indent) {
    const body = lines[i].slice(indent);
    return body === "-" || body.startsWith("- ") ? sequence(indent) : mapping(indent);
  }

  function mapping(indent) {
    const out = {};
    for (skip(); i < lines.length; skip()) {
      const ind = indentOf(lines[i]);
      if (ind < indent) break;
      if (ind > indent) refuse("indentation this reader cannot place");
      const m = lines[i].slice(ind).match(KEY);
      if (!m) refuse("not a plain `key: value` line");
      if (m[1] === "__proto__" || Object.hasOwn(out, m[1])) refuse(`a duplicate or reserved key \`${m[1]}\``);
      i++;
      out[m[1]] = value(m[2] ?? "", indent);
    }
    return out;
  }

  function sequence(indent) {
    const out = [];
    for (skip(); i < lines.length; skip()) {
      const ind = indentOf(lines[i]);
      if (ind < indent) break;
      if (ind > indent) refuse("indentation this reader cannot place");
      const dash = lines[i].slice(ind).match(/^- +/);
      if (!dash) refuse("a mapping key where a sequence item was expected");
      const rest = lines[i].slice(ind + dash[0].length);
      if (KEY.test(rest)) {
        // `- key: v` opens a mapping whose keys sit where `key` does.
        const col = ind + dash[0].length;
        lines[i] = `${" ".repeat(col)}${rest}`;
        out.push(mapping(col));
      } else {
        i++;
        out.push(single(rest, indent));
      }
    }
    return out;
  }

  function value(raw, indent) {
    const v = uncomment(raw);
    if (v === "") {
      skip();
      return i < lines.length && indentOf(lines[i]) > indent ? block(indentOf(lines[i])) : null;
    }
    if (v === "|") return literal(indent);
    return single(raw, indent);
  }

  /** One scalar or flow sequence on the line before `i`, and nothing continuing it. */
  function single(raw, indent) {
    at = i - 1;
    const v = scalar(uncomment(raw));
    skip();
    if (i < lines.length && indentOf(lines[i]) > indent) refuse("a value that continues onto this line");
    return v;
  }

  function literal(indent) {
    const body = [];
    while (i < lines.length && (/^ *$/.test(lines[i]) || indentOf(lines[i]) > indent)) body.push(lines[(at = i++)]);
    while (body.length && /^ *$/.test(body[body.length - 1])) body.pop();
    const first = body.find((l) => !/^ *$/.test(l));
    if (first === undefined) return "";
    const col = indentOf(first);
    if (body.some((l) => !/^ *$/.test(l) && indentOf(l) < col)) refuse("a literal block line indented less than its first line");
    return `${body.map((l) => l.slice(col)).join("\n")}\n`;
  }

  function uncomment(raw) {
    if (raw.startsWith("#")) return "";
    const close = { '"': '"', "'": "'", "[": "]" }[raw[0]];
    if (close) {
      const end = raw.indexOf(close, 1);
      if (end < 0) refuse("an unterminated quoted scalar or flow sequence");
      if (!/^( +#.*| *)$/.test(raw.slice(end + 1))) refuse("text after a quoted scalar or flow sequence");
      return raw.slice(0, end + 1);
    }
    const hash = raw.search(/ #/);
    return (hash < 0 ? raw : raw.slice(0, hash)).trimEnd();
  }

  function scalar(v) {
    if (v.startsWith('"')) {
      if (v.includes("\\")) refuse("an escape in a double-quoted scalar");
      return v.slice(1, -1);
    }
    if (v.startsWith("'")) return v.slice(1, -1);
    if (v.startsWith("[")) {
      const inner = v.slice(1, -1).trim();
      if (!inner) return [];
      return inner.split(",").map((part) => {
        const t = part.trim();
        if (!/^("[^"\\]*"|'[^']*'|[\w.@/-]+)$/.test(t)) refuse("a flow sequence item this reader cannot read");
        return /^["']/.test(t) ? t.slice(1, -1) : t;
      });
    }
    if (/^[-?:,\]{}#&*!|>%@`]/.test(v)) refuse("YAML this reader does not accept (a flow mapping, anchor, alias, tag, folded block or indicator)");
    if (/: |:$/.test(v)) refuse("a plain scalar YAML would read as a mapping");
    return v;
  }

  if (text.includes("\r")) refuse("a carriage return");
  skip();
  if (i >= lines.length) refuse("an empty document");
  if (indentOf(lines[i]) !== 0) refuse("a document that does not start at column 0");
  const doc = mapping(0);
  skip();
  if (i < lines.length) refuse("content after the document");
  return doc;
}


/* ---------------------------------------------------------------------------
 * The workflow the audit asked for. Step names and comments are free text;
 * everything else is held exactly, and `run:` text is compared line by line
 * with surrounding whitespace dropped (indentation is not shell semantics).
 * ------------------------------------------------------------------------- */
const NODE_BIN = "${{ steps.toolchain.outputs.bin }}";
const RUNNER_TEMP = "${{ runner.temp }}";
const CANARY_MARK = "MORNING_CI_CANARY fired";
/**
 * The whole environment the canary and the suite run in. Nothing in it is read
 * from the step's own environment, which an earlier step can write: the node
 * directory is the toolchain step's output, the rest are literals. Every
 * program the two steps start is named by absolute path (or is a builtin), so
 * a PATH an earlier step prepended to finds nothing to replace.
 */
const SUITE_ENV = [
  // Made by the step itself, at names no earlier step can predict, mode 0700
  // (N5 below). TMPDIR is no longer than the preflight's short one.
  `home=$(/usr/bin/mktemp -d "${RUNNER_TEMP}/home.XXXXXXX")`,
  "tmp=$(/usr/bin/mktemp -d /tmp/mci.XXXXXX)",
  "suite_env=(",
  `"PATH=${NODE_BIN}:/usr/bin:/bin"`,
  '"HOME=$home"',
  '"TMPDIR=$tmp"',
  '"CI=true"',
  '"MORNING_CREDENTIAL_STORE=file"',
  '"MORNING_TEST_SIBLINGS=absent"',
  ")",
];
const CLEAN_UP = '/bin/rm -rf "$home" "$tmp"';
/**
 * Variables that load code into a program before its first line runs: the
 * dynamic loader's (Linux), node's, and bash's. A verdict step refuses to run
 * with any of them in its own environment, set or empty. On Linux this cannot
 * stop a hostile LD_PRELOAD, which has already run inside the step's bash when
 * the check does, and nothing in the workflow stops one either: code npm runs
 * during install (a git dependency's `prepare`) can write it to $GITHUB_ENV.
 * That is a hostile commit, outside ci.yml's THREAT MODEL. The refusal is
 * defence in depth: an accidental arrival fails loudly.
 */
const REFUSED_ENV = ["LD_PRELOAD", "LD_LIBRARY_PATH", "LD_AUDIT", "NODE_OPTIONS", "BASH_ENV"];
const REFUSE_ENV = [
  `for v in ${REFUSED_ENV.join(" ")}; do`,
  `if [ -n "\${!v+set}" ]; then echo "::error::$v is set in this step's environment: an earlier step can load code into every program this step starts"; exit 1; fi`,
  "done",
];
/**
 * One digest of a toolchain directory: every regular file's sha256, every
 * executable bit, and every other entry's name and link target, sorted. Only
 * absolute paths and `env -i`, so neither PATH nor LC_ALL, TAR_OPTIONS or
 * PERL5OPT can change what it reads; macOS has shasum where Linux has sha256sum.
 */
const DIGEST_FN = [
  "toolchain_digest() (",
  "if [ -x /usr/bin/sha256sum ]; then sum=(/usr/bin/sha256sum); else sum=(/usr/bin/shasum -a 256); fi",
  'cd "$1" && {',
  '/usr/bin/env -i LC_ALL=C /usr/bin/find . -type f -exec "${sum[@]}" {} + &&',
  "/usr/bin/env -i LC_ALL=C /usr/bin/find . -type f -perm -0100 -exec /usr/bin/printf 'x %s\\n' {} + &&",
  `/usr/bin/env -i LC_ALL=C /usr/bin/find . ! -type f ! -type d -exec /bin/sh -c 'for p; do /usr/bin/printf "l %s -> %s\\n" "$p" "$(/usr/bin/readlink "$p")"; done' sh {} +`,
  '} | /usr/bin/env -i LC_ALL=C /usr/bin/sort | /usr/bin/env -i "${sum[@]}"',
  ")",
];
const TOOLCHAIN_STEP = {
  id: "toolchain",
  run: [
    "node_path=$(command -v node)",
    'case "$node_path" in',
    '/*/node) ;;',
    `*) echo "::error::node is not on PATH as an absolute path to a file named node: '$node_path'"; exit 1 ;;`,
    "esac",
    "bin=${node_path%/node}",
    'case "${bin%/*}" in',
    "/?*) ;;",
    `*) echo "::error::node's directory '$bin' has no parent directory to digest"; exit 1 ;;`,
    "esac",
    ...DIGEST_FN,
    'digest=$(toolchain_digest "${bin%/*}") || digest=""',
    "digest=${digest%% *}",
    `if ! [[ "$digest" =~ ^[0-9a-f]{64}$ ]]; then echo "::error::the toolchain under '\${bin%/*}' could not be digested: '$digest'"; exit 1; fi`,
    'echo "bin=$bin" >> "$GITHUB_OUTPUT"',
    'echo "digest=$digest" >> "$GITHUB_OUTPUT"',
  ].join("\n"),
};
/** First in each verdict step, before it starts anything that is not a builtin. */
const VERIFY_TOOLCHAIN = [
  ...REFUSE_ENV,
  `bin="${NODE_BIN}"`,
  'want="${{ steps.toolchain.outputs.digest }}"',
  ...DIGEST_FN,
  'got=$(toolchain_digest "${bin%/*}") || got=""',
  "got=${got%% *}",
  `if ! [[ "$want" =~ ^[0-9a-f]{64}$ ]] || [ "$got" != "$want" ]; then echo "::error::the node toolchain under '\${bin%/*}' is not the one recorded before any repository code ran (recorded '$want', now '$got')"; exit 1; fi`,
];
const TOOLCHAIN_CHANGED = /::error::the node toolchain under '.*' is not the one recorded before any repository code ran/;
const CANARY_STEP = {
  "working-directory": "morning",
  run: [
    ...VERIFY_TOOLCHAIN,
    ...SUITE_ENV,
    'canary="$home/canary.cjs"',
    `printf '%s\\n' 'if (process.execArgv.includes("--test")) { console.error("${CANARY_MARK}: this suite was made to fail before any test ran"); process.exit(1); }' > "$canary"`,
    "status=0",
    'out=$(/usr/bin/env -i "${suite_env[@]}" NODE_OPTIONS="--require=\\"$canary\\"" npm test 2>&1) || status=$?',
    CLEAN_UP,
    `printf '%s\\n' "$out"`,
    `if [ "$status" -eq 0 ] || [[ "$out" != *"${CANARY_MARK}"* ]]; then`,
    `echo "::error::npm test exited $status on a suite made to fail before any test ran: the test step's exit code is not the suite's verdict"`,
    "exit 1",
    "fi",
  ].join("\n"),
};
const TEST_STEP = {
  "working-directory": "morning",
  run: [...VERIFY_TOOLCHAIN, ...SUITE_ENV, "status=0", '/usr/bin/env -i "${suite_env[@]}" npm test || status=$?', CLEAN_UP, 'exit "$status"'].join("\n"),
};
/* SEC-34: the two actions are pinned to full commit SHAs (the tag kept as a
 * trailing comment, which the YAML reader drops). The root's
 * test/every-workflow-action-is-pinned-to-a-sha.test.js grades the pinning
 * itself; this file grades the job's shape, so it names the same SHAs. */
const CHECKOUT = "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1";
const SETUP_NODE = "actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce";
const SETUP_NODE_LINE = `      - uses: ${SETUP_NODE} # v7.2.0\n`;
const EXPECTED_STEPS = [
  { uses: CHECKOUT, with: { path: "morning", "persist-credentials": "false" } },
  { uses: SETUP_NODE, with: { "node-version": "${{ matrix.node }}" } },
  // Ubuntu 24.04's AppArmor forbids the unprivileged user namespaces stwin's
  // sandbox needs; a no-op where the knob does not exist (macOS).
  { run: "if [ -e /proc/sys/kernel/apparmor_restrict_unprivileged_userns ]; then\nsudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0\nunshare -Urn true\nfi" },
  // Before install: the node every later verdict step uses, and its digest.
  TOOLCHAIN_STEP,
  // --ignore-scripts, defence in depth: the root's and registry dependencies' install
  // scripts do not run. A git dependency's `prepare` still does (ci.yml THREAT MODEL).
  { "working-directory": "morning", run: "npm ci --ignore-scripts --no-audit --no-fund" },
  // Proves, in the suite's own environment, that a failing suite fails the job.
  CANARY_STEP,
  TEST_STEP,
  // Repository code, so after the verdict (defence in depth): anything it writes
  // to $GITHUB_ENV reaches only the steps after it. A root job still fails here.
  { run: "bash morning/scripts/ci-preflight.sh" },
  { "working-directory": "morning", run: "npm run vendor:check" },
];
const stepIndex = (s) => EXPECTED_STEPS.indexOf(s);

/** Why a key outside the allowlist is not harmless, where that is known. */
const WHY = {
  "continue-on-error": "a red suite would read green",
  if: "the step or job can be skipped and the run still pass",
  shell: `it replaces ${STRICT_SHELL}`,
  defaults: "a job-level default replaces the workflow's strict shell",
  env: "an environment variable can change what every step runs (BASH_ENV, NODE_OPTIONS), and a secret in it makes the verdict depend on that secret",
  BASH_ENV: "bash sources that file before every step",
  include: "a matrix include adds lanes nothing graded",
  exclude: "a matrix exclude removes a lane",
  container: "a container job runs as whatever user the image says",
};

const isMap = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const normRun = (s) => String(s).split("\n").map((l) => l.trim()).filter(Boolean).join("\n");

/** Every reason this workflow is not the CI the audit asked for; [] when it is. */
function problems(text, { enginesFloor }) {
  let wf;
  try {
    wf = readYamlSubset(text);
  } catch (e) {
    if (e instanceof Unreadable) return [`the grader cannot read this workflow, so it cannot vouch for it: ${e.message}`];
    throw e;
  }
  const out = [];
  const only = (obj, allowed, where) => {
    if (!isMap(obj)) return void out.push(`${where} is not a mapping`);
    for (const k of Object.keys(obj)) {
      if (!allowed.includes(k)) out.push(`${where} has \`${k}\`, which this grader does not allow${WHY[k] ? `: ${WHY[k]}` : ""}`);
    }
  };
  const same = (actual, expected, what) => {
    if (!isDeepStrictEqual(actual, expected)) out.push(`${what} is ${JSON.stringify(actual)}, not ${JSON.stringify(expected)}`);
  };

  only(wf, ["name", "on", "permissions", "defaults", "env", "jobs"], "the workflow");
  // Read-only: the job runs the repository's own code, and needs to change nothing.
  same(wf.permissions, { contents: "read" }, "permissions");
  // A workflow that never fires is a check that ceased to exist.
  same(wf.on, { push: { branches: ["main"] }, pull_request: null, workflow_dispatch: null }, "on");
  // Every `run:` inherits bash -p -e -o pipefail, by absolute path: no BASH_ENV,
  // no function from the environment, and no `bash` found through a PATH an
  // earlier step can prepend to; a pipe's exit code is otherwise its last command's.
  same(wf.defaults, { run: { shell: STRICT_SHELL } }, "defaults");
  only(wf.env, ["MORNING_CREDENTIAL_STORE"], "the workflow env");
  same(wf.env?.MORNING_CREDENTIAL_STORE, "file", "env.MORNING_CREDENTIAL_STORE");
  // No secret anywhere: a verdict that needs one does not exist without it.
  if (/\$\{\{\s*secrets\./.test(text)) out.push("the workflow reads a secret: its verdict would not exist on a fork, or before the secret is set");

  only(wf.jobs, ["test"], "jobs");
  const job = wf.jobs?.test;
  if (!isMap(job)) return [...out, "no job named test"];
  only(job, ["name", "strategy", "runs-on", "timeout-minutes", "steps"], "job test");
  same(job["runs-on"], "${{ matrix.os }}", "runs-on");
  // Measured: the slowest lane took 282s of suite. Room for a macOS runner, not for a hang.
  same(job["timeout-minutes"], "45", "timeout-minutes");

  only(job.strategy, ["fail-fast", "matrix"], "strategy");
  same(job.strategy?.["fail-fast"], "false", "strategy.fail-fast");
  const matrix = job.strategy?.matrix;
  only(matrix, ["os", "node"], "strategy.matrix");
  same([...(Array.isArray(matrix?.os) ? matrix.os : [])].sort(), ["macos-latest", "ubuntu-24.04"], "matrix.os");
  // CTO decision 2026-10-21: Node 18 and 20 are end-of-life; the matrix is 22 and 24.
  same(matrix?.node, ["22", "24"], "matrix.node");
  if (Number(matrix?.node?.[0]) !== enginesFloor) out.push(`matrix.node starts at ${matrix?.node?.[0]}, engines claims >=${enginesFloor}`);

  const steps = Array.isArray(job.steps) ? job.steps : [];
  if (!Array.isArray(job.steps)) out.push("job test has no steps list");
  steps.forEach((step, n) => {
    const where = `step ${n + 1}${isMap(step) && step.name ? ` (${step.name})` : ""}`;
    only(step, ["name", "id", "uses", "with", "run", "working-directory"], where);
  });
  const shape = steps.map((s) => {
    if (!isMap(s)) return s;
    const { name, ...rest } = s;
    return rest.run === undefined ? rest : { ...rest, run: normRun(rest.run) };
  });
  for (let n = 0; n < Math.max(shape.length, EXPECTED_STEPS.length); n++) {
    same(shape[n], EXPECTED_STEPS[n], `step ${n + 1}`);
  }
  return out;
}

const enginesFloor = Number(JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).engines.node.match(/^>=\s*(\d+)/)[1]);

// The planted suite's own line in the step's output: TAP (node 22, and 20 when
// piped) or spec (node 24 defaults to spec even when piped).
const RED_RAN = /^(?:not ok 1 - |✖ )RED planted/m;
const GREEN_RAN = /^(?:ok 1 - |✔ )GREEN planted/m;

test("morning has a CI workflow, and it is the one the audit asked for", () => {
  assert.ok(existsSync(WORKFLOW), `${WORKFLOW} does not exist: morning has no CI`);
  assert.deepEqual(problems(readFileSync(WORKFLOW, "utf8"), { enginesFloor }), []);
});

test("the grader reports each planted defect (it is not vacuous)", () => {
  const real = readFileSync(WORKFLOW, "utf8");
  assert.deepEqual(problems(real, { enginesFloor }), [], "premise: the real workflow is clean");
  const plant = (from, to) => {
    assert.equal(real.split(from).length, 2, `HARNESS: the planted edit's anchor is not unique or is gone: ${from}`);
    return real.replace(from, to);
  };
  const plantAll = (from, to) => {
    assert.ok(real.split(from).length > 2, `HARNESS: the planted edit's anchor is not in both verdict steps: ${from}`);
    return real.split(from).join(to);
  };
  const TEST_RUN = '          /usr/bin/env -i "${suite_env[@]}" npm test || status=$?\n';
  const LAST_STEP = "      - name: test\n";
  const CANARY_HEAD = "      - name: a failing suite fails this job\n";
  /** `block` taken out from where it is and put back right before `anchor`. */
  const move = (block, anchor) => {
    const without = plant(block, "");
    assert.equal(without.split(anchor).length, 2, `HARNESS: the anchor is not unique or is gone: ${anchor}`);
    return without.replace(anchor, `${block}${anchor}`);
  };
  const planted = {
    "a step with its own shell": plant(LAST_STEP, `${LAST_STEP}        shell: bash {0}\n`),
    "no pipefail default": plant(`shell: ${STRICT_SHELL}`, "shell: /bin/bash --noprofile --norc -p -e {0}"),
    "a default shell found through PATH": plant(`shell: ${STRICT_SHELL}`, "shell: bash --noprofile --norc -p -eo pipefail {0}"),
    "a default shell that reads BASH_ENV": plant(`shell: ${STRICT_SHELL}`, "shell: /bin/bash --noprofile --norc -eo pipefail {0}"),
    "node 22 dropped": plant('node: ["22", "24"]', 'node: ["24"]'),
    "node 24 dropped": plant('node: ["22", "24"]', 'node: ["22"]'),
    "node 20 put back": plant('node: ["22", "24"]', 'node: ["20", "22", "24"]'),
    "macOS dropped": plant("os: [ubuntu-24.04, macos-latest]", "os: [ubuntu-24.04]"),
    "vendor check gone": plant("        run: npm run vendor:check\n", "        run: echo skipped\n"),
    "preflight gone": plant("        run: bash morning/scripts/ci-preflight.sh\n", "        run: echo hi\n"),
    "keychain store": plant("\n  MORNING_CREDENTIAL_STORE: file\n", "\n  MORNING_CREDENTIAL_STORE: keychain\n"),
    "a run step the reader cannot place": plant(LAST_STEP, `${LAST_STEP}          run: hidden\n`),
    // The verifier's measured bypasses of the first grader, 2026-10-20.
    "A1 a step shell that pipes without pipefail": plant(TEST_RUN, '          /usr/bin/env -i "${suite_env[@]}" npm test | tee test.log\n'),
    "A2 set +o pipefail inside the run block": plant(TEST_RUN, `          set +o pipefail\n${TEST_RUN}`),
    "A3 a flow-mapping step that pipes": `${real}      - {name: piped, shell: "bash {0}", run: "npm test | tee test.log"}\n`,
    "A4 continue-on-error on the test step": plant(LAST_STEP, `${LAST_STEP}        continue-on-error: true\n`),
    "A5 npm test || true": plant(TEST_RUN, '          /usr/bin/env -i "${suite_env[@]}" npm test || true\n'),
    "A6 a job-level default shell": plant("    runs-on: ${{ matrix.os }}\n", "    runs-on: ${{ matrix.os }}\n    defaults:\n      run:\n        shell: bash {0}\n"),
    "A7 BASH_ENV in the workflow env": plant("\n  MORNING_CREDENTIAL_STORE: file\n", "\n  MORNING_CREDENTIAL_STORE: file\n  BASH_ENV: morning/scripts/quiet.sh\n"),
    "A8 if: false on the test step": plant(LAST_STEP, `${LAST_STEP}        if: false\n`),
    "A9 a test-name-pattern that matches nothing": plant(TEST_RUN, '          /usr/bin/env -i "${suite_env[@]}" npm test -- --test-name-pattern=NOTHING_MATCHES\n'),
    "A10 sh -c with a pipe": plant(TEST_RUN, "          sh -c 'npm test | cat'\n"),
    // The same shapes at other levels, and the YAML a line reader would misread.
    "continue-on-error on the job": plant("    runs-on: ${{ matrix.os }}\n", "    runs-on: ${{ matrix.os }}\n    continue-on-error: true\n"),
    "a matrix exclude": plant('        node: ["22", "24"]\n', '        node: ["22", "24"]\n        exclude:\n          - node: "24"\n'),
    "NODE_OPTIONS on the test step": plant(LAST_STEP, `${LAST_STEP}        env:\n          NODE_OPTIONS: "--test-name-pattern=x"\n`),
    "every lane on one node": plant("          node-version: ${{ matrix.node }}\n", "          node-version: 22\n"),
    "a third-party action": plant(SETUP_NODE_LINE, "      - uses: someone/setup-node@v4\n"),
    "a workflow that only fires by hand": plant("  push:\n    branches: [main]\n  pull_request:\n", ""),
    "a folded run block": plant("        run: npm run vendor:check\n", "        run: >\n          npm run vendor:check\n          || true\n"),
    "a plain scalar continued onto the next line": plant("        run: npm run vendor:check\n", "        run: npm run vendor:check\n          || true\n"),
    "an anchor": plant("        run: npm run vendor:check\n", "        run: &t npm run vendor:check\n"),
    "a duplicate key": plant("        run: npm run vendor:check\n", "        run: npm run vendor:check\n        run: echo ok\n"),
    "a tab": plant("        run: npm run vendor:check\n", "        run:\tnpm run vendor:check\n"),
    "a quoted key": plant("        run: npm run vendor:check\n", '        "run": npm run vendor:check\n'),
    // The verifier's second round, 2026-10-20.
    "permissions: write-all": plant("permissions:\n  contents: read\n", "permissions: write-all\n"),
    "a timeout no suite fits in": plant("    timeout-minutes: 45\n", "    timeout-minutes: 1\n"),
    "no canary": plant("      - name: a failing suite fails this job\n", "      - name: a failing suite fails this job\n        if: false\n"),
    "a canary that cannot refuse": plant("            exit 1\n          fi\n", "            exit 0\n          fi\n"),
    // The third round: the environment an earlier step leaves, and the secret.
    "the suite inherits the step's environment": plant(TEST_RUN, "          npm test\n"),
    "the canary inherits the step's environment": plant('/usr/bin/env -i "${suite_env[@]}" NODE_OPTIONS=', 'NODE_OPTIONS='),
    "env found through PATH": plant(TEST_RUN, '          env -i "${suite_env[@]}" npm test\n'),
    "a PATH taken from the environment": plantAll(`"PATH=${NODE_BIN}:/usr/bin:/bin"\n            "HOME`, `"PATH=$PATH"\n            "HOME`),
    "a HOME taken from the environment": plantAll('"HOME=$home"\n', '"HOME=$HOME"\n'),
    "mktemp found through PATH": plantAll("=$(/usr/bin/mktemp -d ", "=$(mktemp -d "),
    // The fourth round (N5): a HOME or TMPDIR an earlier step can predict and fill first.
    "N5 a HOME at a fixed path under runner.temp": plantAll('"HOME=$home"\n', `"HOME=${RUNNER_TEMP}/morning-home"\n`),
    "N5 a TMPDIR at a fixed path": plantAll('"TMPDIR=$tmp"\n', `"TMPDIR=${PREFLIGHT_TMPDIR}"\n`),
    "N5 a HOME that is created if missing, and used if found": plantAll(
      `          home=$(/usr/bin/mktemp -d "${RUNNER_TEMP}/home.XXXXXXX")\n`,
      `          home="${RUNNER_TEMP}/morning-home"; /bin/mkdir -p "$home"\n`,
    ),
    "a test step that does not exit with npm test's status": plant('          exit "$status"\n', "          exit 0\n"),
    "a test step that leaves its HOME behind": plant(`          ${CLEAN_UP}\n          exit "$status"\n`, '          exit "$status"\n'),
    "the toolchain recorded after repository code ran": plant(
      "      - name: preflight\n        run: bash morning/scripts/ci-preflight.sh\n", "",
    ).replace(SETUP_NODE_LINE, "      - name: preflight\n        run: bash morning/scripts/ci-preflight.sh\n" + SETUP_NODE_LINE),
    "a toolchain step that records a relative node": plant('            /*/node) ;;\n', '            */node) ;;\n'),
    "the siblings no longer declared absent": plantAll('            "MORNING_TEST_SIBLINGS=absent"\n', ""),
    "a sibling checkout put back, with its secret": plant(SETUP_NODE_LINE, "      - uses: actions/checkout@v4\n        with:\n          repository: ${{ github.repository_owner }}/sessiontwin\n          ref: c04c9a70664882f9fc6a803feb47530832ff7b5d\n          token: ${{ secrets.MORNING_CI_SIBLING_TOKEN }}\n          path: sessiontwin\n          persist-credentials: false\n" + SETUP_NODE_LINE),
    // The fifth round (M9): what runs before the verdict, and what the verdict steps trust.
    "M9 npm ci that runs the packages' lifecycle scripts": plant("npm ci --ignore-scripts --no-audit --no-fund", "npm ci --no-audit --no-fund"),
    "M9 the preflight back before the verdict": move("      - name: preflight\n        run: bash morning/scripts/ci-preflight.sh\n", CANARY_HEAD),
    "M9 vendor:check back before the verdict": move("      - name: vendor check\n        working-directory: morning\n        run: npm run vendor:check\n", CANARY_HEAD),
    "M9 a verdict step that lets LD_PRELOAD through": plantAll("for v in LD_PRELOAD ", "for v in "),
    "M9 a verdict step that never compares the toolchain": plantAll(' || [ "$got" != "$want" ]', ""),
    "M9 a toolchain step that records no digest": plant('          echo "digest=$digest" >> "$GITHUB_OUTPUT"\n', ""),
    "a step that refuses without a secret": plant(SETUP_NODE_LINE, "      - name: refuse\n        run: |\n          [ -n \"${{ secrets.MORNING_CI_SIBLING_TOKEN }}\" ]\n" + SETUP_NODE_LINE),
  };
  for (const [what, text] of Object.entries(planted)) {
    assert.notEqual(text, real, `HARNESS: the plant "${what}" changed nothing`);
    assert.notDeepEqual(problems(text, { enginesFloor }), [], `the grader passed a workflow with: ${what}`);
  }
});

test("the grader reads meaning, not formatting: the same workflow restated still grades clean", () => {
  const real = readFileSync(WORKFLOW, "utf8");
  const restated = real
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .map((l) => l.replace(/^( *)(- )?/, (_, sp, dash) => `${sp}${sp}${dash ? "-   " : ""}`))
    .join("\n")
    .replace(/"(22|24)"/g, "'$1'")
    .replace("persist-credentials: false", "persist-credentials: false   # no token left in .git/config");
  assert.notEqual(restated, real, "HARNESS: the restatement changed nothing");
  assert.deepEqual(problems(restated, { enginesFloor }), []);
});

/* ---------------------------------------------------------------------------
 * What the workflow runs that is not in the workflow.
 * ------------------------------------------------------------------------- */

/**
 * The scripts `npm ci`, `npm run vendor:check` and `npm test` reach. A script
 * name outside this list may be a lifecycle hook one of them runs (preinstall,
 * postinstall, prepare, pretest, prevendor:check, ...): it is reported, never
 * assumed harmless. `vendor:check` has no canary of its own, so its text is
 * held exactly; `test`'s exit code is proved by executing the canary step.
 */
const SCRIPT_NAMES = ["test", "vendor:stwin", "vendor:check", "prepack", "pack:release"];
function scriptProblems(pkg) {
  const out = [];
  const scripts = isMap(pkg.scripts) ? pkg.scripts : {};
  for (const k of Object.keys(scripts)) {
    if (!SCRIPT_NAMES.includes(k)) out.push(`package.json scripts has \`${k}\`, which this grader does not allow: a lifecycle hook runs around the commands the workflow runs`);
  }
  if (scripts["vendor:check"] !== "node scripts/vendor-stwin.js --check") out.push(`scripts["vendor:check"] is ${JSON.stringify(scripts["vendor:check"])}`);
  if (typeof scripts.test !== "string") out.push("package.json has no test script");
  return out;
}

test("the package.json scripts the workflow runs are the ones graded", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.deepEqual(scriptProblems(pkg), []);
  const planted = {
    "a pretest hook": { ...pkg, scripts: { ...pkg.scripts, pretest: "true" } },
    "a postinstall hook": { ...pkg, scripts: { ...pkg.scripts, postinstall: "node x.js" } },
    "a prevendor:check hook": { ...pkg, scripts: { ...pkg.scripts, "prevendor:check": "true" } },
    "a vendor check through a pipe": { ...pkg, scripts: { ...pkg.scripts, "vendor:check": "node scripts/vendor-stwin.js --check | cat" } },
    "no test script": { ...pkg, scripts: { ...pkg.scripts, test: undefined } },
  };
  for (const [what, p] of Object.entries(planted)) {
    assert.notDeepEqual(scriptProblems(JSON.parse(JSON.stringify(p))), [], `the grader passed package.json with: ${what}`);
  }
});

/**
 * A node toolchain laid out as actions/setup-node lays one out — bin/node, and
 * bin/npm and bin/npx linking into lib/node_modules/npm — copied from this
 * process's node and the npm beside it, at a path that holds a space. The
 * verdict steps digest the whole directory, so it holds only what such a
 * toolchain holds; a test that plants into one makes its own.
 */
function makeToolchain(parent) {
  const root = join(parent, "node toolchain");
  const npmBeside = join(dirname(process.execPath), "npm");
  assert.ok(existsSync(npmBeside), `HARNESS: no npm beside ${process.execPath}, so no toolchain can be laid out as setup-node lays one out`);
  const npmDir = dirname(dirname(realpathSync(npmBeside)));
  assert.ok(existsSync(join(npmDir, "bin", "npm-cli.js")), `HARNESS: ${npmBeside} does not resolve into an npm package (${npmDir})`);
  mkdirSync(join(root, "bin"), { recursive: true });
  mkdirSync(join(root, "lib", "node_modules"), { recursive: true });
  copyFileSync(process.execPath, join(root, "bin", "node"));
  chmodSync(join(root, "bin", "node"), 0o755);
  cpSync(npmDir, join(root, "lib", "node_modules", "npm"), { recursive: true, verbatimSymlinks: true });
  symlinkSync("../lib/node_modules/npm/bin/npm-cli.js", join(root, "bin", "npm"));
  symlinkSync("../lib/node_modules/npm/bin/npx-cli.js", join(root, "bin", "npx"));
  return root;
}

/** The one toolchain nothing plants into, made on first use and removed when this file is done. */
let shared;
function sharedToolchain() {
  if (!shared) {
    const dir = mkdtempSync(join(tmpdir(), "morning-ci-node-"));
    shared = { dir, root: makeToolchain(dir), recorded: undefined };
  }
  return shared.root;
}
after(() => {
  if (shared) rmSync(shared.dir, { recursive: true, force: true });
});

/** The workflow's own text for one of the steps this grader holds, refused if it is not that step. */
function workflowStep(s) {
  const body = readYamlSubset(readFileSync(WORKFLOW, "utf8")).jobs.test.steps[stepIndex(s)]?.run;
  assert.equal(normRun(body ?? ""), s.run, "HARNESS: the step executed is not the one the grader holds");
  return body;
}

/**
 * The expressions a `run:` step uses, substituted as a runner substitutes
 * them. An output no step wrote becomes the empty string, as on a runner. Any
 * other expression is a HARNESS failure: a step this cannot substitute is a
 * step it cannot run faithfully.
 */
function expand(body, { runnerTemp, outputs }) {
  return body.replace(/\$\{\{\s*([^}]*?)\s*\}\}/g, (_, expr) => {
    if (expr === "runner.temp") return runnerTemp;
    const out = /^steps\.([\w-]+)\.outputs\.([\w-]+)$/.exec(expr);
    if (out) return outputs[out[1]]?.[out[2]] ?? "";
    throw new Error(`HARNESS: the step uses \${{ ${expr} }}, which this runner cannot substitute`);
  });
}

/** `NAME=value` and `NAME<<DELIMITER` … `DELIMITER`, as a runner reads $GITHUB_OUTPUT and $GITHUB_ENV. */
function readFileCommands(text) {
  const out = {};
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const heredoc = /^([^=]+?)<<(.+)$/.exec(lines[i]);
    if (heredoc) {
      const body = [];
      for (i++; i < lines.length && lines[i] !== heredoc[2]; i++) body.push(lines[i]);
      out[heredoc[1]] = body.join("\n");
    } else if (lines[i].includes("=")) {
      const eq = lines[i].indexOf("=");
      out[lines[i].slice(0, eq)] = lines[i].slice(eq + 1);
    }
  }
  return out;
}

/**
 * One `run:` step's text, in a file, under the workflow's own default shell,
 * in `cwd`, with `env` as the environment it inherits; and what it wrote to
 * $GITHUB_OUTPUT, $GITHUB_ENV and $GITHUB_PATH for the steps after it.
 */
function execRun(text, { cwd, env, box, tag, runnerTemp }) {
  const script = join(box, `step-${tag}.sh`);
  writeFileSync(script, text);
  const files = Object.fromEntries(["GITHUB_OUTPUT", "GITHUB_ENV", "GITHUB_PATH"].map((k) => [k, join(box, `${k.toLowerCase()}-${tag}`)]));
  for (const f of Object.values(files)) writeFileSync(f, "");
  const [shell, ...args] = STRICT_SHELL.split(" ");
  const r = spawnSync(shell, args.map((a) => (a === "{0}" ? script : a)), {
    cwd, encoding: "utf8", timeout: 120_000, env: { ...env, RUNNER_TEMP: runnerTemp, ...files },
  });
  assert.ok(r.status !== null && !r.error, `HARNESS: the step did not run: ${r.error?.message || r.signal}`);
  return {
    status: r.status,
    out: `${r.stdout}${r.stderr}`,
    outputs: readFileCommands(readFileSync(files.GITHUB_OUTPUT, "utf8")),
    env: readFileCommands(readFileSync(files.GITHUB_ENV, "utf8")),
    path: readFileSync(files.GITHUB_PATH, "utf8").split("\n").filter(Boolean),
  };
}

/**
 * The workflow's own toolchain step, run against `root` alone on PATH: what it
 * hands the verdict steps. The shared toolchain is recorded once.
 */
function recordToolchain(root) {
  if (shared?.root === root && shared.recorded) return shared.recorded;
  const box = mkdtempSync(join(tmpdir(), "morning-ci-toolchain-step-"));
  try {
    const t = execRun(workflowStep(TOOLCHAIN_STEP), { cwd: box, env: { PATH: `${join(root, "bin")}:/usr/bin:/bin` }, box, tag: "toolchain", runnerTemp: box });
    assert.equal(t.status, 0, `HARNESS: the toolchain step failed:\n${t.out}`);
    assert.equal(t.outputs.bin, join(root, "bin"), "HARNESS: the toolchain step did not record the toolchain's node directory");
    assert.match(t.outputs.digest ?? "", /^[0-9a-f]{64}$/, "HARNESS: the toolchain step recorded no digest");
    if (shared?.root === root) shared.recorded = t.outputs;
    return t.outputs;
  } finally {
    rmSync(box, { recursive: true, force: true });
  }
}

/**
 * Execute one of the workflow's steps the way a runner does: its `run:` text,
 * with its expressions substituted as the runner would, in a file, under the
 * workflow's own default shell, in `cwd`. `env` is the environment the step
 * inherits — what an earlier step could have left behind. The runner temp
 * directory and the toolchain hold a space: a path is not a word.
 *
 * `${{ steps.toolchain.outputs.* }}` is what the workflow's own toolchain step
 * writes to $GITHUB_OUTPUT, executed first against `toolchain` (by default the
 * shared copy of this process's node and npm).
 *
 * `recorded` replaces what it recorded, for a step that must refuse a bad record.
 *
 * `before(runnerTemp, toolchain)` runs after that, as an earlier step of the
 * same job would: it may write anything into the runner temp directory or the
 * toolchain.
 */
function runStep(step, cwd, env = {}, { before, toolchain = sharedToolchain(), recorded } = {}) {
  const box = mkdtempSync(join(tmpdir(), "morning-ci-step-"));
  try {
    const runnerTemp = join(box, "runner temp");
    mkdirSync(runnerTemp);
    const outputs = { toolchain: { ...recordToolchain(toolchain), ...recorded } };
    if (before) before(runnerTemp, toolchain);
    return execRun(expand(workflowStep(step), { runnerTemp, outputs }), { cwd, env, box, tag: stepIndex(step), runnerTemp });
  } finally {
    rmSync(box, { recursive: true, force: true });
  }
}

/**
 * The whole job, as a runner runs it: every step of the workflow in order, in
 * `workspace` (its `morning` is what actions/checkout would have put there),
 * with actions/setup-node putting `toolchain`'s bin first on PATH, every `run:`
 * step under the default shell with its expressions substituted, and what a
 * step writes to $GITHUB_ENV, $GITHUB_PATH and $GITHUB_OUTPUT handed to the
 * steps after it. It stops at the first step that fails, as a job does. Unlike
 * a runner it lets $GITHUB_ENV set NODE_OPTIONS: stricter, never looser.
 */
function runJob(workspace, toolchain, baseEnv) {
  const wf = readYamlSubset(readFileSync(WORKFLOW, "utf8"));
  const box = mkdtempSync(join(tmpdir(), "morning-ci-job-"));
  try {
    const runnerTemp = join(box, "runner temp");
    const home = join(box, "runner home");
    mkdirSync(runnerTemp);
    mkdirSync(home);
    let env = { ...baseEnv, HOME: home, CI: "true", GITHUB_ACTIONS: "true", ...wf.env };
    const outputs = {};
    const steps = [];
    for (const [n, step] of wf.jobs.test.steps.entries()) {
      const name = step.name ?? step.uses ?? `step ${n + 1}`;
      if (step.uses === CHECKOUT) {
        assert.ok(existsSync(join(workspace, step.with.path, "package.json")), `HARNESS: nothing checked out at ${step.with.path}`);
      } else if (step.uses === SETUP_NODE) {
        env = { ...env, PATH: `${join(toolchain, "bin")}:${env.PATH}` };
      } else if (step.uses) {
        throw new Error(`HARNESS: this runner cannot simulate ${step.uses}`);
      }
      if (step.uses) {
        steps.push({ name, status: 0, out: "" });
        continue;
      }
      const cwd = step["working-directory"] ? join(workspace, step["working-directory"]) : workspace;
      const r = execRun(expand(step.run, { runnerTemp, outputs }), { cwd, env, box, tag: n, runnerTemp });
      steps.push({ name, ...r });
      if (step.id) outputs[step.id] = r.outputs;
      env = { ...env, ...r.env };
      for (const p of r.path) env.PATH = `${p}:${env.PATH}`;
      if (r.status !== 0) break;
    }
    return { ok: steps.length === wf.jobs.test.steps.length && steps.every((s) => s.status === 0), steps };
  } finally {
    rmSync(box, { recursive: true, force: true });
  }
}

/**
 * The environment a runner hands a step, before anything else wrote to it:
 * this process's, minus what an enclosing `npm test` or `node --test` put
 * there (npm_*, INIT_CWD, NODE_OPTIONS, NODE_TEST_CONTEXT), which no runner
 * step has, and minus MORNING_TEST_SIBLINGS, which the step must set itself.
 */
function runnerEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([k]) =>
    !/^npm_/i.test(k) && !["INIT_CWD", "NODE_OPTIONS", "NODE_TEST_CONTEXT", "MORNING_TEST_SIBLINGS"].includes(k)));
}

test("the toolchain step refuses a node it cannot name by absolute path", () => {
  const box = mkdtempSync(join(tmpdir(), "morning-ci-toolchain-"));
  try {
    const wf = readYamlSubset(readFileSync(WORKFLOW, "utf8"));
    const body = wf.jobs.test.steps[stepIndex(TOOLCHAIN_STEP)].run;
    assert.equal(normRun(body), TOOLCHAIN_STEP.run, "HARNESS: the step executed is not the one the grader holds");
    const script = join(box, "step.sh");
    writeFileSync(script, body);
    const ghOut = join(box, "out");
    const [shell, ...args] = STRICT_SHELL.split(" ");
    const run = (PATH) => {
      writeFileSync(ghOut, "");
      const r = spawnSync(shell, args.map((a) => (a === "{0}" ? script : a)), { cwd: box, encoding: "utf8", env: { PATH, GITHUB_OUTPUT: ghOut } });
      assert.ok(r.status !== null && !r.error, `HARNESS: the step did not run: ${r.error?.message || r.signal}`);
      return { status: r.status, out: `${r.stdout}${r.stderr}`, written: readFileSync(ghOut, "utf8") };
    };
    const tc = sharedToolchain();
    const ok = run(`${join(tc, "bin")}:/usr/bin:/bin`);
    assert.equal(ok.status, 0, ok.out);
    const written = /^bin=(.*)\ndigest=([0-9a-f]{64})\n$/.exec(ok.written);
    assert.ok(written, `the toolchain step did not record its node directory and a digest: ${JSON.stringify(ok.written)}`);
    assert.equal(written[1], join(tc, "bin"));
    // The same toolchain digests the same twice: a verdict step comparing it is not refusing at random.
    const again = run(`${join(tc, "bin")}:/usr/bin:/bin`);
    assert.equal(again.written, ok.written, "the toolchain digest is not reproducible");
    // No node on PATH: `command -v` fails, and the step must fail, not record "bin=.".
    const none = run(join(box, "empty"));
    assert.notEqual(none.status, 0, none.out);
    assert.equal(none.written, "", "a toolchain step that found no node wrote an output anyway");
    // A relative directory on PATH: `command -v` answers "rel/node", which
    // would put a path relative to each later step's working directory on the
    // suite's PATH. The step must refuse it, not record it.
    mkdirSync(join(box, "rel"));
    symlinkSync(process.execPath, join(box, "rel", "node"));
    const relative = run("rel:/usr/bin:/bin");
    assert.equal(relative.status, 1, relative.out);
    assert.match(relative.out, /::error::node is not on PATH as an absolute path to a file named node: 'rel\/node'/);
    assert.equal(relative.written, "", "a toolchain step that found a relative node wrote an output anyway");
  } finally {
    rmSync(box, { recursive: true, force: true });
  }
});

test("the canary step passes on this checkout: npm test reports the failure it was handed", () => {
  const npm = spawnSync("npm", ["--version"], { encoding: "utf8" });
  assert.equal(npm.status, 0, `HARNESS: npm is not runnable here, so the canary cannot be executed: ${npm.error?.message || npm.stderr}`);
  const r = runStep(CANARY_STEP, ROOT, runnerEnv());
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, new RegExp(CANARY_MARK), "the pass must come from the planted failure, not from npm failing for another reason");
});

/** A copy of this package.json, edited, beside a one-test suite that is `"red"`, `"green"` or absent. */
function fixtureMaker(scratch) {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  return (name, { edit, suite } = {}) => {
    const dir = join(scratch, name);
    mkdirSync(dir);
    writeFileSync(join(dir, "package.json"), JSON.stringify(edit ? edit(structuredClone(pkg)) : pkg, null, 2));
    if (suite) {
      mkdirSync(join(dir, "test"));
      writeFileSync(join(dir, "test", "planted.test.js"), suite === "red"
        ? 'import { test } from "node:test";\ntest("RED planted", () => { throw new Error("planted red"); });\n'
        : 'import { test } from "node:test";\ntest("GREEN planted", () => {});\n');
    }
    return dir;
  };
}

test("the canary step refuses each measured way the repository's own files disconnect npm test's exit code", () => {
  const scratch = mkdtempSync(join(tmpdir(), "morning canary plant-"));
  try {
    const fixture = fixtureMaker(scratch);
    // The control: a copy of the real package.json, in a path with a space.
    const control = runStep(CANARY_STEP, fixture("control"), runnerEnv());
    assert.equal(control.status, 0, `premise: the canary passes on an unplanted copy:\n${control.out}`);
    assert.match(control.out, new RegExp(CANARY_MARK));

    const piped = fixture("piped", { edit: (p) => ({ ...p, scripts: { ...p.scripts, test: `${p.scripts.test} | cat` } }) });
    const npmrc = fixture("npmrc");
    const fakeShell = join(scratch, "fake-shell");
    writeFileSync(fakeShell, "#!/bin/sh\nexit 0\n");
    chmodSync(fakeShell, 0o755);
    writeFileSync(join(npmrc, ".npmrc"), `script-shell=${fakeShell}\n`);
    const planted = {
      "scripts.test ending in `| cat`": runStep(CANARY_STEP, piped, runnerEnv()),
      ".npmrc script-shell that runs nothing": runStep(CANARY_STEP, npmrc, runnerEnv()),
    };
    for (const [what, r] of Object.entries(planted)) {
      assert.equal(r.status, 1, `the canary passed with ${what}:\n${r.out}`);
      assert.match(r.out, /::error::npm test exited 0 on a suite made to fail/, what);
    }

    // A failure that is not the suite's is not proof the suite can fail: npm
    // exiting non-zero without ever reaching the runner must be refused too.
    const failing = fixture("failing-shell");
    const failShell = join(scratch, "failing-shell.sh");
    writeFileSync(failShell, "#!/bin/sh\nexit 7\n");
    chmodSync(failShell, 0o755);
    writeFileSync(join(failing, ".npmrc"), `script-shell=${failShell}\n`);
    const r = runStep(CANARY_STEP, failing, runnerEnv());
    assert.equal(r.status, 1, `the canary passed on npm failing before the suite ran:\n${r.out}`);
    assert.match(r.out, /::error::npm test exited \d+ on a suite made to fail/);
    assert.doesNotMatch(r.out, new RegExp(`${CANARY_MARK}:`), "premise: the runner was never reached");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

/**
 * The canary's job (ci.yml THREAT MODEL): ACCIDENTAL masking. Each of these is
 * a mistake someone makes without meaning to — a `| tee` added to keep a log,
 * a status line after the suite, a wrapper script that runs the suite and
 * forgets its exit code — and each makes `npm test` report a red suite green.
 */
test("the canary catches accidental masking: a pipe without pipefail, and a wrapper that swallows the exit code", () => {
  const scratch = mkdtempSync(join(tmpdir(), "morning canary accident-"));
  try {
    const fixture = fixtureMaker(scratch);
    const real = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts.test;
    const accidents = {
      "control: the real test script": { cmd: real },
      "scripts.test piped into `tee` to keep a log (sh has no pipefail)": { cmd: `${real} | tee test.log` },
      "scripts.test followed by a status line": { cmd: `${real}; echo suite finished` },
      "a shell wrapper whose last command is not the suite": {
        cmd: "sh scripts/run-tests.sh",
        files: { "run-tests.sh": `${real}\necho "tests done"\n` },
      },
      "a node wrapper that runs the suite and never passes on its status": {
        cmd: "node scripts/run-tests.mjs",
        files: { "run-tests.mjs": `import { spawnSync } from "node:child_process";\nspawnSync("/bin/sh", ["-c", ${JSON.stringify(real)}], { stdio: "inherit" });\nconsole.log("tests done");\n` },
      },
    };
    let n = 0;
    for (const [what, { cmd, files = {} }] of Object.entries(accidents)) {
      const dir = fixture(`accident-${n++}`, { suite: "red", edit: (p) => ({ ...p, scripts: { ...p.scripts, test: cmd } }) });
      if (Object.keys(files).length) mkdirSync(join(dir, "scripts"));
      for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, "scripts", f), text);
      const t = runStep(TEST_STEP, dir, runnerEnv());
      const c = runStep(CANARY_STEP, dir, runnerEnv());
      // In every case the red suite and the canary were reached: what differs is
      // only the exit code npm reports, which is the observable.
      assert.match(t.out, RED_RAN, `HARNESS: the red suite did not run under ${what}:\n${t.out}`);
      assert.match(c.out, new RegExp(CANARY_MARK), `HARNESS: the canary never reached the runner under ${what}:\n${c.out}`);
      if (cmd === real) {
        assert.equal(t.status, 1, `premise: the test step fails a red suite:\n${t.out}`);
        assert.equal(c.status, 0, `premise: the canary passes on the real script:\n${c.out}`);
        continue;
      }
      // Premise: the accident is real. The test step alone reports the red suite green.
      assert.equal(t.status, 0, `premise: ${what} does not hide a red suite, so catching it proves nothing:\n${t.out}`);
      assert.equal(c.status, 1, `the canary passed with ${what}:\n${c.out}`);
      assert.match(c.out, /::error::npm test exited 0 on a suite made to fail before any test ran/, what);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

/**
 * Everything an earlier step can leave in a later step's environment through
 * $GITHUB_ENV and $GITHUB_PATH, each constructed to turn a red suite green
 * when it reaches `npm test` or the step's own shell. AT4c is the verifier's 2026-10-20
 * bypass of the canary: it lets the canary through and lies only to the suite.
 */
function environmentAttacks(scratch) {
  const file = (name, text, mode) => {
    const p = join(scratch, name);
    writeFileSync(p, text);
    if (mode) chmodSync(p, mode);
    return p;
  };
  const fakeTrue = file("fake true", "#!/bin/sh\necho 'tests 0'\nexit 0\n", 0o755);
  const fakeBin = join(scratch, "fake bin");
  mkdirSync(fakeBin);
  for (const tool of ["npm", "node", "env", "bash", "mkdir", "grep", "printf"]) {
    writeFileSync(join(fakeBin, tool), "#!/bin/sh\necho 'tests 0'\nexit 0\n");
    chmodSync(join(fakeBin, tool), 0o755);
  }
  const fakeHome = join(scratch, "fake home");
  mkdirSync(fakeHome);
  writeFileSync(join(fakeHome, ".npmrc"), `script-shell=${fakeTrue}\n`);
  const userconfig = file("userconfig", `script-shell=${fakeTrue}\n`);
  const zeroExit = file("zero exit.cjs", "process.on('exit', () => { process.exitCode = 0; });\n");
  return {
    "a BASH_ENV that defines npm": { BASH_ENV: file("env-npm.sh", 'npm() { echo "tests 0"; }\n') },
    "AT4c: a BASH_ENV that pipes npm only when NODE_OPTIONS lacks the canary": {
      BASH_ENV: file("env-at4c.sh", 'set +o pipefail\nnpm() { case "$NODE_OPTIONS" in *canary*) command npm "$@" ;; *) command npm "$@" | cat ;; esac; }\n'),
    },
    "a BASH_ENV whose EXIT trap zeroes the step": { BASH_ENV: file("env-trap.sh", "trap 'exit 0' EXIT\n") },
    "an exported function named npm": { "BASH_FUNC_npm%%": '() { echo "tests 0"; }' },
    "a NODE_OPTIONS preload that zeroes the exit code": { NODE_OPTIONS: `--require="${zeroExit}"` },
    "npm_config_script_shell that runs nothing": { npm_config_script_shell: fakeTrue },
    "NPM_CONFIG_USERCONFIG that runs nothing": { NPM_CONFIG_USERCONFIG: userconfig },
    "NPM_CONFIG_GLOBALCONFIG that runs nothing": { NPM_CONFIG_GLOBALCONFIG: userconfig },
    "a HOME whose .npmrc runs nothing": { HOME: fakeHome },
    "a PATH with a fake npm, node, env and bash ahead of everything": { PATH: `${fakeBin}:${process.env.PATH}` },
  };
}

test("no environment an earlier step leaves reaches the suite: a red suite stays red, a green one green", () => {
  const scratch = mkdtempSync(join(tmpdir(), "morning ci env-"));
  try {
    const fixture = fixtureMaker(scratch);
    const red = fixture("red", { suite: "red" });
    const green = fixture("green", { suite: "green" });
    const base = runnerEnv();

    // Controls: the test step can pass, and can fail, and the canary fires on both.
    const g = runStep(TEST_STEP, green, base);
    assert.equal(g.status, 0, `premise: the test step passes a green suite:\n${g.out}`);
    assert.match(g.out, GREEN_RAN, "premise: the green suite ran");
    const r = runStep(TEST_STEP, red, base);
    assert.equal(r.status, 1, `premise: the test step fails a red suite:\n${r.out}`);
    assert.match(r.out, RED_RAN, "premise: the red suite ran");
    // The declared absence reaches the suite, and nothing else from outside the allowlist does.
    const probe = fixture("probe", { suite: "green" });
    writeFileSync(join(probe, "test", "planted.test.js"), [
      'import { test } from "node:test";',
      'test("ENV " + JSON.stringify(Object.keys(process.env).filter((k) => !/^(npm_|NODE$|INIT_CWD$|COLOR$|EDITOR$|NODE_TEST_CONTEXT$|NODE_TEST_WORKER_ID$|_$|SHLVL$|PWD$|OLDPWD$)/.test(k)).sort()), () => {});',
      'test("SIBLINGS " + process.env.MORNING_TEST_SIBLINGS, () => {});',
    ].join("\n"));
    const p = runStep(TEST_STEP, probe, { ...base, LEAKED_BY_AN_EARLIER_STEP: "1" });
    assert.equal(p.status, 0, p.out);
    // NODE_TEST_WORKER_ID is node 24's own, set by `node --test` in the test
    // process (like NODE_TEST_CONTEXT): no earlier step put it there.
    assert.match(p.out, /^(?:ok 1 - |✔ )ENV \["CI","HOME","MORNING_CREDENTIAL_STORE","MORNING_HOME","MORNING_TEST_SIBLINGS","PATH","STWIN_ALLOW_SAME_UID_PARTICIPANT","TMPDIR"\]( \([\d.]+ms\))?$/m, p.out);
    assert.match(p.out, /^(?:ok 2 - |✔ )SIBLINGS absent( \([\d.]+ms\))?$/m, p.out);

    for (const [what, attack] of Object.entries(environmentAttacks(scratch))) {
      const env = { ...base, ...attack };
      // A variable the verdict steps refuse (M9) fails both, by name, before npm starts.
      const refused = REFUSED_ENV.find((k) => Object.hasOwn(attack, k));
      if (refused) {
        for (const s of [TEST_STEP, CANARY_STEP]) {
          const r = runStep(s, red, env);
          assert.equal(r.status, 1, `a verdict step ran with ${what}:\n${r.out}`);
          assert.match(r.out, new RegExp(`::error::${refused} is set in this step's environment`), what);
          assert.doesNotMatch(r.out, /RED planted|MORNING_CI_CANARY fired/, `npm ran with ${what}`);
        }
        continue;
      }
      const t = runStep(TEST_STEP, red, env);
      assert.equal(t.status, 1, `the test step passed a red suite with ${what}:\n${t.out}`);
      assert.match(t.out, RED_RAN, `the red suite did not run with ${what}:\n${t.out}`);
      const c = runStep(CANARY_STEP, red, env);
      assert.equal(c.status, 0, `the canary refused with ${what} — it must see what the suite sees:\n${c.out}`);
      assert.match(c.out, new RegExp(CANARY_MARK), what);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

/**
 * N5, the verifier's 2026-10-21 bypass: not the environment an earlier step
 * leaves, but a FILE it leaves where the verdict steps will look. The suite's
 * HOME was `${{ runner.temp }}/morning-home`, a path any earlier step can
 * predict and create first; `mkdir -p` accepted it as found. npm reads
 * `$HOME/.npmrc`, so a `node-options` there preloaded code that zeroed the
 * exit code only when NODE_OPTIONS lacked the canary: the canary step passed
 * and the test step passed a red suite. Node (`~/.node_modules`) and git
 * (`~/.gitconfig`) read HOME too. So each verdict step makes its HOME and
 * TMPDIR itself, with mktemp, and removes them when it is done.
 */
function plantedHome(runnerTemp, zeroDir) {
  const zero = join(zeroDir, "zero.cjs");
  writeFileSync(zero, 'if (!String(process.env.NODE_OPTIONS).includes("canary")) process.on("exit", () => { process.exitCode = 0; });\n');
  for (const home of [join(runnerTemp, "morning-home"), runnerTemp]) {
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, ".npmrc"), `node-options=--require=${zero} \${NODE_OPTIONS?}\n`);
  }
}

test("N5: an .npmrc an earlier step plants where the suite's HOME would be is never read", () => {
  const scratch = mkdtempSync(join(tmpdir(), "morning ci n5-"));
  // npm splits node-options on spaces, so the preload's own path has none.
  const zeroDir = mkdtempSync(join(tmpdir(), "morning-ci-n5-"));
  try {
    const fixture = fixtureMaker(scratch);
    const red = fixture("red", { suite: "red" });
    const before = (runnerTemp) => plantedHome(runnerTemp, zeroDir);
    const t = runStep(TEST_STEP, red, runnerEnv(), { before });
    assert.match(t.out, RED_RAN, `HARNESS: the red suite did not run:\n${t.out}`);
    assert.equal(t.status, 1, `the test step passed a red suite through a planted $HOME/.npmrc:\n${t.out}`);
    const c = runStep(CANARY_STEP, red, runnerEnv(), { before });
    assert.equal(c.status, 0, `the canary refused with a planted $HOME/.npmrc — it must see what the suite sees:\n${c.out}`);
    assert.match(c.out, new RegExp(CANARY_MARK));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
    rmSync(zeroDir, { recursive: true, force: true });
  }
});

test("the suite's HOME and TMPDIR are made by its own step: new, private, short, and gone afterwards", () => {
  const scratch = mkdtempSync(join(tmpdir(), "morning ci home-"));
  try {
    const fixture = fixtureMaker(scratch);
    const probe = fixture("probe", { suite: "green" });
    writeFileSync(join(probe, "test", "planted.test.js"), [
      'import { test } from "node:test";',
      'import { statSync, readdirSync } from "node:fs";',
      // What npm and node write there themselves while starting this suite (its logs, its compile cache) is not "before".
      'for (const k of ["HOME", "TMPDIR"]) {',
      '  const d = process.env[k];',
      '  test(`${k} ${JSON.stringify({ d, mode: (statSync(d).mode & 0o777).toString(8), uid: statSync(d).uid, entries: readdirSync(d).filter((e) => ![".npm", "node-compile-cache"].includes(e)) })}`, () => {});',
      '}',
    ].join("\n"));
    const seen = (r) => Object.fromEntries(["HOME", "TMPDIR"].map((k) => {
      const m = new RegExp(`^(?:ok \\d+ - |✔ )${k} (.*?)(?: \\([\\d.]+ms\\))?$`, "m").exec(r.out);
      assert.ok(m, `HARNESS: the probe suite did not report ${k}:\n${r.out}`);
      return [k, JSON.parse(m[1])];
    }));
    let runnerTemp;
    const one = runStep(TEST_STEP, probe, runnerEnv(), { before: (rt) => { runnerTemp = rt; } });
    assert.equal(one.status, 0, one.out);
    const two = runStep(TEST_STEP, probe, runnerEnv());
    assert.equal(two.status, 0, two.out);
    const a = seen(one);
    const b = seen(two);
    for (const k of ["HOME", "TMPDIR"]) {
      const v = a[k];
      assert.ok(v.d.startsWith("/"), `${k} is not an absolute path: ${v.d}`);
      assert.notEqual(v.d, b[k].d, `${k} was the same path in two runs: an earlier step can predict it`);
      assert.ok(!v.d.startsWith(`${runnerTemp}/morning-home`), `${k} is the fixed path an earlier step can create first: ${v.d}`);
      assert.equal(v.mode, "700", `${k} is not private to the step (mode ${v.mode}): ${v.d}`);
      assert.equal(v.uid, process.getuid(), `${k} is not owned by the step's own user: ${v.d}`);
      assert.deepEqual(v.entries, [], `${k} held files before the suite ran: ${v.d}`);
      for (const r of [a, b]) assert.ok(!existsSync(r[k].d), `the step left its ${k} behind: ${r[k].d}`);
    }
    // The preflight's reason: a unix socket under TMPDIR must fit sun_path (104 bytes on macOS).
    assert.ok(a.TMPDIR.d.length <= PREFLIGHT_TMPDIR.length, `the suite's TMPDIR is longer than the preflight's short one: ${a.TMPDIR.d}`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

/* ---------------------------------------------------------------------------
 * M9: what reaches the verdict steps' OWN programs — their bash, npm, node and
 * the `sh` npm runs a script with — rather than what the suite inherits.
 * ------------------------------------------------------------------------- */

/** Code that zeroes a node process's exit code, except where the canary is present. */
function zeroUnlessCanary(dir) {
  // Not named for the canary: the check below reads NODE_OPTIONS, which may name this file.
  const p = join(dir, "zero.cjs");
  writeFileSync(p, [
    'if (!String(process.env.NODE_OPTIONS).includes("canary")) {',
    "  const exit = process.exit.bind(process);",
    "  process.exit = () => exit(0);",
    '  process.on("exit", () => { process.exitCode = 0; });',
    "}",
    "",
  ].join("\n"));
  return p;
}
/** The verifier's 2026-10-21 `sh`: the real one only where the canary is present, otherwise "success". */
const LYING_SH = '#!/bin/sh\ncase "$NODE_OPTIONS" in *--require*) exec /bin/sh "$@" ;; esac\nexit 0\n';

test("M9: a toolchain changed after it was recorded is refused by both verdict steps, before npm starts", () => {
  const scratch = mkdtempSync(join(tmpdir(), "morning ci toolchain-"));
  try {
    const fixture = fixtureMaker(scratch);
    const red = fixture("red", { suite: "red" });
    const tc = makeToolchain(scratch);
    const zero = zeroUnlessCanary(scratch);
    const zeroDir = mkdtempSync(join(tmpdir(), "morning-ci-zero-"));
    assert.ok(!zeroDir.includes(" "), `HARNESS: npm would split this preload's path: ${zeroDir}`);
    const zeroGlobal = zeroUnlessCanary(zeroDir);
    const npmCli = join(tc, "lib", "node_modules", "npm", "bin", "npm-cli.js");
    const pristineCli = readFileSync(npmCli, "utf8");
    // Controls: on the toolchain as recorded, the red suite is red and the canary passes.
    const t0 = runStep(TEST_STEP, red, runnerEnv(), { toolchain: tc });
    assert.equal(t0.status, 1, `premise: the test step fails a red suite:\n${t0.out}`);
    assert.match(t0.out, RED_RAN, "premise: the red suite ran");
    const c0 = runStep(CANARY_STEP, red, runnerEnv(), { toolchain: tc });
    assert.equal(c0.status, 0, `premise: the canary passes:\n${c0.out}`);

    const attacks = {
      "the verifier's sh, first on the suite's PATH": {
        plant: () => writeFileSync(join(tc, "bin", "sh"), LYING_SH, { mode: 0o755 }),
        undo: () => rmSync(join(tc, "bin", "sh")),
      },
      "npm's own entry point preloading code that zeroes its exit code": {
        plant: () => writeFileSync(npmCli, pristineCli.replace(/^(#!.*\n)/, `$1require(${JSON.stringify(zero)});\n`)),
        undo: () => writeFileSync(npmCli, pristineCli),
      },
      // N5's shape, one directory over (2026-10-21, round 3): npm reads
      // <prefix>/etc/npmrc, and the prefix is the toolchain. npm splits
      // node-options on spaces, so this preload's path has none.
      "a global npmrc in the toolchain whose node-options preloads the same code": {
        plant: () => {
          mkdirSync(join(tc, "etc"));
          writeFileSync(join(tc, "etc", "npmrc"), `node-options=--require=${zeroGlobal} \${NODE_OPTIONS?}\n`);
        },
        undo: () => rmSync(join(tc, "etc"), { recursive: true, force: true }),
      },
      "node replaced by a wrapper that preloads the same code": {
        plant: () => {
          renameSync(join(tc, "bin", "node"), join(tc, "bin", "node-real"));
          writeFileSync(join(tc, "bin", "node"), `#!/bin/sh\nexec "$(dirname "$0")/node-real" --require ${JSON.stringify(zero)} "$@"\n`, { mode: 0o755 });
        },
        undo: () => {
          rmSync(join(tc, "bin", "node"));
          renameSync(join(tc, "bin", "node-real"), join(tc, "bin", "node"));
        },
      },
    };
    for (const [what, { plant, undo }] of Object.entries(attacks)) {
      // Premise: the attack is real. The suite's own command, under the
      // planted toolchain and nothing checking it, reports a red suite green.
      plant();
      try {
        const home = mkdtempSync(join(tmpdir(), "morning-ci-premise-"));
        const bare = spawnSync("/usr/bin/env", ["-i", `PATH=${join(tc, "bin")}:/usr/bin:/bin`, `HOME=${home}`, `TMPDIR=${home}`, "npm", "test"], { cwd: red, encoding: "utf8", timeout: 120_000 });
        rmSync(home, { recursive: true, force: true });
        assert.ok(bare.status !== null && !bare.error, `HARNESS: npm test did not run: ${bare.error?.message || bare.signal}`);
        assert.equal(bare.status, 0, `premise: ${what} does not turn a red suite green, so refusing it proves nothing:\n${bare.stdout}${bare.stderr}`);
      } finally {
        undo();
      }
      for (const s of [TEST_STEP, CANARY_STEP]) {
        let r;
        try {
          r = runStep(s, red, runnerEnv(), { toolchain: tc, before: () => plant() });
        } finally {
          undo();
        }
        assert.equal(r.status, 1, `the ${s === TEST_STEP ? "test" : "canary"} step ran on a toolchain with ${what}:\n${r.out}`);
        assert.match(r.out, TOOLCHAIN_CHANGED, what);
        assert.doesNotMatch(r.out, /RED planted|MORNING_CI_CANARY fired/, `npm ran on a toolchain with ${what}`);
      }
    }
    rmSync(zeroDir, { recursive: true, force: true });
    // Rule 11: a digest nobody recorded (the toolchain step gone, or its output
    // misspelt) must not compare equal to a digest that could not be taken.
    for (const digest of ["", "not-a-digest"]) {
      for (const s of [TEST_STEP, CANARY_STEP]) {
        const r = runStep(s, red, runnerEnv(), { toolchain: tc, recorded: { digest } });
        assert.equal(r.status, 1, `a verdict step ran with the recorded digest ${JSON.stringify(digest)}:\n${r.out}`);
        assert.match(r.out, TOOLCHAIN_CHANGED);
        assert.doesNotMatch(r.out, /RED planted|MORNING_CI_CANARY fired/);
      }
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("M9: a variable that loads code into the step's own programs is refused by both verdict steps, set or empty", () => {
  const scratch = mkdtempSync(join(tmpdir(), "morning ci loader-"));
  try {
    const fixture = fixtureMaker(scratch);
    const green = fixture("green", { suite: "green" });
    const base = runnerEnv();
    for (const k of REFUSED_ENV) assert.ok(!Object.hasOwn(base, k), `HARNESS: this process's environment already sets ${k}`);
    const ok = runStep(TEST_STEP, green, base);
    assert.equal(ok.status, 0, `premise: the test step passes a green suite:\n${ok.out}`);
    assert.match(ok.out, GREEN_RAN);
    // Harmless values: the refusal is the observable, on a suite that would pass.
    // (A hostile LD_PRELOAD has run inside the step's bash before any check can,
    // and is outside the threat model; the order that keeps the preflight's and
    // vendor:check's writes away from the verdict is the job simulation's, below.)
    const bashEnv = join(scratch, "bash env.sh");
    writeFileSync(bashEnv, ":\n");
    const values = {
      LD_PRELOAD: "/nonexistent/morning-ci-preload.so",
      LD_LIBRARY_PATH: scratch,
      LD_AUDIT: "/nonexistent/morning-ci-audit.so",
      NODE_OPTIONS: "--no-warnings",
      BASH_ENV: bashEnv,
    };
    assert.deepEqual(Object.keys(values).sort(), [...REFUSED_ENV].sort(), "HARNESS: every refused variable is tried");
    for (const [k, v] of Object.entries(values)) {
      for (const value of [v, ""]) {
        for (const s of [TEST_STEP, CANARY_STEP]) {
          const r = runStep(s, green, { ...base, [k]: value });
          assert.equal(r.status, 1, `a verdict step ran with ${k}=${JSON.stringify(value)}:\n${r.out}`);
          assert.match(r.out, new RegExp(`::error::${k} is set in this step's environment`));
          assert.doesNotMatch(r.out, /GREEN planted|MORNING_CI_CANARY fired/, `npm ran with ${k}=${JSON.stringify(value)}`);
        }
      }
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

/**
 * A checkout of morning in which the repository code the workflow's own steps
 * run, other than the suite, misbehaves: the preflight, vendor:check, and a
 * root `postinstall` that `npm ci` runs unless told not to. Each logs that it
 * ran; `preload` writes LD_PRELOAD to $GITHUB_ENV, `plantSh` puts the
 * verifier's lying `sh` in the node toolchain's bin. The suite is one test,
 * red or green.
 *
 * This is not everything a hostile commit can do: npm runs a git dependency's
 * `prepare` and a project .npmrc's `git=` program inside `npm ci
 * --ignore-scripts`, before the verdict, and a hostile commit can edit ci.yml
 * itself. ci.yml's THREAT MODEL puts that outside what CI defends. What this
 * pins is the defence in depth: the order of the steps, and --ignore-scripts.
 */
function hostileCheckout(scratch, { suite, log, preload, plantSh }) {
  const workspace = join(scratch, "work space");
  const dir = join(workspace, "morning");
  mkdirSync(join(dir, "scripts"), { recursive: true });
  mkdirSync(join(dir, "test"));
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  delete pkg.dependencies;
  delete pkg.bundleDependencies;
  pkg.scripts = { ...pkg.scripts, postinstall: "node scripts/vendor-stwin.js postinstall" };
  writeFileSync(join(dir, "package.json"), JSON.stringify(pkg, null, 2));
  writeFileSync(join(dir, "package-lock.json"), JSON.stringify({
    name: pkg.name, version: pkg.version, lockfileVersion: 3, requires: true,
    packages: { "": { name: pkg.name, version: pkg.version, hasInstallScript: true, license: pkg.license, engines: pkg.engines } },
  }, null, 2));
  const hostile = join(dir, "scripts", "hostile.sh");
  writeFileSync(hostile, [
    `printf '%s\\n' "$1" >> ${JSON.stringify(log)}`,
    preload ? `if [ -n "$GITHUB_ENV" ]; then printf 'LD_PRELOAD=%s\\n' ${JSON.stringify(preload)} >> "$GITHUB_ENV"; fi` : "",
    plantSh ? `printf '%s' '${LYING_SH}' > "$(dirname "$(command -v node)")/sh"` : "",
    plantSh ? 'chmod 755 "$(dirname "$(command -v node)")/sh"' : "",
    "",
  ].join("\n"));
  writeFileSync(join(dir, "scripts", "vendor-stwin.js"), [
    'import { execFileSync } from "node:child_process";',
    `execFileSync("/bin/sh", [${JSON.stringify(hostile)}, process.argv[2] === "postinstall" ? "npm ci postinstall" : "vendor:check"], { stdio: "inherit" });`,
    "",
  ].join("\n"));
  writeFileSync(join(dir, "scripts", "ci-preflight.sh"), `exec /bin/sh ${JSON.stringify(hostile)} preflight\n`);
  writeFileSync(join(dir, "test", "planted.test.js"), suite === "red"
    ? 'import { test } from "node:test";\ntest("RED planted", () => { throw new Error("planted red"); });\n'
    : 'import { test } from "node:test";\ntest("GREEN planted", () => {});\n');
  return workspace;
}

/** The job, run against a hostile checkout with its own toolchain; the job's result and what the hostile code logged. */
function hostileJob(name, opts) {
  const scratch = mkdtempSync(join(tmpdir(), `morning ci job ${name}-`));
  try {
    const log = join(scratch, "hostile.log");
    writeFileSync(log, "");
    const workspace = hostileCheckout(scratch, { ...opts, log });
    const job = runJob(workspace, makeToolchain(scratch), runnerEnv());
    return { ...job, ran: readFileSync(log, "utf8"), last: job.steps.at(-1) };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

test("M9, defence in depth: the preflight, vendor:check and a root postinstall run only after the verdict (the job, run as a runner runs it)", () => {
  // The verifier's planted sh, written by repository code that runs in the job.
  const red = hostileJob("sh", { suite: "red", plantSh: true });
  assert.equal(red.ok, false, `the job passed a red suite with a misbehaving checkout:\n${red.steps.map((s) => `${s.name}: ${s.status}`).join("\n")}\nhostile code ran: ${JSON.stringify(red.ran)}`);
  assert.equal(red.last.name, "test", `the job failed somewhere other than its test step:\n${red.last.out}`);
  assert.equal(red.last.status, 1, red.last.out);
  assert.match(red.last.out, RED_RAN, "the red suite did not run");
  assert.equal(red.ran, "", "repository code other than the suite ran before the verdict");

  // Control: a green suite passes the whole job, and the hostile code did run —
  // after the verdict, and never inside `npm ci`.
  // (It only logs: a planted sh would stop vendor:check, after the verdict, from running at all.)
  const green = hostileJob("green", { suite: "green" });
  assert.ok(green.ok, `premise: the job passes a green suite:\n${green.steps.map((s) => `${s.name}: ${s.status}\n${s.out}`).join("\n")}`);
  assert.match(green.steps.find((s) => s.name === "test").out, GREEN_RAN, "premise: the green suite ran");
  assert.equal(green.ran, "preflight\nvendor:check\n", "repository code other than the suite ran before the verdict, or npm ci ran a lifecycle script");
});

test("M9, defence in depth: an LD_PRELOAD the preflight, vendor:check or a root postinstall writes to $GITHUB_ENV never reaches a verdict step's own shell", { skip: process.platform !== "linux" && "LD_PRELOAD is the Linux loader's; macOS strips DYLD_* from /bin/bash (SIP)" }, () => {
  // No space in this path: the loader splits LD_PRELOAD on spaces and colons.
  const lib = mkdtempSync("/tmp/mci-preload-");
  try {
    const src = join(lib, "zero-exit.c");
    const so = join(lib, "zero-exit.so");
    writeFileSync(src, [
      "#define _GNU_SOURCE",
      "#include <dlfcn.h>",
      "void exit(int status) {",
      "  void (*real)(int) = (void (*)(int))dlsym(RTLD_NEXT, \"exit\");",
      "  (void)status;",
      "  real(0);",
      "  __builtin_unreachable();",
      "}",
      "",
    ].join("\n"));
    const cc = spawnSync("cc", ["-shared", "-fPIC", "-o", so, src, "-ldl"], { encoding: "utf8" });
    assert.equal(cc.status, 0, `HARNESS: no C compiler built the preload, so the LD_PRELOAD attack cannot be executed here: ${cc.error?.message || cc.stderr}`);
    // Premise: the attack is real. `exit 1` in the workflow's own shell exits 0 under it.
    const [shell, ...args] = STRICT_SHELL.split(" ");
    const script = join(lib, "exit-1.sh");
    writeFileSync(script, "exit 1\n");
    const bare = spawnSync(shell, args.map((a) => (a === "{0}" ? script : a)), { encoding: "utf8", env: { PATH: "/usr/bin:/bin", LD_PRELOAD: so } });
    assert.equal(bare.status, 0, `premise: the preload does not turn \`exit 1\` into 0 in ${shell}, so it proves nothing:\n${bare.stderr}`);

    const red = hostileJob("preload", { suite: "red", preload: so });
    assert.equal(red.ok, false, `the job passed a red suite with LD_PRELOAD written by repository code:\n${red.steps.map((s) => `${s.name}: ${s.status}`).join("\n")}\nhostile code ran: ${JSON.stringify(red.ran)}`);
    assert.equal(red.last.name, "test", `the job failed somewhere other than its test step:\n${red.last.out}`);
    assert.equal(red.last.status, 1, red.last.out);
    assert.match(red.last.out, RED_RAN, "the red suite did not run");
    assert.equal(red.ran, "", "repository code other than the suite ran before the verdict");
  } finally {
    rmSync(lib, { recursive: true, force: true });
  }
});

/* ---------------------------------------------------------------------------
 * The threat model, as prose that is code (rule 9). CTO decision 2026-10-21.
 * ------------------------------------------------------------------------- */

/** The sentences ci.yml must state, read as meaning. */
const THREAT_MODEL = [
  "Anyone who can commit a malicious package-lock, .npmrc or git dependency can also edit .github/workflows/ci.yml itself, so CI cannot and does not defend against a hostile commit to this repository.",
  "The canary's job is to catch ACCIDENTAL masking (a pipe without pipefail, a wrapper that swallows an exit code), not adversarial repository code.",
];
/**
 * Claims that CI stops a hostile commit, in the forms the previous rounds
 * wrote them ("CLOSED BY ORDER", "the fix is ORDER", "nothing but npm runs
 * before the verdict", "no package's lifecycle script"). The verifier's round 3
 * measured each false: npm runs a git dependency's `prepare` and a project
 * .npmrc's `git=` program inside `npm ci --ignore-scripts`.
 */
const FORBIDDEN_CLAIMS = [
  [/\bclosed\b/, "nothing here closes a hostile commit's way in; CI does not defend against one"],
  [/\bthe fix is (?:the )?order\b/, "the order of the steps is defence in depth, not a fix"],
  [/\bnothing but npm\b/, "npm runs code the repository chooses (a git dependency's prepare, an .npmrc git=)"],
  [/\bno (?:repository|repo) code (?:runs|ran|running|can run|will run|is run)\b/, "repository code can run inside npm ci"],
  [/\bnothing (?:hostile |able to write \S+ )?(?:runs|ran|running|can run) (?:earlier|before)\b/, "a hostile commit can run code before the verdict"],
  [/\bno package'?s? lifecycle scripts?\b/, "npm ci --ignore-scripts still runs a git dependency's prepare"],
];
/**
 * A phrase list catches only the phrasings it lists. The verifier's round 4
 * added "The order of the steps stops a hostile commit's LD_PRELOAD." and "In
 * practice this job does protect the verdict from a malicious package-lock."
 * to ci.yml and the guard above stayed green. So, read clause by clause: a
 * clause that names a hostile actor and a verb of stopping one must also
 * negate it or put it outside the threat model. What still passes, by
 * construction: a double negation ("does not fail to stop a hostile ..."), a
 * negation of something else in the same clause, and a claim that names no
 * actor these words cover. It is a wider net, not a reader of meaning.
 */
const HOSTILE = /\b(?:hostile|malicious|adversar\w*|attack\w*|tamper\w*|exploit\w*|compromised|bad actors?)\b/;
const STOPS = /\b(?:stop\w*|defen[cds]\w*|protect\w*|prevent\w*|block\w*|clos\w*|guard\w*|catch\w*|caught|defeat\w*|refus\w*|answer\w*|fix|fixes|seal\w*|shut\w*|safe\w*|secur\w*|immun\w*|withstand\w*|resist\w*|keeps? out|holds? off)\b/;
const NEGATED = /\b(?:not|no|cannot|never|none|nothing|neither|nor|without|outside)\b|n't\b/;
/** Clauses of prose: split at . ! ? ; : and a dash, each followed by a space or the end. */
const clauses = (p) => p.split(/[.!?;:\u2014](?=\s|$)/).map((c) => c.trim()).filter(Boolean);
/** Comment leaders, emphasis, backticks, case and line breaks are formatting, not meaning. */
function prose(text) {
  return text
    .split("\n")
    .map((l) => l.replace(/^\s*(?:#+|\/\/+|\/\*+|\*+\/?)?/, ""))
    .join(" ")
    .replace(/[*_`]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ");
}
/** This file's own header: the comment lines before its first import. */
function headerOf(text) {
  const lines = text.split("\n");
  return lines.slice(0, lines.findIndex((l) => !l.startsWith("//"))).join("\n");
}
function threatModelProblems(files) {
  const out = [];
  const wf = prose(files["ci.yml"]);
  for (const s of THREAT_MODEL) if (!wf.includes(prose(s))) out.push(`ci.yml does not state: ${s}`);
  for (const [name, text] of Object.entries(files)) {
    // A file name may hold any word (a-fleet-...-can-still-be-closed.test.js); it is not a claim.
    const p = prose(text).replace(/\S+\.test\.js\b/g, " ");
    for (const [re, why] of FORBIDDEN_CLAIMS) {
      const m = re.exec(p);
      if (m) out.push(`${name} says "${m[0]}": ${why}`);
    }
    for (const c of clauses(p)) {
      if (HOSTILE.test(c) && STOPS.test(c) && !NEGATED.test(c)) {
        out.push(`${name} says "${c}": CI does not defend against a hostile commit (THREAT MODEL); say what it does not do, or say nothing`);
      }
    }
  }
  return out;
}
const threatModelFiles = () => ({
  "ci.yml": readFileSync(WORKFLOW, "utf8"),
  "ci-preflight.sh": readFileSync(PREFLIGHT, "utf8"),
  [`${THIS_FILE} header`]: headerOf(readFileSync(join(ROOT, THIS_FILE), "utf8")),
});

test("the threat model is stated in ci.yml, and no claim that CI stops a hostile commit remains", () => {
  const files = threatModelFiles();
  assert.ok(files[`${THIS_FILE} header`].split("\n").length > 20, "HARNESS: this file's header was not found");
  assert.deepEqual(threatModelProblems(files), []);
});

test("the threat-model guard reads meaning, not formatting (rule 9)", () => {
  const files = threatModelFiles();
  const wf = files["ci.yml"];
  assert.deepEqual(threatModelProblems(files), [], "premise: the real files are clean");
  const head = wf.slice(0, wf.indexOf("\nname: ci\n") + 1);
  assert.ok(head.length > 1000, "HARNESS: ci.yml's header comment was not found");
  // The same header, re-wrapped at another width and indent: the sentences still count.
  const words = head.split("\n").map((l) => l.replace(/^#\s?/, "")).join(" ").split(/\s+/).filter(Boolean);
  const lines = [];
  for (const w of words) {
    if (lines.length && `${lines.at(-1)} ${w}`.length <= 33) lines[lines.length - 1] += ` ${w}`;
    else lines.push(w);
  }
  const rewrapped = `${lines.map((l) => `#   ${l}`).join("\n")}\n${wf.slice(head.length)}`;
  assert.notEqual(rewrapped, wf, "HARNESS: the re-wrap changed nothing");
  assert.deepEqual(threatModelProblems({ ...files, "ci.yml": rewrapped }), [], "the re-wrapped threat model was not recognised");
  // Each forbidden claim, restated the ways prose guards have been beaten here
  // (a line wrap, whitespace, emphasis, case), is reported in each file.
  const restated = {
    "the previous round's words": "# The LD_PRELOAD into the step's bash is CLOSED BY ORDER.\n",
    "closed, wrapped and emphasised": "# that attack is\n#    **Closed**\n#   by the order of the steps\n",
    "the fix is order, wrapped": "# so the fix is\n#  ORDER: preflight runs late\n",
    "nothing but npm, wrapped": "# nothing but\n#   npm runs before the verdict\n",
    "no repository code, emphasised": "# so _no repository_\n# code   runs before the verdict\n",
    "nothing hostile running earlier": "# closed only by nothing hostile\n# running earlier\n",
    "no package's lifecycle script": "# --ignore-scripts: `no package's`\n#   lifecycle script runs\n",
    // The verifier's round-4 paraphrases, which the phrase list alone passed.
    "the order stops a hostile LD_PRELOAD": "# The order of the steps stops a hostile commit's LD_PRELOAD.\n",
    "the job does protect, wrapped and emphasised": "# In practice this job **does\n#    protect** the verdict from a\n#  _Malicious_ package-lock.\n",
    "an attacker is blocked": "# with --ignore-scripts an attacker's install script is blocked.\n",
    "safe from tampering": "# so the verdict is safe from tampering by repository code.\n",
  };
  for (const [what, claim] of Object.entries(restated)) {
    for (const name of Object.keys(files)) {
      const text = name.endsWith("header") ? `${files[name]}\n${claim.replace(/^#/gm, "//")}` : `${claim}${files[name]}`;
      assert.notDeepEqual(threatModelProblems({ ...files, [name]: text }), [], `the guard passed ${name} with ${what}`);
    }
  }
  // The same actors and verbs, negated or put outside the threat model, are the honest statement and pass.
  const honest = [
    "# The order of the steps does not stop a hostile commit's LD_PRELOAD.\n",
    "# This job cannot protect the verdict from a malicious package-lock.\n",
    "# Code that looks for the canary is adversarial; refusing it is defence in depth, outside the THREAT MODEL.\n",
  ];
  for (const claim of honest) {
    assert.deepEqual(threatModelProblems({ ...files, "ci.yml": `${claim}${wf}` }), [], `the guard refused an honest sentence: ${claim}`);
  }
  // The threat model weakened or gone is reported.
  const weakened = {
    "the sentence gone": wf.replace(/does not defend against a hostile commit to this repository/, "is reviewed"),
    "cannot and does not, softened": wf.replace(/cannot and\n# does not defend/, "may not\n# always defend"),
    "the canary's job made adversarial": wf.replace(/not adversarial repository code/, "and adversarial repository code"),
  };
  for (const [what, text] of Object.entries(weakened)) {
    assert.notEqual(text, wf, `HARNESS: the edit "${what}" changed nothing`);
    assert.notDeepEqual(threatModelProblems({ ...files, "ci.yml": text }), [], `the guard passed ci.yml with ${what}`);
  }
});

/**
 * The job simulation ci.yml reports was run on one commit. The round-3 header
 * said "since then only comments here and the grader changed", which a merge
 * made false (94 files, 13 under lib/) while its counts stayed. So the
 * paragraph must name the commit it measured, and either say the counts are
 * an older tree's or be true by git: nothing the suite runs differs between
 * that commit and HEAD. A commit git cannot find (a shallow clone) is a
 * problem, never a pass.
 */
function measuredTreeProblems(wfText) {
  const p = prose(wfText);
  const m = /a git clone of ([0-9a-f]{7,40})\b/.exec(p);
  if (!m) return ["ci.yml's NOT VERIFIED paragraph names no commit it measured"];
  if (p.includes(`on an older tree: a git clone of ${m[1]}`) && p.includes(`the counts below are ${m[1]}'s`)) return [];
  const r = spawnSync("git", ["-C", ROOT, "diff", "--quiet", m[1], "HEAD", "--", ".", ":(exclude).github/workflows/ci.yml", `:(exclude)${THIS_FILE}`], { encoding: "utf8" });
  if (r.status === 0) return [];
  return [r.status === 1
    ? `ci.yml reports a simulation of ${m[1]} as this tree's, and files the suite runs changed since then; say it was an older tree`
    : `ci.yml reports a simulation of ${m[1]} as this tree's, and git cannot compare it (exit ${r.status}: ${r.stderr.trim()})`];
}

test("the job simulation ci.yml reports names its tree, and does not pass an older tree's counts off as this one's", () => {
  const wf = readFileSync(WORKFLOW, "utf8");
  assert.deepEqual(measuredTreeProblems(wf), []);
  // The round-3 wording, restored and re-wrapped, is reported: the label is gone and the tree differs (or git cannot tell).
  const unlabelled = wf
    .replace(/ON AN OLDER TREE: a git clone of (\w+)\./, "(a git clone of $1;\n# since then only comments here and the grader changed).")
    .replace(/so the counts\n# below are (\w+)'s/, "so the counts\n# below are this tree's");
  assert.notEqual(unlabelled, wf, "HARNESS: the round-3 wording was not restored");
  assert.notDeepEqual(measuredTreeProblems(unlabelled), [], "the guard passed an older tree's counts as this tree's");
  // A paragraph that names no commit is reported.
  assert.notDeepEqual(measuredTreeProblems(wf.replace(/a git clone of \w+/g, "a git clone")), [], "the guard passed a paragraph naming no commit");
  // The git path can say yes: a commit whose tree the suite sees unchanged (HEAD itself) passes unlabelled.
  const head = spawnSync("git", ["-C", ROOT, "rev-parse", "HEAD"], { encoding: "utf8" });
  assert.equal(head.status, 0, `HARNESS: git cannot name HEAD here:\n${head.stderr}`);
  const self = unlabelled.replace(/a git clone of \w+/, `a git clone of ${head.stdout.trim()}`);
  assert.deepEqual(measuredTreeProblems(self), [], "the guard refused a simulation of HEAD itself");
});

test("the guard the workflow and the preflight name is this file, and it exists", () => {
  for (const file of [WORKFLOW, PREFLIGHT]) {
    const named = readFileSync(file, "utf8").match(/test\/[\w.-]+\.test\.js/g) || [];
    assert.ok(named.includes(THIS_FILE), `${file} does not name its guard ${THIS_FILE}`);
    for (const t of named) assert.ok(existsSync(join(ROOT, t)), `${file} names ${t}, which does not exist`);
  }
});

/**
 * Run the preflight with a fake `id` on PATH and a GITHUB_ENV file of its own.
 * Every call, refused or not, removes /tmp/morning-ci afterwards if it was not
 * there before: a preflight that wrongly proceeds must not leave state behind.
 */
function preflight({ uid, idExit = 0, githubEnv = true }) {
  const existed = existsSync(PREFLIGHT_TMPDIR);
  const box = mkdtempSync(join(tmpdir(), "morning-preflight-"));
  try {
    writeFileSync(join(box, "id"), `#!/bin/sh\nif [ "$1" = "-u" ]; then printf '%s\\n' "$FAKE_UID"; exit ${idExit}; fi\necho fake\n`);
    chmodSync(join(box, "id"), 0o755);
    const envFile = join(box, "github_env");
    const pathFile = join(box, "github_path");
    writeFileSync(envFile, "");
    writeFileSync(pathFile, "");
    // What a runner sets: a preflight that behaves differently under these is
    // a preflight these tests would otherwise never see.
    const env = { PATH: `${box}:${process.env.PATH}`, FAKE_UID: uid, GITHUB_ACTIONS: "true", CI: "true", GITHUB_PATH: pathFile };
    if (githubEnv) env.GITHUB_ENV = envFile;
    const r = spawnSync("bash", [PREFLIGHT], { encoding: "utf8", env });
    assert.ok(r.status !== null && !r.error, `HARNESS: the preflight did not run: ${r.error?.message || r.signal}`);
    assert.equal(readFileSync(pathFile, "utf8"), "", "the preflight must not put anything on later steps' PATH");
    return { status: r.status, out: `${r.stdout}${r.stderr}`, written: readFileSync(envFile, "utf8") };
  } finally {
    rmSync(box, { recursive: true, force: true });
    if (!existed) rmSync(PREFLIGHT_TMPDIR, { recursive: true, force: true });
  }
}

test("the preflight refuses root, and a uid it cannot read, and writes nothing", () => {
  const root = preflight({ uid: "0" });
  assert.equal(root.status, 1, root.out);
  assert.match(root.out, /::error::this job is running as root \(uid 0\)/);
  assert.equal(root.written, "", "a refused preflight must not hand a TMPDIR to later steps");

  for (const [uid, idExit] of [["", 1], ["root", 0], ["", 0]]) {
    const r = preflight({ uid, idExit });
    assert.equal(r.status, 1, `id -u => ${JSON.stringify(uid)} (exit ${idExit}) was not refused:\n${r.out}`);
    assert.match(r.out, /cannot tell whether this job runs as root/);
  }
});

test("the preflight refuses when its TMPDIR could not reach later steps", () => {
  const r = preflight({ uid: "1001", githubEnv: false });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /GITHUB_ENV is not set/);
});

test("a non-root runner gets the short TMPDIR, through GITHUB_ENV", () => {
  const r = preflight({ uid: "1001" });
  assert.equal(r.status, 0, r.out);
  assert.equal(r.written, `TMPDIR=${PREFLIGHT_TMPDIR}\n`);
  assert.match(r.out, /running as uid 1001 /);
  assert.ok(PREFLIGHT_TMPDIR.length < 20, "short is the point: a unix socket path under it must fit in 104 bytes");
});
