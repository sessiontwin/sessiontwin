// `stwin init` is the way in. Until it existed, a mission required a
// hand-written contract and policy, so the honest answer to "what do I run"
// was "nothing yet".

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { fileURLToPath } from "node:url";
import { dirname } from "node:path";

import { inspect, contractFor, policyFor, tryCommand } from "../src/init.js";
import { scratch } from "./helpers/scratch.js";
import { ran, refused } from "./helpers/spawn.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "stwin.js");
/** bin/stwin.js EXIT_MANIFEST_UNREADABLE — "a file this command had to read is not JSON". */
const EXIT_MANIFEST_UNREADABLE = 11;

const repo = (files = {}) => {
  const d = scratch("stwin-init-");
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(join(d, name, ".."), { recursive: true });
    writeFileSync(join(d, name), body);
  }
  return d;
};

describe("it recognises how a project is tested", () => {
  test("a node project with a test script", () => {
    const f = inspect(repo({ "package.json": JSON.stringify({ scripts: { test: "vitest" } }) }));
    assert.equal(f.language, "javascript");
    assert.equal(f.tests.run, "npm test");
  });

  test("a python project that declares pytest", () => {
    const d = repo({ "requirements.txt": "pytest==8\n", "tests/test_a.py": "" });
    assert.match(inspect(d).tests.run, /pytest/);
  });

  test("a python project with tests but NO manifest is still recognised", () => {
    // The common case, not the edge case. Requiring pyproject/setup.py/
    // requirements.txt missed it entirely, and `init` reported no test command
    // on a repository that plainly had tests.
    const d = repo({ "tests/test_prices.py": "def test_x(): pass\n" });
    assert.equal(inspect(d).language, "python");
    assert.match(inspect(d).tests.run, /unittest/);
  });

  test("a tests/ directory with no test files is not a test suite", () => {
    const d = repo({ "tests/helper.py": "" });
    assert.equal(inspect(d).tests, null, "a helper file is not evidence of a suite");
  });

  test("a python project without pytest falls back to unittest", () => {
    const d = repo({ "setup.py": "", "tests/test_a.py": "" });
    assert.match(inspect(d).tests.run, /unittest/);
  });

  test("rust and go are recognised from their manifests", () => {
    assert.equal(inspect(repo({ "Cargo.toml": "[package]" })).tests.run, "cargo test");
    assert.equal(inspect(repo({ "go.mod": "module x" })).tests.run, "go test ./...");
  });

  test("a Makefile test target is a last resort, not a first guess", () => {
    const d = repo({ "Makefile": "test:\n\techo hi\n" });
    assert.equal(inspect(d).tests.run, "make test");
  });

  test("every inference says which file it came from", () => {
    const f = inspect(repo({ "package.json": JSON.stringify({ scripts: { test: "jest" } }) }));
    assert.ok(f.evidence.length);
    for (const e of f.evidence) assert.match(e, /←/, "an inference with no source is a guess");
  });
});

describe("it finds what a mission must not touch", () => {
  test("CODEOWNERS paths become protected", () => {
    const f = inspect(repo({ "CODEOWNERS": "src/billing/ @payments\nsrc/auth/ @security\n" }));
    assert.ok(f.protectedPaths.includes("src/billing/"));
    assert.ok(f.protectedPaths.includes("src/auth/"));
  });

  test("a catch-all owner is not a protected path", () => {
    assert.deepEqual(inspect(repo({ "CODEOWNERS": "* @everyone\n" })).protectedPaths, []);
  });

  test("vendored directories are protected without being declared", () => {
    const d = repo({ "vendor/x.go": "" });
    assert.ok(inspect(d).protectedPaths.includes("vendor"));
  });
});

