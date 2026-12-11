/**
 * HEALTH ANSWERS STRANGERS. IT MAY NOT ANSWER THEM WITH THE INSIDE OF THE
 * DATABASE.
 *
 * `functions/health` has no authentication of any kind — `Deno.serve`, a CORS
 * preflight, then a service_role select — and serves every arm with
 * `Access-Control-Allow-Origin: *`. Both of its failure arms used to hand the
 * raw text back: `error.message` verbatim from PostgREST/Postgres on the db
 * arm, and `String(e)` on the catch arm.
 *
 * EXECUTED against that version of the file under Deno with the environment
 * unset, an unauthenticated GET returned:
 *
 *   503 {"ok":false,…,"db":{"ok":false,"error":"Error: SUPABASE_URL /
 *        SUPABASE_SERVICE_ROLE_KEY missing in Edge runtime"}}
 *
 * The key VALUE is never interpolated, so nothing leaked was a credential —
 * what leaked was which secret this deployment is missing, and on the other arm
 * relation names, PostgREST codes and schema-cache state. Reconnaissance that
 * "are you alive?" has no reason to answer.
 *
 * The two outages an operator must tell apart are still told apart, by a fixed
 * word from a closed set rather than by prose the database wrote.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(ROOT, "functions/health/index.ts"), "utf8");

/**
 * Every `json({ … })` response arm, brace-balanced so the nested `db: { … }`
 * does not fool a regex about where an arm ends. Same reader as
 * `a-build-marker-that-was-never-stamped-is-not-a-value.test.mjs` — bounded to
 * the arm, never to a character count.
 */
