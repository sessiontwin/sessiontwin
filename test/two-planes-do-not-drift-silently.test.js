/**
 * THE TWO BACKEND PLANES DO NOT DRIFT SILENTLY.
 *
 * THE-COMPANY.md §38 (no fiction) · docs/AUDIT.md ("dual backend", P0).
 *
 * ── The failure this file exists for ────────────────────────────────────────
 *
 * This product ships two backends that implement overlapping logic:
 *
 *   base44/shared/*.js               — the Base44 plane
 *   supabase/functions/_shared/*.ts  — the Supabase edge plane
 *
 * Which one a customer reaches is a BUILD-TIME decision (`VITE_SUPABASE_URL`).
 * So a rule fixed on one plane and not the other is not a compile error, not a
 * failing test, and not visible to whoever fixed it. It is visible to one
 * customer, on one build, at one moment — and by then the two spellings of the
 * rule have both been shipped and neither looks wrong on its own.
 *
 * ── WHAT THIS FILE PROVES, AND WHAT IT DOES NOT ─────────────────────────────
 *
 * It does NOT prove behavioural equivalence. It cannot. The edge plane is a
 * deliberate SUBSET of the Base44 plane (`company-brain-edge.ts` is 198 lines
 * against 1966; `service-token.ts` is 15 against 382), it runs on a different
 * runtime against a different store, and several ports changed their own
 * signatures on purpose (`workspace` object → `workspaceId` string). A test
 * that demanded equivalence would be a test that had to be silenced.
 *
 * What it proves is narrower and stateable: **where the two planes name the
 * same thing, they must mean the same thing.** Same exported name → same kind
 * and same value. Same credential → same digest. Same single-argument pure
 * function → same answer. Same wire concept → one spelling, not two.
 *
 * Do not read a green run here as "the planes agree". Read it as "no named
 * surface they share has quietly forked".
 *
 * ── Why these assertions and not others ─────────────────────────────────────
 *
 * Whole-file comparison is useless: one plane is TypeScript, the other is
 * JavaScript, and the edge is a subset by design. Comparing the full export
 * lists is equally useless — it would be red on the day it was written and
 * would stay red, which is the same as being deleted. So this file asserts on
 * four surfaces, each chosen because divergence there is silent AND harmful:
 *
 *   1. KIND of a shared export. A constant that became a function on one plane
 *      is an interface break that every caller on that plane silently absorbs.
 *   2. VALUE of a shared exported constant. These are the closed vocabularies —
 *      `POLICY_KIND_NAMES`, `BRAIN_DECISION_VALUES`, `PATTERN_TOKENS`,
 *      `DEVICE_PAIR_TTL_MS`, the token prefixes. They are the wire. A cap or a
 *      decision name that differs by plane is a rule that differs by build.
 *   3. CREDENTIALS. `mint*` on one plane, `hash*` on the other, cross-checked
 *      both directions. This is the single divergence that locks a real founder
 *      out: the user pairs a machine against one plane and the other plane, holding
 *      the same stored hash, computes a different digest and answers 401.
 *   4. WIRE VOCABULARY NEAR-MISSES. A token unique to one plane that collides
 *      with a token unique to the other once separators are removed
 *      (`needs_founder` vs `needsfounder`, `case_reply` vs `casereply`) is two
 *      spellings of one concept — the exact shape of silent drift. A token that
 *      exists on only one plane and resembles nothing on the other is not
 *      flagged: the edge legitimately does less.
 *
 * The module list is computed from the filesystem, never typed here. A typed
 * list is the thing that drifts, and a drift test whose own list drifted is a
 * failed measurement printing as a clean one.
 *
 * Two tables at the top of this file are deliberately NOT the same table.
 * `ALLOWLIST` is for differences somebody DECIDED, each stating why and each
 * narrowed to the decision. `FOUND_DRIFT` is for real divergence this file
 * caught and nobody has ruled on yet — quarantined so the rest of the check can
 * run, marked unreviewed, and asserted to still exist so the quarantine cannot
 * outlive the bug. On the first run (2026-08-16) `FOUND_DRIFT` had one entry:
 * `twin.patternOf` computes a different Twin precedent key on each plane for a
 * falsy question. It has not been fixed here; this file only reports it.
 *
 * Nothing here touches the network or the clock. Both planes are imported as
 * modules; the `.ts` side relies on Node's type stripping, exactly as
 * `test/decisions-brain-options.test.js` already does.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BASE44_DIR = join(ROOT, "base44/shared");
const EDGE_DIR = join(ROOT, "supabase/functions/_shared");

/* ───────────────────────── ALLOWLIST — intentional divergence ──────────────
 *
 * An entry here is a claim that a difference was DECIDED, not a difference that
 * ROTTED. Every entry states why, and every entry is as narrow as the decision:
 * `ignoreKeys` drops named keys from the comparison and nothing else, so any
 * OTHER change to the same constant still fails. An entry with no stated reason
 * is not an allowlist entry, it is a silenced test.
 */
