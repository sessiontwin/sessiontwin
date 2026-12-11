/**
 * A DELETED COMPANY'S FILES LEAVE WITH IT.
 *
 * `delete_workspace` (and `delete_account`, which routes into it) removed a
 * company's rows by cascade and left its uploaded files in Supabase Storage —
 * the `social_media` rows went, the images and videos stayed
 * (the 2026-09-27 data-map draft, §3.1, question 2). The fix is
 * `_shared/company-storage.ts`, called by the `delete_workspace` block BEFORE
 * the root row is deleted.
 *
 * FOUR LAYERS:
 *
 *   1. THE BUCKET LIST, DERIVED — every bucket the migrations create and every
 *      bucket the edge functions name is in COMPANY_STORAGE_BUCKETS. A new
 *      bucket nobody added there fails here, not in production.
 *   2. `removeCompanyStorage` DIRECTLY, against a stub Storage client whose
 *      `list(folder)` answers direct children of a RAW string prefix (no
 *      slash added for the caller), so a caller that dropped the trailing
 *      slash would see a prefix-sharing company's files — and delete them.
 *   3. FAIL CLOSED — a listing error, a removal error, a throw, a removal with
 *      no result and files still there after removal are each a failure that
 *      names its bucket and stage.
 *   4. THE HANDLER, EXECUTED under node (the technique
 *      `an-account-can-be-deleted-not-only-a-workspace.test.mjs` uses): files
 *      are removed before the company row; a storage error returns 502
 *      `storage_delete_failed` and deletes NO row.
 *
 * NOT proved here: the hosted Storage API's own prefix semantics. The stub
 * copies the documented shape (direct children, folders with a null id); a
 * live project is the only thing that proves the platform agrees.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { register } from "node:module";
import { blankComments } from "../../test/tests-source-block.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const cs = await import(pathToFileURL(join(ROOT, "functions/_shared/company-storage.ts")).href);
const { COMPANY_STORAGE_BUCKETS, removeCompanyStorage, companyStoragePrefix } = cs;
const BUCKETS = COMPANY_STORAGE_BUCKETS.map((b) => b.bucket);

/**
 * A stub Storage client. `objects` is bucket -> Set(key). `list(folder)`
 * matches keys by RAW `startsWith(folder)` and returns the direct children
 * after it — files with an id, folders with a null id — paginated by
 * limit/offset. `faults` injects errors per bucket and stage.
 */
function stubStorage(objects, faults = {}) {
  const calls = [];
  const client = {
    from(bucket) {
      const keys = (objects[bucket] ||= new Set());
      const f = faults[bucket] || {};
      return {
        async list(folder, opts = {}) {
          calls.push(["list", bucket, folder]);
          if (f.listThrows) throw new Error("socket hang up");
          if (f.listError) return { data: null, error: { message: "storage unavailable" } };
          const seen = new Map();
          for (const k of keys) {
            if (!k.startsWith(folder)) continue;
            const rest = k.slice(folder.length);
            const cut = rest.indexOf("/");
            if (cut < 0) seen.set(rest, { name: rest, id: `id-${k}` });
            else seen.set(rest.slice(0, cut), { name: rest.slice(0, cut), id: null });
          }
          const all = [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
          const offset = Number(opts.offset || 0);
          return { data: all.slice(offset, offset + Number(opts.limit || 100)), error: null };
        },
        async remove(paths) {
          calls.push(["remove", bucket, [...paths]]);
          if (f.removeThrows) throw new Error("connection reset");
          if (f.removeError) return { data: null, error: { message: "permission denied for bucket" } };
          if (f.removeNoResult) return { data: null, error: null };
          if (f.removeIgnored) return { data: [], error: null };
          for (const p of paths) keys.delete(p);
          return { data: paths.map((name) => ({ name })), error: null };
        },
      };
    },
  };
  return { client, calls };
}

const A = "3f1c9a2e-0000-4000-8000-00000000000a";
const A2 = `${A}2`; // shares A's whole id as a prefix — the "abc" vs "abc2" case

function seeded() {
  const objects = {};
  for (const b of BUCKETS) {
    objects[b] = new Set([
      `${A}/m1.jpg`, `${A}/m2.mp4`, `${A}/nested/m3.png`,
      `${A2}/theirs.jpg`, `${A2}/nested/theirs2.png`,
      `other-company/x.jpg`,
    ]);
  }
  return objects;
}

/* ── 1. the bucket list is derived, not remembered ─────────────────────── */

function walk(dir, ext, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, ext, out);
    else if (p.endsWith(ext)) out.push(p);
  }
  return out;
}

