/**
 * A VENDORED RUNTIME BUILT TWICE FROM THE SAME INPUTS RECORDS THE SAME BYTES.
 *
 * vendor/stwin.vendored.json recorded `vendored_at: new Date()`. The tarball
 * itself was already byte-identical between builds (npm pack pins entry times),
 * but the manifest beside it was not, so the public-tree builder, run twice on
 * the same morning and stwin commits, produced two different public commits
 * (the verifier of 2026-10-24: 6dd8e1d vs 7515fd7; measured again: 6aca21d vs
 * 5b805c0, the one differing file vendor/stwin.vendored.json). A tree whose
 * commit cannot identify it cannot be checked against what was reviewed.
 *
 * `vendoredAt` honours SOURCE_DATE_EPOCH (reproducible-builds.org): set, the
 * time is that one; unset or empty, the clock; malformed, REFUSED by name
 * (rule 11: a bad value must not quietly become "now" and stop being
 * reproducible).
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { vendoredAt } from "../scripts/vendor-stwin.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const fixedNow = () => new Date("2030-01-02T03:04:05.000Z");

describe("a vendored runtime built twice records the same bytes", () => {
  it("SOURCE_DATE_EPOCH names the time, the same every run", () => {
    assert.equal(vendoredAt({ SOURCE_DATE_EPOCH: "1792800000" }, fixedNow), "2026-10-24T00:00:00.000Z");
    assert.equal(vendoredAt({ SOURCE_DATE_EPOCH: "1792800000" }, () => new Date()), "2026-10-24T00:00:00.000Z");
  });

  it("CONTROL: unset or empty, it is the clock", () => {
    assert.equal(vendoredAt({}, fixedNow), "2030-01-02T03:04:05.000Z");
    assert.equal(vendoredAt({ SOURCE_DATE_EPOCH: "" }, fixedNow), "2030-01-02T03:04:05.000Z");
  });

  it("a malformed SOURCE_DATE_EPOCH is refused by name, never replaced by the clock", () => {
    for (const bad of ["yesterday", "1.5", "-1", " 1792800000", "1e9"]) {
      assert.throws(() => vendoredAt({ SOURCE_DATE_EPOCH: bad }, fixedNow), /SOURCE_DATE_EPOCH=.* is not whole seconds/, bad);
    }
  });

  it("the manifest writer takes its time from vendoredAt, not from the clock directly", () => {
    const src = readFileSync(join(ROOT, "scripts", "vendor-stwin.js"), "utf8");
    assert.match(src, /vendored_at: vendoredAt\(\),/);
    assert.doesNotMatch(src.replace(/export function vendoredAt[\s\S]*$/, ""), /vendored_at:\s*new Date/);
  });
});
