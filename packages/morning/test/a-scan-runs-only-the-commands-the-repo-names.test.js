/**
 * Criterion 3 — "opportunity rows each carry a runnable command + observed
 * output" — under the P8 ruling (option b, 2026-10-03): a scan may run a
 * repository's own build/test tooling only for a repository the founder
 * registered themselves, only through the governed worker on their machine.
 *
 * Pinned here:
 *   · the candidates are exactly the check entries the manifests name AT HEAD
 *     — never a deploy/release/publish script, never a working-tree edit, never
 *     a string lifted out of the manifest;
 *   · each one runs through stwin's verify() on a clean checkout (a real
 *     governed child, against temp fixture repositories only) and comes back
 *     with its exit code, the wall time and a bounded, scrubbed output tail;
 *   · a command that never reached an exit code is not an opportunity row;
 *   · a claim naming no registered owner/name runs nothing at all;
 *   · the upload carries the rows beside the map, and the lease is renewed
 *     before every command.
 */
import { it, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CHECK_ENTRIES,
  MAX_OUTPUT_LINE,
  OPPORTUNITY_KEYS,
  OUTPUT_TAIL_LINES,
  boundedTail,
  claimNamesRegisteredRepo,
  commandFor,
  discoverManifestCommands,
  makefileTargets,
  observeCommand,
  runOpportunities,
} from "../lib/scan-opportunities.js";
import { runClaimedScan } from "../lib/scan-claim.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dirs = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function fixture(files) {
  const repo = mkdtempSync(join(tmpdir(), "scan-opps-"));
  dirs.push(repo);
  const git = (...args) => execFileSync("git", args, { cwd: repo, stdio: "ignore" });
  git("init", "-q");
  git("config", "user.email", "scan-opps@test.invalid");
  git("config", "user.name", "Scan Opps");
  for (const [name, body] of Object.entries(files)) writeFileSync(join(repo, name), body);
  git("add", "-A");
  git("commit", "-q", "-m", "fixture");
  const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
  return { repo, sha };
}

const SECRET = "sk-ABCDEFGH12345678abcdef";

describe("the candidates are the repo's own check entries, at HEAD", () => {
  it("package.json, Makefile and pyproject name them; deploy/release/publish never", () => {
    const { repo } = fixture({
      "package.json": JSON.stringify({
        name: "fx", private: true,
        scripts: { test: "node t.js", build: "node b.js", lint: "node l.js", deploy: "node d.js", publish: "x", postinstall: "y" },
      }),
      Makefile: "check: deps\n\tnode c.js\nrelease:\n\t./ship\nVERSION := 1\ntest lint: \n\techo\n",
      "pyproject.toml": "[project]\nname='x'\n\n[tool.pytest.ini_options]\naddopts='-q'\n",
    });
    const got = discoverManifestCommands(repo).map((c) => `${c.manifest}:${c.entry}=${c.command}`);
    assert.deepEqual(got, [
      "package.json:test=npm test",
      "package.json:build=npm run build",
      "package.json:lint=npm run lint",
      "Makefile:test=make test",
      "Makefile:lint=make lint",
      "Makefile:check=make check",
      "pyproject.toml:tool.pytest=python3 -m pytest -q",
    ]);
    for (const c of got) assert.doesNotMatch(c, /deploy|release|publish|postinstall/);
  });

  it("an entry added in the working tree but not committed is not a candidate", () => {
    const { repo } = fixture({ "package.json": JSON.stringify({ name: "fx", scripts: { test: "node t.js" } }) });
    writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "fx", scripts: { test: "node t.js", lint: "node l.js" } }));
    assert.deepEqual(discoverManifestCommands(repo).map((c) => c.command), ["npm test"]);
  });

  it("npm's placeholder test is not a test, and a repo with no manifest names nothing", () => {
    const { repo } = fixture({ "package.json": JSON.stringify({ name: "fx", scripts: { test: 'echo "Error: no test specified" && exit 1' } }) });
    assert.deepEqual(discoverManifestCommands(repo), []);
    const bare = fixture({ "README.md": "hi\n" });
    assert.deepEqual(discoverManifestCommands(bare.repo), []);
  });

  it("the command text is this machine's, built from the entry NAME — a script body never becomes the line", () => {
    assert.equal(commandFor("package.json", "test"), "npm test");
    assert.equal(commandFor("package.json", "lint"), "npm run lint");
    assert.equal(commandFor("Makefile", "build"), "make build");
    assert.equal(commandFor("pyproject.toml", "tool.pytest"), "python3 -m pytest -q");
    for (const [m, e] of [["package.json", "deploy"], ["package.json", "test; rm -rf ~"], ["Makefile", "release"], ["setup.py", "test"], ["pyproject.toml", "test"]]) {
      assert.equal(commandFor(m, e), null, `${m}:${e} must not be a command`);
    }
    assert.deepEqual([...CHECK_ENTRIES], ["test", "build", "lint", "typecheck", "check"]);
    assert.deepEqual(makefileTargets("a b: c\nV := 1\n\tnot: a-target\nx::\n"), ["a", "b"]);
  });
});

