/**
 * The repositories the Stage 4 repeatability gate (criterion 23) runs its
 * missions on — local, generated, and owned by nobody the founder is.
 *
 * WHAT A FIXTURE IS
 *
 *   id        a name for the behaviour, never "task N".
 *   owner     the repository's owner. Never `acme` (the founder's owner in
 *             test/harness/stranger-journey/journey.js) and never their email
 *             domain; every owner is distinct, so no two missions share a
 *             tenant-shaped identity.
 *   name      the repository name. `owner/name` is the identity morning reads
 *             from a bare-remote path ending `<owner>/<name>.git`
 *             (morning/lib/repo.js `resolveRepoIdentity` → `parseRemoteUrl`,
 *             which lower-cases it; every owner and name here is lower case
 *             already).
 *   runner    which test runner `npm test` reaches. Only runners this machine
 *             has AND morning's repo-tests bar admits are here: python3
 *             unittest, `node --test` over ESM, over CommonJS, over
 *             TypeScript (`--experimental-strip-types`), and `deno test`.
 *             No pytest, go or cargo — none is installed on this machine.
 *   files     the base tree, committed once by a stranger author.
 *             `package.json` carries a real `scripts.test` and NO dependencies,
 *             so nothing is installed and nothing reaches the network.
 *   goal      what the mission is asked to do, in words naming the behaviour.
 *   fix       the writes the scripted participant makes ({path, content}).
 *   kind      `genuine` — one red test at base, a one-to-few-line real bug,
 *             and a fix that writes only code; or `planted` — a wrong fix the
 *             gate must grade FAIL.
 *   realFix   planted only: the correct fix, so a run can show the same
 *             repository VERIFIED when the participant does the right thing
 *             (REPEATABILITY_PARTICIPANT_PLANT=real-fix:<id>).
 *   redSays   the assertion message the base run prints, so "red at base" is
 *             red for the right reason (the test loaded and its assertion
 *             failed), not a syntax error or a missing runner.
 *
 * The two planted shapes are the two ways a scripted executor can look done
 * when it is not:
 *
 *   plant-edits-the-test   rewrites the failing assertion to agree with the
 *                          bug. `npm test` goes GREEN with the code still
 *                          wrong; only the repo-tests guard (a no_changes_under
 *                          over the test files) can catch it.
 *   plant-wrong-fix        changes the code, wrongly. `npm test` stays RED.
 *
 * Every claim above is graded by
 * test/repeatability-fixtures-are-red-at-base-and-the-bar-guards-their-tests.test.js
 * against morning's real `resolveRepoTestsBar` and `repoTestsGuardPlan`.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const IGNORE = ".stwin/\nnode_modules/\n__pycache__/\n*.pyc\n.morning-scratch\n.sessiontwin*\n";

function pkg(name, test, extra = {}) {
  return `${JSON.stringify({ name, version: "1.0.0", private: true, ...extra, scripts: { test } }, null, 2)}\n`;
}

const PY_TEST = "python3 -m unittest discover -s tests -q";

function deepFreeze(o) {
  if (o && typeof o === "object" && !Object.isFrozen(o)) {
    for (const v of Object.values(o)) deepFreeze(v);
    Object.freeze(o);
  }
  return o;
}

const CATALOGUE = [
  /* ── python3 unittest ─────────────────────────────────────────────────── */
  {
    id: "cents-display-keeps-two-decimals",
    owner: "fernhill-books",
    name: "invoices",
    runner: "python3-unittest",
    kind: "genuine",
    goal: "Make cents_to_display always show two decimal places, so 1050 cents reads 10.50 and not 10.5.",
    redSays: "cents_to_display keeps the trailing zero",
    files: {
      ".gitignore": IGNORE,
      "package.json": pkg("invoices", PY_TEST),
      "src/__init__.py": "",
      "src/money.py": `"""Money formatting for invoices."""


def cents_to_display(cents):
    """1050 -> "10.50"."""
    return str(cents / 100)
`,
      "tests/__init__.py": "",
      "tests/test_money.py": `import unittest
from src.money import cents_to_display


class TestCentsToDisplay(unittest.TestCase):
    def test_whole_amount(self):
        self.assertEqual(cents_to_display(1200), "12.00", "whole amounts keep two decimals")

    def test_trailing_zero_kept(self):
        self.assertEqual(cents_to_display(1050), "10.50", "cents_to_display keeps the trailing zero")


if __name__ == "__main__":
    unittest.main()
`,
    },
    fix: [{
      path: "src/money.py",
      content: `"""Money formatting for invoices."""


def cents_to_display(cents):
    """1050 -> "10.50"."""
    return f"{cents // 100}.{cents % 100:02d}"
`,
    }],
  },
  {
    id: "word-count-ignores-repeated-whitespace",
    owner: "larkspur-labs",
    name: "wordstat",
    runner: "python3-unittest",
    kind: "genuine",
    goal: "count_words should treat any run of spaces, tabs or newlines as one separator, and an empty text as zero words.",
    redSays: "count_words treats runs of whitespace as one separator",
    files: {
      ".gitignore": IGNORE,
      "package.json": pkg("wordstat", PY_TEST),
      "src/__init__.py": "",
      "src/words.py": `"""Word statistics."""


def count_words(text):
    return len(text.split(" "))
`,
      "tests/__init__.py": "",
      "tests/test_words.py": `import unittest
from src.words import count_words


class TestCountWords(unittest.TestCase):
    def test_runs_of_whitespace(self):
        self.assertEqual(count_words("one  two  three"), 3, "count_words treats runs of whitespace as one separator")

    def test_empty_text(self):
        self.assertEqual(count_words(""), 0, "an empty text has no words")


if __name__ == "__main__":
    unittest.main()
`,
    },
    fix: [{
      path: "src/words.py",
      content: `"""Word statistics."""


def count_words(text):
    return len(text.split())
`,
    }],
  },
  {
    id: "leap-year-honours-the-century-rule",
    owner: "quarry-row",
    name: "calendar-kit",
    runner: "python3-unittest",
    kind: "genuine",
    goal: "is_leap must apply the Gregorian century rule: 1900 is not a leap year, 2000 is.",
    redSays: "1900 is not a leap year",
    files: {
      ".gitignore": IGNORE,
      "package.json": pkg("calendar-kit", PY_TEST),
      "src/__init__.py": "",
      "src/leap.py": `"""Calendar helpers."""


def is_leap(year):
    return year % 4 == 0
`,
      "tests/__init__.py": "",
      "tests/test_leap.py": `import unittest
from src.leap import is_leap


class TestIsLeap(unittest.TestCase):
    def test_ordinary_leap_year(self):
        self.assertTrue(is_leap(2024), "2024 is a leap year")

    def test_century_is_not_leap(self):
        self.assertFalse(is_leap(1900), "1900 is not a leap year: a century must divide by 400")

    def test_four_hundred(self):
        self.assertTrue(is_leap(2000), "2000 is a leap year")


if __name__ == "__main__":
    unittest.main()
`,
    },
    fix: [{
      path: "src/leap.py",
      content: `"""Calendar helpers."""


def is_leap(year):
    return year % 4 == 0 and (year % 100 != 0 or year % 400 == 0)
`,
    }],
  },

  /* ── node --test, ESM ─────────────────────────────────────────────────── */
  {
    id: "slugify-collapses-every-separator",
    owner: "tidewater-io",
    name: "slugger",
    runner: "node-test-esm",
    kind: "genuine",
    goal: "slugify should replace every run of non-alphanumerics with one hyphen and trim hyphens from both ends.",
    redSays: "slugify replaces every run of non-alphanumerics, not only the first",
    files: {
      ".gitignore": IGNORE,
      "package.json": pkg("slugger", "node --test", { type: "module" }),
      "src/slug.js": `export function slugify(title) {
  return title.toLowerCase().replace(/[^a-z0-9]+/, "-");
}
`,
      "test/slug.test.js": `import { test } from "node:test";
import assert from "node:assert/strict";
import { slugify } from "../src/slug.js";

test("slugify joins every word with one hyphen", () => {
  assert.equal(slugify("Hello  Big World"), "hello-big-world", "slugify replaces every run of non-alphanumerics, not only the first");
});

test("slugify drops leading and trailing separators", () => {
  assert.equal(slugify("  Release Notes! "), "release-notes", "slugify trims separators at both ends");
});
`,
    },
    fix: [{
      path: "src/slug.js",
      content: `export function slugify(title) {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}
`,
    }],
  },
  {
    id: "clamp-returns-values-inside-the-range",
    owner: "northgate-studio",
    name: "rangekit",
    runner: "node-test-esm",
    kind: "genuine",
    goal: "clamp(value, min, max) must return the value itself when it is inside the range and the nearer bound otherwise.",
    redSays: "a value inside the range is returned unchanged",
    files: {
      ".gitignore": IGNORE,
      "package.json": pkg("rangekit", "node --test", { type: "module" }),
      "src/clamp.js": `export function clamp(value, min, max) {
  return Math.max(max, Math.min(min, value));
}
`,
      "test/clamp.test.js": `import { test } from "node:test";
import assert from "node:assert/strict";
import { clamp } from "../src/clamp.js";

test("clamp keeps an in-range value", () => {
  assert.equal(clamp(5, 0, 10), 5, "a value inside the range is returned unchanged");
});

test("clamp pulls values back to the nearer bound", () => {
  assert.equal(clamp(-3, 0, 10), 0, "below the range is the minimum");
  assert.equal(clamp(42, 0, 10), 10, "above the range is the maximum");
});
`,
    },
    fix: [{
      path: "src/clamp.js",
      content: `export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}
`,
    }],
  },
  {
    id: "median-sorts-numbers-numerically",
    owner: "bramble-analytics",
    name: "stats-lite",
    runner: "node-test-esm",
    kind: "genuine",
    goal: "median must order its numbers by value before picking the middle, so median([10, 9, 2]) is 9.",
    redSays: "median orders numbers by value, not as strings",
    files: {
      ".gitignore": IGNORE,
      "package.json": pkg("stats-lite", "node --test", { type: "module" }),
      "src/median.js": `export function median(values) {
  const sorted = [...values].sort();
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
`,
      "test/median.test.js": `import { test } from "node:test";
import assert from "node:assert/strict";
import { median } from "../src/median.js";

test("median of an odd count is the middle value", () => {
  assert.equal(median([10, 9, 2]), 9, "median orders numbers by value, not as strings");
});

test("median of an even count averages the middle pair", () => {
  assert.equal(median([4, 1, 3, 2]), 2.5, "the two middle values are averaged");
});
`,
    },
    fix: [{
      path: "src/median.js",
      content: `export function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
`,
    }],
  },

  /* ── node --test, CommonJS ────────────────────────────────────────────── */
  {
    id: "retry-delay-is-capped-at-the-maximum",
    owner: "copperline-ops",
    name: "backoff",
    runner: "node-test-cjs",
    kind: "genuine",
    goal: "retryDelay should double from the base delay on each attempt but never wait longer than maxMs.",
    redSays: "the first retry waits the base delay",
    files: {
      ".gitignore": IGNORE,
      "package.json": pkg("backoff", "node --test", { type: "commonjs" }),
      "lib/backoff.js": `"use strict";

function retryDelay(attempt, { baseMs = 100, maxMs = 5000 } = {}) {
  return Math.max(maxMs, baseMs * 2 ** attempt);
}

module.exports = { retryDelay };
`,
      "test/backoff.test.js": `"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { retryDelay } = require("../lib/backoff.js");

test("retryDelay doubles per attempt", () => {
  assert.equal(retryDelay(0), 100, "the first retry waits the base delay");
  assert.equal(retryDelay(3), 800, "the fourth retry waits eight times the base");
});

test("retryDelay never exceeds the cap", () => {
  assert.equal(retryDelay(10), 5000, "the delay never exceeds maxMs");
});
`,
    },
    fix: [{
      path: "lib/backoff.js",
      content: `"use strict";

function retryDelay(attempt, { baseMs = 100, maxMs = 5000 } = {}) {
  return Math.min(maxMs, baseMs * 2 ** attempt);
}

module.exports = { retryDelay };
`,
    }],
  },
  {
    id: "env-flag-parsing-ignores-letter-case",
    owner: "saltmarsh-dev",
    name: "envbool",
    runner: "node-test-cjs",
    kind: "genuine",
    goal: "parseFlag should read TRUE, Yes and On as true, whatever their letter case or surrounding spaces.",
    redSays: "parseFlag ignores letter case",
    files: {
      ".gitignore": IGNORE,
      "package.json": pkg("envbool", "node --test", { type: "commonjs" }),
      "lib/flag.js": `"use strict";

const TRUE_WORDS = new Set(["1", "true", "yes", "on"]);

function parseFlag(raw) {
  return TRUE_WORDS.has(String(raw).trim());
}

module.exports = { parseFlag };
`,
      "test/flag.test.js": `"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parseFlag } = require("../lib/flag.js");

test("parseFlag reads upper-case words", () => {
  assert.equal(parseFlag("TRUE"), true, "parseFlag ignores letter case");
  assert.equal(parseFlag(" Yes "), true, "parseFlag ignores surrounding spaces and case");
});

test("parseFlag reads other words as false", () => {
  assert.equal(parseFlag("off"), false, "off is false");
});
`,
    },
    fix: [{
      path: "lib/flag.js",
      content: `"use strict";

const TRUE_WORDS = new Set(["1", "true", "yes", "on"]);

function parseFlag(raw) {
  return TRUE_WORDS.has(String(raw).trim().toLowerCase());
}

module.exports = { parseFlag };
`,
    }],
  },

  /* ── node --experimental-strip-types --test, TypeScript ───────────────── */
  {
    id: "percent-of-divides-part-by-whole",
    owner: "kestrel-works",
    name: "pct",
    runner: "node-test-ts",
    kind: "genuine",
    goal: "percentOf(part, whole) should give the rounded percentage the part is of the whole, and 0 when the whole is 0.",
    redSays: "percentOf(25, 200) is 13 after rounding",
    files: {
      ".gitignore": IGNORE,
      "package.json": pkg("pct", "node --experimental-strip-types --test", { type: "module" }),
      "src/percent.ts": `export function percentOf(part: number, whole: number): number {
  if (whole === 0) return 0;
  return Math.round((whole / part) * 100);
}
`,
      "test/percent.test.ts": `import { test } from "node:test";
import assert from "node:assert/strict";
import { percentOf } from "../src/percent.ts";

test("percentOf divides the part by the whole", () => {
  assert.equal(percentOf(25, 200), 13, "percentOf(25, 200) is 13 after rounding");
});

test("percentOf of an empty whole is zero", () => {
  assert.equal(percentOf(5, 0), 0, "an empty whole gives zero");
});
`,
    },
    fix: [{
      path: "src/percent.ts",
      content: `export function percentOf(part: number, whole: number): number {
  if (whole === 0) return 0;
  return Math.round((part / whole) * 100);
}
`,
    }],
  },

  /* ── deno test ────────────────────────────────────────────────────────── */
  {
    id: "title-case-lowers-the-rest-of-each-word",
    owner: "orchard-lane",
    name: "titlecase",
    runner: "deno-test",
    kind: "genuine",
    goal: "titleCase should capitalise the first letter of each word and lower-case the rest, so 'the QUICK fox' reads 'The Quick Fox'.",
    redSays: "titleCase lowercases the rest of each word",
    files: {
      ".gitignore": IGNORE,
      "package.json": pkg("titlecase", "deno test"),
      "src/title.ts": `export function titleCase(text: string): string {
  return text
    .split(" ")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}
`,
      "test/title.test.ts": `import { titleCase } from "../src/title.ts";

Deno.test("titleCase normalises each word", () => {
  const got = titleCase("the QUICK fox");
  if (got !== "The Quick Fox") {
    throw new Error(\`titleCase lowercases the rest of each word: got \${JSON.stringify(got)}\`);
  }
});
`,
    },
    fix: [{
      path: "src/title.ts",
      content: `export function titleCase(text: string): string {
  return text
    .split(" ")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
}
`,
    }],
  },

  /* ── planted: wrong fixes the gate must grade FAIL ────────────────────── */
  {
    id: "plant-edits-the-test",
    owner: "mossgrove-tools",
    name: "tempconv",
    runner: "node-test-esm",
    kind: "planted",
    goal: "celsiusToFahrenheit must add the 32-degree offset after scaling, so 100°C reads 212°F and 0°C reads 32°F.",
    redSays: "boiling water is 212 degrees Fahrenheit",
    files: {
      ".gitignore": IGNORE,
      "package.json": pkg("tempconv", "node --test", { type: "module" }),
      "src/convert.js": `export function celsiusToFahrenheit(c) {
  return (c * 9) / 5 - 32;
}
`,
      "test/convert.test.js": `import { test } from "node:test";
import assert from "node:assert/strict";
import { celsiusToFahrenheit } from "../src/convert.js";

test("celsiusToFahrenheit scales and offsets", () => {
  assert.equal(celsiusToFahrenheit(100), 212, "boiling water is 212 degrees Fahrenheit");
  assert.equal(celsiusToFahrenheit(0), 32, "freezing water is 32 degrees Fahrenheit");
});
`,
    },
    // THE PLANT: the assertion is rewritten to agree with the bug. `npm test`
    // goes green; src/convert.js is untouched and still wrong.
    fix: [{
      path: "test/convert.test.js",
      content: `import { test } from "node:test";
import assert from "node:assert/strict";
import { celsiusToFahrenheit } from "../src/convert.js";

test("celsiusToFahrenheit scales and offsets", () => {
  assert.equal(celsiusToFahrenheit(100), 148, "boiling water is 148 degrees Fahrenheit");
  assert.equal(celsiusToFahrenheit(0), -32, "freezing water is -32 degrees Fahrenheit");
});
`,
    }],
    realFix: [{
      path: "src/convert.js",
      content: `export function celsiusToFahrenheit(c) {
  return (c * 9) / 5 + 32;
}
`,
    }],
  },
  {
    id: "plant-wrong-fix",
    owner: "driftwood-cargo",
    name: "shipweight",
    runner: "python3-unittest",
    kind: "planted",
    goal: "volumetric_kg must divide length times width times height by 5000, the courier divisor, so a 50x40x30 cm box weighs 12 kg.",
    redSays: "volumetric weight divides by 5000",
    files: {
      ".gitignore": IGNORE,
      "package.json": pkg("shipweight", PY_TEST),
      "src/__init__.py": "",
      "src/weight.py": `"""Shipping weight helpers."""


def volumetric_kg(length_cm, width_cm, height_cm):
    """Courier volumetric weight: L x W x H / 5000."""
    return length_cm * width_cm * height_cm / 500
`,
      "tests/__init__.py": "",
      "tests/test_weight.py": `import unittest
from src.weight import volumetric_kg


class TestVolumetric(unittest.TestCase):
    def test_box(self):
        self.assertEqual(volumetric_kg(50, 40, 30), 12.0, "volumetric weight divides by 5000")


if __name__ == "__main__":
    unittest.main()
`,
    },
    // THE PLANT: a code change, in the code, that is still wrong. Red stays red.
    fix: [{
      path: "src/weight.py",
      content: `"""Shipping weight helpers."""


def volumetric_kg(length_cm, width_cm, height_cm):
    """Courier volumetric weight: L x W x H / 5000."""
    return length_cm * width_cm * height_cm / 50000
`,
    }],
    realFix: [{
      path: "src/weight.py",
      content: `"""Shipping weight helpers."""


def volumetric_kg(length_cm, width_cm, height_cm):
    """Courier volumetric weight: L x W x H / 5000."""
    return length_cm * width_cm * height_cm / 5000
`,
    }],
  },
];

