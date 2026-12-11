import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  acquireMergeLane, releaseMergeLane,
} from "../../src/fleet/leases.js";

describe("fleet merge lane", () => {
  it("serializes concurrent merge attempts", () => {
    const dir = mkdtempSync(join(tmpdir(), "fleet-merge-"));
    try {
      const first = acquireMergeLane(dir, "alpha");
      assert.ok(first.ok);
      const second = acquireMergeLane(dir, "beta");
      assert.equal(second.ok, false);
      assert.match(second.reason, /merge lane held by alpha/);
      releaseMergeLane(dir);
      const third = acquireMergeLane(dir, "beta");
      assert.ok(third.ok);
      releaseMergeLane(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
