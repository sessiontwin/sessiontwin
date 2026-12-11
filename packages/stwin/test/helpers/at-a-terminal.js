// Run a command on a pseudo-terminal and type one line into it.
//
// Not a test file — `test/*.test.js` does not match it.
//
// `stwin decide` records `author: "human"` only when stdin is a terminal and
// the operator types the choice back (SEC-03). Tests that need a HUMAN answer
// — precedent, preauth suggest — go through here; a plain spawn is now, by
// design, an "unverified" answer. Node has no pty, so python3's `pty.fork` is
// the terminal. The child's stdout and stderr share the pty, so `stdout` here
// is both, typed echo included.
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";

const DRIVER = `
import os, pty, sys
typed = sys.argv[1]; argv = sys.argv[2:]
pid, fd = pty.fork()
if pid == 0:
    os.execvp(argv[0], argv)
os.write(fd, (typed + "\\n").encode())
out = b""
while True:
    try:
        b = os.read(fd, 4096)
    except OSError:
        break
    if not b:
        break
    out += b
_, st = os.waitpid(pid, 0)
sys.stdout.buffer.write(out)
sys.exit(os.WEXITSTATUS(st) if os.WIFEXITED(st) else 128 + os.WTERMSIG(st))
`;

/** @returns {{status:number, stdout:string}} — asserts the harness itself ran. */
export function atTerminal(typed, cmd, args, { cwd, env } = {}) {
  const r = spawnSync("python3", ["-c", DRIVER, typed, cmd, ...args], { cwd, env, encoding: "utf8", timeout: 60_000 });
  assert.equal(r.error, undefined, `harness failure — the pty driver did not start: ${r.error?.message}`);
  assert.notEqual(r.status, null, `harness failure — the pty driver was killed by ${r.signal}`);
  assert.doesNotMatch(r.stderr || "", /Traceback/, `harness failure — the pty driver crashed:\n${r.stderr}`);
  return { status: r.status, stdout: (r.stdout || "") + (r.stderr || "") };
}
