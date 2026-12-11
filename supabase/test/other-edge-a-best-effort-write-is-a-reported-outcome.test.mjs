/**
 * A "BEST-EFFORT" WRITE WHOSE ERROR NOBODY READS IS NOT BEST-EFFORT.
 * IT IS UNOBSERVABLE.
 *
 * Five writes on this plane carried a comment promising the failure was
 * tolerated knowingly — a `catch` block whose comment said "best-effort" — around a call that
 * CANNOT REACH THAT CATCH. Measured here, executed, against the repository's
 * own pinned client: `@supabase/postgrest-js` sets `shouldThrowOnError = false`
 * and rejects only when it is true, and even a fetch rejection is converted
 * into a resolved `{ error }`. So an RLS refusal, a trigger, a duplicate key, a
 * new NOT NULL or a table this deployment has not migrated all vanished with no
 * exception, no log and no field — while the handler answered `ok`.
 *
 * That mechanism has already cost this project once, and report/index.ts still
 * carries the note: "measured 2026-08-16: the first shipped version omitted
 * them, the insert 23502'd inside the try/catch, and the 'report reaches the
 * room' fix silently reported nowhere." The 23502 was fixed. The thing that
 * hid it was left in place, armed for the next cause.
 *
 * THE RULE THIS GUARD ENFORCES, derived rather than listed: in these files,
 * every write to a table whose rows are the record something else READS BACK
 * must read its error. `mission_steps` is the only artifact a human has for
 * diagnosing an overnight run and the ledger `verify` cross-checks;
 * `employee_chat_messages` is the room the founder is looking at;
 * `skill_carries` empty "reads as 'no skill ever carried'"
 * (skill-carriage.ts:7); `missions` is where the lease that unblocks a worker
 * is released. The one write exempted is `environments`, a device cache keyed
 * by fingerprint that the next heartbeat re-derives seconds later — nothing
 * reads a lost refresh as a measured fact. The exemption is asserted to have
 * exactly one member so it cannot quietly grow.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const grant = await import(
  pathToFileURL(join(ROOT, "functions/_shared/employee-grant.ts")).href
);

/** Files in this territory that write to the plane. */
const WRITERS = [
  "functions/report/index.ts",
  "functions/answer/index.ts",
  "functions/_shared/employee-grant.ts",
];

/**
 * A cache the next call re-derives. See this file's header for why it is the
 * one write whose lost error changes nothing anybody reads back.
 */
const SELF_HEALING_TABLES = new Set(["environments"]);

/**
 * Every `await sr.from(...).insert|upsert|update(` in `src` whose result is
 * thrown away — i.e. the statement is not an assignment or a destructure.
 *
 * Anchored to the statement, never to a character count: from the write call
 * it walks back to the `await` that owns it and then to the start of that
 * line, and asks whether anything binds the result.
 */