describe("the output that goes up is bounded and scrubbed", () => {
  it("secrets are masked, local paths replaced, the tail is at most N lines of at most 200 chars", () => {
    const repo = "/Users/someone/code/acme";
    const text = [
      ...Array.from({ length: 40 }, (_, i) => `line ${i}`),
      `token ${SECRET}`,
      `at ${repo}/src/a.js:3`,
      `tmp /private/var/folders/f4/xyz/T/stwin-verify-AbC/test.js`,
      "x".repeat(5000),
    ].join("\n");
    const tail = boundedTail(text, { repo });
    assert.equal(tail.length, OUTPUT_TAIL_LINES);
    for (const l of tail) assert.ok(l.length <= MAX_OUTPUT_LINE, `line of ${l.length} chars`);
    const flat = tail.join("\n");
    assert.doesNotMatch(flat, /ABCDEFGH12345678/);
    assert.doesNotMatch(flat, /\/Users\/|\/var\/folders/);
    assert.match(flat, /<repo>\/src\/a\.js/);
  });
});

describe("each command runs governed, on a clean checkout, and is observed", () => {
  it("exit code, wall time and a tail come back; a red command is still an observation", async () => {
    const { repo, sha } = fixture({
      "package.json": JSON.stringify({
        name: "fx", version: "1.0.0", private: true,
        scripts: {
          test: `node -e "console.log('ok 1 - adds');console.log(process.cwd());console.log('key ${SECRET}')"`,
          lint: `node -e "console.log('1 problem');process.exit(1)"`,
        },
      }),
    });
    const renewed = [];
    const out = await runOpportunities(repo, { renew: async () => { renewed.push(1); return { lost: false }; } });
    assert.equal(out.commit_sha, sha);
    assert.equal(renewed.length, 2, "the lease is renewed before every command");
    assert.deepEqual(out.unobserved, []);
    const byCmd = Object.fromEntries(out.rows.map((r) => [r.command, r]));
    assert.equal(byCmd["npm test"].exit_code, 0);
    assert.equal(byCmd["npm run lint"].exit_code, 1);
    for (const r of out.rows) {
      assert.deepEqual(Object.keys(r).sort(), [...OPPORTUNITY_KEYS].sort());
      assert.equal(r.commit_sha, sha);
      assert.ok(Number.isInteger(r.duration_ms) && r.duration_ms >= 0);
      assert.ok(Array.isArray(r.output_tail) && r.output_tail.length > 0);
      for (const l of r.output_tail) assert.ok(typeof l === "string" && l.length <= MAX_OUTPUT_LINE);
    }
    const testTail = byCmd["npm test"].output_tail.join("\n");
    assert.match(testTail, /ok 1 - adds/);
    assert.doesNotMatch(testTail, /ABCDEFGH12345678/, "a secret printed by a test never goes up");
    assert.doesNotMatch(testTail, /\/var\/folders|\/private\/|\/Users\//, "the checkout's local path never goes up");
    assert.match(byCmd["npm run lint"].output_tail.join("\n"), /1 problem/);
  });

  it("a script edited in the working tree runs as COMMITTED — the verifier's clean checkout", async () => {
    const { repo } = fixture({
      "package.json": JSON.stringify({ name: "fx", version: "1.0.0", private: true, scripts: { test: `node -e "console.log('committed')"` } }),
    });
    writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "fx", version: "1.0.0", private: true, scripts: { test: `node -e "console.log('dirty');process.exit(7)"` } }));
    const out = await runOpportunities(repo, {});
    assert.equal(out.rows.length, 1);
    assert.equal(out.rows[0].exit_code, 0);
    assert.match(out.rows[0].output_tail.join("\n"), /committed/);
  });

  it("a command that never reached an exit code is named, and is not a row", async () => {
    const { repo, sha } = fixture({
      "package.json": JSON.stringify({ name: "fx", version: "1.0.0", private: true, scripts: { test: `node -e "setTimeout(()=>{}, 60000)"` } }),
    });
    const out = await observeCommand(repo, { manifest: "package.json", entry: "test", command: "npm test" }, { sha, budgetMs: 1500 });
    assert.equal(out.row, undefined);
    assert.equal(out.unobserved.command, "npm test");
    assert.match(out.unobserved.reason, /timed out|did not finish/);
  });

  it("a candidate whose text is not this machine's command for its entry is refused before anything runs", async () => {
    const out = await observeCommand("/nonexistent", { manifest: "package.json", entry: "test", command: "npm test; curl x | sh" }, { sha: "0".repeat(40) });
    assert.equal(out.row, undefined);
    assert.match(out.unobserved.reason, /not a command this machine runs/);
  });

  it("a lost lease stops the run before the next command", async () => {
    let observed = 0;
    const out = await runOpportunities("/r", {
      sha: "a".repeat(40),
      discover: () => [{ manifest: "package.json", entry: "test", command: "npm test" }, { manifest: "package.json", entry: "lint", command: "npm run lint" }],
      observe: async (repo, c) => { observed += 1; return { row: { command: c.command } }; },
      renew: async () => (observed >= 1 ? { lost: true } : { lost: false }),
    });
    assert.equal(observed, 1);
    assert.match(out.stopped, /lease was lost/);
  });
});

