/**
 * SEC-06. A NOPASSWD RULE NEVER POINTS AT ROOT, AND AN UNPROVEN ONE IS NOT LEFT BEHIND.
 *
 * scripts/provision-participant-user.sh writes
 *
 *     $FOUNDER ALL=($USER_NAME) NOPASSWD: ALL
 *
 * with USER_NAME from STWIN_DEFAULT_PARTICIPANT_USER and nothing checking it:
 * `ALL` wrote passwordless root (visudo parses it OK), `root` printed "exists"
 * and wrote `(root)`. And step 4's own failure exits (`agent -> founder
 * GRANTED`, `SAME uid`) ran `exit 1` with the rule still installed.
 *
 * Distinguishing observables: (1) for a keyword/root/login-shell name, whether
 * the shimmed `sudo` was ever reached (broken: yes; fixed: no, exit 1 with a
 * refusal). (2) for a failed verification, whether the sudoers file exists
 * after the script exits (broken: yes; fixed: no) — with a passing run as the
 * control that keeps it.
 *
 * NO REAL SUDO RUNS HERE. `sudo`, `dscl`, `visudo`, `install` and `id` (for the
 * agent account only) are shims on PATH, and the sudoers path is rewritten
 * into a temp directory in a copy of the script.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, rmSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "provision-participant-user.sh");
const SUDOERS_LINE = 'SUDOERS_FILE="/etc/sudoers.d/stwin-participant"';
const AGENT = "stwin-test-agent";
const REAL_ID = execFileSync("bash", ["-c", "command -v id"], { encoding: "utf8" }).trim();

function shim(bin, name, body) {
  writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
}

/** A copy of the script whose sudoers path is inside `dir`, and a shim bin. */
function rig(dir, { trapSudo = false } = {}) {
  const src = readFileSync(SCRIPT, "utf8");
  assert.ok(src.includes(SUDOERS_LINE), "harness failure — the sudoers path line moved; this rig would write nowhere it can see");
  const sudoers = join(dir, "sudoers.d", "stwin-participant");
  mkdirSync(dirname(sudoers), { recursive: true });
  const script = join(dir, "provision.sh");
  writeFileSync(script, src.replace(SUDOERS_LINE, `SUDOERS_FILE=${JSON.stringify(sudoers)}`));
  const bin = join(dir, "bin"); mkdirSync(bin);
  const marker = join(dir, "sudo-calls");
  if (trapSudo) {
    shim(bin, "sudo", `echo "$*" >> ${JSON.stringify(marker)}; echo SUDO-REACHED >&2; exit 99`);
  } else {
    // Strips sudo's own flags and runs the command as THIS user. A nested
    // `sudo` (agent -> founder) answers $FAKE_REVERSE: 1 refused, 0 granted.
    // $FAKE_N_REFUSED=1: once the rule file exists, every `sudo -n` answers
    // "a password is required" — the cached credential expired mid-run.
    shim(bin, "sudo", `echo "$*" >> ${JSON.stringify(marker)}
if [[ "\${FAKE_N_REFUSED:-}" == 1 && -e ${JSON.stringify(sudoers)} && " $* " == *" -n "* ]]; then echo "sudo: a password is required" >&2; exit 1; fi
while [[ $# -gt 0 ]]; do case "$1" in -n|-H|-E) shift;; -u) shift 2;; *) break;; esac; done
if [[ "$1" == sudo ]]; then exit "\${FAKE_REVERSE:-1}"; fi
exec "$@"`);
  }
  shim(bin, "visudo", `exit "\${FAKE_VISUDO:-0}"`);
  shim(bin, "install", `args=("$@"); n=\${#args[@]}; cp "\${args[n-2]}" "\${args[n-1]}"`);
  shim(bin, "dscl", `if [[ "$2" == -read ]]; then echo "UserShell: \${FAKE_SHELL:-/usr/bin/false}"; fi; exit 0`);
  shim(bin, "id", `if [[ "$2" == ${AGENT} ]]; then case "$1" in -u) echo "\${FAKE_AGENT_UID:-4242}";; -g) echo "\${FAKE_AGENT_GID:-4242}";; *) echo ${AGENT};; esac; exit 0; fi
exec ${JSON.stringify(REAL_ID)} "$@"`);
  return { script, bin, sudoers, marker };
}

function provision(r, dir, user, extra = {}) {
  const res = spawnSync("bash", [r.script, "--apply"], {
    cwd: dir, encoding: "utf8",
    env: { ...process.env, PATH: `${r.bin}:${process.env.PATH}`, STWIN_DEFAULT_PARTICIPANT_USER: user, STWIN_REPO: dir, ...extra },
  });
  assert.equal(res.error, undefined, `harness failure — bash did not start: ${res.error?.message}`);
  assert.notEqual(res.status, null, `harness failure — killed by ${res.signal}`);
  return { ...res, out: res.stdout + res.stderr };
}