const ALLOWLIST = [
  {
    module: "policy",
    export: "POLICY_KINDS",
    ignoreKeys: ["why"],
    why:
      "`why` is founder-facing prose explaining why a policy exists. It is "
      + "rendered by the Base44 policy editor; the edge plane never renders it "
      + "and carries only the machine-readable half (label / describe / needs). "
      + "The closed vocabulary itself — the kind names, the labels, the "
      + "`describe` templates and the required params — is NOT allowlisted and "
      + "still has to match, because that is the part a policy binds to.",
  },
];

/* ───────────────────────── FOUND DRIFT — real, not decided ─────────────────
 *
 * This is NOT the allowlist and must never be read as one. Every entry is a
 * divergence this file found on its first run, quarantined only so the rest of
 * the check can keep running, and marked unreviewed because nobody has yet said
 * which plane is right. §38: an unreviewed difference is UNREVIEWED, not
 * "expected".
 *
 * A quarantine that outlives its bug is a lie in the other direction, so the
 * test below asserts each entry STILL diverges. Fix the drift and this file
 * goes red until the entry is deleted.
 */
/* Empty, and that is the point: a quarantine is a debt, not a home.
 *
 * On the first run (2026-08-16) this held one entry — `twin.patternOf`, where
 * Base44 folded a falsy question to "null"/"false" and the edge folded it to
 * "", so the two planes computed different Twin precedent keys for the same
 * approval row. Investigating it found the worse bug underneath: NEITHER plane
 * filtered a contentless key, so every approval whose question was missing
 * collapsed into one bucket that could reach unanimity and let the Twin answer
 * alone. Both planes now fold falsy the same way AND refuse to treat an empty
 * pattern as a precedent — see test/a-missing-question-is-not-a-precedent.js.
 *
 * The entry was then deleted because the staleness check below turned this file
 * red the moment the bug was fixed, which is the behaviour to keep: a
 * suppression must not outlive its bug. Add here only with `found:` and `what:`
 * filled in, and delete the moment the divergence is closed. */
const FOUND_DRIFT = [];

const quarantineFor = (module, name) =>
  FOUND_DRIFT.find((d) => d.module === module && d.export === name) || null;

/* Verify is the OTHER known intentional divergence, and it is not in the table
 * above because it is not a pair: `base44/shared/verify.js` has no counterpart
 * named `verify.ts`. The Supabase side splits into `verdict-write.ts` and
 * `verify-gate.ts`, and those two files exist precisely BECAUSE the planes do
 * not verify alike — Base44 runs the contract's checks, the edge records a
 * verdict computed by stwin on the founder's machine. That is a consequence of
 * the wire (the cloud cannot run the customer's repo), not rot.
 *
 * The exemption is only honest while the reasoning is still written down where
 * a reader will hit it, so the test below asserts the header survives. If
 * somebody deletes the explanation, this exemption loses its warrant and this
 * file goes red — an allowlist entry that checks its own justification. */
