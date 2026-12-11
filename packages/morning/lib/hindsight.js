/**
 * A LOCAL MEMORY INDEX THAT MAY ONLY REORDER — Hindsight (vectorize-io/hindsight,
 * MIT), run by the owner on this machine, used to rank the asserted learnings a
 * claim delivered by relevance to this mission's goal.
 *
 * What it is allowed to do, and nothing else:
 *
 *   · It is DERIVED. Each claim first retains exactly the rows the cloud sent
 *     (`session_learnings`, already scoped to this repository), keyed so a
 *     second retain replaces rather than duplicates. Deleting the bank loses
 *     nothing; the next claim rebuilds it. So it is not a second memory — the
 *     rule `session-learnings.js` states for this code path.
 *   · It may only REORDER. The output is the claim's own rows in a new order.
 *     A result that maps to no delivered row is dropped, so a row deleted from
 *     `session_learnings` can never come back through a stale index, and no
 *     text Hindsight produced ever reaches a brief.
 *   · It never leaves this machine. The URL must be loopback; anything else is
 *     refused before a byte is sent, because sending session-derived text to
 *     another host is an upload and needs the owner's fresh yes, not a flag.
 *   · It never blocks a mission. Off, refused, slow, down or failing ⇒ the
 *     claim's own order (newest first), with the reason printed. Down or slow
 *     is UNKNOWN, not "no relevant learnings"; an HTTP error or a redirect is
 *     FAILED — the server answered, wrongly. A redirect is never followed.
 *
 * Run it with `HINDSIGHT_API_LLM_PROVIDER=none`: retain then stores chunks
 * without calling any model, and recall runs on local embeddings, BM25 and a
 * local reranker — no model provider, no key, no upload.
 *
 * Switched on by MORNING_HINDSIGHT=1. MORNING_HINDSIGHT_URL (default
 * http://127.0.0.1:8888), MORNING_HINDSIGHT_BANK (default stwin-learnings).
 */
import { createHash } from "node:crypto";

export const HINDSIGHT_DEFAULT_URL = "http://127.0.0.1:8888";
export const HINDSIGHT_DEFAULT_BANK = "stwin-learnings";
export const HINDSIGHT_TAG = "stwin-learning";
export const HINDSIGHT_TIMEOUT_MS = 4000;

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/** The stable identity of one learning row: its mission and its exact words. */
export function learningKey(row) {
  return createHash("sha256")
    .update(`${row?.mission_id ?? ""}\0${String(row?.statement ?? "")}`)
    .digest("hex")
    .slice(0, 24);
}

/**
 * @returns {{enabled: false} | {enabled: true, refused: string} | {enabled: true, base: string, bank: string}}
 */
export function hindsightConfig(env = process.env) {
  if (env.MORNING_HINDSIGHT !== "1") return { enabled: false };
  const raw = String(env.MORNING_HINDSIGHT_URL || HINDSIGHT_DEFAULT_URL).trim();
  let url;
  try { url = new URL(raw); } catch { return { enabled: true, refused: `MORNING_HINDSIGHT_URL is not a URL` }; }
  if (!["http:", "https:"].includes(url.protocol)) return { enabled: true, refused: `MORNING_HINDSIGHT_URL must be http(s)` };
  if (!LOOPBACK.has(url.hostname)) {
    return { enabled: true, refused: `MORNING_HINDSIGHT_URL names ${url.hostname}, not this machine — learnings are not sent off it` };
  }
  const bank = String(env.MORNING_HINDSIGHT_BANK || HINDSIGHT_DEFAULT_BANK).trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(bank)) return { enabled: true, refused: `MORNING_HINDSIGHT_BANK must be 1-64 of [A-Za-z0-9_-]` };
  return { enabled: true, base: url.origin, bank };
}

/** The server answered, and the answer was wrong: FAILED, not UNKNOWN. */
class IndexFailed extends Error {}

