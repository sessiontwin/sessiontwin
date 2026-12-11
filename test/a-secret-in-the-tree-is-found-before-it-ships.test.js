/**
 * A secret in the tree is found before it ships.
 *
 * THE DEFECT (docs/STATE-2026-08-30.md, "Secret scan scans nothing", measured
 * again 2026-09-17). `npm run check-secrets` asks the live plane whether the
 * production secrets are SET. `bin/check-leaks.sh` asks the right question of
 * the tree, through `gitleaks` — which is not installed on this machine, so it
 * refuses in 8 ms having read zero files. Refusing is honest and is not a scan.
 * No gate in `npm test`, `npm run check` or `npm run check:prod` had ever read
 * a tracked file looking for a key.
 *
 * WHAT THIS PROVES, about `bin/check-tree-secrets.js`:
 *   · each of its fifteen patterns finds its planted fake in a scanned tree,
 *     reported as file:line + pattern + first six characters, never the value
 *   · a clean tree exits 0; a stale allow (inline or in the file) exits 2
 *   · this product's `stwin_x` in a doc is not a finding; a mint-length token is
 *   · a JWT is a finding only when its payload says service_role
 *   · dist/ is scanned when present (the artifact, not the component)
 *   · MUTATION: comment out one pattern and the run exits 2, never 0 — because
 *     the fixture on disk is compared against what fired, not against the
 *     pattern list that was just shortened
 *   · the wiring: check:tree-secrets exists, runs in check:prod before
 *     check-secrets, and is a link in bin/check-all.js
 *   · one live run on this tree: exit 0, under 10 s
 *
 * WHAT IT DOES NOT PROVE: that the fifteen shapes are the only shapes. A key
 * format not listed passes green, exactly as product-check's 380 substring
 * assertions pass a novel lie. Report a pass as "no known shape present".
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomBytes } from "node:crypto";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCANNER = join(ROOT, "bin/check-tree-secrets.js");
const CONTROLS = join(ROOT, "test/fixtures/secret-scan");
const { PATTERNS } = await import(pathToFileURL(SCANNER).href);

/* The marker is assembled so this file does not itself carry a stale allow. */
const ALLOW = "secret-scan: " + "allow";

let sandbox;
before(() => { sandbox = mkdtempSync(join(tmpdir(), "tree-secrets-")); });
after(() => { rmSync(sandbox, { recursive: true, force: true }); });

function fresh(name) {
  const d = join(sandbox, `${name}-${randomBytes(3).toString("hex")}`);
  mkdirSync(d, { recursive: true });
  return d;
}

