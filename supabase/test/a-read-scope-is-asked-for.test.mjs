/**
 * A READ SCOPE IS ASKED FOR, AND AN ANSWER ASKS FOR THE ANSWER SCOPE.
 * Audit 2026-09-28.
 *
 * TWO HOLES, ONE SHAPE — a scope that exists and that nothing asks for.
 *
 *   1. `workspace:read` and `mission:read` are in KNOWN_SCOPES and on every
 *      service token this plane mints, and no gate asked for either. A read
 *      action that is not owner-only returns ok from `requireOwner` for every
 *      principal, so an `stsa_` token minted with `scopes: []` — or with only
 *      `integration:use`, the social-publish clock's whole grant — read `os`,
 *      `mission_detail`, the repositories, connections and environments.
 *   2. `list_approvals`, `settle_approval`, `objectives_to_plan` and
 *      `propose_plan` checked `requireMachineCredential` and nothing else.
 *      `settle_approval` WRITES an answer onto a question, and skipped the
 *      `mission:answer` gate every other answering door asks for.
 *
 * The gates are executed against _shared/iam.ts. Their wiring is read off the
 * handler source (the node suite does not run Deno handlers), and the map is
 * held COMPLETE by a property over every dispatch head: an action a machine
 * credential can reach must be refused to it, scope-gated inline, or named in
 * MACHINE_READ_SCOPES. That property is proven to fire on a planted defect
 * below, because a completeness check nobody has seen fail is a string.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { blankComments } from "../../test/tests-source-block.js";
import { ownerGateProbeResults } from "./lib/owner-gate-probe.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const WS = { id: "ws-1", owner_email: "founder@example.com" };
const svc = (scopes) => ({ mode: "service_token", workspace: WS, email: null, scopes });
const cli = () => ({ mode: "cli_token", workspace: WS, email: null });
const jwt = () => ({ mode: "user_jwt", workspace: WS, email: "member@example.com" });

let iam;
let CODE;
let REPORT;
before(async () => {
  iam = await import(pathToFileURL(join(ROOT, "functions/_shared/iam.ts")).href);
  assert.equal(typeof iam.requireReadScope, "function", "iam.ts exports no requireReadScope");
  assert.ok(iam.MACHINE_READ_SCOPES && typeof iam.MACHINE_READ_SCOPES === "object", "iam.ts exports no MACHINE_READ_SCOPES");
  CODE = blankComments(read("functions/workspace/index.ts"));
  REPORT = blankComments(read("functions/report/index.ts"));
});

/* ── the dispatch heads, parsed the way every-mutating-action-… parses them ── */

const DISPATCH_ONLY = /^action === "[a-z_]+"(?: \|\| action === "[a-z_]+")*$/;

