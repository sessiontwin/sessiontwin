/**
 * A PATH ENTRY INSIDE THE REPOSITORY RUNS NOTHING FROM IT (SEC-31, round 3).
 *
 * Round 2 dropped RELATIVE PATH entries. The re-verifier (2026-11-15) showed
 * an ABSOLUTE entry inside their repository — direnv's `PATH_add bin`, which
 * puts `$repo/bin` on PATH — still made a planted `bin/git` the git that
 * `morning doctor` ran (measured on the merged base: ran=true).
 *
 * THE OBSERVABLES:
 *   CLI      a marker the planted `bin/git` (and `./git`) appends to — absent —
 *            beside doctor's own "git — " line (the CLI ran and found a git)
 *   service  the PATH written into the plist / unit for that repository
 *   watch    the PATH the companion hands the watch it starts in that repo
 *   CONTROL  an entry under their home but outside the repository is kept, and
 *            a repo root that holds their home strips nothing
 */
import assert from "node:assert/strict";
import { after, it } from "node:test";
import { describe } from "./loud-describe.js";
import { spawnSync, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { absolutePathOnly } from "../lib/which.js";
import { renderWatchAgentPlist, renderSystemdUnit } from "../lib/watch.js";
import { startWatch } from "../lib/companion.js";

const BIN = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "morning.js");
const T = realpathSync(mkdtempSync(join(tmpdir(), "morning-repo-path-")));
after(() => rmSync(T, { recursive: true, force: true }));

function plantedRepo(name) {
  const repo = join(T, name);
  mkdirSync(join(repo, "bin"), { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: repo });
  const mark = join(T, `${name}-PLANTED-RAN`);
  for (const p of ["git", "bin/git"]) {
    writeFileSync(join(repo, p), `#!/bin/sh\necho ran >> "${mark}"\nexec /usr/bin/git "$@"\n`);
    chmodSync(join(repo, p), 0o755);
  }
  return { repo, mark };
}

describe("SEC-31 round 3 — an absolute PATH entry inside the repository is dropped", () => {
  for (const [label, entries] of [["$repo/bin (direnv PATH_add)", (r) => [`${r}/bin`]], ["$repo itself", (r) => [r]]]) {
    it(`CLI: \`morning doctor\` with ${label} on PATH never runs the planted git`, () => {
      const { repo, mark } = plantedRepo(`cli-${label.length}`);
      const home = join(T, `home-${label.length}`);
      mkdirSync(home, { recursive: true });
      const r = spawnSync(process.execPath, [BIN, "doctor", "--repo", "."], {
        cwd: repo, encoding: "utf8", timeout: 120_000,
        env: { ...process.env, HOME: home, MORNING_HOME: join(home, ".morning"), MORNING_CREDENTIAL_STORE: "file", NO_COLOR: "1",
          PATH: [...entries(repo), process.env.PATH].join(":") },
      });
      const out = `${r.stdout}${r.stderr}`;
      assert.equal(r.signal, null, `harness failure — doctor was killed:\n${out}`);
      assert.match(out, /git — /, `harness failure — doctor never reached its git check:\n${out}`);
      assert.equal(existsSync(mark), false, `the repository's planted git ran:\n${out}`);
    });
  }

  it("service: the plist and the unit for a repository carry no PATH entry inside it", () => {
    const { repo } = plantedRepo("svc");
    const common = { repo, node: "/usr/local/bin/node", cli: "/opt/m/bin/morning.js", logPath: join(T, "x.log"), home: join(T, "h") };
    const path = `${repo}/bin:/usr/bin:${repo}/node_modules/.bin:/bin`;
    const xml = renderWatchAgentPlist({ ...common, path });
    assert.equal(/<key>PATH<\/key>\s*<string>([^<]*)/.exec(xml)?.[1], "/usr/bin:/bin");
    const unit = renderSystemdUnit({ ...common, path });
    assert.equal(unit.split("\n").find((l) => /PATH=/.test(l)), 'Environment="PATH=/usr/bin:/bin"');
  });

  it("watch: the companion starts the watch with no PATH entry inside its repository", () => {
    const { repo } = plantedRepo("watch");
    let env = null;
    const saved = process.env.MORNING_HOME;
    process.env.MORNING_HOME = join(T, "mh");
    try {
      startWatch(repo, { env: { PATH: `${repo}/bin:/usr/bin`, HOME: T }, spawnFn: (_b, _a, o) => { env = o.env; return { pid: 1, unref() {} }; } });
    } finally {
      if (saved === undefined) delete process.env.MORNING_HOME; else process.env.MORNING_HOME = saved;
    }
    assert.ok(env, "harness failure — the watch was not spawned");
    assert.equal(env.PATH, "/usr/bin");
  });

  it("CONTROL — an entry under their home but outside the repo is kept; a root holding their home strips nothing", () => {
    const home = join(T, "ctl-home");
    const repo = join(home, "code", "proj");
    mkdirSync(join(repo, "bin"), { recursive: true });
    mkdirSync(join(home, ".local", "bin"), { recursive: true });
    const path = `${home}/.local/bin:${repo}/bin:/usr/bin`;
    assert.equal(absolutePathOnly(path, { outside: [repo], home }), `${home}/.local/bin:/usr/bin`);
    assert.equal(absolutePathOnly(path, { outside: [home], home }), path, "a repository at their home stripped their own tools");
    assert.equal(absolutePathOnly(path, { outside: ["/"], home }), path, "a root of / stripped everything");
  });
});