describe("every bucket that can hold a company's files is covered", () => {
  it("every bucket a migration creates is in COMPANY_STORAGE_BUCKETS", () => {
    const created = new Set();
    for (const f of walk(join(ROOT, "migrations"), ".sql")) {
      const sql = readFileSync(f, "utf8").replace(/--[^\n]*/g, "");
      for (const m of sql.matchAll(/insert\s+into\s+storage\.buckets[^;]*?values\s*\(\s*'([^']+)'/gi)) created.add(m[1]);
    }
    assert.ok(created.size >= 1, "no bucket found in the migrations — the scan is blind, not the plane empty");
    for (const b of created) assert.ok(BUCKETS.includes(b), `bucket ${b} is created by a migration and not emptied on deletion`);
  });

  it("every bucket the edge functions name is in COMPANY_STORAGE_BUCKETS", () => {
    const named = new Set();
    let calls = 0;
    for (const f of walk(join(ROOT, "functions"), ".ts")) {
      const src = blankComments(readFileSync(f, "utf8"));
      for (const m of src.matchAll(/export\s+const\s+(\w*BUCKET\w*)\s*=\s*["']([^"']+)["']/g)) named.add(m[2]);
      for (const m of src.matchAll(/storage\s*\.\s*from\(\s*["']([^"']+)["']/g)) named.add(m[1]);
      calls += (src.match(/storage\s*\.\s*from\(/g) || []).length;
    }
    assert.ok(calls >= 1, "no storage call found in the functions — the scan is blind");
    for (const b of named) assert.ok(BUCKETS.includes(b), `bucket ${b} is used by an edge function and not emptied on deletion`);
  });

  it("the media bucket's keys are prefixed by the company id and a slash — the scope removeCompanyStorage lists", async () => {
    const sm = await import(pathToFileURL(join(ROOT, "functions/_shared/social-media-edge.ts")).href);
    assert.ok(BUCKETS.includes(sm.MEDIA_BUCKET));
    assert.ok(sm.storagePath(A, "m", "jpg").startsWith(companyStoragePrefix(A)));
    assert.equal(companyStoragePrefix(A), `${A}/`);
  });
});

/* ── 2. exactly this company's files, in every bucket ───────────────────── */

describe("removeCompanyStorage removes this company's files and no one else's", () => {
  it("every file of the company is removed from every bucket, nested ones included", async () => {
    const objects = seeded();
    const { client } = stubStorage(objects);
    const r = await removeCompanyStorage(client, A);
    assert.equal(r.ok, true, JSON.stringify(r));
    for (const b of BUCKETS) {
      assert.deepEqual([...objects[b]].filter((k) => k.startsWith(`${A}/`)), [], `${b} still holds the company's files`);
      assert.equal(r.removed[b], 3);
    }
  });

  it("a company whose id starts with this company's id keeps every file", async () => {
    const objects = seeded();
    const { client, calls } = stubStorage(objects);
    await removeCompanyStorage(client, A);
    for (const b of BUCKETS) {
      assert.deepEqual([...objects[b]].sort(), [`${A2}/nested/theirs2.png`, `${A2}/theirs.jpg`, "other-company/x.jpg"]);
    }
    for (const [op, , arg] of calls) {
      if (op === "list") assert.ok(arg.startsWith(`${A}/`), `listed outside the company: ${arg}`);
      if (op === "remove") for (const k of arg) assert.ok(k.startsWith(`${A}/`), `removed outside the company: ${k}`);
    }
  });

  it("more files than one page — every page listed, every file removed in chunks", async () => {
    const objects = {};
    for (const b of BUCKETS) objects[b] = new Set(Array.from({ length: 2345 }, (_, i) => `${A}/f${String(i).padStart(5, "0")}.jpg`));
    const { client, calls } = stubStorage(objects);
    const r = await removeCompanyStorage(client, A);
    assert.equal(r.ok, true, JSON.stringify(r));
    for (const b of BUCKETS) {
      assert.equal(objects[b].size, 0);
      assert.equal(r.removed[b], 2345);
      for (const [op, bk, arg] of calls) if (op === "remove" && bk === b) assert.ok(arg.length <= 1000);
    }
  });

  it("a company with no files — ok, zero removed, no removal call", async () => {
    const { client, calls } = stubStorage({});
    const r = await removeCompanyStorage(client, A);
    assert.equal(r.ok, true);
    for (const b of BUCKETS) assert.equal(r.removed[b], 0);
    assert.equal(calls.filter(([op]) => op === "remove").length, 0);
  });

  it("an id that is not a safe prefix is refused before any call", async () => {
    for (const bad of ["", "a/b", "a%", "a_b", "..", null, undefined, 42]) {
      const { client, calls } = stubStorage(seeded());
      const r = await removeCompanyStorage(client, bad);
      assert.equal(r.ok, false, String(bad));
      assert.equal(r.stage, "prefix");
      assert.equal(calls.length, 0, `a call was made for ${String(bad)}`);
    }
  });
});

/* ── 3. a storage failure fails closed and says where ──────────────────── */

describe("a storage failure is a failure, never an empty bucket", () => {
  const cases = [
    ["listError", "list"], ["listThrows", "list"],
    ["removeError", "remove"], ["removeThrows", "remove"], ["removeNoResult", "remove"],
    ["removeIgnored", "verify"],
  ];
  for (const [fault, stage] of cases) {
    it(`${fault} — ok:false at stage ${stage}, the bucket named`, async () => {
      const b = BUCKETS[0];
      const { client } = stubStorage(seeded(), { [b]: { [fault]: true } });
      const r = await removeCompanyStorage(client, A);
      assert.equal(r.ok, false);
      assert.equal(r.bucket, b);
      assert.equal(r.stage, stage);
      assert.ok(r.error.length > 0);
    });
  }
});

/* ── 4. the handler, executed ───────────────────────────────────────────── */

const HANDLER_ENV = { SUPABASE_URL: "http://supabase.test", SUPABASE_SERVICE_ROLE_KEY: "service-role-test" };
let capturedHandler = null;
globalThis.Deno = { serve: (h) => { capturedHandler = h; }, env: { get: (k) => HANDLER_ENV[k] } };
const plane = { db: {}, objects: {}, faults: {}, events: [], authUser: null };
globalThis.__companyStorageTestCreateClient = () => memoryClient();
register(
  "data:text/javascript," + encodeURIComponent(
    "export async function resolve(s, c, n) {"
    + " if (s.startsWith('https://esm.sh/@supabase/supabase-js')) return { shortCircuit: true, url:"
    + " 'data:text/javascript,export function createClient(){return globalThis.__companyStorageTestCreateClient()}' };"
    + " return n(s, c); }",
  ),
);
await import(pathToFileURL(join(ROOT, "functions/workspace/index.ts")).href);

function memoryClient() {
  const from = (table) => {
    const st = { op: "select", filters: [], single: false, head: false, count: false };
    const matching = () => (plane.db[table] || []).filter((r) => st.filters.every((f) => f(r)));
    const b = {
      select(_c, o) { st.head = !!o?.head; st.count = !!o?.count; return b; },
      eq(k, v) { st.filters.push((r) => r[k] === v); return b; },
      neq(k, v) { st.filters.push((r) => r[k] !== v); return b; },
      in(k, v) { st.filters.push((r) => v.includes(r[k])); return b; },
      contains(k, v) { st.filters.push((r) => v.every((x) => (r[k] || []).includes(x))); return b; },
      is: () => b, gt: () => b, gte: () => b, lt: () => b, lte: () => b, not: () => b, or: () => b,
      ilike: () => b, order: () => b, limit: () => b, range: () => b,
      insert(v) { st.op = "insert"; st.val = v; return b; },
      upsert(v) { st.op = "insert"; st.val = v; return b; },
      update(v) { st.op = "update"; st.val = v; return b; },
      delete() { st.op = "delete"; return b; },
      maybeSingle() { st.single = true; return b; },
      single() { st.single = true; return b; },
      then(ok, bad) {
        let rows;
        if (st.op === "delete") {
          rows = matching();
          plane.db[table] = (plane.db[table] || []).filter((r) => !rows.includes(r));
          plane.events.push(`delete ${table} ${rows.map((r) => r.id).join(",")}`);
        } else if (st.op === "insert") {
          const row = { id: `${table}-${plane.events.length}`, deleted_at: "2026-09-28T00:00:00Z", ...st.val };
          (plane.db[table] ||= []).push(row);
          plane.events.push(`insert ${table}`);
          rows = [row];
        } else {
          rows = matching();
        }
        const data = st.single ? (rows[0] ?? null) : st.head ? null : rows;
        return Promise.resolve({ data, error: null, count: st.count ? rows.length : null }).then(ok, bad);
      },
    };
    return b;
  };
  const { client: storage } = stubStorage(plane.objects, plane.faults);
  const logged = {
    from(bucket) {
      const inner = storage.from(bucket);
      return {
        list: (...a) => inner.list(...a),
        remove: async (keys) => {
          plane.events.push(`remove ${bucket} ${keys.join(",")}`);
          return inner.remove(keys);
        },
      };
    },
  };
  return {
    from,
    storage: logged,
    rpc: async () => ({ data: null, error: null }),
    auth: {
      getUser: async () => plane.authUser
        ? { data: { user: plane.authUser }, error: null }
        : { data: { user: null }, error: { message: "bad jwt" } },
      admin: { deleteUser: async (id) => { plane.events.push(`deleteUser ${id}`); return { data: null, error: null }; } },
    },
  };
}

describe("workspace/index.ts delete_workspace — the real handler, executed under node", () => {
  const THEM = "them@acme.test";
  function reset(faults = {}) {
    plane.db = {
      workspaces: [{
        id: A, name: "Acme Robotics", owner_email: THEM, member_emails: [THEM],
        created_at: "2026-01-01T00:00:00Z", plan: "pro", acl_epoch: 0,
      }],
      social_media: [{ id: "sm-1", workspace_id: A, storage_path: `${A}/m1.jpg` }],
    };
    for (const k of Object.keys(plane.objects)) delete plane.objects[k];
    Object.assign(plane.objects, seeded());
    for (const k of Object.keys(plane.faults)) delete plane.faults[k];
    Object.assign(plane.faults, faults);
    plane.events = [];
    plane.authUser = { id: "user-them", email: THEM, email_confirmed_at: "2025-01-01T00:00:00.000Z" };
  }
  async function post(body) {
    assert.equal(typeof capturedHandler, "function", "workspace/index.ts did not hand Deno.serve a handler");
    const res = await capturedHandler(new Request("http://edge.test/functions/v1/workspace", {
      method: "POST",
      headers: { authorization: "Bearer browser-session-jwt", "content-type": "application/json" },
      body: JSON.stringify(body),
    }));
    return { status: res.status, body: await res.json() };
  }

  it("200 — every file of theirs is removed, BEFORE the company row, and the prefix-sharing company keeps its files", async () => {
    reset();
    const r = await post({ action: "delete_workspace", confirm: "Acme Robotics" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    for (const b of BUCKETS) {
      assert.deepEqual([...plane.objects[b]].sort(), [`${A2}/nested/theirs2.png`, `${A2}/theirs.jpg`, "other-company/x.jpg"]);
    }
    const firstRemove = plane.events.findIndex((e) => e.startsWith("remove "));
    const rowDelete = plane.events.indexOf(`delete workspaces ${A}`);
    assert.ok(firstRemove >= 0, "no file was removed through the Storage API");
    assert.ok(rowDelete >= 0, "the company row was not deleted");
    assert.ok(firstRemove < rowDelete, "the rows went before the files — a failure after that cannot be retried");
    assert.deepEqual(r.body.files_removed, Object.fromEntries(BUCKETS.map((b) => [b, 3])));
  });

  for (const fault of ["listError", "removeError", "removeThrows", "removeIgnored"]) {
    it(`a storage failure (${fault}) — 502 storage_delete_failed, NO row deleted, nothing written, the company still stands`, async () => {
      reset({ [BUCKETS[0]]: { [fault]: true } });
      const r = await post({ action: "delete_workspace", confirm: "Acme Robotics" });
      assert.equal(r.status, 502, JSON.stringify(r.body));
      assert.equal(r.body.reason, "storage_delete_failed");
      assert.equal(r.body.deleted, false);
      assert.match(r.body.error, new RegExp(BUCKETS[0]));
      assert.deepEqual(plane.events.filter((e) => !e.startsWith("remove ")), [], "a row was written or deleted after a storage failure");
      assert.equal(plane.db.workspaces.length, 1);
      assert.equal(plane.db.social_media.length, 1);
      assert.equal((plane.db.workspace_deletions || []).length, 0);
    });
  }

  it("delete_account meets the same failure — 502, account_deleted:false, the Auth user untouched", async () => {
    reset({ [BUCKETS[0]]: { listError: true } });
    const r = await post({ action: "delete_account", confirm_account: THEM, confirm: "Acme Robotics" });
    assert.equal(r.status, 502, JSON.stringify(r.body));
    assert.equal(r.body.reason, "storage_delete_failed");
    assert.equal(r.body.account_deleted, false);
    assert.deepEqual(plane.events, []);
  });

  it("after a failure the same call can be retried and finishes", async () => {
    reset({ [BUCKETS[0]]: { removeError: true } });
    assert.equal((await post({ action: "delete_workspace", confirm: "Acme Robotics" })).status, 502);
    for (const k of Object.keys(plane.faults)) delete plane.faults[k];
    const r = await post({ action: "delete_workspace", confirm: "Acme Robotics" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(plane.db.workspaces.length, 0);
  });
});

/* ── source wiring: the call sits before the one statement ─────────────── */

describe("workspace/index.ts wiring", () => {
  it("removeCompanyStorage is called inside delete_workspace, before the root delete", () => {
    const src = blankComments(read("functions/workspace/index.ts"));
    const block = src.slice(src.indexOf('if (action === "delete_workspace")'));
    const call = block.indexOf("removeCompanyStorage(sr.storage, workspaceId)");
    const rootDelete = block.search(/\.from\("workspaces"\)\s*\.delete\(\)/);
    assert.ok(call > 0, "the storage removal is not in the delete_workspace block");
    assert.ok(rootDelete > call, "the storage removal is not before the root delete");
  });
});
