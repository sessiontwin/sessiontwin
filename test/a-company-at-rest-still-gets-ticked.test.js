// The gate that decided whether the company ever wakes up, and had no test.
//
// FOUND BY AUDIT, 2026-08-10. `bin/tick.js` asked one question — "is a mission
// already running?" — and used the answer as the precondition for all three
// things `advance` does: advancing missions, ticking the Super Agents, and
// ticking customer operations.
//
// The consequence is the whole product's promise, inverted. A founder states an
// objective and walks away. Their objective sits in `planning`. No mission exists
// yet BECAUSE no tick has run to create one. The gate reads "nothing open" and
// returns. Five minutes later it reads "nothing open" again. The first
// delegation of the first objective depended on some OTHER mission happening to
// be in flight at that moment — and on a new company there is no other mission.
//
// The gate is not the bug and it stays: invoking `advance` on a genuinely empty
// workspace every five minutes is waste, and a scheduler that fires for nothing
// is one nobody keeps enabled. What was wrong is the question.
//
// THE DISTINGUISHING OBSERVABLE (rule 4): the same empty mission list, twice.
// Once with an objective in `planning`, once with nothing at all. `advance` must
// be invoked in the first and must NOT be invoked in the second. Asserting only
// "it invokes advance" would pass against a gate deleted entirely, which
// reintroduces the waste the gate exists to prevent.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// The shebang is stripped: Node removes it for a module entry point, and
// nothing removes it inside a function body, where `#!` is a syntax error.
const SOURCE = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "tick.js"), "utf8")
  .replace(/^#![^\n]*\n/, "");

/**
 * Run `bin/tick.js` against a fake control plane.
 *
 * The file is a Deno script with top-level `await` and no exports, so it is
 * wrapped in an async function with its globals injected rather than imported.
 * That runs the REAL source — a structural test over this file's text would pin
 * the prose and not the behaviour, which is the mistake this repository has
 * already made once.
 */
async function runTick({ rows = {}, invokeResult = { data: { ok: true } } } = {}) {
  const calls = [];
  const logs = [];
  const base44 = {
    entities: new Proxy({}, {
      get: (_t, entity) => ({
        filter: async (where) => (rows[entity] || []).filter((r) => r.status === where.status),
      }),
    }),
    functions: {
      invoke: async (name, args) => { calls.push({ name, args }); return invokeResult; },
    },
  };
  const fn = new (Object.getPrototypeOf(async function () {}).constructor)(
    "base44", "Deno", "console",
    `return (async () => { ${SOURCE} })();`,
  );
  await fn(base44, { env: { get: () => undefined } }, { log: (...a) => logs.push(a.join(" ")) });
  return { calls, logs, advanced: calls.some((c) => c.name === "advance") };
}

const mission = (status) => ({ id: "6a78b2c914cefe8cd104b6c8", status });

describe("a company at rest still gets ticked", () => {
  test("an objective in planning wakes the tick, with no mission anywhere", () => {
    // The founder's first objective. This is the case that could never happen.
    return runTick({ rows: { Objective: [{ status: "planning" }] } }).then((r) => {
      assert.equal(r.advanced, true,
        `a stated objective did not wake the company: ${r.logs.join(" | ")}`);
      assert.match(r.logs.join(" "), /objective planning/, r.logs.join(" | "));
    });
  });

  test("a genuinely empty workspace still invokes nothing — the control", () => {
    // Without this the gate could simply be deleted, and a scheduler that fires
    // for nothing every five minutes is one that gets turned off.
    return runTick().then((r) => {
      assert.equal(r.advanced, false, "an empty workspace burned an invocation");
      assert.match(r.logs.join(" "), /nothing open/);
    });
  });

  test("a blocked objective wakes it too — that is how their answer gets noticed", () => {
    // Excluding `blocked` would mean a founder's answer sat unread until
    // something else happened to wake the company: the same defect, one step
    // later, and harder to see.
    return runTick({ rows: { Objective: [{ status: "blocked" }] } })
      .then((r) => assert.equal(r.advanced, true));
  });

  test("a connected mailbox wakes it, with no case yet", () => {
    // The half of loss point 1 that the gate still owned. `tickCustomerOps`
    // polls Gmail now, and the whole point of polling is the message that has
    // not become a case yet — so asking only about cases meant the very first
    // customer email into a quiet company was never fetched.
    return runTick({ rows: { MailConnection: [{ status: "active" }] } }).then((r) => {
      assert.equal(r.advanced, true, "a connected mailbox was never polled");
      assert.match(r.logs.join(" "), /mailbox connected/, r.logs.join(" | "));
    });
  });

  test("a revoked mailbox does not wake it", () => {
    return runTick({ rows: { MailConnection: [{ status: "revoked" }] } })
      .then((r) => assert.equal(r.advanced, false));
  });

  test("an open customer case wakes it", () => {
    // `tickCustomerOps` runs inside `advance` and nothing else polls for cases.
    return runTick({ rows: { CustomerCase: [{ status: "open" }] } })
      .then((r) => assert.equal(r.advanced, true));
  });

  describe("finished work does not keep the company awake forever", () => {
    for (const status of ["achieved", "failed", "cancelled"]) {
      test(`an objective that is ${status} does not wake it`, () =>
        runTick({ rows: { Objective: [{ status }] } })
          .then((r) => assert.equal(r.advanced, false, `${status} kept ticking`)));
    }
    for (const status of ["resolved", "closed"]) {
      test(`a case that is ${status} does not wake it`, () =>
        runTick({ rows: { CustomerCase: [{ status }] } })
          .then((r) => assert.equal(r.advanced, false, `${status} kept ticking`)));
    }
  });

  test("a running mission still wakes it, and still says which", () => {
    return runTick({ rows: { Mission: [mission("running")] } }).then((r) => {
      assert.equal(r.advanced, true);
      assert.match(r.logs.join(" "), /1 mission\(s\)/, r.logs.join(" | "));
    });
  });

  test("advance is invoked ONCE however many reasons there are", () => {
    // One call, not one per reason. `advance` picks its own batch; doing that
    // arithmetic twice in two places is how two versions drift apart.
    return runTick({
      rows: {
        Mission: [mission("running"), mission("verifying")],
        Objective: [{ status: "planning" }],
        CustomerCase: [{ status: "open" }],
      },
    }).then((r) => {
      assert.equal(r.calls.filter((c) => c.name === "advance").length, 1);
      const line = r.logs.join(" ");
      assert.match(line, /mission\(s\)/, line);
      assert.match(line, /objective planning/, line);
      assert.match(line, /case open/, line);
    });
  });
});
