/**
 * A SERVER FAILURE NAMES NO TABLE. Audit 2026-09-28.
 *
 * The workspace handler answered a failed query with the database's own
 * sentence — `json({ error: someErr.message }, 500)`, eighty-odd times, and a
 * catch-all `json({ error: String(e.message) }, 500)` for anything that threw.
 * A PostgREST message names relations, columns, constraints and sometimes the
 * offending value, so every transient failure handed the caller a piece of
 * the schema.
 *
 * Now the client gets `code: "internal_error"` and a sentence this repository
 * wrote, the handler's `reason` word where it had one, and the database's
 * sentence goes to the function log (`_shared/client-error.ts`).
 *
 * Three layers, each proven:
 *   1. the helper, executed;
 *   2. the handler, EXECUTED under Deno with a table failing in PostgREST's
 *      shape and a planted marker in the message — the marker must reach the
 *      log and never the body (test/harness/supabase-plane/server-error-probe.mjs);
 *   3. a source guard over every response key that used to carry `.message`,
 *      with a planted-defect proof that it fires.
 */
import { it, before, after } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { blankComments } from "../../test/tests-source-block.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(ROOT, "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

let ce;
before(async () => {
  ce = await import(pathToFileURL(join(ROOT, "functions/_shared/client-error.ts")).href);
});

describe("internalError — the helper", () => {
  const logged = [];
  const realError = console.error;
  before(() => { console.error = (...a) => { logged.push(a.map(String).join(" ")); }; });
  after(() => { console.error = realError; });

  it("gives the client a code and a sentence, and the log the database's detail", () => {
    logged.length = 0;
    const err = { code: "42703", message: 'column workspaces.cli_token_hash does not exist', details: "d", hint: "h" };
    const body = ce.internalError("skills", err);
    assert.deepEqual(body, { error: ce.GENERIC_INTERNAL_ERROR, code: "internal_error" });
    assert.doesNotMatch(JSON.stringify(body), /cli_token_hash|workspaces|42703/);
    assert.equal(logged.length, 1);
    const line = JSON.parse(logged[0]);
    assert.equal(line.level, "error");
    assert.equal(line.where, "skills");
    assert.equal(line.message, err.message);
    assert.equal(line.code, "42703");
  });

  it("keeps the handler's own sentence when it had one", () => {
    const body = ce.internalError("advance", { message: "relation x" }, "missions could not be read");
    assert.deepEqual(body, { error: "missions could not be read", code: "internal_error" });
  });

  it("with no error object nothing failed on the server: the sentence alone, no code, no log line", () => {
    logged.length = 0;
    assert.deepEqual(ce.internalError("revoke_cli_token", null, "revoke wrote no row"), { error: "revoke wrote no row" });
    assert.deepEqual(ce.internalError("x", undefined), { error: ce.GENERIC_INTERNAL_ERROR });
    assert.equal(logged.length, 0);
  });

  it("a thrown Error and a thrown string are both logged, never returned", () => {
    logged.length = 0;
    const body = ce.internalError("catch", new Error("boom on public.secret_table"));
    assert.doesNotMatch(JSON.stringify(body), /secret_table/);
    assert.match(logged[0], /secret_table/);
    ce.internalError("catch", "a bare string about public.other_table");
    assert.match(logged[1], /other_table/);
  });

  it("a log line is capped, and a log that throws does not become the answer", () => {
    logged.length = 0;
    ce.internalError("big", { message: "x".repeat(5000) });
    assert.ok(JSON.parse(logged[0]).message.length <= 501);
    console.error = () => { throw new Error("stderr is gone"); };
    try {
      assert.deepEqual(ce.internalError("x", { message: "m" }), { error: ce.GENERIC_INTERNAL_ERROR, code: "internal_error" });
    } finally {
      console.error = (...a) => { logged.push(a.map(String).join(" ")); };
    }
  });
});