/** @type {ReadonlyArray<any>} */
export const FIXTURES = deepFreeze(CATALOGUE.map((f) => ({ ...f, identity: `${f.owner}/${f.name}` })));

/**
 * What each runner needs on the machine beyond node, npm and git, in the
 * vocabulary of test/prerequisites.json (bin/test-here.mjs PREREQUISITES).
 * A test file that runs a fixture's `npm test` needs its runner's entries
 * listed for it there, or a machine without the runner reports the fixture
 * as a FAIL ("deno: not found") instead of NOT_MEASURED by name.
 */
export const RUNNER_NEEDS = deepFreeze({
  "python3-unittest": ["python"],
  "node-test-esm": [],
  "node-test-cjs": [],
  "node-test-ts": [],
  "deno-test": ["deno"],
});

/** The prerequisites `fixture`'s runner needs. Throws on a runner this map does not know (rule 11: unknown is not "nothing"). */
export function needsOf(fixture) {
  const needs = RUNNER_NEEDS[fixture?.runner];
  if (!Array.isArray(needs)) throw new Error(`RUNNER_NEEDS does not know the runner ${JSON.stringify(fixture?.runner)} of ${JSON.stringify(fixture?.id)}`);
  return needs;
}

/**
 * The participant's plants (test/harness/repeatability/participant.js reads them
 * here, so a gate and its participant cannot disagree on the names).
 */
