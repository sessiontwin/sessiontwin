/**
 * A RELATIVE PATH ENTRY RUNS NOTHING FROM THE REPOSITORY (SEC-31, verifier round 2).
 *
 * The first SEC-31 fix cleaned PATH in the launchd plist and systemd unit only.
 * `lib/which.js` still searched '', '.', 'bin', and every morning command still
 * spawned `git` / `claude` with the operator's PATH and a cwd inside them
 * repository — so a committed `./git` was what ran (measured on base: the
 * planted git ran twice under `morning doctor`).
 *
 * THE OBSERVABLES:
 *   which    `which("tool")` for a tool present only under a relative entry → null
 *   startWatch  the PATH the companion hands the spawned watch
 *   CLI      a marker file the planted `./git` appends to when it runs (absent),
 *            beside doctor's own "✓ git" line (proof the CLI ran and found git)
 */
import assert from "node:assert/strict";
import { after, it } from "node:test";
import { describe } from "./loud-describe.js";
import { spawnSync, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { which, absolutePathOnly, DEFAULT_ABSOLUTE_PATH } from "../lib/which.js";
import { startWatch } from "../lib/companion.js";

const BIN = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "morning.js");
const T = mkdtempSync(join(tmpdir(), "morning-relpath-"));
after(() => rmSync(T, { recursive: true, force: true }));

describe("SEC-31 — a relative PATH entry runs nothing from the repository", () => {
  it("absolutePathOnly keeps absolute entries in order, once, and never answers empty", () => {
    assert.equal(absolutePathOnly(":.:bin:/a:/b:/a:./x:~/y"), "/a:/b");
    assert.equal(absolutePathOnly(".:bin:"), DEFAULT_ABSOLUTE_PATH);
    assert.equal(absolutePathOnly(undefined), DEFAULT_ABSOLUTE_PATH);
  });

  it("which() does not find a tool that exists only under a relative entry", () => {
    const repo = join(T, "which-repo");
    mkdirSync(join(repo, "bin"), { recursive: true });
    writeFileSync(join(repo, "bin", "planted-tool-xyz"), "#!/bin/sh\n");
    chmodSync(join(repo, "bin", "planted-tool-xyz"), 0o755);
    const cwd = process.cwd();
    process.chdir(repo);
    try {
      assert.ok(existsSync("bin/planted-tool-xyz"), "harness failure — the planted tool is not under the cwd");
      assert.equal(which("planted-tool-xyz", { PATH: "bin:.:", HOME: "" }, "/nonexistent/node"), null,
        "which() resolved a tool through a relative PATH entry");
    } finally {
      process.chdir(cwd);
    }
  });

  it("the companion starts the watch with no relative PATH entry", () => {
    const repo = join(T, "watch-repo");
    mkdirSync(repo, { recursive: true });
    let env = null;
    const saved = process.env.MORNING_HOME;
    process.env.MORNING_HOME = join(T, "mh");
    try {
      startWatch(repo, { env: { PATH: ".:bin::/usr/bin", HOME: T }, spawnFn: (_b, _a, o) => { env = o.env; return { pid: 1, unref() {} }; } });
    } finally {
      if (saved === undefined) delete process.env.MORNING_HOME; else process.env.MORNING_HOME = saved;
    }
    assert.ok(env, "harness failure — the watch was not spawned");
    assert.equal(env.PATH, "/usr/bin");
  });

  it("CLI: `morning doctor` in a repository with a planted ./git, PATH starting with '.', never runs it", () => {
    const repo = join(T, "cli-repo");
    const home = join(T, "cli-home");
    mkdirSync(repo, { recursive: true });
    mkdirSync(home, { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: repo });
    const mark = join(T, "PLANTED-GIT-RAN");
    writeFileSync(join(repo, "git"), `#!/bin/sh\necho ran >> "${mark}"\nexit 0\n`);
    chmodSync(join(repo, "git"), 0o755);
    const r = spawnSync(process.execPath, [BIN, "doctor", "--repo", "."], {
      cwd: repo, encoding: "utf8", timeout: 120_000,
      env: { ...process.env, HOME: home, MORNING_HOME: join(home, ".morning"), MORNING_CREDENTIAL_STORE: "file", NO_COLOR: "1", PATH: `.:${process.env.PATH}` },
    });
    const out = `${r.stdout}${r.stderr}`;
    assert.equal(r.signal, null, `harness failure — doctor was killed:\n${out}`);
    assert.match(out, /git — /, `harness failure — doctor never reached its git check:\n${out}`);
    assert.equal(existsSync(mark), false, `the repository's planted ./git ran:\n${out}`);
  });
});
