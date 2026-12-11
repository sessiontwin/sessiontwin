/**
 * THE CLOCK MINTS A TOKEN THE PLANE CAN READ.
 *
 * 20260924100000 mints a ten-minute service token per company with open work
 * and hashes it IN SQL; resolveAuth hashes the bearer IN TYPESCRIPT
 * (_shared/service-token.ts). If the two formulas ever differ — the domain
 * string, the encoding, the prefix — every clock call answers 401 and every
 * stranger's company silently stops advancing. Executed against a throwaway
 * cluster on 2026-09-24 (hash equal, one call for the one open company, stale
 * clock token deleted, browser roles cannot execute); this pins the parts a
 * text edit could break.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "..");
const SQL = readFileSync(join(SUPA, "migrations/20260924100000_the_clock_ticks_for_every_company_with_open_work.sql"), "utf8");
const TS = readFileSync(join(SUPA, "functions/_shared/service-token.ts"), "utf8");
const { SERVICE_TOKEN_PREFIX } = await import(pathToFileURL(join(SUPA, "functions/_shared/service-token.ts")).href);

describe("the SQL mint and the TypeScript reader agree", () => {
  it("the same hash domain", () => {
    const domain = TS.match(/SERVICE_TOKEN_HASH_DOMAIN = "([^"]+)"/)[1];
    assert.ok(SQL.includes(`convert_to('${domain}' || tok, 'UTF8')`), `SQL does not hash with ${domain}`);
    assert.match(SQL, /encode\(sha256\(/);
  });
  it("a minted token carries the prefix resolveAuth routes on", () => {
    assert.match(SQL, new RegExp(`tok := '${SERVICE_TOKEN_PREFIX}clock_'`));
  });
  it("scoped to what advance asks of a service token, and short-lived", () => {
    assert.match(SQL, /array\['workspace:read', 'mission:read', 'mission:enqueue'\]/);
    assert.match(SQL, /now\(\) \+ interval '10 minutes'/);
  });
  it("only companies with an OPEN objective, and not one that just ticked", () => {
    assert.match(SQL, /o\.status in \('open', 'planning', 'executing', 'blocked'\)/);
    assert.match(SQL, /last_tick_at < now\(\) - interval '4 minutes'/);
  });
  it("and not a company that keeps its own clock token — no double tick", () => {
    assert.match(SQL, /s\.token_prefix <> 'stsa_clock_'\s+and 'mission:enqueue' = any \(s\.scopes\)/);
  });
  it("browser roles cannot execute it", () => {
    assert.match(SQL, /revoke all on function public\.sessiontwin_advance_all_clock\(\) from anon;/);
    assert.match(SQL, /revoke all on function public\.sessiontwin_advance_all_clock\(\) from authenticated;/);
  });
});