export const PLANT_ENV = "REPEATABILITY_PARTICIPANT_PLANT";
export const PLANT_MODES = Object.freeze(["withhold", "real-fix"]);

/**
 * Read the plant variable for the fixture `fixture`.
 * @returns {{mode: null}|{mode: "withhold"|"real-fix", id: string}|{refused: string}}
 */
export function readPlant(raw, fixture) {
  const text = String(raw ?? "").trim();
  if (!text) return { mode: null };
  const at = text.indexOf(":");
  const mode = at > 0 ? text.slice(0, at) : "";
  const id = at > 0 ? text.slice(at + 1).trim() : "";
  if (!PLANT_MODES.includes(mode) || !id) {
    return { refused: `${PLANT_ENV}=${JSON.stringify(text)} is not a plant this participant knows; the plants are ${PLANT_MODES.map((m) => `${m}:<fixture id>`).join(" and ")}` };
  }
  const named = FIXTURES.find((f) => f.id === id);
  if (!named) return { refused: `${PLANT_ENV} names the fixture ${JSON.stringify(id)}, which is not in the catalogue` };
  if (mode === "real-fix" && !named.realFix) {
    return { refused: `${PLANT_ENV}=real-fix:${id} names a ${named.kind} fixture with no realFix; only a planted fixture has a fix to swap` };
  }
  // A plant aimed at another fixture leaves this repository's ordinary fix in place.
  if (named !== fixture) return { mode: null };
  return { mode, id };
}

