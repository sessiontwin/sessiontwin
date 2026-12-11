/**
 * A job the workflow allows to fail is not the suite gate.
 *
 * THE DEFECT (reported 2026-09-17 by the lane that split `npm test` into
 * `test:ci` and `test:desks`, in ci.yml's own comment above the `desks` job):
 * J5 in bin/judge-check.js derives "the jobs that run the suite" from the
 * workflow text — any job whose steps match `npm run test…` — and then asks
 * GitHub Actions for one completed run in which EVERY such job concluded
 * success. The `desks` job runs `npm run test:desks`, which is red BY DESIGN
 * while a department desk is empty (the graders grade artifacts nobody has
 * delivered, and saying so is their purpose), and it is declared
 * `continue-on-error: true` so that its red does not fail the run. J5 counted
 * it anyway. So as long as the repository is honest about its empty desks,
 * J5 could never read ci.yml as green: a judge that demands a green the
 * repository forbids is a gate that cannot pass, which is the same defect
 * class as a gate that cannot fail.
 *
 * THE REPAIR: a job declared `continue-on-error: true` at job level is left
 * out of the suite-job set. Its red never fails the run, so its green would
 * prove nothing; it is not a gate.
 *
 * WHAT THIS PROVES: with a fake `gh` on PATH answering one completed run in
 * which every suite job is green and `desks` is red, J5 says the suite runs.
 * With the same fake reporting the `test` job red, J5 says it does not — the
 * repair did not turn J5 into a judge that ignores failures. And ci.yml really
 * declares `desks` continue-on-error at job level, so the case is live, not a
 * fixture.
 *
 * WHAT IT DOES NOT PROVE: what GitHub reports as a continue-on-error job's
 * conclusion. Nobody here can measure that without a runner. The repair does
 * not depend on the answer: the job is skipped either way.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, chmodSync, rmSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const JUDGE = join(ROOT, "bin", "judge-check.js");
const CI = readFileSync(join(ROOT, ".github", "workflows", "ci.yml"), "utf8");

/* One completed run; every job green except the ones named in `red`. The job
 * names are the ones GitHub would show: a matrix job carries its axis. */
function fakeGh(dir, red) {
  const jobs = ["test (22)", "supabase-unit", "local-plane", "desks", "claims", "migrations"]
    .map((name) => ({ name, conclusion: red.includes(name) ? "failure" : "success" }));
  const script = `#!/bin/sh
case "$1 $2" in
  "run list") echo '[{"databaseId":1,"conclusion":"success","status":"completed","url":"https://example.invalid/run/1","createdAt":"2026-09-17T00:00:00Z"}]';;
  "run view") echo '${JSON.stringify({ jobs })}';;
  *) exit 1;;
esac
`;
  writeFileSync(join(dir, "gh"), script);
  chmodSync(join(dir, "gh"), 0o755);
}

function j5(dir) {
  const r = spawnSync(process.execPath, [JUDGE, "--local"], {
    cwd: ROOT, encoding: "utf8", timeout: 120_000,
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
  });
  const line = (r.stdout + r.stderr).split("\n").find((l) => /\bJ5\b/.test(l)) || "";
  return { line, out: r.stdout + r.stderr };
}

describe("a job allowed to fail is not the suite gate", () => {
  let dir;
  before(() => { dir = mkdtempSync(join(tmpdir(), "fake-gh-")); });
  after(() => { rmSync(dir, { recursive: true, force: true }); });

  it("ci.yml declares the desks job continue-on-error at job level — the case is live", () => {
    const code = CI.replace(/^[ \t]*#.*$/gm, "");
    const desks = code.slice(code.search(/^  desks:[ \t]*$/m));
    const body = desks.slice(0, desks.search(/^  [A-Za-z0-9_-]+:[ \t]*$/m) > 0
      ? desks.slice(1).search(/^  [A-Za-z0-9_-]+:[ \t]*$/m) + 1 : undefined);
    assert.match(body, /^ {4}continue-on-error:[ \t]*true[ \t]*$/m, "desks is no longer continue-on-error");
    assert.match(body, /npm run test:desks/, "desks no longer runs the desk graders");
  });

  it("the judge's own source leaves a continue-on-error job out of the suite-job set", () => {
    const src = readFileSync(JUDGE, "utf8");
    assert.match(src, /continue-on-error/, "J5 never looks at continue-on-error — it will demand a green the repository forbids");
  });

  it("with every suite job green and desks red, J5 reads the suite as running", () => {
    fakeGh(dir, ["desks"]);
    const { line, out } = j5(dir);
    assert.match(line, /✓/, `J5 did not pass with only the continue-on-error job red:\n${out.slice(0, 1500)}`);
    assert.doesNotMatch(line, /desks/, "J5 cited desks as evidence; a job allowed to fail is not evidence either way");
  });

  it("with the test job red, J5 still fails — the repair did not blind the judge", () => {
    fakeGh(dir, ["desks", "test (22)"]);
    const { line } = j5(dir);
    assert.match(line, /✗/, `J5 passed with the suite job red: ${line}`);
  });

  it("with no gh at all, J5 is UNVERIFIED, never a verdict", () => {
    const empty = mkdtempSync(join(tmpdir(), "no-gh-"));
    try {
      writeFileSync(join(empty, "gh"), "#!/bin/sh\nexit 127\n");
      chmodSync(join(empty, "gh"), 0o755);
      const { line } = j5(empty);
      assert.match(line, /\?/, `J5 gave a verdict without being able to ask: ${line}`);
    } finally { rmSync(empty, { recursive: true, force: true }); }
  });
});
