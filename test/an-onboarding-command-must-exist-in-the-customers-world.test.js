// A command an onboarding page hands the customer must exist on THEIR machine.
//
// Measured 2026-10-11. `src/pages/OnboardingSetup.jsx` (mintCli) put this in
// the box the customer copies, on the step whose job is keeping their Mac online:
//
//     # or: bash scripts/install-morning-watch-launchd.sh <your-repo-path>
//
// That script lives only at the root of the private workspace this product is
// built in. The customer has their own repository and the `morning` npm package,
// and the package does not publish a `scripts/` directory at all
// (morning/package.json "files": bin/, lib/, demo/, web/, vendor/,
// employees/agents/, employees/scripts/, NOTICE, plane.json, minus
// `!**/__pycache__` and `!**/*.pyc`). Every
// customer who picks that line gets `bash: scripts/...: No such file or
// directory` in them first hour, from the one step that exists to keep them
// worker on shift.
//
// The sibling test `a-command-we-hand-their-must-run-where-we-say.test.js` asks
// whether a printed script path resolves from the sessiontwin repo. That is the
// wrong world for an onboarding page: a path can resolve in OUR checkout and
// still not exist in theirs. This test asks the customer's question instead: is
// every `scripts/...` path an onboarding page hands their shipped inside the
// `morning` package the user installed? `morning watch install --repo <path>`
// (morning/bin/morning.js usage + `sub === "install"`) needs no path at all, so
// it satisfies this, and so would a script the package actually ships.
//
// Scope: every string literal and template literal in src/pages/*.jsx, with
// comments skipped and module specifiers (import/require) excluded.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { packageDir } from "../bin/packages.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PAGES = join(ROOT, "src/pages");
const MORNING = packageDir("morning", ROOT);
const MORNING_PKG = join(MORNING, "package.json");

/* What `npm install morning` puts on their disk, read from the package itself when
 * the sibling checkout is present. When it is not (a lone sessiontwin clone),
 * this pinned copy is used; the third test below compares the two whenever it
 * can. A stale pin can only make this check STRICTER, never looser: a directory
 * missing from the pin is a directory nothing may point into. Negations
 * (`!…`) are honoured by insideMorningPackage, so copying them in cannot
 * loosen it either. Re-pinned 2026-10-28 to morning/package.json `files`
 * exactly (it had kept the five-entry list after morning added
 * employees/agents/, employees/scripts/, NOTICE, plane.json and two
 * negations). */
const PINNED_MORNING_FILES = [
  "bin/",
  "lib/",
  "demo/",
  "web/",
  "vendor/",
  "employees/agents/",
  "employees/scripts/",
  "NOTICE",
  "plane.json",
  "!**/__pycache__",
  "!**/*.pyc",
];

function morningPublishedDirs() {
  if (!existsSync(MORNING_PKG)) return { dirs: PINNED_MORNING_FILES, source: "pinned" };
  const pkg = JSON.parse(readFileSync(MORNING_PKG, "utf8"));
  return { dirs: Array.isArray(pkg.files) ? pkg.files : [], source: "morning/package.json" };
}

/**
 * Every string and template literal in a JS/JSX source, with comments skipped.
 * A small scanner rather than one regex, so a `//` inside a string is not a
 * comment and a backtick nested in `${...}` does not end the outer template.
 * Quoted strings stop at a newline: an apostrophe in JSX text (`Don't`) then
 * costs at most the rest of its own line, never the rest of the file.
 * Each literal carries the code that precedes it, to recognise module specifiers.
 */
function stringLiterals(src) {
  const out = [];
  let i = 0;
  function code(stopAtBrace) {
    let depth = 0;
    while (i < src.length) {
      const c = src[i];
      const n = src[i + 1];
      if (c === "/" && n === "/") {
        while (i < src.length && src[i] !== "\n") i++;
      } else if (c === "/" && n === "*") {
        const end = src.indexOf("*/", i + 2);
        i = end === -1 ? src.length : end + 2;
      } else if (c === '"' || c === "'") {
        const start = i;
        i++;
        let s = "";
        while (i < src.length && src[i] !== c && src[i] !== "\n") {
          if (src[i] === "\\") { s += src[i + 1] ?? ""; i += 2; } else { s += src[i]; i++; }
        }
        i++;
        out.push({ text: s, before: src.slice(Math.max(0, start - 24), start) });
      } else if (c === "`") {
        const start = i;
        i++;
        let s = "";
        while (i < src.length && src[i] !== "`") {
          if (src[i] === "\\") { s += src[i + 1] ?? ""; i += 2; }
          else if (src[i] === "$" && src[i + 1] === "{") { i += 2; s += "${…}"; code(true); }
          else { s += src[i]; i++; }
        }
        i++;
        out.push({ text: s, before: src.slice(Math.max(0, start - 24), start) });
      } else if (c === "{") {
        depth++; i++;
      } else if (c === "}") {
        if (stopAtBrace && depth === 0) { i++; return; }
        depth--; i++;
      } else {
        i++;
      }
    }
  }
  code(false);
  return out;
}