function uncheckedWrites(src, file) {
  const found = [];
  const re = /\.(insert|upsert|update)\(/g;
  let m;
  while ((m = re.exec(src))) {
    const before = src.slice(0, m.index);
    const awaitAt = before.lastIndexOf("await ");
    if (awaitAt === -1) continue;
    const lineStart = before.lastIndexOf("\n", awaitAt) + 1;
    const head = src.slice(lineStart, awaitAt);
    if (head.includes("=")) continue; // `const { error } = await sr…` — checked
    const statement = src.slice(lineStart, m.index);
    const table = statement.match(/\.from\(\s*"([a-z_]+)"/)?.[1]
      ?? statement.match(/\.from\(\s*([A-Z_]+)\s*\)/)?.[1]
      ?? "unknown";
    found.push({ file, table, line: before.split("\n").length });
  }
  return found;
}

describe("the try/catch these writes leaned on cannot fire — executed", () => {
  const failing = (payload) => async () =>
    new Response(JSON.stringify(payload), {
      status: 404,
      headers: { "content-type": "application/json" },
    });

  it("a PostgREST error RESOLVES; it does not throw, so a catch never sees it", async () => {
    const sr = createClient("http://localhost:54321", "anon-key-not-real", {
      auth: { persistSession: false },
      global: {
        fetch: failing({
          code: "42P01",
          message: 'relation "public.skill_carries" does not exist',
        }),
      },
    });
    let threw = false;
    let result = null;
    try {
      result = await sr.from("skill_carries").upsert([{ id: 1 }], { ignoreDuplicates: true });
    } catch {
      threw = true;
    }
    assert.equal(threw, false, "if this ever throws, the catch blocks were real after all");
    assert.equal(result.error?.code, "42P01", "the failure came back as a value, unread by default");
    assert.equal(result.data, null);
  });

  it("even a transport failure comes back as a resolved error", async () => {
    const sr = createClient("http://localhost:54321", "anon-key-not-real", {
      auth: { persistSession: false },
      global: { fetch: async () => { throw new TypeError("fetch failed"); } },
    });
    let threw = false;
    let result = null;
    try {
      result = await sr.from("mission_steps").insert({ seq: 1 });
    } catch {
      threw = true;
    }
    assert.equal(threw, false);
    assert.match(String(result.error?.message), /fetch failed/);
  });
});

describe("recordEmployeeGrant reports what it managed to write — executed", () => {
  /** Minimal stub covering exactly the calls `recordEmployeeGrant` makes. */
  function stubClient({ stepError = null, carriageError = null } = {}) {
    const calls = [];
    return {
      calls,
      from(table) {
        return {
          select() { return this; },
          eq() { return this; },
          order() { return this; },
          limit() { return this; },
          /* Audit F250: after the carriage upsert, recordEmployeeGrant reads
           * the standing rows back to learn whose version they hold. Nothing
           * stands at another version here, so the upsert is this claim's. */
          in() { return this; },
          then(ok, ko) { return Promise.resolve({ data: [], error: null }).then(ok, ko); },
          maybeSingle: async () => ({ data: { seq: 4 }, error: null }),
          insert: async (row) => {
            calls.push({ table, op: "insert", row });
            return { data: null, error: stepError };
          },
          upsert: async (rows) => {
            calls.push({ table, op: "upsert", rows });
            return { data: null, error: carriageError };
          },
        };
      },
    };
  }

  const opts = {
    workspaceId: "ws-1",
    missionId: "m-1",
    hasEmployee: true,
    granted: [{ slug: "a-skill", version: 2 }],
    carries: [{ workspace_id: "ws-1", mission_id: "m-1", skill_id: "s-1" }],
  };

  it("both writes landing reads as true, and the rows really were sent", async () => {
    const sr = stubClient();
    const out = await grant.recordEmployeeGrant(sr, opts);
    assert.deepEqual(out, { step: true, carriage: true, errors: [] });
    assert.deepEqual(
      sr.calls.map((c) => `${c.table}:${c.op}`),
      ["mission_steps:insert", "skill_carries:upsert"],
    );
  });

  it("a failed carriage upsert is REPORTED, not swallowed", async () => {
    const sr = stubClient({
      carriageError: { code: "42P01", message: 'relation "public.skill_carries" does not exist' },
    });
    const out = await grant.recordEmployeeGrant(sr, opts);
    assert.equal(out.step, true);
    assert.equal(out.carriage, false, "false means the write was attempted and failed");
    assert.equal(out.errors.length, 1);
    /* CHANGED by the rework of audit F116. This asserted the database's
     * sentence ("does not exist") was in the error — and report start/claim
     * copy `errors` into the worker's response body. It is the table and a
     * fixed word now; the sentence goes to the function log. */
    assert.equal(out.errors[0], "skill_carries: insert_failed");
    assert.doesNotMatch(out.errors[0], /does not exist|relation/);
  });

  it("a failed grant step is REPORTED too, and both can fail at once", async () => {
    const sr = stubClient({
      stepError: { code: "23505", message: "duplicate key value violates unique constraint" },
      carriageError: { code: "42501", message: "new row violates row-level security policy" },
    });
    const out = await grant.recordEmployeeGrant(sr, opts);
    assert.deepEqual([out.step, out.carriage], [false, false]);
    assert.deepEqual(
      out.errors.map((e) => e.split(":")[0]),
      ["mission_steps", "skill_carries"],
    );
  });

  /* CHANGED by audit F249. This asserted that `granted: null` wrote nothing —
   * the behaviour that let a re-claim's verdict cite the PREVIOUS claim's
   * grant. An unreadable grant now writes its UNKNOWN boundary step (no
   * `skills` key); only the carriage, with no rows, is NOT ATTEMPTED. */
  it("nothing to write is null — NOT ATTEMPTED, which is not the same as false", async () => {
    const sr = stubClient();
    const out = await grant.recordEmployeeGrant(sr, { ...opts, granted: null, carries: [] });
    assert.deepEqual(out, { step: true, carriage: null, errors: [] });
    assert.deepEqual(sr.calls.map((c) => `${c.table}:${c.op}`), ["mission_steps:insert"],
      "the UNKNOWN grant step is written; the empty carriage is not attempted");
    assert.equal("skills" in sr.calls[0].row.payload, false, "an unread grant carries no skills list");
  });

  it("a write that fails still never fails the caller", async () => {
    const sr = stubClient({ stepError: { message: "boom" }, carriageError: { message: "boom" } });
    await assert.doesNotReject(() => grant.recordEmployeeGrant(sr, opts));
  });

  it("bindEmployeeGrant carries the record out to the caller", async () => {
    const src = read("functions/_shared/employee-grant.ts");
    assert.match(src, /return \{ \.\.\.read, recorded \};/);
    const report = read("functions/report/index.ts");
    assert.match(
      report,
      /recorded: grantRecorded,/,
      "the claim response must carry it — a record nobody is handed is not reported",
    );
    assert.match(
      report,
      /grant_step: started\.recorded\.step,/,
      "and so must the start response",
    );
  });
});

describe("no write on this plane's evidence tables discards its error", () => {
  it("finds nothing unchecked outside the one self-healing cache", () => {
    const offenders = WRITERS
      .flatMap((f) => uncheckedWrites(read(f), f))
      .filter((w) => !SELF_HEALING_TABLES.has(w.table));
    assert.deepEqual(
      offenders.map((w) => `${w.file}:${w.line} → ${w.table}`),
      [],
      "these writes throw their result away, and postgrest resolves failures "
        + "rather than throwing — so each of these is a row that can silently "
        + "not exist while the handler answers ok",
    );
  });

  it("the scanner is not vacuous — it finds a discarded write when there is one", () => {
    const sample = [
      'async function f() {',
      '  await sr.from("mission_steps").insert({ seq: 1 });',
      '  const { error } = await sr.from("mission_steps").insert({ seq: 2 });',
      '}',
    ].join("\n");
    const found = uncheckedWrites(sample, "sample.ts");
    assert.equal(found.length, 1, "exactly the unassigned one");
    assert.equal(found[0].table, "mission_steps");
  });

  it("the exemption is one named cache, and cannot grow by accident", () => {
    assert.deepEqual([...SELF_HEALING_TABLES], ["environments"]);
  });
});

describe("the close says whether its ledger head and its echo landed", () => {
  const src = read("functions/report/index.ts");

  it("the ledger-head citation reads its insert error", () => {
    assert.match(src, /const \{ error: headErr \} = await sr\.from\("mission_steps"\)\.insert\(\{/);
    assert.match(src, /headRecorded = !headErr;/);
  });

  it("and the close response reports it, with null meaning NOT ATTEMPTED", () => {
    const at = src.indexOf('note: "close is the worker\'s report — PASS requires a Verdict row"');
    assert.notEqual(at, -1, "the close response moved — re-anchor this guard");
    const block = src.slice(at, src.indexOf("});", at));
    assert.match(block, /ledger_head: headRecorded/);
    assert.match(block, /chat_echo: chatEcho/);
    assert.match(block, /errors: \[/);
  });

  it("the chat echo reads its insert error rather than leaning on the catch", () => {
    assert.match(
      src,
      /const \{ error: echoErr \} = await sr\.from\("employee_chat_messages"\)\.insert\(\{/,
      "the 2026-08-16 incident was hidden by exactly this write being unread",
    );
    assert.match(src, /chatEcho = !echoErr;/);
  });

  it("the seq-1 plan step on start reads its error too", () => {
    assert.match(src, /const \{ error: planStepErr \} = await sr\.from\("mission_steps"\)\.insert\(\{/);
    assert.match(src, /plan_step: !planStepErr,/);
  });

  it("the learning timeline note reads its error", () => {
    assert.match(src, /const \{ error: noteErr \} = await sr\.from\("mission_steps"\)\.insert\(\{/);
    assert.match(src, /timeline_note: timelineNote,/);
  });
});

describe("an answer that could not release the lease says so", () => {
  const src = read("functions/answer/index.ts");

  it("reads the release error instead of discarding it", () => {
    /* Audit F11: the release is now a conditional update that also reads
     * back whether a row matched; the error is still read, never discarded. */
    assert.match(src, /const \{ data: released, error: relErr \} = await sr\.from\("missions"\)\.update\(\{/);
    assert.match(src, /leaseReleased = !relErr && /);
  });

  it("and reports it, because ok:true otherwise claims a worker was unblocked", () => {
    assert.match(src, /lease_released: leaseReleased,/);
  });
});