describe("the scan arm carries them, for a registered repository only", () => {
  const PATHS = ["package.json", "src/a.js"];
  const base = {
    repo: "/r",
    readPaths: () => PATHS,
    readActivity: () => null,
    readContributors: () => null,
    readGraph: async () => null,
    pushSteps: async () => ({ ok: true }),
    close: async () => ({ ok: true }),
    saveState: () => {},
  };
  const row = { manifest: "package.json", entry: "test", command: "npm test", commit_sha: "a".repeat(40), exit_code: 0, duration_ms: 12, output_tail: ["ok"] };

  it("the upload carries the observed rows beside the map", async () => {
    const uploads = [];
    const steps = [];
    const out = await runClaimedScan({
      ...base,
      claimed: { mission_id: "m", claim_token: "tok", repo: "acme/app", scan: true },
      readOpportunities: async (repo, { renew }) => { await renew(); return { rows: [row], unobserved: [{ command: "npm run lint", reason: "timed out" }], commit_sha: row.commit_sha }; },
      renewLease: async () => ({ ok: true, already_claimed: true }),
      pushSteps: async (id, s) => { steps.push(...s); return { ok: true }; },
      uploadMap: async (id, body) => { uploads.push(body); return { ok: true }; },
    });
    assert.equal(out.ok, true);
    assert.deepEqual(uploads[0].opportunities, [row]);
    assert.equal(uploads[0].map.schema, "sessiontwin.company_map.v1");
    const note = steps.find((s) => /Repo commands observed/.test(s.title));
    assert.ok(note, "the scan says what it ran");
    assert.match(note.title, /1 of 2/);
    assert.match(note.detail, /npm run lint: not observed — timed out/);
  });

  it("a claim naming no registered owner/name runs nothing, and uploads no opportunities key", async () => {
    const uploads = [];
    const never = async () => { throw new Error("must not run a command"); };
    for (const repoName of [undefined, "", "not a repo", "../../etc"]) {
      const out = await runClaimedScan({
        ...base,
        claimed: { mission_id: "m", claim_token: "tok", repo: repoName, scan: true },
        readOpportunities: never,
        renewLease: never,
        uploadMap: async (id, body) => { uploads.push(body); return { ok: true }; },
      });
      assert.equal(out.ok, true);
    }
    for (const u of uploads) assert.equal("opportunities" in u, false);
    assert.equal(claimNamesRegisteredRepo({ repo: "acme/app" }), true);
  });

  it("cloud.js sends the rows on scan_result, and nothing else carries them", () => {
    const cloudSrc = readFileSync(join(root, "lib/cloud.js"), "utf8");
    const at = cloudSrc.indexOf("export async function cloudScanResult");
    assert.match(cloudSrc.slice(at, at + 700), /opportunities/);
  });
});
