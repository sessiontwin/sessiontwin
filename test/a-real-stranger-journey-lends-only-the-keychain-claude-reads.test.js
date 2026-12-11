/**
 * `stranger-journey-check.sh --real`: STEP 5 RUNS A REAL `claude` IN A HOME OF
 * ITS OWN, LENT ONE LINK — AND A MACHINE THAT CANNOT DO THAT SAYS NOT_MEASURED.
 *
 * The first --real rig (2026-10-07, a5e6dd8) gave the worker the operator's
 * whole $HOME "for Claude's login only". It was more than that: their user-level
 * ~/.claude settings, hooks and CLAUDE.md loaded into the run, and the
 * participant's own `stwin` — stripped of the runtime's key variables —
 * resolved THEIR production ledger key from $HOME/.stwin/keys/ledger-hmac, which
 * is the measured reason that run went red ("head auth mismatch"). A test that
 * only grepped the journey's source passed all the while.
 *
 * This file RUNS what the journey runs (test/harness/stranger-journey/
 * worker-env.js, which journey.js builds its worker from) and RUNS the vendored
 * stwin the worker uses (../morning/node_modules/stwin) on that environment:
 *
 *   · the worker's $HOME is the mktemp's; under --real exactly one entry in it
 *     points outside — Library/Keychains, to the operator's — and nothing is
 *     copied;
 *   · the runtime and its stripped participant resolve the SAME ledger key,
 *     and it is not the operator's — with a CONTROL arm rebuilding the old
 *     posture and showing the two keys disagree and the participant's is theirs,
 *     so this check can fail;
 *   · the script's `auth status` probe is asked in that posture too — a fresh
 *     home, a cleared environment — and a "no" is exit 3, never 0.
 *
 * WHAT IT DOES NOT RUN: a real `claude` — that costs a model call and is the
 * gate's own `--real` run, measured by hand, n=1. If ../morning is not on disk
 * this file FAILS rather than skips, as done-when-drift.test.js does: the key
 * agreement is the property, and a skip would report it as nothing at all.
 */
import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { packageDir } from "../bin/packages.mjs";
import {
  KEYCHAIN_DIR, lendClaudeLogin, linksOutside, macLayout, modelRepliesRecorded, realTrailer, workerEnvFor,
} from "./harness/stranger-journey/worker-env.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts", "stranger-journey-check.sh");
const JOURNEY = readFileSync(join(ROOT, "test", "harness", "stranger-journey", "journey.js"), "utf8");
const SCRIPT_TEXT = readFileSync(SCRIPT, "utf8");
const STWIN_SRC = join(packageDir("morning", ROOT), "node_modules", "stwin", "src");

function run(args, env) {
  const r = spawnSync("bash", [SCRIPT, ...args], { cwd: ROOT, env, encoding: "utf8", timeout: 120_000 });
  return { code: r.status, out: `${r.stdout || ""}\n${r.stderr || ""}` };
}

function scratch() {
  return realpathSync(mkdtempSync(join(tmpdir(), "st-real-journey-")));
}

const GIT_ID = { GIT_AUTHOR_NAME: "S", GIT_AUTHOR_EMAIL: "s@x.test", GIT_COMMITTER_NAME: "S", GIT_COMMITTER_EMAIL: "s@x.test" };

/** A fake operator: a home with a keychain directory and a ledger key of their own. */
function fakeOperator(dir) {
  const home = join(dir, "operator");
  mkdirSync(join(home, KEYCHAIN_DIR), { recursive: true });
  writeFileSync(join(home, KEYCHAIN_DIR, "login.keychain-db"), "not a real keychain\n");
  mkdirSync(join(home, ".stwin", "keys"), { recursive: true, mode: 0o700 });
  writeFileSync(join(home, ".stwin", "keys", "ledger-hmac"), `${"ab".repeat(32)}\n`, { mode: 0o600 });
  mkdirSync(join(home, ".morning"), { recursive: true });
  return home;
}

