/**
 * EVERY ACTION THE WORKSPACE DISPATCHER SERVES DECLARES ONE GATE, AND AN
 * ACTION THAT DECLARES NONE IS REFUSED (SEC-24, security audit 2026-11-13).
 *
 * The IAM was a deny-list: `requireOwner` returned ok for any name absent from
 * OWNER_ONLY_WORKSPACE_ACTIONS, `requireReadScope` for any name absent from
 * MACHINE_READ_SCOPES, and the dispatcher ran whatever head matched. A new
 * handler was open until somebody remembered to list it.
 *
 * Three layers, three guards:
 *   1. the TABLE — `WORKSPACE_ACTION_GATES` (_shared/iam.ts) names exactly the
 *      dispatch heads in workspace/index.ts (enumerated by parsing, the way
 *      `every-mutating-action-on-this-plane-reaches-a-gate` does), one gate
 *      each from a closed vocabulary, and each head's code agrees with its
 *      kind (pre_auth before `resolveAuth`, owner calls an owner gate,
 *      machine_scope calls `requireMachineCredential`).
 *   2. the GATES — `requireOwner` / `requireReadScope` refuse an undeclared
 *      name (`action_undeclared`) for every principal, the owner included.
 *   3. the DISPATCHER — executed under Deno: an undeclared action from a
 *      signed-in owner is a 400 `unknown action` that writes nothing, and a
 *      head PLANTED in a copy of the real handler, with no table entry, is
 *      unreachable (400, its body never runs).
 *
 * Distinguishing observables: (2) `ok` for an undeclared name — base: true,
 * now: false; (3) the planted head's status — base: 200 with `planted: true`,
 * now: 400; a brand-new user sending an undeclared action — base: a company is
 * created, now: none.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { blankComments } from "../../test/tests-source-block.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");
const FUNCTIONS = join(REPO_ROOT, "supabase", "functions");
const HANDLER_PATH = join(FUNCTIONS, "workspace", "index.ts");
const SRC = readFileSync(HANDLER_PATH, "utf8");
const iam = await import(pathToFileURL(join(FUNCTIONS, "_shared", "iam.ts")).href);

/* ───────────── the dispatch heads, by parsing ───────────── */

const DISPATCH_ONLY = /^action === "[a-z_]+"(?: \|\| action === "[a-z_]+")*$/;

function balancedEnd(code, at, openCh, closeCh) {
  let depth = 0;
  for (let j = at; j < code.length; j += 1) {
    if (code[j] === openCh) depth += 1;
    else if (code[j] === closeCh) {
      depth -= 1;
      if (depth === 0) return j;
    }
  }
  return -1;
}

