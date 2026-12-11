/**
 * §38 audit item: "what does a reader return when the response is 200 with
 * an unexpected shape?" For a family of `src/lib/` readers the answer used to
 * be "it throws" — `(x || []).filter/.map/.find(...)` and `[...(x || [])]`
 * both guard only against `null`/`undefined`. A 200 whose body is shaped
 * wrong — an object where an array was promised, e.g. `team: {}` instead of
 * `team: []` — is a truthy non-array, so the guard let it straight through to
 * a method that does not exist on a plain object (or, for spread, is not
 * iterable at all). A crashed screen tells the founder strictly less than
 * "Not staffed" or an empty list would have.
 *
 * Five call sites shared this exact defect, found by grepping the codebase
 * for the pattern once the first instance (`hiredEmployees`,
 * src/lib/honest-display.js) turned up:
 *
 *   · src/lib/honest-display.js       hiredEmployees            (own test file)
 *   · src/lib/brain-judgment.js       brainOptionsForObjective  (own test file)
 *   · src/lib/companion-discovery.js  matchGithubRepo           — this file
 *   · src/lib/employee-chat-quality.js sortChatRoster           — this file
 *   · src/lib/employee-chat-quality.js filterChatRoster         — this file
 *   · src/lib/use-workspace-health.js fetchAllHealth            — this file
 *
 * Two more call sites of the same textual pattern exist
 * (`src/lib/outcome-ownership.js`, `src/lib/machine-tools.js`) but are NOT
 * fixed here: both files are byte-for-byte drift-locked against
 * `base44/shared/*` by `test/a-client-copy-of-outcome-ownership-must-not-quietly-drift.test.js`
 * and `test/a-client-copy-of-machine-tools-must-not-quietly-drift.test.js`.
 * `base44/` is a frozen plane this lane may not write to, so fixing only the
 * `src/lib/` side would turn a guard this lane does not own red. Left
 * documented, not fixed — see the handback report for the coordinated change
 * both files need together.
 *
 * MUTATION PROOF (run by hand, not by this file, once per fixed function):
 *   1. Revert the guard, e.g. in src/lib/companion-discovery.js change
 *        `(Array.isArray(repos) ? repos : []).find(...)`
 *      back to
 *        `(repos || []).find(...)`
 *   2. `node --test test/a-malformed-200-does-not-crash-a-reader.test.js` →
 *      the matching "does not throw" case fails with a thrown TypeError.
 *   3. Restore. Green again.
 *   (Each of the four fixes below was mutated and restored this way while
 *   writing this file; the honest-display and brain-judgment instances have
 *   their own dedicated test files with the same proof recorded.)
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { matchGithubRepo } from "../src/lib/companion-discovery.js";
import { sortChatRoster, filterChatRoster } from "../src/lib/employee-chat-quality.js";
import { fetchAllHealth, HEALTH_FAILED } from "../src/lib/use-workspace-health.js";

const MALFORMED = [
  { label: "an object where an array was promised", value: {} },
  { label: "a string", value: "team" },
  { label: "a number", value: 42 },
  { label: "true", value: true },
];

describe("companion-discovery.matchGithubRepo — a malformed repos list", () => {
  for (const { label, value } of MALFORMED) {
    it(`(${label}) returns null rather than throwing`, () => {
      assert.doesNotThrow(() => matchGithubRepo(value, "acme/api"));
      assert.equal(matchGithubRepo(value, "acme/api"), null);
    });
  }

  it("a real array still matches by full_name, case-insensitively", () => {
    const repos = [{ full_name: "Acme/API" }];
    assert.deepEqual(matchGithubRepo(repos, "acme/api"), { full_name: "Acme/API" });
  });
});

describe("employee-chat-quality.sortChatRoster — a malformed team", () => {
  for (const { label, value } of MALFORMED) {
    it(`(${label}) returns [] rather than throwing on the spread`, () => {
      assert.doesNotThrow(() => sortChatRoster(value));
      assert.deepEqual(sortChatRoster(value), []);
    });
  }

  it("a real array still sorts (needs_founder first)", () => {
    const team = [
      { id: "a", name: "Ann" },
      { id: "b", name: "Bo", needs_founder: true },
    ];
    assert.equal(sortChatRoster(team)[0].id, "b");
  });
});

describe("employee-chat-quality.filterChatRoster — a malformed team", () => {
  for (const { label, value } of MALFORMED) {
    it(`(${label}, no query) returns [] rather than the raw malformed value`, () => {
      assert.doesNotThrow(() => filterChatRoster(value, ""));
      assert.deepEqual(filterChatRoster(value, ""), []);
    });

    it(`(${label}, with a query) returns [] rather than throwing`, () => {
      assert.doesNotThrow(() => filterChatRoster(value, "auth"));
      assert.deepEqual(filterChatRoster(value, "auth"), []);
    });
  }

  it("a real array still filters and still passes through unfiltered when the query is empty", () => {
    const team = [{ id: "1", name: "Auth bot" }, { id: "2", name: "Design bot" }];
    assert.equal(filterChatRoster(team, "auth").length, 1);
    assert.deepEqual(filterChatRoster(team, ""), team);
  });
});

describe("use-workspace-health.fetchAllHealth — a malformed workspaces list", () => {
  const client = { functions: { invoke: async () => ({ data: { ok: true } }) } };

  for (const { label, value } of MALFORMED) {
    it(`(${label}) resolves to empty maps rather than throwing`, async () => {
      await assert.doesNotReject(() => fetchAllHealth(client, value));
      const out = await fetchAllHealth(client, value);
      assert.deepEqual(out.healthById, {});
      assert.deepEqual(out.readStateById, {});
    });
  }

  it("a real workspace list still reads through and records FAILED on a throwing invoke", async () => {
    const throwingClient = { functions: { invoke: async () => { throw new Error("boom"); } } };
    const out = await fetchAllHealth(throwingClient, [{ id: "ws1" }]);
    assert.equal(out.readStateById.ws1, HEALTH_FAILED);
  });
});