async function post(fetchImpl, url, body, timeoutMs) {
  let res;
  try {
    res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      // A redirect would re-POST the learnings to wherever Location names.
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    if (/redirect/i.test(`${e?.message} ${e?.cause?.message}`)) throw new IndexFailed("answered with a redirect; not followed");
    throw e;
  }
  if (res.status >= 300 && res.status < 400) throw new IndexFailed(`answered with a redirect (HTTP ${res.status}); not followed`);
  if (!res.ok) throw new IndexFailed(`answered HTTP ${res.status}`);
  try { return await res.json(); } catch { throw new IndexFailed("answered with something that is not JSON"); }
}

/**
 * Order the delivered learnings by relevance to `query`, or keep their order.
 *
 * @param {object[]|null} rows   the claim's `asserted_learnings`
 * @param {{query?: string, env?: object, fetchImpl?: typeof fetch, timeoutMs?: number}} [opts]
 * @returns {Promise<{rows: object[]|null, status: "off"|"refused"|"empty"|"no_query"|"ranked"|"unavailable"|"failed", line: string|null}>}
 *          `rows: null` means "keep the claim's order".
 */
export async function rankLearnings(rows, { query = "", env = process.env, fetchImpl = globalThis.fetch, timeoutMs = HINDSIGHT_TIMEOUT_MS } = {}) {
  const cfg = hindsightConfig(env);
  if (!cfg.enabled) return { rows: null, status: "off", line: null };
  if (cfg.refused) return { rows: null, status: "refused", line: `memory index: refused — ${cfg.refused}; newest first` };
  const list = (Array.isArray(rows) ? rows : []).filter((r) => r && typeof r === "object" && String(r.statement || "").trim());
  if (!list.length) return { rows: null, status: "empty", line: null };
  const q = String(query || "").trim();
  if (!q) return { rows: null, status: "no_query", line: "memory index: not asked — the mission has no goal to rank by; newest first" };

  const byKey = new Map(list.map((r) => [learningKey(r), r]));
  const bankUrl = `${cfg.base}/v1/default/banks/${encodeURIComponent(cfg.bank)}/memories`;
  try {
    await post(fetchImpl, bankUrl, {
      items: [...byKey].map(([key, r]) => ({
        content: String(r.statement),
        context: String(r.kind || "learning"),
        document_id: key,
        metadata: { key, mission_id: String(r.mission_id ?? "") },
        tags: [HINDSIGHT_TAG],
        update_mode: "replace",
      })),
    }, timeoutMs);
    const recalled = await post(fetchImpl, `${bankUrl}/recall`, {
      query: q.slice(0, 2000),
      max_tokens: 4096,
      tags: [HINDSIGHT_TAG],
      tags_match: "any_strict",
    }, timeoutMs);

    const order = [];
    const seen = new Set();
    for (const hit of Array.isArray(recalled?.results) ? recalled.results : []) {
      const key = hit?.metadata?.key || hit?.document_id;
      if (!key || seen.has(key) || !byKey.has(key)) continue;
      seen.add(key);
      order.push(byKey.get(key));
    }
    const ranked = order.length;
    for (const [key, r] of byKey) if (!seen.has(key)) order.push(r);
    return {
      rows: order,
      status: "ranked",
      line: `memory index: ${ranked} of ${byKey.size} learning(s) ranked for this goal by the local index; the rest follow newest first`,
    };
  } catch (e) {
    if (e instanceof IndexFailed) {
      return { rows: null, status: "failed", line: `memory index: FAILED — ${cfg.base} ${e.message}; ranking UNKNOWN; newest first` };
    }
    const why = e?.name === "TimeoutError" ? `no answer in ${timeoutMs}ms` : String(e?.cause?.code || e?.message || e).slice(0, 120);
    return { rows: null, status: "unavailable", line: `memory index: UNKNOWN — ${cfg.base} ${why}; newest first` };
  }
}
