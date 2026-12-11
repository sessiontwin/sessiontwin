/**
 * THE CLOCKS CALL THE PROJECT THE VAULT NAMES.
 *
 * Until 2026-10-24 the four pg_cron posters (advance, schedules, social
 * publish, advance-all) called a functions URL written into their migrations:
 * the hosted product's own project. A copy of this repository applying its
 * migrations to its own project would have armed clocks that post to somebody
 * else's plane. The URL is now the vault secret `sessiontwin_project_url`, read
 * at call time by public.sessiontwin_functions_url().
 *
 * Two files carry each clock's body: the migration that last defined it
 * (edited in place, so a fresh project gets the new body), and
 * 20261024120000, which re-creates it so a project that already applied the
 * old text converges at its next push. Two copies are how a fix drifts, so
 * this grades them EQUAL, byte for byte — and grades the shape of the one
 * body both carry. Executing the clocks with and without the secret is
 * supabase/test/db-matrices/net-revoke.sql's job, on a real cluster
 * (scripts/migrations-apply-check.sh); this file is the part a text edit can
 * break.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const MIG = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");
const NEW = "20261024120000_the_clocks_read_their_project_from_the_vault.sql";
const files = readdirSync(MIG).filter((f) => f.endsWith(".sql")).sort();
const text = Object.fromEntries(files.map((f) => [f, readFileSync(join(MIG, f), "utf8")]));

const CLOCKS = [
  "sessiontwin_advance_clock",
  "sessiontwin_schedules_clock",
  "sessiontwin_social_publish_clock",
  "sessiontwin_advance_all_clock",
];

/** The full `create or replace function public.<name>() ... $$;` text, or null. */
function definition(src, name) {
  const at = src.indexOf(`create or replace function public.${name}()`);
  if (at < 0) return null;
  const open = src.indexOf("as $$\n", at);
  const close = src.indexOf("\n$$;", open);
  if (open < 0 || close < 0) return null;
  return src.slice(at, close + "\n$$;".length);
}

/** Every migration defining `name`, in apply order. */
const definers = (name) => files.filter((f) => definition(text[f], name) !== null);

describe("no migration names a concrete hosted project", () => {
  it("reads every migration, and none carries a <ref>.supabase.co host", () => {
    assert.ok(files.length > 50, `harness failure: only ${files.length} migrations were read`);
    const hits = files.filter((f) => /[a-z0-9]{20}\.supabase\.(?:co|in)/.test(text[f]));
    assert.deepEqual(hits, [], `these migrations name a concrete project: ${hits.join(", ")}`);
  });
});

describe("the convergence migration re-creates exactly the bodies the chain already has", () => {
  it(`${NEW} exists and is the last definer of the helper and of all four clocks`, () => {
    assert.ok(text[NEW], `${NEW} is missing`);
    for (const name of ["sessiontwin_functions_url", ...CLOCKS]) {
      const d = definers(name);
      assert.equal(d.at(-1), NEW, `${name} is last defined in ${d.at(-1)}, not ${NEW}`);
    }
  });

  for (const name of ["sessiontwin_functions_url", ...CLOCKS]) {
    it(`${name}: the body in ${NEW} equals the one in the migration that defined it before`, () => {
      const d = definers(name);
      assert.ok(d.length >= 2, `${name} has ${d.length} definer(s); expected the original and ${NEW}`);
      const prior = d.at(-2);
      assert.equal(definition(text[NEW], name), definition(text[prior], name),
        `${name} drifted: ${NEW} and ${prior} define it differently`);
    });
  }
});

describe("the helper reads the vault and refuses anything that is not an https origin", () => {
  const helper = definition(text[NEW] || "", "sessiontwin_functions_url");
  it("reads sessiontwin_project_url from vault.decrypted_secrets", () => {
    assert.ok(helper, "the helper is not defined");
    assert.match(helper, /from vault\.decrypted_secrets\s+where name = 'sessiontwin_project_url'/);
  });
  it("answers NULL unless the value is an https origin, and appends /functions/v1", () => {
    assert.match(helper, /if base !~ '\^https:\/\/\[\^\/\[:space:\]\]\+\$' then\s+return null;/);
    assert.match(helper, /return base \|\| '\/functions\/v1';/);
  });
  it("is not executable by the browser roles", () => {
    for (const role of ["public", "anon", "authenticated"]) {
      assert.match(text[NEW], new RegExp(`revoke all on function public\\.sessiontwin_functions_url\\(\\) from ${role};`));
    }
  });
});

describe("every clock asks for its project first and sends nothing without one", () => {
  for (const name of CLOCKS) {
    const body = definition(text[NEW] || "", name) || "";
    it(`${name}: the guard precedes every request, warns by name, and returns`, () => {
      assert.ok(body, `${name} is not defined in ${NEW}`);
      const guard = body.indexOf("fn_url := public.sessiontwin_functions_url();");
      const firstPost = body.indexOf("net.http_post(");
      assert.ok(guard > 0, `${name} never asks sessiontwin_functions_url()`);
      assert.ok(firstPost > guard, `${name} can post before it knows its project`);
      const block = body.slice(guard, firstPost);
      assert.match(block, /if fn_url is null then\s+raise warning '[a-z_]+: vault secret sessiontwin_project_url missing or malformed — clock is DISARMED, no request sent';\s+return (null|0);\s+end if;/);
    });
    it(`${name}: every request goes to fn_url, never to a literal host`, () => {
      const urls = [...body.matchAll(/url\s*:=\s*([^,\n]+),/g)].map((m) => m[1].trim());
      assert.ok(urls.length >= 1, `${name} posts nowhere at all — the shape this grades is gone`);
      assert.deepEqual([...new Set(urls)], ["fn_url || '/workspace'"], `${name} posts to ${urls.join(" | ")}`);
    });
  }
});
