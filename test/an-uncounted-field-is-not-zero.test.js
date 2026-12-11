/**
 * SECTION D1 — AN UNCOUNTED FIELD IS NOT ZERO. THE-COMPANY.md §38 (No Fiction).
 *
 * DecisionsView rendered `Missions spawned {d.evidence?.missions_spawned ?? 0}`.
 * That `?? 0` is a confident number printed for a field the payload never
 * carried — the exact pattern DailyBriefView.jsx writes a comment condemning
 * two files over: "a degraded payload is UNKNOWN, never an all-clear."
 *
 * An objective that spawned nothing and an objective nobody counted read
 * identically on that row, and only one of them is a reason to worry about the
 * objective. Zero is now reserved for a producer that actually counted zero.
 *
 * Mutation: restore `?? 0`, or default the helper to 0, or render the raw field
 * → this file goes red.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { UNKNOWN } from "../src/lib/honest-display.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const VIEW = join(ROOT, "src/components/os/views/DecisionsView.jsx");
const src = readFileSync(VIEW, "utf8");

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "")
    .replace(/([^:'"`\\])\/\/[^\n"'`]*$/gm, "$1");
}

/** Lift a plain-JS helper out of a JSX module — node --test cannot import JSX. */
function loadFn(source, name, deps = {}) {
  const start = source.indexOf(`export function ${name}(`);
  assert.ok(start >= 0, `${name} is not exported from DecisionsView.jsx`);
  const end = source.indexOf("\n}\n", start);
  assert.ok(end > start, `${name} has no top-level close brace`);
  const body = source.slice(start, end + 2).replace(/^export /, "");
  const keys = Object.keys(deps);
  return new Function(...keys, `${body}\nreturn ${name};`)(...keys.map((k) => deps[k]));
}

const missionsSpawnedEvidence = loadFn(src, "missionsSpawnedEvidence", { UNKNOWN });

describe("Missions spawned is a measurement or it is Unknown", () => {
  it("a missing missions_spawned reads Unknown, never 0", () => {
    for (const item of [
      { kind: "objective" },
      { kind: "objective", evidence: {} },
      { kind: "objective", evidence: { blocked_reason: "no_worker" } },
      null,
      undefined,
    ]) {
      const got = missionsSpawnedEvidence(item);
      assert.equal(got.measured, false, JSON.stringify(item));
      assert.equal(got.text, UNKNOWN, JSON.stringify(item));
      assert.equal(got.value, null, JSON.stringify(item));
      assert.notEqual(got.text, "0");
    }
  });

  it("a counted zero still reads 0 — the refusal is not a blanket mute", () => {
    const got = missionsSpawnedEvidence({ evidence: { missions_spawned: 0 } });
    assert.equal(got.measured, true);
    assert.equal(got.text, "0");
    assert.equal(got.value, 0);
  });

  it("a counted number renders as itself", () => {
    const got = missionsSpawnedEvidence({ evidence: { missions_spawned: 3 } });
    assert.deepEqual(got, { measured: true, text: "3", value: 3 });
  });

  it("a non-number is not silently coerced into a count", () => {
    for (const value of ["3", true, null, NaN, Infinity, {}, []]) {
      const got = missionsSpawnedEvidence({ evidence: { missions_spawned: value } });
      assert.equal(got.measured, false, String(value));
      assert.equal(got.text, UNKNOWN, String(value));
    }
  });
});

describe("the view renders the refusal, not the raw field", () => {
  it("DecisionsView no longer carries the ?? 0 that made the zero up", () => {
    const code = stripComments(src);
    assert.doesNotMatch(
      code,
      /missions_spawned\s*\?\?/,
      "DecisionsView still defaults an uncounted missions_spawned to a number",
    );
    assert.doesNotMatch(
      code,
      /\{d\.evidence\?\.missions_spawned\}/,
      "DecisionsView renders the raw field without the measured/unmeasured gate",
    );
  });

  it("the row goes through the helper and marks an absent measurement", () => {
    const code = stripComments(src);
    assert.match(code, /missionsSpawnedEvidence\(d\)/);
    assert.match(code, /spawned\.measured \? "measured" : "unmeasured"/);
    assert.match(code, /\{spawned\.text\}/);
  });

  it("the .unmeasured class the row asks for actually exists in the stylesheet", () => {
    const css = readFileSync(join(ROOT, "src/styles/os-cursor.css"), "utf8");
    assert.match(
      css,
      /\.decision \.facts \.unmeasured/,
      "an absent measurement would render identically to a counted one",
    );
  });
});
