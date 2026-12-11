/**
 * The Company OS browser walk (e2e/company-os/run.mjs) refuses BY NAME when
 * Docker is absent — it never skips, and never reports a walk it did not take.
 *
 * THE OBSERVABLE. With no `docker` on PATH, and with a `docker` whose daemon
 * does not answer `docker info`, the walk exits 3 and prints
 * `REFUSED DOCKER_ABSENT` with the reason. With a `docker` that answers, the
 * SAME command gets past that gate: it exits 2 at the next one (the worker is
 * not on disk, because --morning names a path that does not exist) and prints
 * no DOCKER_ABSENT. Every run must print the walk's start line, which proves
 * the script ran: "never started" and "refused" otherwise look alike
 * (stwin CLAUDE.md rule 5).
 *
 * Nothing here starts Docker: the machine is simulated with shims on PATH.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RUN = join(ROOT, "e2e", "company-os", "run.mjs");
const STARTED = "company-os e2e: starting";

function shims(docker) {
  const dir = mkdtempSync(join(tmpdir(), "cos-e2e-shims-"));
  const put = (name, body) => {
    const p = join(dir, name);
    writeFileSync(p, `#!/bin/sh\n${body}\n`);
    chmodSync(p, 0o755);
  };
  if (docker === "ok") put("docker", 'if [ "$1" = info ]; then echo 29.0.0; exit 0; fi; exit 0');
  if (docker === "daemon-down") put("docker", 'if [ "$1" = info ]; then echo "Cannot connect to the Docker daemon" >&2; exit 1; fi; exit 0');
  return dir;
}

function walk(dir) {
  const r = spawnSync(process.execPath, [RUN, "--out", join(dir, "out"), "--morning", join(dir, "no-morning", "morning.js")], {
    cwd: ROOT, encoding: "utf8", timeout: 60_000, env: { PATH: dir, HOME: dir },
  });
  assert.equal(r.error, undefined, `harness failure: the walk could not be spawned (${r.error})`);
  const out = `${r.stdout}${r.stderr}`;
  assert.ok(out.includes(STARTED), `harness failure: the walk never started — no "${STARTED}" line:\n${out}`);
  return { code: r.status, out };
}

for (const [name, docker, reason] of [
  ["no docker on PATH", "absent", /the `docker` command is not on PATH/],
  ["a Docker daemon that does not answer", "daemon-down", /daemon is not answering/],
]) {
  test(`the walk refuses by name with ${name}`, () => {
    const dir = shims(docker);
    try {
      const r = walk(dir);
      assert.equal(r.code, 3, `expected exit 3 (Docker absent), got ${r.code}:\n${r.out}`);
      assert.match(r.out, /REFUSED DOCKER_ABSENT/);
      assert.match(r.out, reason);
      assert.match(r.out, /Nothing was started/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test("with a Docker that answers, the same command passes the Docker gate", () => {
  const dir = shims("ok");
  try {
    const r = walk(dir);
    assert.doesNotMatch(r.out, /DOCKER_ABSENT/);
    assert.equal(r.code, 2, `expected exit 2 at the next gate (worker not on disk), got ${r.code}:\n${r.out}`);
    assert.match(r.out, /the worker is not on disk/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