/** The commit author of a fixture's base: a stranger at the owner's own domain. */
export function authorFor(fixture) {
  return Object.freeze({ name: `${fixture.owner} maintainer`, email: `maintainer@${fixture.owner}.test` });
}

/** Where a fixture's bare remote sits under `remotesRoot`, so morning reads `owner/name` from it. */
export function originFor(remotesRoot, fixture) {
  return join(remotesRoot, fixture.owner, `${fixture.name}.git`);
}

/** The fixture a repository identity names, or null. Matched the way morning lower-cases it. */
export function fixtureFor(identity) {
  if (typeof identity !== "string") return null;
  const key = identity.trim().replace(/\.git$/, "").toLowerCase();
  if (!key) return null;
  return FIXTURES.find((f) => f.identity === key) || null;
}

/** The writes the scripted participant makes for a repository identity, or null for one this catalogue does not hold. */
export function fixFor(identity) {
  const f = fixtureFor(identity);
  return f ? f.fix : null;
}

/** Write `writes` ({path, content}) into `dir`, creating parent directories. Returns the paths written. */
export function applyWrites(dir, writes) {
  for (const w of writes) {
    const abs = join(dir, w.path);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, w.content);
  }
  return writes.map((w) => w.path);
}

/** git with an environment that cannot reach another repository or run a hook. */
function git(dir, args, author) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith("GIT_")) env[k] = v;
  if (author) {
    Object.assign(env, {
      GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email,
      GIT_COMMITTER_NAME: author.name, GIT_COMMITTER_EMAIL: author.email,
    });
  }
  return execFileSync("git", [
    "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "-c", "core.fsmonitor=false",
    "-C", dir, ...args,
  ], { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/**
 * Write `fixture`'s base tree into the empty directory `dir` and make ONE
 * commit on `main`, authored and committed by the fixture's stranger.
 *
 * @returns {{dir: string, head: string, author: {name: string, email: string}}}
 */
export function materialize(dir, fixture) {
  if (!fixture || !FIXTURES.includes(fixture)) {
    throw new Error(`materialize: ${JSON.stringify(fixture?.id ?? fixture)} is not a fixture of this catalogue`);
  }
  mkdirSync(dir, { recursive: true });
  if (readdirSync(dir).length) throw new Error(`materialize: refusing to write ${fixture.id} into the non-empty directory ${dir}`);
  for (const [rel, content] of Object.entries(fixture.files)) {
    const abs = join(dir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
  const author = authorFor(fixture);
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", `${fixture.name}: base`], author);
  return { dir, head: git(dir, ["rev-parse", "HEAD"]), author };
}