describe("what it writes is immediately usable", () => {
  test("the contract requires independence and caps repairs", () => {
    const c = contractFor(inspect(repo({ "Cargo.toml": "[package]" })));
    assert.equal(c.independence, "required");
    assert.ok(c.maxRepairs > 0);
  });

  test("a protected path becomes an invariant, not just a comment", () => {
    const c = contractFor(inspect(repo({ "CODEOWNERS": "infra/ @sre\n", "go.mod": "module x" })));
    assert.equal(c.invariants[0].assert, "no_changes_under");
    assert.ok(c.constraints.some((x) => x.includes("infra/")));
  });

  test("a project with no recognisable tests produces a contract with no outcomes", () => {
    // Deliberate: a mission whose contract has no outcomes is refused at
    // PLANNED, which is better than inventing a definition of "done".
    assert.equal(contractFor(inspect(repo({ "README.md": "hi" }))).outcomes.length, 0);
  });

  test("the default policy denies the things that cannot be undone", () => {
    const ids = policyFor().rules.filter((r) => r.decision === "DENY").map((r) => r.id);
    assert.ok(ids.includes("no-production-delete"));
    assert.ok(ids.includes("no-force-push"));
    assert.ok(ids.includes("no-probe-no-production"));
  });

  test("anything the policy did not consider is asked about, not allowed", () => {
    assert.equal(policyFor().defaults.unclassified, "REQUIRE_APPROVAL");
  });

  test("routine development is allowed, so a mission is not blocked on its own work", () => {
    const r = policyFor().rules.find((x) => x.id === "routine-development");
    for (const k of ["file.write", "test.run", "vcs.commit"]) assert.ok(r.when.kind.in.includes(k));
  });
});

describe("init runs the command it infers, rather than trusting its own guess", () => {
  test("a command that passes is reported as passing", () => {
    const r = tryCommand(repo(), "true");
    assert.equal(r.ran, true);
    assert.equal(r.ok, true);
  });

  test("a command that fails is reported with the reason, not just a status", () => {
    // G-4 — this case USED to be written `echo 'ImportError: nope' >&2; exit 1`
    // with no second argument, because `tryCommand` put every string through
    // `spawnSync(…, {shell: true})`. That default is gone: a shell is now an
    // opt-in an operator writes into their own contract, so the shell form is
    // asked for here explicitly. The property under test — a failing predicate
    // reports WHY, not merely that it failed — is unchanged and still checked
    // on the same string.
    const r = tryCommand(repo(), "echo 'ImportError: nope' >&2; exit 1", { shell: true });
    assert.equal(r.ok, false);
    assert.match(r.detail, /exits 1/);
    assert.match(r.detail, /ImportError/, "the developer needs the line, not the code");

    // …and the same string WITHOUT the opt-in must not run at all. Without this
    // half the test above would still pass if `shell` were quietly ignored and
    // the default went back to a shell — the option would be decoration.
    const argv = tryCommand(repo(), "echo 'ImportError: nope' >&2; exit 1");
    assert.equal(argv.ran, false, "the default must not reach a shell");
    assert.equal(argv.refused, true);
    assert.match(argv.detail, /needs a shell/);
  });

  test("an ordinary argv command runs with no shell in sight", () => {
    // The control for the refusal above: if everything refused, the guard would
    // prove nothing about discrimination.
    const r = tryCommand(repo(), "python3 -c 'import sys; sys.exit(0)'");
    assert.equal(r.ran, true, `argv execution must still work: ${r.detail}`);
    assert.equal(r.ok, true);
  });

  test("a command that does not exist is a failure, not a crash", () => {
    const r = tryCommand(repo(), "definitely-not-a-real-binary-xyz");
    assert.equal(r.ok, false);
    assert.ok(r.detail.length > 0);
  });

  test("a hanging command times out rather than wedging init", () => {
    const r = tryCommand(repo(), "sleep 5", { timeoutMs: 80 });
    assert.equal(r.ok, false);
    assert.equal(r.ran, false);
  });

  test("no command at all is stated, not silently treated as passing", () => {
    const r = tryCommand(repo(), null);
    assert.equal(r.ok, false);
    assert.match(r.detail, /no command/);
  });
});