const MODULE_SPECIFIER = /(?:\bfrom|\bimport\s*\(|\brequire\s*\()\s*$/;

/** Every `scripts/...` path a page hands the customer, as the user would type it. */
function handedScriptPaths(src) {
  const found = [];
  for (const lit of stringLiterals(src)) {
    if (MODULE_SPECIFIER.test(lit.before)) continue;
    for (const m of lit.text.matchAll(/(?:^|[^\w./-])((?:\.\/)?scripts\/[\w.\-/]+)/g)) {
      found.push({ path: normalize(m[1]), literal: lit.text });
    }
  }
  return found;
}

/**
 * A `files` negation (for example the two morning has: "!" + "**" + "/__pycache__"
 * and "!" + "**" + "/*.pyc") as a test on a relative path or any directory above
 * it. Only the glob forms npm `files` negations use here: a leading "**" + "/"
 * (any depth), `*` (within one segment) and `?`.
 */
function negationMatches(pattern, path) {
  const glob = pattern.slice(1).replace(/\/$/, "");
  const escape = (part) => part
    .replace(/[.+^$(){}|[\]\\]/g, "\\$&")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]");
  const re = new RegExp("^" + glob.split("**/").map(escape).join("(?:.*/)?") + "$");
  const parts = path.split("/");
  return parts.some((_, i) => re.test(parts.slice(0, i + 1).join("/")));
}

/** Do the package's `files` entries, negations included, publish `path`? Pattern only, no disk. */
function publishedByFiles(path, dirs) {
  const include = dirs.filter((d) => !d.startsWith("!"));
  const exclude = dirs.filter((d) => d.startsWith("!"));
  const published = include.some((d) => path === d.replace(/\/$/, "") || path.startsWith(d.endsWith("/") ? d : `${d}/`));
  return published && !exclude.some((d) => negationMatches(d, path));
}

/** Does `path` (relative, as the customer types it) name a file the morning package ships? */
function insideMorningPackage(path, dirs) {
  if (!publishedByFiles(path, dirs)) return false;
  return existsSync(MORNING) ? existsSync(join(MORNING, path)) : false;
}

describe("an onboarding command must exist in the customer's world", () => {
  test("every scripts/ path an onboarding page hands their ships in the morning package", () => {
    const { dirs, source } = morningPublishedDirs();
    const pages = readdirSync(PAGES).filter((f) => f.endsWith(".jsx"));
    assert.ok(pages.length > 0, "no pages found — the scan would pass by reading nothing");
    const outside = [];
    for (const f of pages) {
      for (const p of handedScriptPaths(readFileSync(join(PAGES, f), "utf8"))) {
        if (!insideMorningPackage(p.path, dirs)) outside.push(`${f}: ${p.path}`);
      }
    }
    assert.deepEqual(
      outside,
      [],
      `${outside.length} script path(s) handed to the customer are not shipped by the morning `
        + `package (published dirs per ${source}: ${dirs.join(", ")}): ${outside.join("; ")}. `
        + "The user has their own repository and `morning`, not our workspace, so the line ends in "
        + "'No such file or directory'. Hand them a first-party command instead, e.g. "
        + "`morning watch install --repo <your-repo-path>`.",
    );
  });

  test("the check can see the defect it exists to detect", () => {
    // Rule 13: a guard that cannot go red is not a guard. The exact line this
    // test was written against must be found and refused; the replacement must
    // not be found; comments, module specifiers and a JSX apostrophe must not
    // blind the scanner or invent a finding.
    const { dirs } = morningPublishedDirs();
    const planted = [
      "function f() {",
      "  // a comment naming scripts/not-handed.sh is not handed to anyone",
      "  import(\"../scripts/not-handed-either.js\");",
      "  const el = <p>Don't stop here</p>;",
      "  setCliCmd(",
      "    `morning link --token ${res.token} --workspace ${workspaceId}\\n`",
      "    + `# or: bash scripts/install-morning-watch-launchd.sh <your-repo-path>`,",
      "  );",
      "}",
    ].join("\n");
    const found = handedScriptPaths(planted);
    assert.deepEqual(found.map((p) => p.path), ["scripts/install-morning-watch-launchd.sh"]);
    assert.equal(insideMorningPackage(found[0].path, dirs), false, "the planted path must be refused");

    const nested = "const a = `x ${cond ? `bash scripts/inner.sh` : \"\"} y`;";
    assert.deepEqual(handedScriptPaths(nested).map((p) => p.path), ["scripts/inner.sh"],
      "a template nested inside ${...} must still be read");

    // A path inside a published directory but under one of the package's own
    // negations (`!**/__pycache__`, `!**/*.pyc`) is not shipped either: npm
    // leaves it out of the tarball. Asked of the pattern alone: through
    // insideMorningPackage the disk read would refuse these planted paths
    // anyway, and the negation handling could vanish unseen.
    const withNegations = ["lib/", "!**/__pycache__", "!**/*.pyc"];
    assert.equal(publishedByFiles("lib/__pycache__/x.cpython-312.pyc", withNegations), false,
      "a path under a negated __pycache__ must be refused");
    assert.equal(publishedByFiles("lib/deep/tool.pyc", withNegations), false,
      "a negated *.pyc must be refused");
    assert.equal(publishedByFiles("lib/deep/tool.py", withNegations), true,
      "a negation must not refuse what it does not name");
    assert.equal(publishedByFiles("scripts/tool.py", withNegations), false,
      "a path outside every published dir is refused");

    const fixed = "setCliCmd(`morning watch\\n# or: morning watch install --repo <your-repo-path>`);";
    assert.deepEqual(handedScriptPaths(fixed), [], "a first-party command names no script path");
  });

  test("the pinned copy of the morning package's published dirs matches the package", (t) => {
    if (!existsSync(MORNING_PKG)) {
      t.skip("NOT_MEASURED: no sibling morning/ checkout to compare the pin against");
      return;
    }
    const live = JSON.parse(readFileSync(MORNING_PKG, "utf8")).files;
    assert.deepEqual(PINNED_MORNING_FILES, live,
      "morning/package.json \"files\" changed; update PINNED_MORNING_FILES so a lone clone checks the same world");
  });
});
