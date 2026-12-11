/**
 * THE PLANE COULD NOT SAY WHAT COMMIT IT WAS.
 *
 * On 2026-09-04 the only way to establish what production was running was to
 * probe `workspace` with guessed action names and read the difference between
 * `400 unknown action` and `403 service token cannot X` as an instrument. That
 * instrument works only when the interesting change adds a new action name. It
 * could not answer whether a given security fix was deployed.
 *
 * `health` now carries a build marker. The danger a build marker introduces is
 * worse than the gap it closes: a marker that is ABSENT but reads as PRESENT
 * sends an investigator down a confident wrong path, and §38 No Fiction calls a
 * fabricated status string a defect. So this file spends most of its assertions
 * on the absent case, not the present one.
 *
 * It is a two-directional pin:
 *
 *   · the stamp checked into the repository must be EMPTY. A commit cannot
 *     contain its own hash, so any SHA committed there is the hash of an
 *     earlier commit — a lie from the next commit onward. If someone commits a
 *     stamped build-stamp.ts, this goes red.
 *   · the absent form must be `commit: null` with `absent_because` naming the
 *     kind of absence. If the absent branch ever starts returning a string in
 *     the commit slot — "unknown", "dev", a timestamp, the malformed literal
 *     itself — this goes red.
 *
 * The whitespace-only stamp, the SHA length boundaries, the
 * both-halves-broken precedence, and the stamped/commit consistency
 * invariant below were added on review of an earlier draft of this file,
 * against cases that draft did not cover.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const STAMP_TS = join(ROOT, "functions/_shared/build-stamp.ts");
const HEALTH_TS = join(ROOT, "functions/health/index.ts");

const stampSrc = readFileSync(STAMP_TS, "utf8");
const healthSrc = readFileSync(HEALTH_TS, "utf8");
const { readBuildStamp, buildMarker, RAW_STAMP } = await import(pathToFileURL(STAMP_TS).href);

const SHORT_SHA = /^[0-9a-f]{7,40}$/;
const KEYS = ["absent_because", "built_at", "commit", "stamped"];

/**
 * Every `json({ ... })` call in `health/index.ts`, brace-balanced so the
 * nested `db: { ... }` object does not fool a naive regex about where the
 * response arm ends. Returns the literal text between (and including) the
 * outer braces, so a field check against it means "this key is on the
 * top-level response object", not "this word occurs somewhere in the file".
 */