function jsonCallBlocks(text) {
  const blocks = [];
  const re = /json\(\{/g;
  let m;
  while ((m = re.exec(text))) {
    const start = m.index + m[0].length - 1;
    let depth = 0;
    let i = start;
    for (; i < text.length; i++) {
      if (text[i] === "{") depth++;
      else if (text[i] === "}") {
        depth--;
        if (depth === 0) { i++; break; }
      }
    }
    blocks.push(text.slice(start, i));
  }
  return blocks;
}

/** The whole handler body, minus its block comments — arms plus everything else. */
const CODE = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** The closed set of words this endpoint may hand an anonymous caller. */
const PUBLIC_REASONS = ["db_unreachable", "control_plane_unconfigured", "health_check_threw"];

describe("health is unauthenticated, which is why this rule applies to it", () => {
  it("has no auth call at all — every caller is a stranger", () => {
    assert.doesNotMatch(CODE, /resolveAuth|requireScope|requireOwner|requireMachineCredential/);
    assert.match(CODE, /Deno\.serve/);
    assert.match(CODE, /serviceClient\(\)/);
  });
});

describe("no failure arm hands out database or runtime text", () => {
  const blocks = jsonCallBlocks(CODE);

  it("still has exactly three arms, so nothing below is checking a subset", () => {
    assert.equal(blocks.length, 3);
  });

  /* THE RULE IS ABOUT THE VALUE, NOT THE KEY. `error` survives as a key
   * because `bin/check-secrets.js:235` reads it to tell an operator why the
   * plane is down, and removing it would have replaced a real diagnosis with
   * "no reason given". What may never survive is anything the database or the
   * runtime WROTE — so every `error`/`reason` in an arm has to be a literal
   * from the closed set below, and an expression is refused outright. */
  it("no arm carries error.message or a stringified throwable", () => {
    blocks.forEach((block, i) => {
      assert.doesNotMatch(
        block, /error\.message/,
        `arm ${i + 1}: PostgREST text is passed to an anonymous caller`,
      );
      assert.doesNotMatch(
        block, /String\(/,
        `arm ${i + 1}: a runtime value is stringified to an anonymous caller — this is the `
          + "arm that named the missing secret",
      );
    });
  });

  it("every error/reason in an arm is a fixed word, never an expression", () => {
    blocks.forEach((block, i) => {
      for (const m of block.matchAll(/\b(error|reason):\s*([^,}\n]+)/g)) {
        const [, key, raw] = m;
        const value = raw.trim();
        assert.match(
          value, /^"[a-z_]+"$/,
          `arm ${i + 1}: \`${key}\` is \`${value}\` — a public liveness answer may only `
            + "carry a fixed word, and anything else is text something else wrote",
        );
        assert.ok(
          PUBLIC_REASONS.includes(value.slice(1, -1)),
          `arm ${i + 1}: \`${key}: ${value}\` is not in the closed set this test names`,
        );
      }
    });
  });

  it("where both keys appear on one object they say the same word", () => {
    for (const m of CODE.matchAll(/reason: "([a-z_]+)", error: "([a-z_]+)"/g)) {
      assert.equal(m[1], m[2], "the pair must not drift into two different stories");
    }
    const reasons = [...CODE.matchAll(/reason: "([a-z_]+)"/g)].map((m) => m[1]);
    const errors = [...CODE.matchAll(/error: "([a-z_]+)"/g)].map((m) => m[1]);
    assert.deepEqual(
      reasons, errors,
      "every reason word must have its `error` twin, and in the same order — "
        + "an arm with only one of the two is half-reported",
    );
  });

  it("the secret names cannot appear in any arm", () => {
    blocks.forEach((block, i) => {
      assert.doesNotMatch(block, /SUPABASE_SERVICE_ROLE_KEY|SUPABASE_URL/, `arm ${i + 1}`);
    });
  });
});

describe("but an operator can still tell the two outages apart", () => {
  it("the db arm says db_unreachable and still reports how long it waited", () => {
    const dbArm = jsonCallBlocks(CODE).find((b) => b.includes("db_unreachable"));
    assert.ok(dbArm, "the database-refused arm must carry a fixed reason word");
    assert.match(dbArm, /reason: "db_unreachable"/);
    assert.match(dbArm, /ms: db_ms/, "latency is ours to measure and safe to give");
  });

  it("a deployment with no secrets is control_plane_unconfigured, not a db failure", () => {
    assert.match(CODE, /reason: "control_plane_unconfigured"/);
  });

  it("and an unanticipated throw says health_check_threw rather than blaming config", () => {
    assert.match(CODE, /reason: "health_check_threw"/);
  });

  it("the two are separated by where execution reached, not by matching a message", () => {
    assert.match(CODE, /let configured = false;/);
    assert.match(CODE, /configured = true;/);
    assert.match(
      CODE,
      /configured\s*\?\s*\{ ok: false, reason: "health_check_threw"/,
      "a regex over an error string would be a second copy of auth.ts's wording",
    );
    /* Changed by audit F117 (2026-09-29). This asserted that NOTHING binds
     * the thrown value, which also meant nothing could LOG it — and the
     * header's promise that the real message stays in the function's logs
     * was false. The binding is allowed now for exactly one use: handing it
     * to `logInternalError`. Any other read of it is still refused. */
    const catchAt = CODE.search(/catch\s*\(\s*e\s*\)\s*\{/);
    if (catchAt >= 0) {
      const tail = CODE.slice(catchAt).replace(/^catch\s*\(\s*e\s*\)/, "");
      const uses = [...tail.matchAll(/\be\b/g)].length;
      const logged = [...tail.matchAll(/logInternalError\([^()]*,\s*e\)/g)].length;
      assert.ok(logged >= 1, "a bound thrown value that is not logged is how it comes back");
      assert.equal(uses, logged, "the thrown value may reach the log and nothing else");
    }
  });

  it("every word it can emit is one of the three, and each is named right here", () => {
    const emitted = [...CODE.matchAll(/reason: "([a-z_]+)"/g)].map((m) => m[1]);
    assert.ok(emitted.length >= 3, "the scan found no reason words — it is broken");
    for (const word of emitted) {
      assert.ok(
        PUBLIC_REASONS.includes(word),
        `health emits "${word}", which is not in the closed set this test names — `
          + "add it here deliberately, or take it out of the response",
      );
    }
  });
});