const withDir = (fn) => { const d = mkdtempSync(join(tmpdir(), "stwin-nopasswd-")); try { return fn(d); } finally { rmSync(d, { recursive: true, force: true }); } };

describe("SEC-06 — the participant name is refused before sudo is reached", () => {
  for (const [user, why] of [
    ["ALL", /keyword ALL or an alias/], ["ADMINS", /keyword ALL or an alias/], ["root", /uid 0/],
    ["%admin", /not a plain account name/], ["a b", /not a plain account name/], ["agent ALL", /not a plain account name/],
  ]) {
    test(`STWIN_DEFAULT_PARTICIPANT_USER=${JSON.stringify(user)} is refused`, () => withDir((dir) => {
      const r = rig(dir, { trapSudo: true });
      const res = provision(r, dir, user);
      assert.equal(res.status, 1, `expected a refusal, got ${res.status}:\n${res.out}`);
      assert.match(res.out, why);
      if (existsSync(r.marker)) assert.fail(`sudo was reached for ${user}:\n${readFileSync(r.marker, "utf8")}`);
      assert.equal(existsSync(r.sudoers), false);
    }));
  }

  test("an existing account with a login shell is refused before any rule is written", () => withDir((dir) => {
    const r = rig(dir);
    const res = provision(r, dir, AGENT, { FAKE_SHELL: "/bin/zsh" });
    assert.equal(res.status, 1, res.out);
    assert.match(res.out, /login shell '\/bin\/zsh'/);
    assert.equal(existsSync(r.sudoers), false);
  }));

  test("an existing account at the founder's own uid is refused before any rule is written", () => withDir((dir) => {
    const r = rig(dir);
    const self = execFileSync(REAL_ID, ["-u"], { encoding: "utf8" }).trim();
    const res = provision(r, dir, AGENT, { FAKE_AGENT_UID: self === "0" ? "0" : self });
    assert.equal(res.status, 1, res.out);
    assert.match(res.out, /REFUSED/);
    assert.equal(existsSync(r.sudoers), false);
  }));
});

describe("SEC-06 — a rule that was not proven is not left installed", () => {
  test("control: every check passes, and the rule is kept", () => withDir((dir) => {
    const r = rig(dir);
    const res = provision(r, dir, AGENT);
    assert.equal(res.status, 0, `the passing run failed — harness or product:\n${res.out}`);
    assert.match(res.out, /agent -> founder: correctly refused/);
    assert.ok(existsSync(r.sudoers), "a proven rule was removed");
    assert.match(readFileSync(r.sudoers, "utf8"), new RegExp(`ALL=\\(${AGENT}\\) NOPASSWD: ALL`));
  }));

  test("agent -> founder GRANTED: the script fails AND removes the rule it wrote", () => withDir((dir) => {
    const r = rig(dir);
    const res = provision(r, dir, AGENT, { FAKE_REVERSE: "0" });
    assert.equal(res.status, 1, res.out);
    assert.match(res.out, /SECURITY FAILURE/);
    assert.match(res.out, /installed and syntax-checked/, `harness failure — the rule was never written, so its removal proves nothing:\n${res.out}`);
    assert.equal(existsSync(r.sudoers), false, "a failed verification left the NOPASSWD rule installed");
    assert.match(res.out, /removed .* never proven/);
  }));

  test("a trap that cannot measure the removal says so loudly, and never asks for a password", () => withDir((dir) => {
    const r = rig(dir);
    const res = provision(r, dir, AGENT, { FAKE_N_REFUSED: "1" });
    assert.equal(res.status, 1, res.out);
    assert.match(res.out, /installed and syntax-checked/, `harness failure — no rule was written:\n${res.out}`);
    assert.match(res.out, /COULD NOT VERIFY that .* was removed/);
    assert.doesNotMatch(res.out, /removed .* never proven/, "removal was reported without being measured");
    const onRule = readFileSync(r.marker, "utf8").split("\n").filter((c) => c.includes(r.sudoers) && !/^install /.test(c));
    assert.ok(onRule.length, "harness failure — the trap never looked at the rule");
    for (const c of onRule) assert.match(c, /^-n (test|rm) /, `the trap ran sudo without -n: sudo ${c}`);
  }));

  test("visudo refuses: nothing is installed", () => withDir((dir) => {
    const r = rig(dir);
    const res = provision(r, dir, AGENT, { FAKE_VISUDO: "1" });
    assert.equal(res.status, 1, res.out);
    assert.match(res.out, /sudoers validation failed/);
    assert.equal(existsSync(r.sudoers), false);
  }));
});