function scan(args, scanner = SCANNER) {
  try {
    const out = execFileSync(process.execPath, [scanner, ...args], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { code: 0, out };
  } catch (e) {
    assert.notEqual(e.status, null, `the scanner did not start: ${e.message}`);
    return { code: e.status, out: `${e.stdout || ""}${e.stderr || ""}` };
  }
}

/** The planted line of a fixture: the last non-comment, non-empty line. For
 * the private-key block it is the BEGIN line, which is what the pattern matches. */
function plantedOf(name) {
  const lines = readFileSync(join(CONTROLS, `${name}.txt`), "utf8").split("\n").filter((l) => l && !l.startsWith("#"));
  return name === "private-key-block" ? lines.join("\n") : lines[0];
}
function secretOf(name) {
  const p = plantedOf(name);
  return name === "private-key-block" ? p.split("\n")[0] : p.slice(p.indexOf("=") + 1);
}

describe("a secret in the tree is found before it ships", () => {
  it("every pattern has a fixture and every fixture has a pattern (the two lists agree both ways)", () => {
    const fixtures = readdirSync(CONTROLS).filter((f) => f.endsWith(".txt")).map((f) => f.replace(/\.txt$/, "")).sort();
    assert.deepEqual(fixtures, PATTERNS.map((p) => p.name).sort());
    assert.ok(PATTERNS.length >= 15, `only ${PATTERNS.length} patterns; the brief names fifteen shapes`);
  });

  it("each control is found in a scanned tree, at file:line, redacted to six characters", () => {
    const d = fresh("all-controls");
    for (const p of PATTERNS) writeFileSync(join(d, `${p.name}.env`), `# a file that carries one planted fake\n\n${plantedOf(p.name)}\n`);
    const r = scan(["--scan", d]);
    assert.equal(r.code, 1, `expected exit 1 (findings)\n${r.out}`);
    for (const p of PATTERNS) {
      const secret = secretOf(p.name);
      assert.match(r.out, new RegExp(`FINDING  ${p.name}\\s+${p.name}\\.env:3  `), `${p.name} was not reported at line 3\n${r.out}`);
      assert.ok(r.out.includes(secret.slice(0, 6) + "…"), `${p.name}: the first six characters are not shown`);
      assert.ok(!r.out.includes(secret), `${p.name}: THE FULL SECRET WAS PRINTED`);
    }
    assert.match(r.out, new RegExp(`${PATTERNS.length} SECRET-SHAPED STRING`));
  });

  it("a clean tree exits 0 and says the controls fired", () => {
    const d = fresh("clean");
    writeFileSync(join(d, "README.md"), "Set STRIPE_SECRET_KEY=sk_live_... in the plane, never here.\nA CLI token looks like stwin_x.\n");
    const r = scan(["--scan", d]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, new RegExp(`controls: ${PATTERNS.length}/${PATTERNS.length} patterns fired`));
    assert.match(r.out, /✓ clean/);
  });

  it("an inline allow with a reason suppresses the match; a stale inline marker exits 2", () => {
    const d = fresh("inline-allow");
    writeFileSync(join(d, "a.env"), `${plantedOf("github-token")}  # ${ALLOW} generated by test, fails GitHub's checksum\n`);
    let r = scan(["--scan", d]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /allowed  github-token  a\.env:1/);

    writeFileSync(join(d, "b.md"), `nothing secret here  <!-- ${ALLOW} this line used to hold a fixture -->\n`);
    r = scan(["--scan", d]);
    assert.equal(r.code, 2, `a marker that matches nothing must be a refusal, not a pass\n${r.out}`);
    assert.match(r.out, /b\.md:1: an inline allow marker matches nothing/);
  });

  it("an allowlist entry must match something; a stale entry exits 2, a reasonless one exits 2", () => {
    const d = fresh("file-allow");
    writeFileSync(join(d, "cfg.txt"), `${plantedOf("aws-access-key")}\n`);
    const list = join(d, "allow.txt");
    writeFileSync(list, "# path pattern reason\ncfg.txt aws-access-key the AKIA is a fake generated by the suite\n");
    let r = scan(["--scan", d, "--allowlist", list]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /allowed  aws-access-key  cfg\.txt:1/);

    writeFileSync(list, "cfg.txt aws-access-key the AKIA is a fake\ngone.txt github-token this file was deleted last week\n");
    r = scan(["--scan", d, "--allowlist", list]);
    assert.equal(r.code, 2, `a stale allow is a check that ceased to be a check\n${r.out}`);
    assert.match(r.out, /allow\.txt:2: allow entry "gone\.txt github-token" matches nothing/);

    writeFileSync(list, "cfg.txt aws-access-key\n");
    r = scan(["--scan", d, "--allowlist", list]);
    assert.equal(r.code, 2, `an allow without a reason is not an allow\n${r.out}`);
    assert.match(r.out, /has no reason/);
  });

  it("stwin_x in a doc is not a finding; a mint-length stwin_ / stsa_ token is", () => {
    const d = fresh("stwin");
    writeFileSync(join(d, "doc.md"), "Auth: Bearer stwin_x (CLI) or stsa_x (service). Example: stwin_abc123 and stsa_deadbeef.\n");
    let r = scan(["--scan", d]);
    assert.equal(r.code, 0, r.out);

    // The shapes _shared/cli-token.ts and _shared/service-token.ts mint: 24 and 32 random bytes as hex.
    writeFileSync(join(d, "leak.js"), `const t = "stwin_${randomBytes(24).toString("hex")}";\nconst s = "stsa_${randomBytes(32).toString("hex")}";\n`);
    r = scan(["--scan", d]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /FINDING  stwin-cli-token\s+leak\.js:1  stwin_…/);
    assert.match(r.out, /FINDING  stsa-service-token\s+leak\.js:2  stsa_[0-9a-f]…/);

    // One hex character short of the mint length is not the token either.
    writeFileSync(join(d, "leak.js"), `const t = "stwin_${randomBytes(24).toString("hex").slice(1)}";\n`);
    r = scan(["--scan", d]);
    assert.equal(r.code, 0, r.out);
  });

  it("a JWT is a finding only when its payload decodes to role service_role", () => {
    const d = fresh("jwt");
    const jwt = (payload) => [
      Buffer.from('{"alg":"HS256","typ":"JWT"}').toString("base64url"),
      Buffer.from(JSON.stringify(payload)).toString("base64url"),
      randomBytes(32).toString("base64url"),
    ].join(".");
    writeFileSync(join(d, "public.js"), `export const SUPABASE_ANON_KEY = "${jwt({ iss: "supabase", role: "anon", exp: 2000000000 })}";\n`);
    let r = scan(["--scan", d]);
    assert.equal(r.code, 0, `the anon key is public by design and must not make the run red\n${r.out}`);

    writeFileSync(join(d, "private.js"), `const k = "${jwt({ iss: "supabase", role: "service_role", exp: 2000000000 })}";\n`);
    r = scan(["--scan", d]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /FINDING  supabase-service-role-jwt\s+private\.js:1  eyJhbG…/);
    assert.doesNotMatch(r.out, /public\.js/);
  });

  it("the doc examples this tree already carries are not findings", () => {
    const d = fresh("doc-examples");
    writeFileSync(join(d, "examples.md"), [
      "ghp_x ghp_testtoken1234567890 ghp_alicetoken1234567890abcdef github_pat_test",
      "whsec_test whsec_ sk_test_ sk_live_ rk_live_",
      "sk-their-once-guard-cannot-fail-open",
      "sha512-" + randomBytes(48).toString("base64"),
      "AKIA is the prefix of an AWS access key id",
    ].join("\n") + "\n");
    const r = scan(["--scan", d]);
    assert.equal(r.code, 0, r.out);
  });

  it("dist/ is scanned when present — the artifact, not the component", () => {
    const repo = fresh("repo");
    execFileSync("git", ["init", "-q", repo]);
    writeFileSync(join(repo, "src.js"), "export const key = import.meta.env.VITE_KEY;\n");
    execFileSync("git", ["-C", repo, "add", "src.js"]);

    let r = scan(["--root", repo, "--controls", CONTROLS]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /no dist\/ present — artifact NOT_MEASURED/);

    mkdirSync(join(repo, "dist/assets"), { recursive: true });
    writeFileSync(join(repo, "dist/assets/index-abc123.js"), `(function(){var k="${secretOf("anthropic-key")}";})();\n`);
    writeFileSync(join(repo, ".gitignore"), "dist/\n");
    execFileSync("git", ["-C", repo, "add", ".gitignore"]);
    r = scan(["--root", repo, "--controls", CONTROLS]);
    assert.equal(r.code, 1, `a key baked into the bundle was not found\n${r.out}`);
    assert.match(r.out, /\+ 1 files in dist\/ \(the artifact\)/);
    assert.match(r.out, /FINDING  anthropic-key\s+dist\/assets\/index-abc123\.js:1  sk-ant…/);

    r = scan(["--root", repo, "--controls", CONTROLS, "--no-dist"]);
    assert.equal(r.code, 0, r.out);
  });

  it("untracked scratch is not in the surface, and an untracked allowlist is a refusal", () => {
    const repo = fresh("untracked");
    execFileSync("git", ["init", "-q", repo]);
    writeFileSync(join(repo, "tracked.txt"), "clean\n");
    execFileSync("git", ["-C", repo, "add", "tracked.txt"]);
    writeFileSync(join(repo, "scratch.env"), `${plantedOf("stripe-live-secret")}\n`);
    let r = scan(["--root", repo, "--controls", CONTROLS]);
    assert.equal(r.code, 0, `an un-added file cannot be a finding — the surface is git's list, not the disk\n${r.out}`);
    assert.match(r.out, /surface:  1 tracked files/);

    writeFileSync(join(repo, ".secret-scan-allow"), "tracked.txt github-token would exempt if it were tracked\n");
    r = scan(["--root", repo, "--controls", CONTROLS]);
    assert.equal(r.code, 2, `an allowlist nobody can review must be refused\n${r.out}`);
    assert.match(r.out, /\.secret-scan-allow exists but is not tracked/);
  });

  it("a real key pasted into a fixture is still a finding — the control dir is not an exemption", () => {
    const controls = fresh("controls-with-extra");
    cpSync(CONTROLS, controls, { recursive: true });
    writeFileSync(join(controls, "notes.md"), `remember to rotate ${secretOf("github-token")}\n`);
    const d = fresh("clean-for-extra");
    writeFileSync(join(d, "x.txt"), "clean\n");
    const r = scan(["--scan", d, "--controls", controls]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /FINDING  github-token\s+.*notes\.md:1/);
  });

  it("MUTATION: one pattern commented out → exit 2, never 0", () => {
    const src = readFileSync(SCANNER, "utf8");
    const d = fresh("clean-for-mutation");
    writeFileSync(join(d, "x.txt"), "clean\n");
    const mutantDir = join(ROOT, "bin"); // same dir so `../test/fixtures` resolves the same
    let tested = 0;
    for (const p of PATTERNS) {
      const line = src.split("\n").find((l) => l.includes(`name: "${p.name}"`));
      assert.ok(line, `pattern ${p.name} is not declared on one line; the mutation cannot find it`);
      if (!line.trim().startsWith("{") || !line.trim().endsWith("},")) continue; // multi-line entries are covered by the fixture-removal case below
      const mutated = src.replace(line, `  // ${line.trim()}`);
      assert.notEqual(mutated, src);
      const mutant = join(mutantDir, `.mutant-${p.name}-${randomBytes(3).toString("hex")}.js`);
      writeFileSync(mutant, mutated);
      try {
        const r = scan(["--scan", d], mutant);
        assert.equal(r.code, 2, `with ${p.name} removed the scanner must refuse; it exited ${r.code}\n${r.out}`);
        assert.match(r.out, new RegExp(`control ${p.name} DID NOT FIRE`));
        assert.match(r.out, new RegExp(`controls: ${PATTERNS.length - 1}/${PATTERNS.length - 1} patterns fired`),
          "the pattern list shrank and the fixture list did not — that disagreement is the whole proof");
      } finally {
        rmSync(mutant, { force: true });
      }
      tested++;
    }
    assert.ok(tested >= PATTERNS.length - 1, `only ${tested} single-line patterns were mutated`);
  });

  it("MUTATION: a fixture deleted from disk → exit 2 (a pattern without a control proves nothing)", () => {
    const controls = fresh("controls-minus-one");
    cpSync(CONTROLS, controls, { recursive: true });
    rmSync(join(controls, "supabase-service-role-jwt.txt"));
    const d = fresh("clean-for-minus-one");
    writeFileSync(join(d, "x.txt"), "clean\n");
    const r = scan(["--scan", d, "--controls", controls]);
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, /pattern supabase-service-role-jwt has no positive control/);
  });

  it("an empty control directory is a refusal, not a clean run", () => {
    const controls = fresh("no-controls");
    const d = fresh("clean-for-no-controls");
    writeFileSync(join(d, "x.txt"), "clean\n");
    const r = scan(["--scan", d, "--controls", controls]);
    assert.equal(r.code, 2, r.out);
  });

  it("is wired: check:tree-secrets exists, runs in check:prod before check-secrets, and is a check-all link", async () => {
    const scripts = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts;
    assert.equal(scripts["check:tree-secrets"], "node bin/check-tree-secrets.js");
    /* `check:prod` used to be the `&&` chain itself, and this test read that
     * string. It now delegates to `bin/check-all.js --prod`, which owns the
     * order as DATA — so read the list that actually runs, exactly as the
     * `LINKS` assertion below already does for `npm run check`. Grading the
     * package.json line would grade a delegation, not an order. */
    assert.equal(scripts["check:prod"], "node bin/check-all.js --prod",
      "check:prod no longer delegates to check-all — re-derive what this grades before editing it");
    const { LINKS, PROD_LINKS } = await import(pathToFileURL(join(ROOT, "bin/check-all.js")).href);
    assert.ok(Array.isArray(PROD_LINKS) && PROD_LINKS.length > 1,
      "PROD_LINKS is not a list of more than one link — the chain is not being read");
    assert.ok(PROD_LINKS.includes("check:tree-secrets"), "check:prod does not run the tree scan");
    assert.ok(PROD_LINKS.indexOf("check:tree-secrets") < PROD_LINKS.indexOf("check-secrets"),
      "the tree scan must run before the plane is asked");
    for (const link of PROD_LINKS) {
      assert.ok(scripts[link], `check:prod names ${link}, which package.json does not define`);
    }
    assert.ok(LINKS.includes("check:tree-secrets"), "npm run check does not run the tree scan");
  });

  it("one live run on this tree: exit 0, all controls fired, under 10 s", () => {
    const t0 = performance.now();
    const r = scan([]);
    const ms = performance.now() - t0;
    assert.notEqual(r.code, 2, `the instrument is broken on this tree\n${r.out}`);
    assert.equal(r.code, 0, `A SECRET-SHAPED STRING IS IN THIS TREE. Do not paste it anywhere; rotate first if real.\n${r.out}`);
    assert.match(r.out, new RegExp(`controls: ${PATTERNS.length}/${PATTERNS.length} patterns fired`));
    assert.match(r.out, /nothing skipped/);
    assert.ok(ms < 10_000, `the scan took ${Math.round(ms)} ms; the brief allows 10 s for a link in npm run check`);
  });
});
