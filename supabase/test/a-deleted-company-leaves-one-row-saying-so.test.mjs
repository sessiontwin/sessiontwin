/**
 * A DELETED COMPANY LEAVES ONE ROW SAYING SO.
 *
 * Until 2026-09-17 no door on this plane deleted a workspace. Two migrations
 * said so and left the cascade NOT_MEASURED ("no gate in this repository
 * deletes a workspace", 20260830120000). `delete_workspace` is that door:
 * browser owner only, the company name typed back, refused while a mission
 * is running, one statement on the root row, the cascade counted table by
 * table, and one append-only row in `workspace_deletions` that outlives the
 * company.
 *
 * THREE HALVES, EACH MEASURED WHERE IT CAN BE:
 *
 *   1. THE HANDLER, EXECUTED — `workspace-deletion-probe.mjs` drives the real
 *      `workspace/index.ts` against the fake with two companies seeded one row
 *      per tenant table. Refusals by status, reason and untouched rows; success
 *      by every table empty for one company and full for the other, the root
 *      row gone, and the audit row's contents.
 *   2. THE LIST, DERIVED — the handler walks isolation-assert.ts TENANT_TABLES
 *      and never a list of its own; every one of those tables declares
 *      `references public.workspaces (id) on delete cascade` in the
 *      migrations (scanned here, not transcribed), which is what makes one
 *      statement on the root row a total deletion. The audit table is NOT a
 *      tenant table (its column is `deleted_workspace_id`) — asserted against
 *      the same derivation, because a `workspace_id` there would cascade the
 *      record away with the company it records.
 *   3. THE DATABASE — `a-tenant-deletion-is-total-on-a-real-cluster.test.mjs`
 *      runs `db-matrices/workspace-deletion.sql` on a real throwaway cluster:
 *      PostgreSQL's own cascade through the append-only guards, and the audit
 *      table refusing UPDATE, DELETE and TRUNCATE. The fake copies the
 *      cascade; that suite proves it.
 *
 * DIRECTION: every assertion refuses a principal, refuses a state, or shows
 * the one destructive write doing exactly what it says.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { workspaceDeletionProbeResults } from "./lib/workspace-deletion-probe.mjs";
import { deriveTenantTables } from "./lib/tenant-boundary-scan.mjs";
import { blankComments } from "../../test/tests-source-block.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const iso = await import(pathToFileURL(join(ROOT, "functions/_shared/isolation-assert.ts")).href);
const iam = await import(pathToFileURL(join(ROOT, "functions/_shared/iam.ts")).href);

const { denoAvailable, results } = workspaceDeletionProbeResults();
const total = (counts) => Object.values(counts).reduce((a, b) => a + b, 0);

describe("the probe ran", () => {
  it("deno is installed, or this file proves nothing and says so", () => {
    assert.ok(denoAvailable, "deno is not installed — every executed assertion below is NOT_MEASURED, not passing.");
  });

  it("HARNESS — both companies were seeded one row in EVERY tenant table", () => {
    assert.deepEqual(results.tables, [...iso.TENANT_TABLES]);
    assert.ok(results.tables.length >= 30, `only ${results.tables.length} tenant tables`);
    for (const t of results.tables) {
      assert.equal(results.seeded.ws[t], 1, `${t} was not seeded for the company under deletion`);
      assert.equal(results.seeded.other[t], 1, `${t} was not seeded for the other company`);
    }
  });
});

describe("who may not delete, and what a refusal leaves behind", () => {
  it("a member's browser session — 403 owner_only", () => {
    assert.equal(results.member.status, 403);
    assert.equal(results.member.body.reason, "owner_only");
  });

  it("a service token and the workspace CLI token — 403 browser_owner_required, by principal", () => {
    for (const who of ["serviceToken", "cliToken"]) {
      assert.equal(results[who].status, 403, who);
      assert.equal(results[who].body.reason, "browser_owner_required", who);
      assert.match(results[who].body.do, /Sign in as the workspace owner/, who);
    }
  });

  it("the owner with the wrong name, or no name — 400 confirm_mismatch", () => {
    for (const who of ["wrongConfirm", "noConfirm"]) {
      assert.equal(results[who].status, 400, who);
      assert.equal(results[who].body.reason, "confirm_mismatch", who);
      assert.match(results[who].body.do, /character for character/);
    }
  });

  it("the owner while a mission is running — 409 mission_running, naming the mission", () => {
    assert.equal(results.runningMission.status, 409);
    assert.equal(results.runningMission.body.reason, "mission_running");
    assert.ok(results.runningMission.body.mission_id, "the refusal does not say which mission");
    // The way out, in the founder's words (2026-10-10: was the API name
    // `cancel_mission`; a-delete-refusal-speaks-the-founders-words.test.mjs).
    assert.match(results.runningMission.body.do, /Stop this mission/);
  });

  it("another company's founder naming this workspace_id — refused before dispatch", () => {
    assert.equal(results.crossTenant.status, 403);
  });

  it("and after all six refusals, not one row moved and no audit row exists", () => {
    assert.equal(total(results.afterRefusals.ws), total(results.seeded.ws));
    assert.equal(total(results.afterRefusals.other), total(results.seeded.other));
    assert.equal(results.afterRefusals.workspaces, 2);
    assert.equal(results.afterRefusals.audits, 0);
  });
});

describe("the owner, with the name typed back and nothing running", () => {
  it("200, deleted, cascade counted over every tenant table", () => {
    const r = results.success;
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.deleted, true);
    assert.equal(r.body.cascade_total, true);
    assert.deepEqual(r.body.remaining, {});
    assert.equal(r.body.tables_counted, iso.TENANT_TABLES.length);
    /* TWO TABLES ARE KEPT, NOT REMOVED, and the response says which
     * (2026-09-17, found by review). `checkout_redemptions` and
     * `license_activations` are `on delete set null`, so a receipt outlives the
     * company and one payment cannot be spent twice. Their after-count by
     * workspace_id is zero for the same reason a cascaded table's is — the row
     * no longer carries the id — so subtracting reported them as removed, and
     * the founder read "every tenant table is empty" over a row that is still
     * there. Both halves are asserted here: removed says 0 and orphaned says
     * how many were kept, so neither can be quietly dropped. */
    for (const t of iso.TENANT_TABLES) {
      if (iso.ORPHANED_NOT_REMOVED_TABLES.includes(t)) {
        assert.equal(r.body.removed[t], 0, `removed[${t}] claims a row this plane KEPT`);
        assert.equal(r.body.orphaned[t], 1, `orphaned[${t}] does not report the row that was kept`);
        continue;
      }
      assert.equal(r.body.removed[t], 1, `removed[${t}]`);
      assert.equal(r.body.orphaned[t], undefined, `orphaned[${t}] reports a row that really was removed`);
    }
    assert.match(r.body.note, /receipts under `orphaned`/,
      "the founder is told every table is empty while two rows are still there");
  });

  it("every tenant table is empty for the deleted company and untouched for the other", () => {
    for (const t of iso.TENANT_TABLES) {
      assert.equal(results.afterSuccess.ws[t], 0, `${t} still holds a row of the deleted company`);
      assert.equal(results.afterSuccess.other[t], 1, `${t} lost the OTHER company's row`);
    }
    assert.equal(results.afterSuccess.wsRowGone, true);
    assert.equal(results.afterSuccess.workspaces, 1);
  });

  it("their uploaded file is gone from the media bucket, the other company's is not, and refusals touched neither", () => {
    assert.deepEqual(results.afterRefusals.files, { ws: 1, other: 1 }, "a refused deletion removed a file");
    assert.deepEqual(results.afterSuccess.files, { ws: 0, other: 1 });
    assert.deepEqual(results.success.body.files_removed, { "social-media": 1 });
  });

  it("one audit row, and it says what was deleted without saying whose address", () => {
    const audits = results.afterSuccess.audits;
    assert.equal(audits.length, 1);
    const a = audits[0];
    assert.equal(a.deleted_workspace_id, results.success.body.workspace_id);
    assert.equal(a.workspace_name, "Acme Robotics");
    assert.match(a.owner_email_hash, /^[0-9a-f]{64}$/);
    // `deleted_by` is the auth user id (the fake mints it from the address);
    // every OTHER column must be free of the address itself.
    const { deleted_by: _by, ...rest } = a;
    assert.equal(JSON.stringify(rest).includes("founder@example.com"), false, "the owner's address is in the audit row");
    assert.equal(a.tables_counted, iso.TENANT_TABLES.length);
    assert.deepEqual(a.remaining, {});
    /* The audit row's `counts` column is documented as "rows each tenant table
     * gave up to the cascade", so the two kept tables belong under `orphaned`
     * beside it and nowhere else — the permanent record of a deletion must not
     * say a receipt was given up when it is still in the table. */
    for (const t of iso.TENANT_TABLES) {
      if (iso.ORPHANED_NOT_REMOVED_TABLES.includes(t)) {
        assert.equal(a.counts[t], 0, `counts[${t}] records a row as given up to the cascade, and it was kept`);
        assert.equal(a.orphaned[t], 1, `the audit row does not record what ${t} kept`);
        continue;
      }
      assert.equal(a.counts[t], 1, `counts[${t}]`);
    }
    assert.equal(results.success.body.audit.id, a.id, "the response cites a row that is not the one written");
  });

  it("the second call meets the signup gate, not a fresh company — and the audit row is still one", () => {
    // The plane's pre-dispatch rule for a session with no workspace: invite-only
    // refuses them (403). The brief expected 404; that would need the pre-auth
    // block outside this handler to change. Measured, recorded, not 200.
    for (const who of ["secondCall", "secondCallNoId"]) {
      assert.equal(results[who].status, 403, who);
      assert.equal(results[who].body.invite_required, true, who);
    }
    assert.equal(results.afterSecondCall.workspaces, 1, "a fresh company was minted by a second delete");
    assert.equal(results.afterSecondCall.audits, 1);
  });
});