const VERIFY_DIVERGENCE_WARRANT = {
  file: "supabase/functions/_shared/verdict-write.ts",
  mustContain: [
    "THE TWO PLANES DO NOT VERIFY ALIKE",
    "base44/shared/verify.js",
    "WHAT THIS DOES NOT PROVE",
  ],
};

/* ───────────────────────── pairing, computed from disk ─────────────────────
 *
 * The naming rule the tree actually uses: the same basename, with an optional
 * `-edge` suffix on the Supabase side (`policy.js` ↔ `policy-edge.ts`,
 * `device-pair.js` ↔ `device-pair.ts`). Ports that were split or renamed
 * (`verify.js` → `verify-gate.ts` + `verdict-write.ts`) do not pair, and that
 * is stated rather than papered over.
 */
const moduleNameOf = (file) => file.replace(/\.(js|ts)$/, "").replace(/-edge$/, "");

function indexDir(dir, ext) {
  const map = new Map();
  for (const file of readdirSync(dir).filter((f) => f.endsWith(ext)).sort()) {
    const name = moduleNameOf(file);
    // Two files normalising to one name (`x.ts` and `x-edge.ts`) would make the
    // pairing ambiguous and quietly drop one of them.
    assert.ok(!map.has(name), `ambiguous module name "${name}" in ${dir}: ${map.get(name)} and ${file}`);
    map.set(name, file);
  }
  return map;
}

const base44Files = indexDir(BASE44_DIR, ".js");
const edgeFiles = indexDir(EDGE_DIR, ".ts");

const PAIRS = [...edgeFiles.keys()].filter((n) => base44Files.has(n)).sort();

/** Both halves of every pair, imported once. */
const loaded = new Map();
for (const name of PAIRS) {
  loaded.set(name, {
    base44File: `base44/shared/${base44Files.get(name)}`,
    edgeFile: `supabase/functions/_shared/${edgeFiles.get(name)}`,
    base44: await import(pathToFileURL(join(BASE44_DIR, base44Files.get(name))).href),
    edge: await import(pathToFileURL(join(EDGE_DIR, edgeFiles.get(name))).href),
  });
}

/** Exported names both planes declare. */
function sharedExports(pair) {
  return Object.keys(pair.base44).filter((n) => n in pair.edge).sort();
}

const allowFor = (module, name) =>
  ALLOWLIST.find((a) => a.module === module && a.export === name) || null;

/**
 * Comparable shape of a value. Functions collapse to a marker — two ports of
 * one function are never `===`, and their source text differs for reasons
 * (types, formatting) that are not drift. `ignoreKeys` drops allowlisted keys
 * at any depth, so an entry narrows the comparison instead of deleting it.
 */
function fingerprint(value, ignoreKeys = [], seen = new Set()) {
  if (typeof value === "function") return "[function]";
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) return "[circular]";
  const nested = new Set(seen).add(value);
  if (Array.isArray(value)) return value.map((v) => fingerprint(v, ignoreKeys, nested));
  const out = {};
  for (const key of Object.keys(value).sort()) {
    if (ignoreKeys.includes(key)) continue;
    out[key] = fingerprint(value[key], ignoreKeys, nested);
  }
  return out;
}

/* ───────────────────────── wire vocabulary ─────────────────────────────────
 *
 * A "wire token" is a string literal shaped like a value that crosses a
 * boundary: a multi-word status / kind / reason name in `snake_case`,
 * `kebab-case` or `camelCase`, or a `scheme://` URI. Prose and single words do
 * not match. Comments are stripped first, so a token merely DISCUSSED on one
 * plane is not counted as a token that plane emits.
 *
 * LIMIT, stated rather than implied: the near-miss check below can only see
 * drift that keeps the WORDS and changes the joinery or the plural
 * (`case_reply` / `case-reply` / `caseReply` / `case_replies`). Drift that adds
 * or drops a word (`worker_online` → `worker_is_online`) is invisible to it,
 * and drift inside a single bare lowercase word cannot be told from prose at
 * all. This is a net with a known mesh size, not a proof.
 */
const stripComments = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
  .replace(/^[ \t]*\/\/.*$/gm, "");

