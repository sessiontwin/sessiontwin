/**
 * F66 (audit 2026-09-29): lib/typed-verifier.js decided whether it was the
 * entry point with
 *   resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)
 * `URL#pathname` is percent-encoded ("Mobile%20Documents", "my%20project")
 * and argv[1] is not, so installed under any path with a space — the
 * checkout at ".../Mobile Documents/com~apple~CloudDocs/my project/morning", say —
 * main() never ran and the process exited 0 with no output. The contract
 * command is graded by exit code, so every typed done-when was PASS without a
 * single file being looked at.
 *
 * The same guard also went silent when the script was reached through a
 * symlinked directory: node realpaths the main module, so import.meta.url
 * names the real file while argv[1] names the link.
 *
 * The existing suite (a-typed-done-when-is-a-predicate-not-a-command) spawns
 * the script from wherever this checkout lives, so it is green on a clean
 * path and only red on the founder's Mac. These cases build the bad install
 * paths on purpose, so they are red on the bug from any checkout.
 *
 * Mutation: restore `new URL(import.meta.url).pathname` → the spaced-path and
 * symlink cases go red with exit 0 and empty output.
 */
import { it, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const made = [];
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

function scratch(prefix) {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  made.push(d);
  return d;
}

/** A copy of this package's lib/ at `install`, the way a checkout would hold it. */
function installAt(install) {
  mkdirSync(install, { recursive: true });
  cpSync(join(ROOT, "lib"), join(install, "lib"), { recursive: true });
  cpSync(join(ROOT, "package.json"), join(install, "package.json"));
  symlinkSync(join(ROOT, "node_modules"), join(install, "node_modules"));
}

function checkoutWith(file) {
  const repo = scratch("typed-checkout-");
  writeFileSync(join(repo, file), "hello\n");
  return repo;
}

function run(script, cwd, ...args) {
  return spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf8" });
}

function says(r) {
  return `exit ${r.status}, stdout=${JSON.stringify(r.stdout)}, stderr=${JSON.stringify(r.stderr)}`;
}

describe("the typed verifier runs, whatever path it is installed under", () => {
  it("under a path with a space and a `~`: a missing file is FAIL, a present one is PASS", () => {
    const install = join(scratch("typed-"), "Mobile Documents", "com~apple~CloudDocs", "my project", "morning");
    installAt(install);
    const script = join(install, "lib", "typed-verifier.js");
    const repo = checkoutWith("present.txt");

    const missing = run(script, repo, "path-exists", "no-such-file.txt");
    assert.equal(missing.status, 1, `path-exists on a missing file: ${says(missing)} — the verifier never ran`);
    assert.match(missing.stderr, /does not exist/);

    const present = run(script, repo, "path-exists", "present.txt");
    assert.equal(present.status, 0, `path-exists on a present file: ${says(present)}`);
    assert.match(present.stdout, /present\.txt exists/, `a PASS must name what it measured: ${says(present)}`);

    const grep = run(script, repo, "grep-q", "present.txt", "nowhere-in-the-file");
    assert.equal(grep.status, 1, `grep-q with no matching line: ${says(grep)} — the verifier never ran`);
  });

  it("reached through a symlinked directory: a missing file is FAIL", () => {
    const base = scratch("typed-link-");
    installAt(join(base, "real", "morning"));
    symlinkSync(join(base, "real"), join(base, "linked"));
    const script = join(base, "linked", "morning", "lib", "typed-verifier.js");
    const repo = checkoutWith("present.txt");

    const missing = run(script, repo, "path-exists", "no-such-file.txt");
    assert.equal(missing.status, 1, `path-exists on a missing file via a symlinked install: ${says(missing)} — the verifier never ran`);

    const present = run(script, repo, "path-exists", "present.txt");
    assert.equal(present.status, 0, `path-exists on a present file via a symlinked install: ${says(present)}`);
  });

  it("imported as a module it does not run main() or set an exit code", () => {
    const r = spawnSync(process.execPath, ["--input-type=module", "-e",
      `import { runTyped } from ${JSON.stringify(join(ROOT, "lib", "typed-verifier.js"))}; ` +
      `console.log(typeof runTyped, process.exitCode ?? "unset");`], { cwd: ROOT, encoding: "utf8" });
    assert.equal(r.status, 0, says(r));
    assert.equal(r.stdout.trim(), "function unset", says(r));
  });
});
