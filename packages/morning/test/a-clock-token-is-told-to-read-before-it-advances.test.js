/**
 * 2026-09-28 · The plane now enforces read scopes on service tokens: a token
 * without `workspace:read` gets 403 scope_not_granted on the `os` read that
 * driveManagementTick makes before it advances, and the tick goes blind.
 *
 * morning told the founder, in three places, to mint that token with
 * `mission:enqueue` alone. Following the instruction exactly would have
 * produced a clock that cannot see the company. Every place morning names the
 * scopes of the service token must name both.
 */
import { it, before } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const FILES = ["lib/watch.js", "bin/morning.js"];

describe("every service-token hint names the read scope the clock needs", () => {
  let hints;
  before(() => {
    hints = FILES.flatMap((f) => readFileSync(join(root, f), "utf8")
      .split("\n")
      .map((line, i) => ({ where: `${f}:${i + 1}`, line }))
      .filter(({ line }) => /stsa_/.test(line) && /mission:enqueue/.test(line)));
  });

  it("finds the hints at all — an empty list is a harness failure, not a pass", () => {
    assert.ok(hints.length >= 3, `expected the three known hints, found ${hints.length}`);
  });

  it("each hint that names mission:enqueue also names workspace:read", () => {
    const missing = hints.filter(({ line }) => !/workspace:read/.test(line)).map(({ where }) => where);
    assert.deepEqual(missing, [], `a token minted from these hints cannot read the os brief: ${missing.join(", ")}`);
  });
});