function handlers(code) {
  const heads = [];
  const opener = /^( *)if \(/gm;
  let m;
  while ((m = opener.exec(code)) !== null) {
    const open = m.index + m[0].length - 1;
    let depth = 0;
    let close = -1;
    for (let j = open; j < code.length; j += 1) {
      if (code[j] === "(") depth += 1;
      else if (code[j] === ")") {
        depth -= 1;
        if (depth === 0) { close = j; break; }
      }
    }
    if (close < 0) continue;
    const condition = code.slice(open + 1, close).replace(/\s+/g, " ").trim();
    if (!DISPATCH_ONLY.test(condition)) continue;
    if (!/^\s*\{/.test(code.slice(close + 1))) continue;
    if (m[1].length > 4) continue;
    heads.push({ at: m.index, actions: [...condition.matchAll(/action === "([a-z_]+)"/g)].map((x) => x[1]) });
  }
  return heads.map((h, i) => ({ ...h, body: code.slice(h.at, i + 1 < heads.length ? heads[i + 1].at : code.length) }));
}

/** The pre-auth doors — reached before `resolveAuth`, so no principal exists. */
/* Doors dispatched BEFORE auth resolves, so no credential — machine or human —
 * is what admits a caller, and none of them returns company data:
 *   signup_status        answers about an address, not a workspace
 *   complete_device_pair  capability = the exchange token, mints once
 *   device_code_start     RFC 8628: an anonymous Mac asks for a code; writes only
 *                         through the capped service-role RPC device_pairing_start
 *   device_code_poll      capability = the device_code (hash-compared in
 *                         device_pairing_poll); on approval it hands off to
 *                         complete_device_pair and mints nothing itself
 * An action lands here only if it sits above resolveAuth in the handler —
 * "every pre-auth door sits above resolveAuth" below pins that order, so an
 * exemption cannot silently cover a door that moved behind auth. */
const PRE_AUTH = new Set(["signup_status", "complete_device_pair", "device_code_start", "device_code_poll"]);

/**
 * Why a machine credential cannot read or write through this action without a
 * named scope — or null when nothing stops it. `map` is a parameter so the
 * planted-defect proof can run this exact function against a map with a hole.
 */
function machineGate(h, action, map) {
  if (PRE_AUTH.has(action)) return "pre-auth";
  if (/if \(auth\.mode !== "user_jwt"\)/.test(h.body)) return "refuses every machine principal";
  if (/requireScope\(auth, "[a-z_:]+"\)/.test(h.body)) return "scope-gated inline";
  for (const g of h.body.matchAll(/require(Owner|OwnerMutation)\(\s*auth,\s*(action|"([a-z_]+)")/g)) {
    const gated = g[3] || action;
    if (!iam.OWNER_ONLY_WORKSPACE_ACTIONS.includes(gated)) continue;
    const svcMay = iam.SERVICE_TOKEN_OWNER_ACTIONS.includes(gated);
    if (!svcMay) return `owner-only ${gated}, refused to a service token`;
    if (g[1] === "OwnerMutation") return `owner-only ${gated}, then requireScope(mission:enqueue)`;
  }
  if (Object.prototype.hasOwnProperty.call(map, action)) return `MACHINE_READ_SCOPES → ${map[action]}`;
  return null;
}

function ungated(map) {
  const out = [];
  for (const h of handlers(CODE)) {
    for (const action of h.actions) {
      if (!machineGate(h, action, map)) out.push(action);
    }
  }
  return [...new Set(out)];
}

describe("requireReadScope — the gate, executed", () => {
  it("a service token with no scopes reads nothing the map names", () => {
    for (const action of ["os", "mission_detail", "list_repositories", "connection_health", "get"]) {
      const r = iam.requireReadScope(svc([]), action);
      assert.equal(r.ok, false, `${action} was readable with scopes: []`);
      assert.equal(r.status, 403);
      assert.equal(r.reason, "scope_not_granted");
    }
  });

  it("the social-publish clock's token (integration:use only) cannot read the company", () => {
    assert.equal(iam.requireReadScope(svc(["integration:use"]), "os").ok, false);
    assert.equal(iam.requireReadScope(svc(["integration:use"]), "mission_detail").ok, false);
  });

  it("workspace:read opens the workspace reads and not mission_detail; mission:read opens that", () => {
    assert.equal(iam.requireReadScope(svc(["workspace:read"]), "os").ok, true);
    assert.equal(iam.requireReadScope(svc(["workspace:read"]), "mission_detail").ok, false);
    assert.equal(iam.requireReadScope(svc(["mission:read"]), "mission_detail").ok, true);
  });

  it("the tokens this plane actually mints keep every read they use", () => {
    // supabase/scripts/cutover-morning.mjs and the 20260924100000 clock mint these three.
    const minted = svc(["workspace:read", "mission:read", "mission:enqueue"]);
    for (const action of Object.keys(iam.MACHINE_READ_SCOPES)) {
      assert.equal(iam.requireReadScope(minted, action).ok, true, action);
    }
    assert.match(read("scripts/cutover-morning.mjs"), /scopes: \["workspace:read", "mission:read", "mission:enqueue"\]/,
      "cutover-morning no longer mints the read scopes — the morning clock's os read would be refused");
    assert.match(read("migrations/20260924100000_the_clock_ticks_for_every_company_with_open_work.sql"),
      /array\['workspace:read', 'mission:read', 'mission:enqueue'\]/);
  });

  it("the linked CLI token and a browser session pass every read, unchanged", () => {
    for (const action of Object.keys(iam.MACHINE_READ_SCOPES)) {
      assert.equal(iam.requireReadScope(cli(), action).ok, true, `cli_token ${action}`);
      assert.equal(iam.requireReadScope(jwt(), action).ok, true, `user_jwt ${action}`);
    }
  });

  it("every scope the map asks for is a known scope, and one the CLI token carries", () => {
    for (const [action, scope] of Object.entries(iam.MACHINE_READ_SCOPES)) {
      assert.ok(iam.KNOWN_SCOPES.includes(scope), `${action} asks for unknown scope ${scope}`);
      assert.ok(iam.CLI_TOKEN_SCOPES.includes(scope), `${action} asks for ${scope}, which the linked Mac does not carry`);
    }
  });

  /* CHANGED 2026-11-15 (SEC-24), and why: this used to assert that
   * "constructor" and "toString" PASS — i.e. that a name nobody declared is
   * allowed by default, which is the deny-list the audit named. A prototype
   * key is still not an action (it is not read as having a scope); it is now
   * refused as undeclared instead of waved through. A declared action outside
   * the map ("advance") is still not decided here. */
  it("an action outside the map is not decided here, and a prototype key is not an action", () => {
    assert.equal(iam.requireReadScope(svc([]), "advance").ok, true);
    for (const k of ["constructor", "toString"]) {
      const r = iam.requireReadScope(svc([]), k);
      assert.equal(r.ok, false, `${k} passed the read gate`);
      assert.equal(r.reason, "action_undeclared", `${k} was decided as if it were an action`);
    }
  });
});

describe("the workspace handler asks for it", () => {
  it("one read gate, after auth and the tenant check, before the first action", () => {
    const gate = CODE.indexOf("requireReadScope(auth, action)");
    assert.ok(gate > 0, "workspace/index.ts never calls requireReadScope(auth, action)");
    assert.match(CODE.slice(gate - 40, gate + 200),
      /const readScope = requireReadScope\(auth, action\);\s*if \(!readScope\.ok\) return json\(\{ error: readScope\.error, reason: readScope\.reason \}, readScope\.status\);/);
    const tenant = CODE.indexOf('"workspace_id does not match token"');
    const firstAuthed = CODE.indexOf('if (action === "get"');
    assert.ok(tenant > 0 && tenant < gate, "the read gate runs before the tenant check");
    assert.ok(firstAuthed > gate, "an authenticated action is dispatched before the read gate");
    assert.equal(CODE.split("requireReadScope(").length - 1, 1, "requireReadScope is called more than once — which one is the gate?");
  });

  /* Measured against resolveAuth, not only the read gate (audit F217): the
   * lines between `resolveAuth` and the read gate are behind auth but above
   * the gate, so a door moved there — an anonymous Mac now answered 401 —
   * stayed green here while PRE_AUTH still exempted it. */
  it("every pre-auth door sits above resolveAuth, and so above the read gate", () => {
    const auth = CODE.indexOf("const auth = await resolveAuth(req)");
    assert.ok(auth > 0, "HARNESS: workspace/index.ts no longer resolves auth where this test looks");
    const gate = CODE.indexOf("requireReadScope(auth, action)");
    assert.ok(gate > auth, "HARNESS: no read gate found after resolveAuth");
    const heads = handlers(CODE);
    for (const action of PRE_AUTH) {
      const h = heads.find((x) => x.actions.includes(action));
      assert.ok(h, `PRE_AUTH names ${action}, which workspace/index.ts does not serve — an exemption for nothing`);
      assert.ok(h.at < auth, `${action} is exempt as pre-auth but is dispatched AFTER resolveAuth`);
      assert.ok(h.at < gate, `${action} is exempt as pre-auth but is dispatched AFTER the read gate`);
      const later = heads.filter((x) => x !== h && x.actions.includes(action));
      assert.deepEqual(later.map((x) => x.at), [], `${action} is also dispatched a second time, behind auth`);
    }
  });

  it("every action the map names is an action the handler serves", () => {
    const served = new Set(handlers(CODE).flatMap((h) => h.actions));
    for (const action of Object.keys(iam.MACHINE_READ_SCOPES)) {
      assert.ok(served.has(action), `MACHINE_READ_SCOPES names ${action}, which workspace/index.ts does not serve — a gate on nothing`);
    }
  });

  it("every action a machine credential can reach is refused to it, scope-gated inline, or in the map", () => {
    const heads = handlers(CODE);
    assert.ok(heads.length >= 70, `only ${heads.length} dispatch heads parsed — the scan is not reading the handler`);
    assert.deepEqual(ungated(iam.MACHINE_READ_SCOPES), [],
      "these actions answer a service token that carries no scope for them");
  });

  it("PLANTED DEFECT: the property fires when a read drops out of the map", () => {
    for (const drop of ["os", "mission_detail", "list_connections"]) {
      const holed = { ...iam.MACHINE_READ_SCOPES };
      delete holed[drop];
      assert.deepEqual(ungated(holed), [drop], `removing ${drop} from the map was not noticed`);
    }
  });
});

describe("the four plan and approval doors ask for a scope", () => {
  const WANT = {
    list_approvals: "workspace:read",
    settle_approval: "mission:answer",
    objectives_to_plan: "workspace:read",
    propose_plan: "mission:enqueue",
  };

  for (const [action, scope] of Object.entries(WANT)) {
    it(`${action} requires ${scope} after the machine check and before its first read or write`, () => {
      const h = handlers(CODE).find((x) => x.actions.includes(action));
      assert.ok(h, `workspace has no ${action} action`);
      const machine = h.body.indexOf("requireMachineCredential(auth)");
      const scoped = h.body.indexOf(`requireScope(auth, "${scope}")`);
      const touch = h.body.indexOf("sr.from(") >= 0 ? h.body.indexOf("sr.from(") : h.body.indexOf("sr\n");
      assert.ok(machine > 0, `${action} lost its machine-credential gate`);
      assert.ok(scoped > machine, `${action} does not ask for ${scope}`);
      assert.ok(touch < 0 || scoped < touch, `${action} reads or writes before it asks for ${scope}`);
      assert.match(h.body.slice(scoped, scoped + 160), /if \(!scoped\.ok\) return json\(\{ error: scoped\.error, reason: scoped\.reason \}, scoped\.status\)/);
    });
  }

  it("executed: a service token without the scope is refused each one, the linked Mac is not", () => {
    for (const [action, scope] of Object.entries(WANT)) {
      const bare = svc(["mission:enqueue", "workspace:read", "mission:read", "mission:answer"].filter((s) => s !== scope));
      assert.equal(iam.requireMachineCredential(bare).ok, true);
      assert.equal(iam.requireScope(bare, scope).ok, false, `${action}: a token without ${scope} passes`);
      assert.equal(iam.requireScope(cli(), scope).ok, true, `${action}: the linked Mac lost ${scope}`);
    }
  });
});

describe("report status asks for the read scope too", () => {
  it("status requires workspace:read before it answers", () => {
    const at = REPORT.indexOf('if (action === "status") {');
    assert.ok(at > 0, "report has no status action");
    const block = REPORT.slice(at, REPORT.indexOf('if (action === "pending")', at));
    const scoped = block.indexOf('requireScope(auth, "workspace:read")');
    const answer = block.indexOf("return json({\n        ok: true");
    assert.ok(scoped > 0, "report status asks for no scope");
    assert.ok(answer > scoped, "report status answers before it asks for workspace:read");
  });
});

/**
 * EXECUTED. `test/harness/supabase-plane/owner-gate-probe.mjs` runs the real
 * workspace handler under Deno with a real zero-scope `stsa_` row, a second row
 * carrying exactly what this plane mints, and the linked CLI token.
 */
describe("executed against the real handler", () => {
  let probe;
  before(() => {
    probe = ownerGateProbeResults();
  });

  it("deno is installed, or this block proves nothing and says so", () => {
    assert.ok(probe.denoAvailable, "deno is not installed — every assertion in this block is NOT_MEASURED, not passing");
    assert.ok(probe.results.serviceTokenReads, "the probe no longer drives the read doors");
  });

  it("a zero-scope service token is refused every read and every plan/approval door, by scope", () => {
    const reads = probe.results.serviceTokenReads;
    const want = {
      os: "workspace:read", get: "workspace:read", mission_detail: "mission:read",
      connection_health: "workspace:read", list_connections: "workspace:read",
      list_approvals: "workspace:read", settle_approval: "mission:answer",
      objectives_to_plan: "workspace:read", propose_plan: "mission:enqueue",
    };
    for (const [action, scope] of Object.entries(want)) {
      const r = reads[action];
      assert.ok(r, `${action} was not probed`);
      assert.equal(r.status, 403, `${action} answered a zero-scope token ${r.status}`);
      assert.equal(r.reason, "scope_not_granted", `${action}: ${JSON.stringify(r)}`);
      assert.match(String(r.error), new RegExp(`missing scope ${scope}`), action);
    }
  });

  it("a token carrying the minted scopes gets past the read gate; without mission:answer it may not settle", () => {
    const ok = probe.results.readScopedAllowed;
    assert.equal(ok.os.status, 200, `os: ${JSON.stringify(ok.os)}`);
    assert.equal(ok.get.status, 200, `get: ${JSON.stringify(ok.get)}`);
    assert.equal(ok.settle_approval.status, 403);
    assert.match(String(ok.settle_approval.error), /missing scope mission:answer/);
  });

  it("the linked Mac's reads are untouched", () => {
    for (const action of ["os", "connection_health", "list_approvals"]) {
      const r = probe.results.cliAllowed[action];
      assert.ok(r && r.status !== 401 && r.status !== 403, `cli_token ${action}: ${JSON.stringify(r)}`);
    }
  });
});