// U1 — a failing test and a broken test command look the same to `init`.
//
// Found by being the user. On a fresh Python project with no `tests/__init__.py`,
// `init` inferred `python3 -m unittest discover -s tests -t . -q` and reported:
//
//     ✗ python3 -m unittest discover -s tests -t . -q
//       exits 1 —     raise ImportError('Start directory is not importable: …')
//
// which is a command that did not run, not a test that failed — and the contract
// was written with it in. A reader who skims sees "✗ … exits 1" and concludes
// "my tests fail, that is the work".
//
// NOT FIXED, and the reason is a rule this repository already has: telling a
// failing test from a broken command in general needs a per-runner vocabulary,
// and "integration for every framework" is on the refusal list. What makes it
// survivable is that `init` prints the failure VERBATIM, so the ImportError is
// on screen — and in the live run of 2026-08-03 the participant read exactly
// that output and fixed the root cause by adding the missing `__init__.py`,
// which is the correct repair.
//
// This test guards the one property that makes U1 survivable rather than silent:
// the reason a predicate failed reaches the operator unedited. If that is ever
// summarised away, U1 stops being a readability problem and becomes a trap.
describe("U1 — a predicate's failure reaches the operator unedited", () => {
  test("the reason a command failed is reported, not just that it failed", () => {
    const repo = scratch("stwin-u1-");
    mkdirSync(join(repo, "tests"), { recursive: true });
    // A command that cannot run at all: the distinguishing case.
    const broken = tryCommand(repo, "python3 -c 'import no_such_module_at_all'");
    assert.equal(broken.ok, false, "harness failure — this command was supposed to fail");
    assert.equal(broken.ran, true, "python started; it is the import that failed");
    assert.match(broken.detail, /ModuleNotFoundError|No module named|Error/,
      `the interpreter's own words must survive: ${JSON.stringify(broken.detail)}`);
  });

  test("…and a command that runs and reports failure is reported the same way", () => {
    // The control: both paths must produce a detail, or the guard above would
    // pass for any non-empty string and prove nothing about discrimination.
    const repo = scratch("stwin-u1-ok-");
    const failing = tryCommand(repo, "python3 -c 'raise SystemExit(1)'");
    assert.equal(failing.ok, false);
    assert.equal(failing.ran, true);
    // The two failures must not read alike, or the detail carries no information.
    const broken = tryCommand(repo, "python3 -c 'import no_such_module_at_all'");
    assert.notEqual(failing.detail, broken.detail,
      "two different failures reported identically is a message that says nothing");
    // …and a command that cannot start at all is a THIRD case the helper already
    // separates with `ran: false`. Nothing in `cmdInit` reads it — recorded.
    const absent = tryCommand(repo, "no-such-binary-at-all-xyz");
    assert.equal(absent.ok, false);
  });
});

/**
 * A package.json that EXISTS and is not JSON.
 *
 * `read()` returns "" only for a MISSING or unreadable file, so the old
 * `JSON.parse(read(repo, "package.json") || "{}")` guarded the one case that
 * cannot occur on this branch — `has(repo, "package.json")` has already said the
 * file is there — and handed every real corruption straight to JSON.parse.
 *
 * Two layers, two guards (R6). The unit guard cannot see what the operator sees,
 * because `cmdInit` calls `inspect()` and bin/stwin.js re-throws anything its
 * top-level catch does not name; the CLI guard cannot say WHICH error was
 * raised. Both are needed and both are here.
 */
