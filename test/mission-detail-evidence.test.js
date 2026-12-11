/**
 * Mission detail is founder-readable first (THE-COMPANY.md §38).
 *
 * The JSON blob is a Technical record, never the heading the founder
 * landed on. A missing Edge `mission_detail` must not mint PASS, cost,
 * or step counts, and must not spin forever.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(
  join(root, "src/components/os/views/MissionDetailView.jsx"),
  "utf8",
);

describe("MissionDetailView founder-readable evidence", () => {
  it("JSON is a Technical record, not the primary evidence heading", () => {
    assert.match(src, /Technical record/);
    assert.match(src, /<details/);
    assert.doesNotMatch(src, /<h2[^>]*>\s*Evidence\s*<\/h2>/);
    assert.doesNotMatch(src, /View evidence/);
    const jsonAt = src.indexOf("JSON.stringify");
    const detailsAt = src.indexOf("<details");
    const labelAt = src.indexOf("Technical record");
    assert.ok(jsonAt > 0 && detailsAt > 0 && labelAt > 0);
    assert.ok(detailsAt < jsonAt, "JSON blob must sit inside details, not above it");
    assert.ok(labelAt < jsonAt, "Technical record label precedes the JSON");
  });

  it("failed mission_detail keeps the summary honesty line — no spinner, no minted PASS", () => {
    assert.match(src, /not on this control plane yet/);
    assert.match(src, /missionHonestyLine/);
    assert.doesNotMatch(src, /className=["']spinner["']/);
    assert.doesNotMatch(
      src,
      /status === ["']completed["']\s*\?\s*["']PASS["']/,
      "must not mint PASS from status when detail is missing",
    );
  });
});