const SNAKE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/;
const KEBAB = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/;
const CAMEL = /^[a-z][a-z0-9]*(?:[A-Z][a-z0-9]+)+$/;
const URI_SCHEME = /^[a-z][a-z0-9-]*:\/\//;

function wireTokens(source) {
  const code = stripComments(source);
  const out = new Set();
  for (const m of code.matchAll(/"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'/g)) {
    const literal = m[1] ?? m[2];
    if (literal.length >= 5 && (SNAKE.test(literal) || KEBAB.test(literal) || CAMEL.test(literal))) out.add(literal);
    else if (URI_SCHEME.test(literal)) out.add(literal);
  }
  return out;
}

/** Same concept, two spellings: equal once joinery, case and a plural go. */
const singular = (word) => word
  .replace(/ies$/, "y")
  .replace(/([^aeiou])es$/, "$1")
  .replace(/([^s])s$/, "$1");
const collapse = (token) => singular(token.toLowerCase().replace(/[_-]/g, ""));

function nearMisses(onlyA, onlyB) {
  const byShape = new Map();
  for (const t of onlyB) {
    const k = collapse(t);
    if (!byShape.has(k)) byShape.set(k, []);
    byShape.get(k).push(t);
  }
  const hits = [];
  for (const t of onlyA) for (const other of byShape.get(collapse(t)) || []) hits.push([t, other]);
  return hits;
}

/* ───────────────────────────────── tests ───────────────────────────────── */

describe("the two backend planes are enumerated from disk, not from memory", () => {
  it("finds the modules that exist on both planes", () => {
    // Not an equality check on a written-down list — a floor, so that a rename
    // which quietly breaks the pairing rule cannot turn this whole file into a
    // green no-op. 13 pairs were present when this was written; fewer means a
    // port was deleted or renamed and the pairing rule needs a human.
    assert.ok(
      PAIRS.length >= 13,
      `only ${PAIRS.length} module pairs found (expected at least 13): ${PAIRS.join(", ")}.\n`
      + "Either a port was removed, or the `-edge` naming rule no longer matches "
      + "the tree. Both need a person, because a drift test that pairs nothing "
      + "passes for free.",
    );
  });

  it("every pair really loaded on both planes", () => {
    for (const name of PAIRS) {
      const pair = loaded.get(name);
      assert.ok(Object.keys(pair.base44).length > 0, `${pair.base44File} exports nothing`);
      assert.ok(Object.keys(pair.edge).length > 0, `${pair.edgeFile} exports nothing`);
    }
  });
});

describe("a name shared by both planes means the same kind of thing", () => {
  it("no export is data on one plane and a function on the other", () => {
    const broken = [];
    for (const name of PAIRS) {
      const pair = loaded.get(name);
      for (const exported of sharedExports(pair)) {
        const b = typeof pair.base44[exported] === "function" ? "function" : typeof pair.base44[exported];
        const e = typeof pair.edge[exported] === "function" ? "function" : typeof pair.edge[exported];
        if (b !== e) {
          broken.push(`${name}.${exported}: ${pair.base44File} exports a ${b}, ${pair.edgeFile} exports a ${e}`);
        }
      }
    }
    assert.deepEqual(broken, [], `shared exports changed kind across the planes:\n  ${broken.join("\n  ")}`);
  });

  it("the shared surface has not been hollowed out", () => {
    // Guard the guard. The value and behaviour checks below only inspect names
    // BOTH planes export; delete the shared names and every one of them passes
    // vacuously. 45 shared exported names existed when this was written.
    const total = PAIRS.reduce((n, name) => n + sharedExports(loaded.get(name)).length, 0);
    assert.ok(total >= 40, `only ${total} shared exported names across ${PAIRS.length} pairs — too few to be evidence`);
  });
});

describe("a constant shared by both planes holds the same value", () => {
  it("closed vocabularies, caps and prefixes are identical, plane for plane", () => {
    let compared = 0;
    const drift = [];
    for (const name of PAIRS) {
      const pair = loaded.get(name);
      for (const exported of sharedExports(pair)) {
        if (typeof pair.base44[exported] === "function") continue;
        if (typeof pair.edge[exported] === "function") continue;
        const allow = allowFor(name, exported);
        const ignore = allow?.ignoreKeys || [];
        compared++;
        try {
          assert.deepEqual(
            fingerprint(pair.base44[exported], ignore),
            fingerprint(pair.edge[exported], ignore),
          );
        } catch (err) {
          drift.push(
            `${name}.${exported} differs between ${pair.base44File} and ${pair.edgeFile}`
            + (allow ? ` (allowlisted keys ${JSON.stringify(ignore)} were already ignored)` : "")
            + `\n${String(err.message).split("\n").slice(0, 24).join("\n")}`,
          );
        }
      }
    }
    assert.ok(compared >= 10, `only ${compared} shared constants compared — too few to be evidence`);
    assert.deepEqual(
      drift,
      [],
      "a constant that both planes name has forked. Fix the plane that is wrong, "
      + "or — only if the difference was decided — add a narrow ALLOWLIST entry "
      + `at the top of this file saying why.\n\n${drift.join("\n\n")}`,
    );
  });

  it("the policy allowlist is exactly as narrow as it claims", () => {
    // The one allowlisted divergence, pinned from both sides: Base44 carries
    // `why` on every kind, the edge carries it on none. If the edge grows a
    // `why`, or Base44 loses one, the entry has stopped describing reality and
    // has to be rewritten rather than silently widened.
    const pair = loaded.get("policy");
    assert.ok(pair, "policy is no longer a pair — the allowlist entry is stale");
    const b = pair.base44.POLICY_KINDS;
    const e = pair.edge.POLICY_KINDS;
    assert.ok(Object.keys(b).length > 0);
    for (const [kind, spec] of Object.entries(b)) {
      assert.equal(typeof spec.why, "string", `base44 policy kind ${kind} lost its founder-facing "why"`);
      assert.ok(spec.why.length > 0, `base44 policy kind ${kind} has an empty "why"`);
    }
    for (const [kind, spec] of Object.entries(e)) {
      assert.equal(spec.why, undefined, `edge policy kind ${kind} grew a "why" — the ALLOWLIST entry no longer describes the tree`);
    }
  });
});

describe("a credential minted on one plane is recognised by the other", () => {
  it("mint and hash agree across the planes, in both directions", async () => {
    // The failure being bought: pair a machine while the build points at one
    // plane, flip `VITE_SUPABASE_URL`, and the other plane — holding the very
    // hash that was stored — computes a different digest and answers 401 to a
    // credential that is not actually wrong. Nothing in either plane's own
    // tests can see it, because each is self-consistent.
    //
    // Discovered by shape, not by a list: any pair exporting `hash*(raw)` on
    // both planes is a credential surface, and a new one is covered the day it
    // is added.
    let checked = 0;
    for (const name of PAIRS) {
      const pair = loaded.get(name);
      for (const exported of sharedExports(pair)) {
        if (!/^hash[A-Z]/.test(exported)) continue;
        if (typeof pair.base44[exported] !== "function") continue;

        const samples = ["", "a", "stwin_0123456789abcdef", "svc_zzz", "  padded  ", "אבג"];
        // Every zero-argument `mint*` in the same module feeds the same hash,
        // so a real minted credential is on the corpus and not just literals.
        for (const minter of sharedExports(pair).filter((n) => /^mint[A-Z]/.test(n))) {
          if (typeof pair.base44[minter] !== "function" || pair.base44[minter].length !== 0) continue;
          samples.push(String(pair.base44[minter]()), String(pair.edge[minter]()));
        }

        for (const raw of samples) {
          const fromBase44 = await pair.base44[exported](raw);
          const fromEdge = await pair.edge[exported](raw);
          checked++;
          assert.equal(
            fromBase44,
            fromEdge,
            `${name}.${exported} digests differently on the two planes for `
            + `${JSON.stringify(raw.slice(0, 40))}\n  ${pair.base44File} → ${fromBase44}\n  ${pair.edgeFile} → ${fromEdge}\n`
            + "A credential stored by one plane can no longer be checked by the other.",
          );
        }
      }
    }
    assert.ok(checked >= 18, `only ${checked} cross-plane digests compared — too few to be evidence`);
  });

  it("a minted credential carries the shape the other plane expects", () => {
    // Prefix constants are compared as values above; this asserts the minters
    // actually honour them, on both planes, so `isServiceToken`-style checks on
    // either side accept the other side's output.
    let checked = 0;
    for (const name of PAIRS) {
      const pair = loaded.get(name);
      const prefixes = sharedExports(pair).filter((n) => /_PREFIX$/.test(n) && typeof pair.base44[n] === "string");
      const minters = sharedExports(pair).filter((n) => /^mint[A-Z]/.test(n)
        && typeof pair.base44[n] === "function" && pair.base44[n].length === 0);
      if (!prefixes.length || !minters.length) continue;
      for (const prefix of prefixes) {
        const value = pair.base44[prefix];
        // Only minters that are meant to carry this prefix — a module may also
        // mint an id that is not a token (`mintPairId`).
        const minted = minters
          .flatMap((m) => [[m, String(pair.base44[m]())], [m, String(pair.edge[m]())]])
          .filter(([, v]) => v.startsWith(value));
        assert.ok(
          minted.length >= 2,
          `${name}: neither plane mints anything starting with ${prefix}=${JSON.stringify(value)} `
          + `(minters: ${minters.join(", ")})`,
        );
        for (const [minter, v] of minted) {
          assert.ok(v.length > value.length + 16, `${name}.${minter} minted a suspiciously short ${prefix}: ${v}`);
          checked++;
        }
      }
    }
    assert.ok(checked >= 4, `only ${checked} minted credentials shape-checked — too few to be evidence`);
  });
});

describe("a pure function both planes port answers the same way", () => {
  it("single-argument ports agree over a corpus drawn from the shared vocabulary", async () => {
    /*
     * Which functions get compared is decided by shape, not by a list: a shared
     * export whose declared parameter list is exactly ONE plain named parameter
     * is a port that kept its interface, so both planes can be handed the same
     * argument. Ports that deliberately changed shape (`workspace` object →
     * `workspaceId` string, `sr` clients, env bags) are skipped, because
     * calling them with the same argument would test the rewrite, not the rule.
     *
     * The corpus is grown from the planes' own shared constants, so a decision
     * name or policy kind added later is exercised without anyone remembering
     * to add it here.
     */
    const corpus = [
      "", "   ", "a", "x".repeat(300),
      "Deploy the API?", "Should I merge PR #12 into main?",
      "SaM@Example.COM ", "  Upper CASE  ", "אבג", "0", "null", "{}",
      null, undefined, 0, false, {}, [],
      { kind: "", params: {} },
      { kind: "not_a_policy_kind", params: {} },
    ];
    for (const name of PAIRS) {
      const pair = loaded.get(name);
      for (const exported of sharedExports(pair)) {
        const value = pair.base44[exported];
        if (typeof value === "function" || value === null || typeof value !== "object") {
          if (typeof value === "string") corpus.push(value);
          continue;
        }
        for (const leaf of JSON.stringify(value).match(/"([^"\\]{2,60})"/g) || []) {
          const token = leaf.slice(1, -1);
          corpus.push(token);
          corpus.push({ kind: token, params: { department_id: "d1", repo: "o/r", max_attempts: 3 } });
        }
      }
    }

    const paramList = (fn) => {
      const src = String(fn);
      const open = src.indexOf("(");
      let depth = 0;
      let i = open;
      for (; i < src.length; i++) {
        if (src[i] === "(") depth++;
        else if (src[i] === ")" && --depth === 0) break;
      }
      return src.slice(open + 1, i).replace(/\/\*[\s\S]*?\*\//g, "").trim();
    };
    const singleNamed = (p) => /^[A-Za-z_$][\w$]*$/.test(p.replace(/\s+/g, ""));

    const ported = [];
    for (const name of PAIRS) {
      const pair = loaded.get(name);
      for (const exported of sharedExports(pair)) {
        if (typeof pair.base44[exported] !== "function") continue;
        if (/^mint[A-Z]/.test(exported)) continue; // random by design
        if (!singleNamed(paramList(pair.base44[exported]))) continue;
        if (!singleNamed(paramList(pair.edge[exported]))) continue;
        ported.push([name, exported]);
      }
    }
    // 7 such ports existed when this was written, covering 6 of the 13 pairs.
    assert.ok(ported.length >= 6, `only ${ported.length} same-signature ports found: ${JSON.stringify(ported)}`);

    let compared = 0;
    for (const [name, exported] of ported) {
      const pair = loaded.get(name);
      const quarantined = quarantineFor(name, exported);
      for (const input of corpus) {
        if (quarantined?.skipInput(input)) continue;
        const call = async (fn) => {
          try { return { ok: true, value: await fn(input) }; }
          catch (err) { return { ok: false, value: `threw: ${err?.message}` }; }
        };
        const b = await call(pair.base44[exported]);
        const e = await call(pair.edge[exported]);
        compared++;
        assert.deepEqual(
          JSON.parse(JSON.stringify(b, (_k, v) => (typeof v === "function" ? "[function]" : v))),
          JSON.parse(JSON.stringify(e, (_k, v) => (typeof v === "function" ? "[function]" : v))),
          `${name}.${exported} answers differently on the two planes for input `
          + `${JSON.stringify(input)?.slice(0, 120)}\n  ${pair.base44File} → ${JSON.stringify(b.value)?.slice(0, 200)}\n`
          + `  ${pair.edgeFile} → ${JSON.stringify(e.value)?.slice(0, 200)}`,
        );
      }
    }
    assert.ok(compared >= 300, `only ${compared} cross-plane calls compared — too few to be evidence`);
  });

  it("every quarantined divergence is still there — no suppression outlives its bug", async () => {
    // The check above narrows itself around FOUND_DRIFT. That narrowing is only
    // honest while the drift exists. The moment somebody fixes the plane, this
    // goes red and says so, which is the only way a quarantine ever gets
    // deleted instead of quietly becoming folklore.
    for (const entry of FOUND_DRIFT) {
      const pair = loaded.get(entry.module);
      assert.ok(pair, `FOUND_DRIFT names ${entry.module}, which is no longer a pair — delete or rewrite the entry`);
      assert.ok(entry.what && entry.found, `FOUND_DRIFT entry ${entry.module}.${entry.export} states no finding`);
      let anyStillDiffers = false;
      for (const input of entry.stillDivergesOn) {
        const b = await pair.base44[entry.export](input);
        const e = await pair.edge[entry.export](input);
        if (JSON.stringify(b) !== JSON.stringify(e)) anyStillDiffers = true;
      }
      assert.ok(
        anyStillDiffers,
        `${entry.module}.${entry.export} no longer diverges on `
        + `${JSON.stringify(entry.stillDivergesOn.map(String))}.\n`
        + "The drift appears to be FIXED. Delete its FOUND_DRIFT entry at the top "
        + "of this file so the full corpus runs against it again.\n"
        + `The entry said (found ${entry.found}): ${entry.what}`,
      );
    }
  });
});

describe("one wire concept has one spelling", () => {
  it("no near-miss token pairs across the planes", () => {
    /*
     * The edge doing LESS is not drift, so a token present on only one plane is
     * ignored — unless a token on the other plane collapses to the same shape.
     * `needs_founder` opposite `needsfounder`, or `case_reply` opposite
     * `casereply`, is one concept spelled twice: both planes believe they are
     * writing the same status, and neither is.
     */
    const found = [];
    for (const name of PAIRS) {
      const pair = loaded.get(name);
      const b = wireTokens(readFileSync(join(ROOT, pair.base44File), "utf8"));
      const e = wireTokens(readFileSync(join(ROOT, pair.edgeFile), "utf8"));
      const onlyB = [...b].filter((t) => !e.has(t));
      const onlyE = [...e].filter((t) => !b.has(t));
      for (const [x, y] of nearMisses(onlyB, onlyE)) {
        found.push(`${name}: ${pair.base44File} writes ${JSON.stringify(x)} where ${pair.edgeFile} writes ${JSON.stringify(y)}`);
      }
    }
    assert.deepEqual(found, [], `two spellings of one wire value:\n  ${found.join("\n  ")}`);
  });

  it("the whole scrape-then-compare pipeline actually fires on planted drift", () => {
    // A check that has never returned anything is indistinguishable from one
    // that cannot. Prove it END TO END — source in, finding out — rather than
    // proving the comparator alone: the first version of this file had a
    // working comparator behind a scraper that could not see the token the
    // comparator was built to catch, and it passed.
    const plant = (a, b) => {
      const ta = wireTokens(a);
      const tb = wireTokens(b);
      return nearMisses([...ta].filter((t) => !tb.has(t)), [...tb].filter((t) => !ta.has(t)));
    };
    assert.deepEqual(
      plant('const s = "case_reply";', 'const s = "case-reply";'),
      [["case_reply", "case-reply"]],
      "snake vs kebab must be caught",
    );
    assert.deepEqual(
      plant('const s = "case_reply";', 'const s = "caseReply";'),
      [["case_reply", "caseReply"]],
      "snake vs camel must be caught",
    );
    assert.deepEqual(
      plant('const s = "case_reply";', 'const s = "case_replies";'),
      [["case_reply", "case_replies"]],
      "singular vs plural must be caught",
    );
    // and it must stay quiet where the edge simply does less, or does different
    assert.deepEqual(plant('const s = "worker_online";', 'const s = "mail_connection";'), []);
    assert.deepEqual(plant('const s = "worker_online";', "const s = 1;"), []);
  });

  it("the vocabulary scraper reads code, not prose", () => {
    // Tokens inside comments are discussion, not wire values. If the scraper
    // counted them, the check above would be answering questions about English.
    assert.deepEqual([...wireTokens('const a = "worker_online"; // not_a_wire_value')], ["worker_online"]);
    assert.deepEqual([...wireTokens('/* founder_judgment_required */ const a = "cli://claude-code";')], ["cli://claude-code"]);
    assert.deepEqual([...wireTokens('const a = "Some ordinary sentence."; const b = "queue";')], []);
    // and it finds enough to be worth running
    const all = new Set();
    for (const name of PAIRS) {
      const pair = loaded.get(name);
      for (const t of wireTokens(readFileSync(join(ROOT, pair.edgeFile), "utf8"))) all.add(t);
    }
    assert.ok(all.size >= 40, `only ${all.size} wire tokens found on the edge plane — the scraper has stopped seeing them`);
  });
});

describe("the one plane-level divergence that is on purpose still says why", () => {
  it("verdict-write.ts still carries the note that the planes do not verify alike", () => {
    // This file exempts verify from everything above. The exemption is only
    // honest while the reasoning is where the next reader will find it.
    const src = readFileSync(join(ROOT, VERIFY_DIVERGENCE_WARRANT.file), "utf8");
    for (const phrase of VERIFY_DIVERGENCE_WARRANT.mustContain) {
      assert.ok(
        src.includes(phrase),
        `${VERIFY_DIVERGENCE_WARRANT.file} no longer says ${JSON.stringify(phrase)}.\n`
        + "That header is the whole warrant for treating the verify difference as "
        + "a decision rather than as rot. Restore it, or stop exempting verify.",
      );
    }
  });

  it("verify genuinely has no counterpart module, so it cannot be silently paired", () => {
    // If somebody later adds `supabase/functions/_shared/verify.ts`, it becomes
    // a pair and every check above starts applying to it — which is right, and
    // this assertion is the reminder that the prose exemption would then be
    // describing a file that no longer exists in that shape.
    assert.ok(base44Files.has("verify"), "base44/shared/verify.js is gone");
    assert.ok(!PAIRS.includes("verify"), "verify now pairs — remove the prose exemption and let the checks run");
  });
});