describe("a manifest that is present but is not JSON is refused, not stack-traced", () => {
  // One corrupt byte: the double comma. Everything else about this file is
  // valid, and `scripts.test` is right there — which is the point. The
  // repository plainly has a suite; one character decides whether `init` writes
  // a contract that grades it or a contract that grades nothing.
  const CORRUPT = '{ "scripts": { "test": "x" },, }';

  test("inspect() throws ManifestUnreadableError, by name and by code", () => {
    const d = repo({ "package.json": CORRUPT });
    assert.throws(
      () => inspect(d),
      (err) => {
        // NOT a SyntaxError: that is the defect, and `instanceof Error` alone
        // would accept it. The name, the code and the named file are each
        // asserted because any one of them alone is a check that can quietly
        // stop being a check — a rename, a re-throw that keeps only the cause.
        assert.equal(err.name, "ManifestUnreadableError",
          `expected a named refusal, got ${err.name}: ${err.message}`);
        assert.equal(err.code, "STWIN_MANIFEST_UNREADABLE");
        assert.equal(err.file, "package.json");
        assert.match(err.message, /package\.json is present but is not valid JSON/);
        return true;
      },
    );
  });

  test("A MANIFEST THAT EXISTS AND CANNOT BE READ IS ALSO A REFUSAL, not an empty one", () => {
    /* THE HOLE INSIDE THE FIX, found by review 2026-09-18.
     *
     * The first version of `readJsonManifest` called `read()`, which answers ""
     * for a missing file AND for one that exists but cannot be opened, and then
     * refused only on a PARSE error. So EACCES on a manifest owned by another
     * uid, or a directory carrying the manifest's name, still degraded to `{}`
     * and `init` wrote a contract with NO test outcome — the exact R11 shape
     * this class was added to close, surviving inside the fix for it.
     *
     * The input is a DIRECTORY named `package.json` (EISDIR) rather than a
     * mode-000 file, because this container runs as uid 0 and mode 000 is
     * readable to it: a permissions premise here would be a test that cannot
     * fail. EISDIR is refused by the kernel for every uid. */
    const d = repo({});
    mkdirSync(join(d, "package.json"), { recursive: true });

    assert.throws(
      () => inspect(d),
      (err) => {
        assert.equal(err.name, "ManifestUnreadableError",
          `an unreadable manifest degraded instead of refusing: ${err.name}: ${err.message}`);
        assert.equal(err.code, "STWIN_MANIFEST_UNREADABLE");
        assert.equal(err.file, "package.json");
        assert.match(err.message, /EISDIR/, "the refusal must name what stopped it");
        return true;
      },
    );
  });

  test("the refusal's REMEDY matches its cause — a directory is not a comma offset", () => {
    /* The same defect as the lease-lock message, in the commit that fixed the
     * lease-lock message: one error class written for one cause and reused for
     * three. An operator whose package.json is a DIRECTORY was told it "is not
     * valid JSON" and handed a `JSON.parse` command to print the comma offset,
     * with the errno printed twice. Found by review 2026-09-18. */
    const d = repo({});
    mkdirSync(join(d, "package.json"), { recursive: true });
    assert.throws(
      () => inspect(d),
      (err) => {
        assert.equal(err.kind, "read");
        assert.doesNotMatch(err.message, /is not valid JSON/,
          `a directory was reported as malformed JSON: ${err.message}`);
        assert.doesNotMatch(err.message, /JSON\.parse/,
          "the remedy told them to look for a comma offset in a directory");
        assert.match(err.message, /could not be read/);
        assert.match(err.message, /ls -l/, "the remedy must name something the user can actually run");
        return true;
      },
    );
  });

  test("VALID JSON IS NOT A MANIFEST — null and an array are refused, not dereferenced", () => {
    /* `JSON.parse` answers for `null`, `[1,2]` and `"x"` too, and every reader
     * downstream then does `pkg.scripts` on it. Measured 2026-09-18: `null`
     * reached the operator as a raw TypeError out of `inspect()` (R7 — a stack
     * trace is not a refusal), and `[1,2]` degraded silently to a contract with
     * no test outcome (R11 — the check stopped being a check). Both shapes were
     * live inside the fix written to close exactly those two shapes. */
    for (const [body, named] of [["null", /null/], ["[1,2]", /an array/], ['"x"', /a string/]]) {
      assert.throws(
        () => inspect(repo({ "package.json": body })),
        (err) => {
          assert.equal(err.name, "ManifestUnreadableError",
            `${body} produced ${err.name}: ${err.message.split("\n")[0]}`);
          assert.equal(err.kind, "shape");
          assert.match(err.message, named);
          return true;
        },
        `a manifest of ${body} was not refused`,
      );
    }
  });

  test("…and a repository with NO package.json still initialises — absent is not unreadable", () => {
    /* The control that keeps the row above from being satisfied by refusing
     * everything. A repo with no manifest is an ordinary case: nothing is
     * inferred, and nothing is refused. */
    const f = inspect(repo({}));
    assert.equal(f.tests, null);
    assert.equal(f.build, null);
  });

  test("a valid package.json is still read — the guard is not 'refuse every manifest'", () => {
    // The positive control. Without it, deleting the JSON.parse entirely and
    // always throwing would pass the test above.
    const f = inspect(repo({ "package.json": JSON.stringify({ scripts: { test: "vitest", build: "tsc" } }) }));
    assert.equal(f.tests.run, "npm test");
    assert.equal(f.build.run, "npm run build");
  });

  test("stwin init refuses with exit 11 and no stack trace", () => {
    const d = repo({ "package.json": CORRUPT });
    const keys = scratch("stwin-init-keys-");
    const r = ran("node", [CLI, "init"], {
      cwd: d,
      encoding: "utf8",
      env: { ...process.env, STWIN_REPO: d, STWIN_KEY_HOME: keys },
    }, "stwin init");

    // `refused()` is the distinguishing assertion: it fails on a stack trace
    // (/SyntaxError/, /\n\s+at /) as loudly as it fails on exit 0. A bare
    // `assert.notEqual(r.status, 0)` passes for the unfixed code, because an
    // unhandled SyntaxError also exits nonzero — which is exactly the collapse
    // test/helpers/spawn.js was written about.
    refused(r, [/package\.json is present but is not valid JSON/, /stwin init/], "stwin init");
    assert.equal(r.status, EXIT_MANIFEST_UNREADABLE,
      `a refusal a script can act on: expected ${EXIT_MANIFEST_UNREADABLE}, got ${r.status}\n` +
      `${r.stdout}${r.stderr}`);
  });
});