describe("--real refuses to pretend: no claude, or a claude that cannot sign in, is NOT_MEASURED", () => {
  test("no `claude` on PATH or in $HOME/.local/bin → exit 3, before any cluster is built", () => {
    const home = scratch();
    try {
      assert.ok(!existsSync("/usr/bin/claude") && !existsSync("/bin/claude"), "this machine has a system claude; the case cannot be staged");
      const r = run(["--real"], { PATH: "/usr/bin:/bin", HOME: home, USER: process.env.USER || "u", TMPDIR: tmpdir() });
      assert.equal(r.code, 3, `exit ${r.code}\n${r.out.slice(-1500)}`);
      assert.match(r.out, /NOT_MEASURED — --real: no `claude` binary/);
      assert.doesNotMatch(r.out, /the cluster, via the gate/, "a cluster was built for a run that could never be measured");
      assert.doesNotMatch(r.out, /\nPASS \(/);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("the probe asks `auth status` once, in the worker's posture — a fresh home lent only the keychain link, a cleared env — and a 1 is exit 3", () => {
    const dir = scratch();
    try {
      const bin = join(dir, "bin");
      const calls = join(dir, "calls.txt");
      const seen = join(dir, "seen.txt");
      const operator = fakeOperator(dir);
      mkdirSync(bin, { recursive: true });
      // Records what it was given — by name and link, never contents — then says no.
      writeFileSync(join(bin, "claude"), [
        "#!/bin/sh",
        `echo "$*" >> ${JSON.stringify(calls)}`,
        `{ echo "HOME=$HOME"; echo "USER=$USER"; echo "SENTINEL=\${ST_TEST_SENTINEL:-unset}";`,
        `  echo "LINK=$(readlink "$HOME/Library/Keychains" 2>/dev/null)";`,
        `  echo "ENTRIES=$(cd "$HOME" && find . -mindepth 1 | sort | tr '\\n' ' ')"; } >> ${JSON.stringify(seen)}`,
        `echo '{"loggedIn": false, "email": "secret-account@example.test"}'`,
        "exit 1",
        "",
      ].join("\n"));
      chmodSync(join(bin, "claude"), 0o755);
      const r = run(["--real"], {
        PATH: `${bin}:/usr/bin:/bin`, HOME: operator, USER: "someone", TMPDIR: tmpdir(), ST_TEST_SENTINEL: "leaked",
      });
      assert.equal(r.code, 3, `exit ${r.code}\n${r.out.slice(-1500)}`);
      assert.match(r.out, /NOT_MEASURED — --real: `.*\/claude auth status` exited 1 from a fresh home lent only the keychain link/);
      assert.equal(readFileSync(calls, "utf8"), "auth status\n", "the probe must ask `auth status` once and send no prompt");
      assert.doesNotMatch(r.out, /secret-account@example\.test/, "the probe's output names the account and must never be printed");
      assert.doesNotMatch(r.out, /the cluster, via the gate/);
      const s = Object.fromEntries(readFileSync(seen, "utf8").trim().split("\n").map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
      assert.notEqual(s.HOME, operator, "the probe ran under the operator's own $HOME");
      assert.equal(s.USER, "someone");
      assert.equal(s.SENTINEL, "unset", "the probe inherited the caller's environment; it must run cleared");
      if (process.platform === "darwin") {
        assert.equal(s.LINK, join(operator, KEYCHAIN_DIR), "the probe home must hold the keychain link the worker gets");
        assert.equal(s.ENTRIES.trim(), "./Library ./Library/Keychains", `the probe home held more than the keychain link: ${s.ENTRIES}`);
      }
      assert.ok(!existsSync(s.HOME), "the probe home was left behind");
      assert.ok(existsSync(join(operator, KEYCHAIN_DIR, "login.keychain-db")), "removing the probe home followed the link into the operator's keychain directory");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an argument the script does not know is a usage error (exit 2) — never a run, never 0", () => {
    const r = run(["--reall"], { PATH: "/usr/bin:/bin", HOME: tmpdir(), TMPDIR: tmpdir() });
    assert.equal(r.code, 2, `exit ${r.code}\n${r.out.slice(-800)}`);
    assert.match(r.out, /unknown argument: --reall/);
  });
});

describe("--real gives the worker a home of its own and lends exactly one link from theirs", () => {
  test("journey.js builds its worker from worker-env.js and nowhere else, so what is run below is what the journey runs", () => {
    assert.match(JOURNEY, /const workerEnv = workerEnvFor\(\{/);
    assert.match(JOURNEY, /lent = lendClaudeLogin\(\{ workerHome: MAC_HOME, operatorHome: REAL_HOME/);
    assert.doesNotMatch(JOURNEY, /Object\.assign\(workerEnv|workerEnv\.[A-Z_]+\s*=|workerEnv\[/, "journey.js edits the worker env after building it");
    assert.doesNotMatch(JOURNEY, /HOME: REAL_HOME/, "the worker's $HOME is the operator's again");
    assert.match(JOURNEY, /const REAL = Deno\.env\.get\("ST_JOURNEY_REAL"\) === "1";/);
    assert.match(SCRIPT_TEXT, /else\n\s+unset ST_JOURNEY_REAL ST_JOURNEY_CLAUDE_BIN ST_JOURNEY_REAL_HOME ST_JOURNEY_REAL_USER\n/,
      "without --real the script must clear ST_JOURNEY_REAL, or a variable left in a shell turns the scripted gate into a model run");
  });

  test("the scripted worker env is unchanged; the --real one adds only their user name, MORNING_HOME, claude's dir on PATH, same-uid by name and no auto-update", () => {
    const work = "/w/st-stranger-journey-x";
    const L = macLayout(work);
    const scripted = workerEnvFor({ work, path: "/usr/bin:/bin", gitId: GIT_ID });
    assert.deepEqual(scripted, {
      HOME: L.home, PATH: "/usr/bin:/bin", TMPDIR: L.tmp, LANG: "en_US.UTF-8",
      MORNING_CREDENTIAL_STORE: "file", STWIN_ALLOW_SAME_UID_PARTICIPANT: "1", ...GIT_ID,
    });
    const operatorHome = "/Users/them";
    const real = workerEnvFor({ work, path: "/usr/bin:/bin", gitId: GIT_ID, real: { claudeBin: `${operatorHome}/.local/bin/claude`, user: "them" } });
    assert.deepEqual(Object.keys(real).filter((k) => !(k in scripted)).sort(),
      ["DISABLE_AUTOUPDATER", "LOGNAME", "MORNING_HOME", "STWIN_PARTICIPANT_SAME_UID", "USER"]);
    assert.equal(real.DISABLE_AUTOUPDATER, "1", "a fresh ~/.claude.json would let claude update itself — an npm install into their global prefix");
    assert.equal(real.HOME, L.home, "--real must not hand the worker the operator's $HOME");
    assert.ok(real.MORNING_HOME.startsWith(`${work}/`) && real.MORNING_HOME !== `${real.HOME}/.morning`,
      "MORNING_HOME must be in the mktemp and not the default under the worker's $HOME, or the run cannot tell it was honoured");
    for (const k of ["STWIN_KEY_HOME", "STWIN_LEDGER_HMAC_KEY", "GIT_CONFIG_GLOBAL", "CLAUDE_CONFIG_DIR"]) {
      assert.ok(!(k in real), `${k} in the worker env — the runtime would key differently from its stripped participant`);
    }
    const mentionsHer = Object.entries(real).filter(([k, v]) => k !== "PATH" && String(v).includes(operatorHome));
    assert.deepEqual(mentionsHer, [], "a worker variable other than PATH points into the operator's home");
    assert.equal(real.PATH, `${operatorHome}/.local/bin:/usr/bin:/bin`, "PATH gains claude's own directory and nothing else");
    assert.throws(() => workerEnvFor({ work, path: "/bin", real: { claudeBin: "/x/claude", user: "" } }), /user name/);
  });

  test("lendClaudeLogin lends one link — the keychain DIRECTORY — copies nothing, and lends nothing off macOS", () => {
    const dir = scratch();
    try {
      const operator = fakeOperator(dir);
      const work = join(dir, "work");
      const L = macLayout(work);
      mkdirSync(L.home, { recursive: true });
      const r = lendClaudeLogin({ workerHome: L.home, operatorHome: operator, platform: "darwin" });
      assert.deepEqual(r.lent, [{ path: join(L.home, KEYCHAIN_DIR), target: join(operator, KEYCHAIN_DIR) }]);
      assert.ok(lstatSync(join(L.home, KEYCHAIN_DIR)).isSymbolicLink(), "the keychain must be linked, not copied");
      assert.deepEqual(linksOutside(L.home, work), r.lent.map(({ path, target }) => ({ path, target })));
      assert.deepEqual(readdirSync(L.home), ["Library"]);
      assert.deepEqual(readdirSync(join(L.home, "Library")), ["Keychains"]);
      // A file link would be replaced by the keychain's write-and-rename save.
      assert.equal(readlinkSync(join(L.home, "Library", "Keychains")), join(operator, KEYCHAIN_DIR));

      const linux = join(dir, "linux-home");
      mkdirSync(linux);
      const off = lendClaudeLogin({ workerHome: linux, operatorHome: operator, platform: "linux" });
      assert.deepEqual(off.lent, []);
      assert.match(off.reason, /not macOS/);
      assert.deepEqual(readdirSync(linux), []);

      const none = join(dir, "no-keychain-home");
      mkdirSync(none);
      assert.deepEqual(lendClaudeLogin({ workerHome: none, operatorHome: join(dir, "nobody"), platform: "darwin" }).lent, []);
      assert.deepEqual(readdirSync(none), []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("linksOutside finds a link it was not told about — the isolation check in step 5 can go red", () => {
    const dir = scratch();
    try {
      const work = join(dir, "work");
      const L = macLayout(work);
      mkdirSync(join(L.home, ".claude"), { recursive: true });
      spawnSync("ln", ["-s", join(L.home, ".claude"), join(L.home, "inside")]);
      assert.deepEqual(linksOutside(L.home, work), [], "a link inside the mktemp is not a loan");
      spawnSync("ln", ["-s", "/etc", join(L.home, ".claude", "escape")]);
      assert.deepEqual(linksOutside(L.home, work), [{ path: join(L.home, ".claude", "escape"), target: "/etc" }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the runtime and its participant key the ledger from ONE file, and it is not the operator's", () => {
  // The worker's stwin is morning's vendored one; the participant env is what
  // stwin itself strips (scrubParticipantEnv), and the key is what stwin itself
  // resolves (resolveLedgerHmacKey). Nothing here re-implements either.
  const load = async () => {
    assert.ok(existsSync(join(STWIN_SRC, "log.js")) && existsSync(join(STWIN_SRC, "participant-isolate.js")),
      `the stwin the worker runs is not at ${STWIN_SRC} — this file needs packages/morning with its dependencies installed (npm ci --prefix packages/morning)`);
    const log = await import(pathToFileURL(join(STWIN_SRC, "log.js")).href);
    const iso = await import(pathToFileURL(join(STWIN_SRC, "participant-isolate.js")).href);
    return { resolve: log.resolveLedgerHmacKey, scrub: iso.scrubParticipantEnv };
  };

  test("the --real worker env: runtime key === participant key, and the file is the worker home's", async () => {
    const { resolve, scrub } = await load();
    const dir = scratch();
    try {
      const operator = fakeOperator(dir);
      const herKey = readFileSync(join(operator, ".stwin", "keys", "ledger-hmac"), "utf8").trim();
      const work = join(dir, "work");
      const env = workerEnvFor({ work, path: "/usr/bin:/bin", gitId: GIT_ID, real: { claudeBin: "/x/claude", user: "them" } });
      mkdirSync(env.HOME, { recursive: true });
      const runtimeKey = resolve(env);
      const participant = scrub(env);
      const participantKey = resolve(participant.env);
      assert.ok(runtimeKey && runtimeKey.length >= 16, "the runtime ran unkeyed");
      assert.equal(participantKey, runtimeKey, "the participant resolves a different ledger key than the runtime signed with — every in-participant stwin call would fail 'head auth mismatch'");
      assert.notEqual(runtimeKey, herKey, "the ledger was keyed with the operator's key");
      assert.ok(existsSync(join(env.HOME, ".stwin", "keys", "ledger-hmac")), "the key file is not in the worker's $HOME");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("CONTROL — the posture before this file (them $HOME, the runtime keyed by STWIN_LEDGER_HMAC_KEY) disagrees, and the participant's key is theirs", async () => {
    const { resolve, scrub } = await load();
    const dir = scratch();
    try {
      const operator = fakeOperator(dir);
      const herKey = readFileSync(join(operator, ".stwin", "keys", "ledger-hmac"), "utf8").trim();
      const before = {
        ...workerEnvFor({ work: join(dir, "work"), path: "/usr/bin:/bin", gitId: GIT_ID }),
        HOME: operator, USER: "them", LOGNAME: "them",
        STWIN_KEY_HOME: join(dir, "work", "stwin-keys"),
        STWIN_LEDGER_HMAC_KEY: "cd".repeat(32),
      };
      const runtimeKey = resolve(before);
      const participant = scrub(before);
      assert.ok(participant.stripped.includes("STWIN_LEDGER_HMAC_KEY"), "stwin no longer strips the key from a participant — this control no longer stages the measured failure");
      const participantKey = resolve(participant.env);
      assert.notEqual(participantKey, runtimeKey, "the old posture agreed — the check above would pass for the wrong reason");
      assert.equal(participantKey, herKey, "under them $HOME the participant resolves THEIR key — the leak this file exists to close");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("step 5 says which executor ran, and checks the loan on disk after the run", () => {
  test("--demo goes only with the scripted executor, and every line says which executor ran", () => {
    assert.match(JOURNEY, /\.\.\.\(REAL \? \[\] : \["--demo"\]\)/);
    assert.match(JOURNEY, /const EXECUTOR = REAL \? "cli:\/\/claude-code" : "cli:\/\/script";/);
    assert.match(JOURNEY, /executor_uri: EXECUTOR,/);
    assert.match(JOURNEY, /executor: EXECUTOR,/);
    assert.match(JOURNEY, /"scripted \(morning --demo, cli:\/\/script\)\. A real model run is NOT claimed by this output\."/);
    assert.match(JOURNEY, /PASS \(local, participant-executed, REAL claude executor\) — every step measured\./);
    assert.match(JOURNEY, /PASS \(local, participant-executed, scripted executor\) — every step measured\./);
    assert.match(JOURNEY, /exitOverride = 3;\n\s+throw new Halt\("claude cannot authenticate"\)/,
      "a claude that cannot sign in from the worker's own environment must be NOT_MEASURED at step 5, not red and not green");
  });

  test("the --real isolation checks name the worker's $HOME/.morning, the ledger key file, Claude's session files and the links", () => {
    assert.doesNotMatch(JOURNEY, /read(?:TextFile|File)(?:Sync)?\([^)]*\.morning/, "journey.js reads a file under .morning");
    assert.doesNotMatch(SCRIPT_TEXT, /cp [^\n]*\.morning|rsync [^\n]*\.morning/, "the script copies ~/.morning");
    assert.match(JOURNEY, /`\$\{MAC_HOME\}\/\.morning\/\$\{tokenName\}`/);
    assert.match(JOURNEY, /`\$\{REAL_HOME\}\/\.morning\/\$\{tokenName\}`/);
    assert.match(JOURNEY, /await exists\(`\$\{MAC_HOME\}\/\.stwin\/keys\/ledger-hmac`\)/);
    assert.match(JOURNEY, /`\$\{REAL_HOME\}\/\.claude\/projects\/\$\{n\}`/);
    assert.match(JOURNEY, /const out = linksOutside\(MAC_HOME, WORK\);/);
    assert.match(JOURNEY, /Deno\.lstat\(p\)/, "the isolation check must stat names, not read contents");
  });
});

/* The trailer once printed "Through it claude read its own login … It also
 * called the model API" on EVERY --real run — measured false by a verifier on
 * 2026-10-07 with a fake `claude` that answers 0 to everything under an empty
 * $HOME: the run failed, nothing was lent, no model was called, and the
 * sentences printed anyway. These run the function journey.js prints. */
describe("the --real trailer claims only what this run measured", () => {
  const LOGIN = /resolved its own login|read its own login/;
  const MODEL = /called the model API/;
  const SESSIONS = /went to the worker's \$HOME\/\.claude/;
  function sessionDir(entries) {
    const dir = scratch();
    const proj = join(dir, "projects", "-tmp-ledger");
    mkdirSync(proj, { recursive: true });
    writeFileSync(join(proj, "s.jsonl"), `${entries.map((e) => JSON.stringify(e)).join("\n")}\n`);
    return dir;
  }

  test("the verifier's repro: nothing lent, auth answered 0 (a fake), watch ran, no session file — no login, no model, no session sentence", () => {
    const home = scratch();
    try {
      const lent = lendClaudeLogin({ workerHome: join(home, "w"), operatorHome: join(home, "empty-operator"), platform: "darwin" });
      assert.equal(lent.lent.length, 0);
      const t = realTrailer({ lent, probeCode: 0, watchRan: true, record: modelRepliesRecorded(join(home, "w", ".claude", "projects")) }).join("\n");
      assert.doesNotMatch(t, LOGIN);
      assert.doesNotMatch(t, MODEL);
      assert.doesNotMatch(t, SESSIONS);
      assert.match(t, /outside the mktemp: nothing/);
      assert.match(t, /this run shows no model API call/);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("a run that stopped before step 5 says NOT_MEASURED for the model, and for a login it never asked about", () => {
    const t = realTrailer({ lent: { lent: [{ path: "/w/Library/Keychains", target: "/o/Library/Keychains" }], reason: "r" }, probeCode: null, watchRan: false, record: { looked: false, files: 0, replies: 0 } }).join("\n");
    assert.doesNotMatch(t, LOGIN);
    assert.doesNotMatch(t, MODEL);
    assert.match(t, /login through that link: NOT_MEASURED/);
    assert.match(t, /The model API: NOT_MEASURED/);
    const none = realTrailer({ lent: null, probeCode: null, watchRan: false, record: { looked: false, files: 0, replies: 0 } }).join("\n");
    assert.match(none, /Its login: NOT_MEASURED/);
  });

  test("a session file holding only Claude Code's <synthetic> error turn is not a model reply", () => {
    const dir = sessionDir([
      { type: "user", message: { role: "user", content: "x" } },
      { type: "assistant", message: { model: "<synthetic>", usage: { input_tokens: 0, output_tokens: 0 }, content: [] } },
    ]);
    try {
      const rec = modelRepliesRecorded(join(dir, "projects"));
      assert.deepEqual(rec, { looked: true, files: 1, replies: 0 });
      const t = realTrailer({ lent: { lent: [{ path: "/w/k", target: "/o/k" }], reason: "r" }, probeCode: 1, watchRan: true, record: rec }).join("\n");
      assert.doesNotMatch(t, MODEL);
      assert.doesNotMatch(t, LOGIN);
      assert.match(t, /did NOT resolve a login: `claude auth status` answered 1/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("CONTROL — lent, auth 0, and a recorded reply: the sentences DO print, so the absences above can fail", () => {
    const dir = sessionDir([
      { type: "assistant", message: { model: "claude-x", usage: { input_tokens: 3, output_tokens: 5 }, content: [] } },
      { type: "assistant", message: { model: "claude-x", usage: { input_tokens: 3, output_tokens: 1 }, content: [] } },
    ]);
    try {
      const rec = modelRepliesRecorded(join(dir, "projects"));
      assert.equal(rec.replies, 2);
      const t = realTrailer({ lent: { lent: [{ path: "/w/k", target: "/o/k" }], reason: "r" }, probeCode: 0, watchRan: true, record: rec }).join("\n");
      assert.match(t, LOGIN);
      assert.match(t, /called the model API: .* record 2 model replies/);
      assert.match(t, SESSIONS);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("journey.js prints the trailer through realTrailer, and the old unconditional sentences are gone", () => {
    assert.match(JOURNEY, /const trailer = realTrailer\(\{/);
    assert.match(JOURNEY, /record: modelRepliesRecorded\(`\$\{MAC_HOME\}\/\.claude\/projects`\)/);
    assert.doesNotMatch(JOURNEY, /It also called the model API/);
    assert.doesNotMatch(JOURNEY, /claude read its own login/);
  });
});