/** Top-level heads (two or four spaces), each with its body. */
function dispatchHeads(source) {
  const code = blankComments(source);
  const heads = [];
  const opener = /^( *)if \(/gm;
  let m;
  while ((m = opener.exec(code)) !== null) {
    if (m[1].length > 4) continue;
    const open = m.index + m[0].length - 1;
    const close = balancedEnd(code, open, "(", ")");
    if (close < 0) continue;
    const condition = code.slice(open + 1, close).replace(/\s+/g, " ").trim();
    if (!DISPATCH_ONLY.test(condition)) continue;
    const brace = code.slice(close + 1).match(/^\s*\{/);
    if (!brace) continue;
    const bodyStart = close + 1 + brace[0].length - 1;
    const bodyEnd = balancedEnd(code, bodyStart, "{", "}");
    heads.push({
      at: m.index,
      actions: [...condition.matchAll(/action === "([a-z_]+)"/g)].map((x) => x[1]),
      body: code.slice(bodyStart, bodyEnd + 1),
    });
  }
  return { code, heads };
}

const { code: CODE, heads: HEADS } = dispatchHeads(SRC);
const AUTH_AT = CODE.indexOf("const auth = await resolveAuth(req)");
const TABLE = iam.WORKSPACE_ACTION_GATES;
const headActions = [...new Set(HEADS.flatMap((h) => h.actions))].sort();

const OWNER_GATE = /\b(requireOwner|requireOwnerMutation|isWorkspaceOwner)\(/;
const MACHINE_GATE = /\brequireMachineCredential\(/;

describe("1 · the table names exactly the dispatch heads, one gate each", () => {
  it("the analyzer found the dispatcher (a parse that finds nothing is not a pass)", () => {
    assert.ok(AUTH_AT > 0, "resolveAuth(req) not found in workspace/index.ts — the analyzer is reading the wrong file");
    assert.ok(HEADS.length >= 90 && headActions.length >= 100,
      `only ${HEADS.length} heads / ${headActions.length} actions parsed — the analyzer lost the dispatcher`);
    assert.equal(typeof TABLE, "object", "iam.ts exports no WORKSPACE_ACTION_GATES — the IAM is still a deny-list");
  });

  it("every dispatch head is declared, and the table declares nothing that is not dispatched", () => {
    const declared = Object.keys(TABLE).sort();
    const undeclaredHeads = headActions.filter((a) => !Object.hasOwn(TABLE, a));
    const ghosts = declared.filter((a) => !headActions.includes(a));
    assert.deepEqual(undeclaredHeads, [], `dispatch heads with no declared gate: ${undeclaredHeads.join(", ")}`);
    assert.deepEqual(ghosts, [], `declared actions no head serves: ${ghosts.join(", ")}`);
  });

  it("each declared gate is exactly one word of the closed vocabulary", () => {
    assert.deepEqual([...iam.ACTION_GATE_KINDS].sort(), ["machine_scope", "member_read", "owner", "pre_auth"]);
    for (const [action, gate] of Object.entries(TABLE)) {
      assert.equal(typeof gate, "string", `${action}: gate is not one word`);
      assert.ok(iam.ACTION_GATE_KINDS.includes(gate), `${action}: "${gate}" is not a gate kind`);
    }
  });

  it("no action is served by two heads (two bodies would be two gates)", () => {
    const seen = new Map();
    for (const h of HEADS) for (const a of h.actions) seen.set(a, (seen.get(a) || 0) + 1);
    const twice = [...seen].filter(([, n]) => n > 1).map(([a]) => a);
    assert.deepEqual(twice, []);
  });

  it("the owner list and the read-scope map agree with the table — no name in both, none contradicted", () => {
    for (const a of iam.OWNER_ONLY_WORKSPACE_ACTIONS) {
      assert.equal(TABLE[a], "owner", `${a} is owner-only in the list but declared ${TABLE[a]}`);
    }
    for (const a of Object.keys(iam.MACHINE_READ_SCOPES)) {
      assert.equal(TABLE[a], "member_read", `${a} has a read scope but is declared ${TABLE[a]}`);
    }
    for (const [a, gate] of Object.entries(TABLE)) {
      if (gate !== "owner") {
        assert.ok(!iam.OWNER_ONLY_WORKSPACE_ACTIONS.includes(a), `${a} is declared ${gate} but sits in the owner list`);
      }
    }
  });

  for (const h of HEADS) {
    const gates = [...new Set(h.actions.map((a) => TABLE[a]))];
    it(`${h.actions.join(" | ")} — its code agrees with "${gates.join(",")}"`, () => {
      assert.equal(gates.length, 1, `one head, one body, but its actions are declared under ${gates.join(" and ")}`);
      const gate = gates[0];
      if (gate === "pre_auth") {
        assert.ok(h.at < AUTH_AT, "declared pre_auth but served after the credential is read");
      } else {
        assert.ok(h.at > AUTH_AT, `declared ${gate} but served BEFORE resolveAuth — no credential was read`);
      }
      if (gate === "owner") {
        assert.match(h.body, OWNER_GATE, "declared owner but its body calls no owner gate");
      }
      if (gate === "machine_scope") {
        assert.match(h.body, MACHINE_GATE, "declared machine_scope but its body never requires a machine credential");
      }
      /* QA-36: the converse. A head that calls the owner gate under the literal
       * name of an OWNER-ONLY action is an owner door, whatever the table says;
       * declaring create_approval member_read left the whole suite green.
       * (`requireOwner(auth, action)` with the head's own name is the ordinary
       * combined check reads make, and is not what this asks.) */
      if (gate !== "owner") {
        for (const m of h.body.matchAll(/\brequireOwner(?:Mutation)?\(\s*auth\s*,\s*"([a-z_]+)"/g)) {
          assert.ok(!iam.OWNER_ONLY_WORKSPACE_ACTIONS.includes(m[1]),
            `declared ${gate} but its body gates under the owner-only name "${m[1]}" — the table understates this door`);
        }
      }
    });
  }
});

/* ───────────── 2 · the gates refuse an undeclared name ───────────── */

const OWNER = "founder@example.com";
const ws = { id: "ws-1", owner_email: OWNER, member_emails: [OWNER] };
const PRINCIPALS = {
  owner: { mode: "user_jwt", email: OWNER, workspace: ws },
  cli: { mode: "cli_token", email: null, workspace: ws },
  service: { mode: "service_token", email: null, workspace: ws, scopes: ["workspace:read", "mission:read", "mission:enqueue"] },
};

describe("2 · requireOwner and requireReadScope fail closed on a name nobody declared", () => {
  for (const [who, auth] of Object.entries(PRINCIPALS)) {
    for (const name of ["no_such_action", "retire_repo_v2", "", "constructor", "__proto__", "toString"]) {
      it(`${who}: requireOwner(${JSON.stringify(name)}) is refused action_undeclared`, () => {
        const r = iam.requireOwner(auth, name, ws);
        assert.equal(r.ok, false, `an undeclared name passed the owner gate for ${who}`);
        assert.equal(r.reason, "action_undeclared");
      });
      it(`${who}: requireReadScope(${JSON.stringify(name)}) is refused action_undeclared`, () => {
        const r = iam.requireReadScope(auth, name);
        assert.equal(r.ok, false, `an undeclared name passed the read gate for ${who}`);
        assert.equal(r.reason, "action_undeclared");
      });
    }
  }

  it("CONTROL: every declared name answers exactly as the lists say (behaviour preserved)", () => {
    const member = { mode: "user_jwt", email: "teammate@example.com", workspace: ws };
    for (const [a, gate] of Object.entries(TABLE)) {
      const ownerOnly = iam.OWNER_ONLY_WORKSPACE_ACTIONS.includes(a);
      assert.equal(iam.requireOwner(PRINCIPALS.owner, a, ws).ok, true, `the owner was refused ${a}`);
      assert.equal(iam.requireOwner(member, a, ws).ok, !ownerOnly, `a member's answer for ${a} (${gate}) changed`);
      assert.equal(iam.requireReadScope(PRINCIPALS.owner, a).ok, true, `the owner's read gate refused ${a}`);
    }
  });
});

/* ───────────── 3 · the dispatcher, executed ───────────── */

const PLANT_AFTER = "  const readScope = requireReadScope(auth, action);";
const PLANTED = SRC.replace(
  PLANT_AFTER,
  `  if (action === "planted_ungated") {\n    return json({ ok: true, planted: true });\n  }\n${PLANT_AFTER}`,
);
const SHARED = pathToFileURL(join(FUNCTIONS, "_shared") + "/").href;
const tmp = mkdtempSync(join(tmpdir(), "declared-gate-"));
const plantedPath = join(tmp, "planted-workspace.ts");
writeFileSync(plantedPath, PLANTED.replaceAll('from "../_shared/', `from "${SHARED}`));

const BASE = pathToFileURL(REPO_ROOT + "/").href;
const CONFIG = join(REPO_ROOT, "test", "harness", "supabase-plane", "deno.json");
const PROBE = `
const BASE = ${JSON.stringify(BASE)};
const fake = await import(BASE + "test/harness/supabase-plane/supabase-fake.js");
const { resetSupabaseFake, seedWorkspace, dump } = fake;
globalThis.fetch = (...a) => { throw new Error("unexpected fetch " + a[0]); };
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake");
console.error = () => {};
async function load(url) {
  let handler = null;
  const realServe = Deno.serve;
  Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
  await import(url);
  Deno.serve = realServe;
  if (!handler) throw new Error("no Deno.serve from " + url);
  return handler;
}
const real = await load(BASE + "supabase/functions/workspace/index.ts?v=declared-gate");
const planted = await load(${JSON.stringify(pathToFileURL(plantedPath).href)});
const OWNER = ${JSON.stringify(OWNER)};
async function call(handler, body, bearer) {
  const headers = { "content-type": "application/json" };
  if (bearer) headers.authorization = "Bearer " + bearer;
  const res = await handler(new Request("http://fn/workspace", { method: "POST", headers, body: JSON.stringify(body) }));
  let j = null; try { j = JSON.parse(await res.text()); } catch {}
  return { status: res.status, error: j?.error ?? null, planted: j?.planted === true };
}
resetSupabaseFake();
const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
const R = {};
R.ownerUndeclared = await call(real, { action: "no_such_action", workspace_id: ws.id }, OWNER);
R.anonUndeclared = await call(real, { action: "no_such_action" });
R.plantedByOwner = await call(planted, { action: "planted_ungated", workspace_id: ws.id }, OWNER);
R.plantedControl = await call(planted, { action: "list" }, OWNER);
const before = dump("workspaces").length;
R.strangerUndeclared = await call(real, { action: "no_such_action" }, "stranger@example.com");
R.companiesCreatedForStranger = dump("workspaces").length - before;
R.controlList = await call(real, { action: "list" }, OWNER);
console.log(JSON.stringify(R));
`;
writeFileSync(join(tmp, "probe.mjs"), PROBE);

let denoAvailable = true;
let R = null;
try {
  const out = execFileSync(
    "deno",
    ["run", "-A", "--quiet", "--no-lock", "--config", CONFIG, join(tmp, "probe.mjs")],
    { cwd: REPO_ROOT, encoding: "utf8", timeout: 170_000, stdio: ["ignore", "pipe", "pipe"] },
  );
  R = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (/ENOENT|not found/i.test(String(err?.message)) && !err?.stderr) denoAvailable = false;
  else throw new Error(`HARNESS failure, not a verdict: ${err?.message}\n--- probe stderr ---\n${err?.stderr || ""}`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

describe("3 · the real dispatcher refuses what the table does not declare", () => {
  it("the probe ran — deno is installed and the plant landed, or this layer proved nothing", () => {
    assert.ok(denoAvailable, "deno is not installed — this layer proved nothing (harness, not product)");
    assert.notEqual(PLANTED, SRC, "the plant anchor was not found — the planted copy IS the real handler");
    for (const k of ["ownerUndeclared", "anonUndeclared", "plantedByOwner", "plantedControl", "strangerUndeclared", "controlList"]) {
      assert.ok(R && R[k] !== undefined, `${k} did not run`);
    }
  });

  it("CONTROL: a declared read still answers the owner (the probe can reach a handler at all)", () => {
    assert.equal(R.controlList.status, 200, JSON.stringify(R.controlList));
    assert.equal(R.plantedControl.status, 200, "the planted copy cannot serve even `list` — its refusal below would prove nothing");
  });

  it("an undeclared action from the signed-in owner is 400 unknown action", () => {
    assert.equal(R.ownerUndeclared.status, 400, JSON.stringify(R.ownerUndeclared));
    assert.match(String(R.ownerUndeclared.error), /unknown action/);
  });

  it("a head added to the dispatcher with no declared gate is unreachable — its body never runs", () => {
    assert.equal(R.plantedByOwner.planted, false, "the undeclared head ran: the dispatcher is open by default");
    assert.equal(R.plantedByOwner.status, 400, JSON.stringify(R.plantedByOwner));
  });

  it("an undeclared action from a first-time sign-in creates no company", () => {
    assert.equal(R.strangerUndeclared.status, 400, JSON.stringify(R.strangerUndeclared));
    assert.equal(R.companiesCreatedForStranger, 0, "an undeclared action opened a company before it was refused");
  });

  it("an anonymous caller is still told only 401, whatever the name (no name enumeration before sign-in)", () => {
    assert.equal(R.anonUndeclared.status, 401, JSON.stringify(R.anonUndeclared));
  });
});