describe("the list is derived, and the cascade is declared for every table on it", () => {
  const derived = deriveTenantTables(ROOT);
  const migrationsDir = join(ROOT, "migrations");
  const sql = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort()
    .map((f) => readFileSync(join(migrationsDir, f), "utf8")).join("\n");

  it("the handler walks TENANT_TABLES and keeps no table list of its own", () => {
    const code = blankComments(read("functions/workspace/index.ts"));
    const at = code.indexOf('if (action === "delete_workspace")');
    assert.ok(at > 0, "delete_workspace is not dispatched");
    const body = code.slice(at, code.indexOf('if (action === "register_push")', at));
    assert.ok(/for \(const table of TENANT_TABLES\)/.test(body), "the handler does not iterate TENANT_TABLES");
    assert.ok(!/\.from\("(missions|agents|approvals)"\)\.delete\(/.test(body), "the handler deletes tenant tables by name");
    assert.ok(/\.from\("workspaces"\)\s*\.delete\(\)\s*\.eq\("id", workspaceId\)/.test(body), "the root delete is not one statement on the row by id");
    // Gate before the write, and the principal before the gate — the order revoke_cli_token keeps.
    const principal = body.indexOf('auth.mode !== "user_jwt"');
    const gate = body.indexOf("requireOwnerMutation(auth, action, workspace)");
    const write = body.search(/\.delete\(/);
    assert.ok(principal > 0 && principal < gate && gate < write);
  });

  /**
   * FOUR REFUSALS THE FAKE CANNOT PRODUCE, pinned at the source. supabase-fake.js
   * has no fault injection, so a read that FAILS on the way to the root delete
   * is not executed here. What is asserted instead is the property that matters
   * for a destructive door: each of these sits BEFORE the one `.delete(` and
   * refuses rather than proceeding blind (a-failed-read-may-not-drive-a-
   * destructive-write names the class). Weaker than an executed refusal, and
   * said so.
   */
  it("a read that fails before the delete refuses the delete — missions_unreadable, tenant_count_failed — and the row-gone cases are named", () => {
    const code = blankComments(read("functions/workspace/index.ts"));
    const at = code.indexOf('if (action === "delete_workspace")');
    const body = code.slice(at, code.indexOf('if (action === "register_push")', at));
    const write = body.search(/\.delete\(/);
    for (const [reason, status] of [["missions_unreadable", 503], ["tenant_count_failed", 503], ["workspace_gone", 404]]) {
      const site = body.indexOf(`reason: "${reason}"`);
      assert.ok(site > 0, `${reason} is not emitted`);
      assert.ok(site < write, `${reason} is emitted after the delete, not before it`);
      assert.match(body.slice(site, site + 400), new RegExp(`\\}, ${status}\\)`), `${reason} is not a ${status}`);
    }
    const failed = body.indexOf('reason: "workspace_delete_failed"');
    assert.ok(failed > write, "workspace_delete_failed must be the delete statement's own error, after it");
    assert.match(body.slice(failed, failed + 300), /Nothing was removed/);
  });

  it("delete_workspace is owner-only and reachable by no machine principal", () => {
    assert.ok(iam.OWNER_ONLY_WORKSPACE_ACTIONS.includes("delete_workspace"));
    assert.equal(iam.SERVICE_TOKEN_OWNER_ACTIONS.includes("delete_workspace"), false);
    assert.equal(iam.CLI_TOKEN_OWNER_ACTIONS.includes("delete_workspace"), false);
  });

  /**
   * TWO FACTS, SEPARATED 2026-09-17 because one regex was asserting both and
   * measuring neither reliably.
   *
   * The first version required the literal text
   * `workspace_id uuid not null references public.workspaces (id) on delete
   * cascade`, single-spaced. Three tables the money lane added the same day
   * (checkout_redemptions, license_activations, stripe_events) declare exactly
   * that cascade but align their column types with padding, so the scan called
   * them missing: a FALSE RED that would have been "fixed" by reformatting SQL
   * that was already correct. Worse, the same regex silently conflated
   * `not null` with the cascade, so a table could lose its cascade and keep
   * the test green by keeping the words in the other order.
   *
   * What actually makes the root delete total is the CASCADE. Nullability is a
   * separate property with a real consequence — a row whose workspace_id is
   * NULL has no parent to cascade from and OUTLIVES the company — so it is
   * asserted separately, against a list that must be justified in the
   * migration itself.
   */
  /* THE BODY, NOT THE REST OF THE FILE — AND THEN EVERY ALTER AFTER IT.
   *
   * Two defects, both caught by mutation on the day this was written.
   *
   * One: every migration is concatenated into one string here, so a non-greedy
   * `[\s\S]*?` after `create table … (` runs past this table's closing paren
   * and matches the NEXT table's workspace_id line — with the cascade deleted
   * from checkout_redemptions the scan still passed, having found
   * license_activations' cascade forty lines below. Each table is read inside
   * its own parentheses.
   *
   * Two: reading only the CREATE is reading the schema as it was on the day
   * the table was born. 20260917140000 turns two of these foreign keys into
   * `on delete set null` and drops their NOT NULL with ALTER statements, and a
   * create-only scan cannot see a word of it — it would have gone on asserting
   * a cascade that is no longer there. The migrations are walked in order and
   * the later ALTER wins, which is what the database does.
   */
  const MIG_NAMES = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();
  const MIG_TEXT = MIG_NAMES.map((f) => readFileSync(join(migrationsDir, f), "utf8"));

  const tableBody = (t) => {
    const m = sql.match(new RegExp(`create table if not exists public\\.${t}\\s*\\(([\\s\\S]*?)\\n\\s*\\);`));
    return m ? m[1] : null;
  };

  /**
   * The workspace_id column as the database would have it after every
   * migration has run: `{ onDelete, nullable }`, or null when no migration
   * creates the table at all.
   */
  function workspaceIdColumn(t) {
    const body = tableBody(t);
    if (body === null) return null;
    const created = body.match(
      /\bworkspace_id\s+uuid\s+(not\s+null\s+)?references\s+public\.workspaces\s*\(\s*id\s*\)\s*on\s+delete\s+(cascade|set\s+null|restrict|no\s+action)/i,
    );
    if (!created) return { onDelete: null, nullable: /\bworkspace_id\s+uuid\b(?!\s+not\s+null)/.test(body) };
    let onDelete = created[2].replace(/\s+/g, " ").toLowerCase();
    let nullable = !created[1];
    // Later migrations, in order. Only statements naming THIS table count.
    for (const text of MIG_TEXT) {
      const stmts = text.split(";");
      for (const raw of stmts) {
        const st = raw.replace(/--[^\n]*/g, "").replace(/\s+/g, " ").trim().toLowerCase();
        if (!st.startsWith(`alter table public.${t} `)) continue;
        if (/alter column workspace_id drop not null/.test(st)) nullable = true;
        if (/alter column workspace_id set not null/.test(st)) nullable = false;
        const fk = st.match(/foreign key \(workspace_id\) references public\.workspaces \(id\) on delete (cascade|set null|restrict|no action)/);
        if (fk) onDelete = fk[1];
      }
    }
    return { onDelete, nullable };
  }

  it("CONTROL — the scan finds a workspace_id column for every tenant table", () => {
    /* Rule 11: a null here would make every assertion below unfalsifiable by
     * absence — a renamed or dropped table must be red, not a silent skip. */
    const unseen = iso.TENANT_TABLES.filter((t) => workspaceIdColumn(t) === null);
    assert.deepEqual(unseen, [], "the migrations declare no create-table body for these tenant tables — the scan below would be grading nothing");
    const unreferenced = iso.TENANT_TABLES.filter((t) => workspaceIdColumn(t).onDelete === null);
    assert.deepEqual(unreferenced, [], "these tenant tables' workspace_id names no foreign key to workspaces at all");
  });

  /**
   * WHAT THE ROOT DELETE MUST DO TO EVERY TENANT TABLE. `cascade` takes the
   * row with the company. `set null` keeps the row and cuts its link — chosen
   * for the two money ledgers on 2026-09-17 because a receipt that vanishes
   * lets one payment be spent again (delete the company, sign in, redeem the
   * same session), and what is spent is a fact about the payment, not about
   * the company. `restrict` or `no action` would make the delete FAIL, which
   * is neither.
   */
  const KEEPS_ITS_ROW = Object.freeze({
    checkout_redemptions: "a payment cannot be spent twice by deleting the company it upgraded (20260917140000)",
    license_activations: "a license key cannot be activated twice by deleting the company it upgraded (20260917140000)",
  });

  it("every tenant table's workspace_id lets the root delete through — cascade, or the named set-null", () => {
    const wrong = iso.TENANT_TABLES
      .map((t) => [t, workspaceIdColumn(t).onDelete])
      .filter(([t, action]) => action !== (KEEPS_ITS_ROW[t] ? "set null" : "cascade"));
    assert.deepEqual(wrong, [],
      "these tenant tables do not do what the delete door promises: a table not named in KEEPS_ITS_ROW must cascade, "
      + "and a table named there must be `on delete set null`");
  });

  it("and each table that keeps its row says in a migration why it may", () => {
    for (const [t, why] of Object.entries(KEEPS_ITS_ROW)) {
      assert.ok(iso.TENANT_TABLES.includes(t), `${t} is not a tenant table — this entry grades nothing`);
      const col = workspaceIdColumn(t);
      assert.equal(col.onDelete, "set null", `${t} no longer keeps its row`);
      assert.equal(col.nullable, true,
        `${t}.workspace_id is NOT NULL, so \`on delete set null\` would raise and the founder's delete would fail`);
      const migration = MIG_NAMES.find((n) => (why.match(/\((\d+)\)/) || [])[1] && n.startsWith(why.match(/\((\d+)\)/)[1]));
      assert.ok(migration, `${why}: no migration file starts with the timestamp this reason cites`);
      assert.match(readFileSync(join(migrationsDir, migration), "utf8"), /spent|activated|redeem/i,
        `${migration} does not say why ${t} outlives its company`);
    }
  });

  /**
   * A NULLABLE tenant column means rows that can exist with no company at all.
   * That is a decision about what this plane keeps, so it is listed, with the
   * phrase the migration must carry. An unlisted nullable column is red; a
   * listed column that is NOT NULL is red — the list cannot be padded to
   * pre-approve one.
   */
  const NULLABLE_TENANT_COLUMNS = Object.freeze({
    // A Stripe event this plane could not map to a workspace. Discarding it
    // was the defect the money lane closed (a cancellation naming only a
    // customer left permanent Pro); it is kept as UNKNOWN, with no parent.
    stripe_events: /UNKNOWN/,
    // The two receipts: NULL once the company they upgraded is gone.
    checkout_redemptions: /NULL once that company was deleted/,
    license_activations: /NULL once that company was deleted/,
  });

  it("a tenant table whose workspace_id is NULLABLE is named here, and its own column comment says what a parentless row means", () => {
    const nullable = iso.TENANT_TABLES.filter((t) => workspaceIdColumn(t).nullable);
    assert.deepEqual(nullable.sort(), Object.keys(NULLABLE_TENANT_COLUMNS).sort(),
      "a tenant table's workspace_id became nullable (or stopped being) without this list changing — "
      + "rows with no parent outlive the company that was deleted, and that is a decision, not a detail");
    for (const [t, phrase] of Object.entries(NULLABLE_TENANT_COLUMNS)) {
      /* The COLUMN COMMENT, not the file: a sentence in a header is prose that
       * ships nowhere, while this one is in the database a reader inspects. */
      const m = sql.match(new RegExp(`comment on column public\\.${t}\\.workspace_id is\\s*'((?:[^']|'')*)'`));
      assert.ok(m, `${t}.workspace_id may be NULL and carries no column comment saying what that means`);
      assert.match(m[1], phrase,
        `${t}.workspace_id's comment does not say what a row with no company is`);
    }
  });

  it("workspace_deletions is not a tenant table: it survives the cascade it records", () => {
    assert.equal(derived.tables.includes("workspace_deletions"), true, "the migration does not create the table");
    assert.equal(derived.tenantTables.includes("workspace_deletions"), false,
      "workspace_deletions carries a workspace_id column — it would be cascaded away with the company");
    assert.equal(iso.TENANT_TABLES.includes("workspace_deletions"), false);
    const mig = read("migrations/20260917130000_a_deleted_company_leaves_one_row_saying_so.sql");
    assert.match(mig, /deleted_workspace_id uuid not null,/);
    assert.doesNotMatch(mig, /deleted_workspace_id uuid not null references/);
  });

  it("the audit table is RLS deny-all and append-only with no exemption", () => {
    const mig = read("migrations/20260917130000_a_deleted_company_leaves_one_row_saying_so.sql");
    assert.match(mig, /alter table public\.workspace_deletions enable row level security/);
    assert.match(mig, /workspace_deletions_anon_deny[\s\S]*using \(false\) with check \(false\)/);
    assert.match(mig, /workspace_deletions_authenticated_deny[\s\S]*using \(false\) with check \(false\)/);
    assert.match(mig, /before update or delete on public\.workspace_deletions/);
    assert.match(mig, /before truncate on public\.workspace_deletions/);
    assert.doesNotMatch(mig, /parent_gone/, "an exemption crept in — this table has no parent");
    assert.match(mig, /security definer\s+set search_path = ''/);
    assert.match(mig, /owner_email_hash text not null\s+check \(owner_email_hash ~ '\^\[0-9a-f\]\{64\}\$'\)/);
  });
});