describe("executed: the real handler with a table failing the way PostgREST fails", () => {
  let probe = null;
  before(() => {
    try {
      const out = execFileSync("deno", ["run", "-A", join(REPO, "test/harness/supabase-plane/server-error-probe.mjs")], {
        cwd: REPO, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"],
      });
      probe = { denoAvailable: true, results: JSON.parse(out.trim().split("\n").pop()) };
    } catch (err) {
      if (/ENOENT|not found/i.test(String(err?.message))) probe = { denoAvailable: false, results: null };
      else throw err;
    }
  });

  it("deno is installed, or this block proves nothing and says so", () => {
    assert.ok(probe.denoAvailable, "deno is not installed — every assertion in this block is NOT_MEASURED, not passing");
  });

  const CASES = {
    skills: null,
    social_slots: "social_slots_read_failed",
    schedules: "schedules_read_failed",
    list_repositories: "repositories_list_read_failed",
    connection_health: "connection_health_unreadable",
    department_subscriptions: null,
    unregister_push: "push_unregister_failed",
    catch_all: null,
  };

  for (const [name, reason] of Object.entries(CASES)) {
    it(`${name}: a 500 with code internal_error, the marker in the log and nowhere in the body`, () => {
      const { marker } = probe.results;
      const r = probe.results[name];
      assert.ok(r, `${name} was not probed`);
      assert.equal(r.control.status, 200, `${name}'s control call did not succeed — the probe measures a broken fixture`);
      assert.equal(r.failed.status, 500, `${name} failed with ${r.failed.status}`);
      assert.ok(!r.failed.text.includes(marker), `${name} handed the database's sentence to the client: ${r.failed.text}`);
      assert.doesNotMatch(r.failed.text, /duplicate key|constraint|relation "|does not exist/);
      const body = JSON.parse(r.failed.text);
      assert.equal(body.code, "internal_error");
      assert.equal(typeof body.error, "string");
      if (reason) assert.equal(body.reason, reason, `${name} lost its reason word`);
      assert.ok(r.log.some((l) => l.includes(marker)), `${name}: the detail never reached the log`);
    });
  }
});

/**
 * THE SOURCE GUARD. Every key a response used to carry a database sentence
 * under, on the lines the handler builds a response from. Advance's `why:`
 * diagnostics are deliberately outside it (see the lane report): this guard
 * names what it covers rather than implying it covers everything.
 */
/* `[a-z][a-z_]*_error`, not `[a-z]+_error`: the lookbehind refused the
 * `_` before `read` in `pair_read_error`, so a key with two underscores was
 * invisible to all three patterns (F90). The fourth pattern is the
 * pre-flattened shape — a helper's `.error` string, or a `fault` / `authFault`
 * the code already pulled out of `.message` — interpolated into a sentence. */
const KEY = String.raw`(?<![\w.])(error|note|[a-z][a-z_]*_error):\s*`;
const RAW = [
  new RegExp(KEY + String.raw`(?:String\()?\(?[A-Za-z_][\w.]*(?:\s+as\s+Error\))?\??\.message\b`),
  new RegExp(KEY + String.raw`\`[^\`]*\$\{[^}]*\.message`),
  new RegExp(KEY + String.raw`msg\b`),
  new RegExp(KEY + String.raw`\`[^\`]*\$\{[^}]*(?:\.error\b|\b[a-z]*[fF]ault\b)`),
];

function rawSites(code) {
  const out = [];
  code.split("\n").forEach((line, i) => {
    if (RAW.some((rx) => rx.test(line))) out.push(`${i + 1}: ${line.trim()}`);
  });
  return out;
}

/**
 * The same sentence, one step removed (F57): `const x = … err.message …;`
 * and then `parent_refuse_error: x` read clean to RAW, which looks at a
 * response key's own line. Every local whose initialiser reads `.message` is
 * followed to the response keys RAW guards.
 */
function launderedSites(code) {
  const holders = new Set();
  for (const m of code.matchAll(/(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=([^;]*?)\.message\b[^;]*;/g)) holders.add(m[1]);
  const out = [];
  code.split("\n").forEach((line, i) => {
    for (const name of holders) {
      if (new RegExp(`(?<![\\w.])(error|note|[a-z_]+_error):\\s*${name}\\b`).test(line)) {
        out.push(`${i + 1}: ${line.trim()}`);
      }
    }
  });
  return out;
}

describe("no response in the workspace handler carries a database sentence", () => {
  let CODE;
  before(() => {
    CODE = blankComments(read("functions/workspace/index.ts"));
  });

  it("no error / note / *_error key is built from .message", () => {
    assert.deepEqual(rawSites(CODE), []);
  });

  it("nor from a local that holds a .message", () => {
    assert.deepEqual(launderedSites(CODE), []);
  });

  it("PLANTED DEFECT: the laundering guard fires on the shape start_fleet_mission shipped", () => {
    const planted = [
      "        const refuseText = refuseErr",
      '          ? String(refuseErr.message || refuseErr.code || "update failed").slice(0, 300)',
      "          : null;",
      "          ...(refuseText ? { parent_refuse_error: refuseText } : {}),",
    ].join("\n");
    assert.equal(launderedSites(`${CODE}\n${planted}`).length, 1, "the guard missed a .message laundered through a local");
  });

  it("_shared/deletion.ts — delete_account's refusals — carries no database or Auth sentence either (F90)", () => {
    assert.deepEqual(rawSites(blankComments(read("functions/_shared/deletion.ts"))), []);
  });

  it("complete_device_pair answers before any sign-in, so its refusal carries no detail (F90)", () => {
    const at = CODE.indexOf('if (action === "complete_device_pair") {');
    assert.ok(at > 0, "the pre-auth pairing door is where this file expects it");
    const block = CODE.slice(at, CODE.indexOf("\n  }\n", at));
    const refusals = [...block.matchAll(/readRefusal\(\{[\s\S]*?\}\)/g)].map((m) => m[0]);
    assert.ok(refusals.length >= 1, "the unreadable-company refusal is where this file expects it");
    for (const r of refusals) assert.match(r, /fault: null,/, `an anonymous caller is handed the database's sentence: ${r}`);
  });

  /* A HELPER CAN FLATTEN THE SENTENCE BEFORE THE HANDLER SEES IT (F157).
   * `forgetSubscription` returned `{ error: String(error.message) }`, the
   * handler answered `json({ error: dropped.error })`, and no `.message` was
   * on the response line for the patterns above to see. (The helper now logs
   * and returns its own sentence; unregister_push answers internalError too.)
   * So: every `_shared` export whose returned `error` is built from
   * `.message` is found, and the handler may not hand that result's `.error`
   * to a caller. OPEN names the forwards known on 2026-09-29 that no fix has
   * reached yet; a site that is fixed must come off it, and a new one may not
   * join it. The three employee-chat helpers came off the same day: audit F13
   * made employee-chat.ts log and return its own sentence. */
  const OPEN = new Set(["fetchLinkedAccounts"]);
  const rawHelpers = () => {
    const dir = join(ROOT, "functions/_shared");
    const names = new Set();
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".ts"))) {
      const src = blankComments(readFileSync(join(dir, f), "utf8"));
      const starts = [...src.matchAll(/export (?:async )?function (\w+)\s*(?:<[^>]*>)?\(/g)];
      starts.forEach((m, k) => {
        const body = src.slice(m.index, k + 1 < starts.length ? starts[k + 1].index : src.length);
        if (/\berror:\s*(?:String\()?\(*\s*\w+(?:\s+as\s+[^)]*\))?\)?\??\.message\b/.test(body)) names.add(m[1]);
      });
    }
    return names;
  };
  const forwards = (code, helpers) => {
    const out = [];
    for (const m of code.matchAll(/const (\w+) = await (\w+)\(/g)) {
      if (!helpers.has(m[2])) continue;
      if (new RegExp(`(?<![\\w.])(error|note|[a-z][a-z_]*_error):\\s*${m[1]}\\.error\\b`).test(code)) out.push(m[2]);
    }
    return out;
  };

  it("no helper result that carries a database sentence is handed to a caller (F157)", () => {
    const helpers = rawHelpers();
    assert.ok(helpers.has("fetchLinkedAccounts"), "HARNESS: the scan must find a helper OPEN names, or it is reading nothing");
    assert.ok(!helpers.has("forgetSubscription"), "forgetSubscription flattens the database's sentence into its .error again");
    const found = forwards(CODE, helpers);
    assert.deepEqual(found.filter((n) => !OPEN.has(n)), [], "a helper's raw `.error` reaches a response");
    assert.deepEqual([...OPEN].filter((n) => !found.includes(n)), [],
      "these are fixed now and must come off OPEN — a list that keeps closed items is stale");
  });

  it("PLANTED DEFECT: the helper-result guard fires on the shape it replaced", () => {
    /* The shape unregister_push shipped, on a helper that still flattens
     * (forgetSubscription itself no longer does, so it cannot be the plant). */
    const helpers = rawHelpers();
    const planted = `${CODE}\n      const dropped2 = await fetchLinkedAccounts(sr, workspace);\n      if (!dropped2.ok) return json({ error: dropped2.error }, 500);`;
    assert.equal(forwards(planted, helpers).length, forwards(CODE, helpers).length + 1, "the guard missed a helper's .error handed to a caller");
  });

  it("the catch-all hands the client internalError, not the thrown message", () => {
    const tail = CODE.slice(CODE.lastIndexOf("} catch (e) {"));
    assert.match(tail, /return json\(\{ \.\.\.internalError\(action, e\) \}, 500\);/);
  });

  it("every internalError call names the action it failed in", () => {
    const calls = [...CODE.matchAll(/internalError\(\s*([^,)]+)/g)].map((m) => m[1].trim());
    assert.ok(calls.length >= 80, `only ${calls.length} internalError calls — the sweep was not applied`);
    for (const where of calls) assert.equal(where, "action", `internalError(${where}, …) — the log line cannot say where it failed`);
  });

  it("PLANTED DEFECT: the guard fires on each shape it replaced", () => {
    for (const planted of [
      '      if (x) return json({ error: skillsErr.message }, 500);',
      '      return json({ error: casErr?.message || "propose_plan failed" }, 500);',
      '    return json({ error: String((e as Error).message || e) }, 500);',
      '      if (mapErr) return json({ ok: false, map: null, map_error: mapErr.message }, 500);',
      '          error: `could not read missions: ${runningErr.message}`,',
      '        return json({ error: msg + hint }, 500);',
      '          note: connErr.message || "connections query failed",',
      '            ? { pair_read_error: String(livePairErr.message || livePairErr.code || "read failed").slice(0, 300) }',
      '          error: `could not remove this company\'s uploaded files (${storageSweep.bucket ?? "no bucket"}, ${storageSweep.stage}): ${storageSweep.error}`,',
      '  error: `could not read the companies this account owns or belongs to: ${fault.slice(0, 300)}`,',
      '      error: `the sign-in account could not be deleted: ${authFault.slice(0, 300)}`,',
    ]) {
      assert.equal(rawSites(`${CODE}\n${planted}`).length, 1, `the guard missed: ${planted.trim()}`);
    }
  });
});