function jsonCallBlocks(src) {
  const blocks = [];
  const re = /json\(\{/g;
  let m;
  while ((m = re.exec(src))) {
    const start = m.index + m[0].length - 1; // index of the opening '{'
    let depth = 0;
    let i = start;
    for (; i < src.length; i++) {
      if (src[i] === "{") depth++;
      else if (src[i] === "}") {
        depth--;
        if (depth === 0) { i++; break; }
      }
    }
    blocks.push(src.slice(start, i));
  }
  return blocks;
}

describe("health carries a build marker at all", () => {
  it("imports the stamp and puts `build` on every response arm", () => {
    assert.match(healthSrc, /import \{ buildMarker \} from "\.\.\/_shared\/build-stamp\.ts"/);
    const blocks = jsonCallBlocks(healthSrc);
    assert.equal(blocks.length, 3, "health should still have three response arms");
    blocks.forEach((block, i) => {
      assert.match(
        block, /\bbuild\s*[,:]/,
        `response arm ${i + 1} of 3 has no \`build\` field on the top-level `
        + "response object — the arm reached after a failure is exactly the "
        + "one where knowing what commit is running matters most",
      );
    });
  });

  it("the marker has exactly the four fields, and no branch, path or dirty list", () => {
    const m = readBuildStamp("a1b2c3d", "2026-09-04T21:00:00Z");
    assert.deepEqual(Object.keys(m).sort(), KEYS);
    const leaky = /branch|ref|path|dirty|author|remote|origin/i;
    for (const [k, v] of Object.entries(m)) {
      assert.ok(!leaky.test(k), `field ${k} leaks more than a SHA and an instant`);
      if (typeof v === "string") assert.ok(!v.includes("/"), `field ${k} carries a path`);
    }
  });
});

describe("an unstamped build says so, and is not given a value", () => {
  it("the checked-in stamp is empty — a committed SHA is a lie by construction", () => {
    assert.equal(RAW_STAMP.commit, "", "build-stamp.ts was committed with a SHA in it");
    assert.equal(RAW_STAMP.at, "", "build-stamp.ts was committed with a build time in it");
  });

  it("so the marker AT HEAD is explicitly absent, not a default", () => {
    const m = buildMarker();
    assert.equal(m.commit, null);
    assert.equal(m.built_at, null);
    assert.equal(m.stamped, false);
    assert.equal(m.absent_because, "never_stamped");
  });

  it("absent is null — never 'unknown', never a placeholder string", () => {
    const m = readBuildStamp("", "");
    assert.equal(m.commit, null, "the commit slot must be null, not a stand-in string");
    assert.equal(typeof m.commit, "object", "a string in the commit slot reads as a value");
    assert.equal(m.absent_because, "never_stamped");
  });

  it("a build time alone never becomes the commit", () => {
    const m = readBuildStamp("", "2026-09-04T21:00:00Z");
    assert.equal(m.commit, null, "a timestamp was promoted into the commit slot");
    assert.equal(m.stamped, false);
    assert.equal(m.absent_because, "never_stamped");
  });

  it("a whitespace-only stamp is absent, not a hidden non-empty value", () => {
    // trim()-then-empty must land in the SAME bucket as never having stamped
    // at all — a mutation that special-cases whitespace as "malformed" would
    // send an investigator hunting for a corrupt SHA that was never written.
    const m = readBuildStamp("   ", "2026-09-04T21:00:00Z");
    assert.equal(m.commit, null, "whitespace reached a caller as though it were a commit");
    assert.equal(m.stamped, false);
    assert.equal(
      m.absent_because, "never_stamped",
      "whitespace-only is indistinguishable from never having stamped",
    );
  });

  it("a stamp that is not a SHA is absent, not passed through", () => {
    for (const bad of ["unknown", "HEAD", "main", "dev", "not-a-sha", "abc", "A1B2C3D", "0123456-dirty"]) {
      const m = readBuildStamp(bad, "2026-09-04T21:00:00Z");
      assert.equal(m.commit, null, `"${bad}" reached a caller as though it were a commit`);
      assert.equal(m.stamped, false, `"${bad}" reported itself as stamped`);
      assert.equal(m.absent_because, "malformed_commit");
    }
  });

  it("a SHA shorter than 7 or longer than 40 hex chars is malformed, not truncated or padded", () => {
    for (const bad of ["abc123", "f".repeat(41)]) {
      const m = readBuildStamp(bad, "2026-09-04T21:00:00Z");
      assert.equal(
        m.commit, null,
        `a ${bad.length}-char hex string reached a caller as a commit — the `
        + "length bound is `git rev-parse --short..full HEAD`'s actual range, not decoration",
      );
      assert.equal(m.absent_because, "malformed_commit");
    }
  });

  it("when both halves are broken, the reason names the commit — the time question is moot without it", () => {
    const m = readBuildStamp("not-a-sha", "not-a-time");
    assert.equal(m.commit, null);
    assert.equal(m.built_at, null);
    assert.equal(m.stamped, false);
    assert.equal(
      m.absent_because, "malformed_commit",
      "reporting malformed_build_time here would send an investigator to fix "
      + "the wrong half first",
    );
  });

  it("nothing in the module holds a fallback value to reach for", () => {
    const literals = [...stampSrc.matchAll(/"([^"\n]*)"/g)].map((m) => m[1]);
    for (const bad of ["unknown", "UNKNOWN", "dev", "local", "n/a", "none", "-"]) {
      assert.ok(
        !literals.includes(bad),
        `the module carries the literal "${bad}" — a plausible-looking default is `
        + "exactly the fiction this marker must not commit",
      );
    }
    assert.ok(!/\?\?\s*"/.test(stampSrc), "a `?? \"...\"` fallback fills an absent field with prose");
  });
});

describe("stamped and commit never disagree", () => {
  it("stamped is true if and only if commit is non-null — never once separately", () => {
    // An internally inconsistent marker (stamped:true, commit:null, or the
    // reverse) is worse than an absent one: it tells a caller to trust
    // `stamped` and a caller to trust `commit` two different things.
    const cases = [
      ["", ""],
      ["   ", "2026-09-04T21:00:00Z"],
      ["not-a-sha", "2026-09-04T21:00:00Z"],
      ["A1B2C3D", "2026-09-04T21:00:00Z"],
      ["abc123", "2026-09-04T21:00:00Z"],
      ["f".repeat(41), "2026-09-04T21:00:00Z"],
      ["a1b2c3d", "yesterday"],
      ["a1b2c3d", "2026-09-04T21:00:00Z"],
      ["0".repeat(40), "2026-09-04T21:14:07.123Z"],
    ];
    for (const [c, a] of cases) {
      const m = readBuildStamp(c, a);
      assert.equal(
        m.stamped, m.commit !== null,
        `readBuildStamp(${JSON.stringify(c)}, ${JSON.stringify(a)}) reports `
        + `stamped:${m.stamped} with commit:${JSON.stringify(m.commit)}`,
      );
      if (!m.stamped) {
        assert.ok(m.absent_because, "an unstamped marker with no named reason names nothing");
      } else {
        assert.equal(
          m.absent_because, m.built_at === null ? "malformed_build_time" : null,
          "a stamped marker's absent_because must track built_at exactly, or not at all",
        );
      }
    }
  });
});

describe("a stamped build reports a plausible short SHA", () => {
  it("takes the SHA and the instant verbatim and claims stamped", () => {
    const m = readBuildStamp("299ceee", "2026-09-04T21:14:07Z");
    assert.equal(m.commit, "299ceee");
    assert.match(m.commit, SHORT_SHA);
    assert.equal(m.built_at, "2026-09-04T21:14:07Z");
    assert.equal(m.stamped, true);
    assert.equal(m.absent_because, null, "nothing is absent, so nothing may be named absent");
  });

  it("a valid SHA with a broken build time keeps the SHA and names the missing half", () => {
    const m = readBuildStamp("a1b2c3d", "yesterday");
    assert.equal(m.commit, "a1b2c3d");
    assert.equal(m.built_at, null, "an unparseable build time must not be echoed");
    assert.equal(m.stamped, true);
    assert.equal(m.absent_because, "malformed_build_time");
  });

  it("accepts what `git rev-parse --short HEAD` actually emits, 7 through 40", () => {
    for (const sha of ["a1b2c3d", "a1b2c3d4", "0".repeat(40), "9f0b8d7ab12"]) {
      const m = readBuildStamp(sha, "2026-09-04T21:14:07.123Z");
      assert.equal(m.commit, sha);
      assert.equal(m.stamped, true);
    }
  });

  it("the build-time rewrite still has the anchors it binds to", () => {
    assert.match(stampSrc, /^const STAMPED_COMMIT = "[^"]*";$/m);
    assert.match(stampSrc, /^const STAMPED_AT = "[^"]*";$/m);
  });
});
