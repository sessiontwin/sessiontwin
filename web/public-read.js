/**
 * Read the published exhibit with nothing but `fetch`.
 *
 * The exhibit used to arrive through the Base44 SDK, imported at page load from
 * esm.sh. That put a third-party CDN between a judge and the only thing on the
 * site worth seeing, and it was not hypothetical: during testing the import
 * failed once and the page fell back to its written script, correctly labelling
 * itself "not a real run". The fallback behaved honestly and the visitor still
 * lost the exhibit.
 *
 * Nothing about a read-only exhibit needs an SDK. The published rows are already
 * world-readable over plain REST — `access-control-allow-origin: *`, no
 * credential, no preflight — so this is a dozen lines of `fetch` and the judge
 * path has no third-party dependency at all.
 *
 * The SDK is still loaded, lazily, for the one thing that genuinely needs it:
 * signing in to run your own mission. That is a path a visitor chooses, and one
 * where a slow CDN costs them a login rather than the whole page.
 *
 * Row-level security still decides what comes back. This client has no
 * credential, so it sees exactly what an anonymous stranger sees — which is the
 * point: if this returns something private, the rules are wrong, and no amount
 * of care in the frontend would have hidden it.
 */

const API = "https://app.base44.com/api/apps";

/** The app this site is the front end for. */
export const APP_ID = "6a67eb677d268c9b2fc9b23e";

/**
 * Shaped like the slice of `base44.entities` that `exhibitStore` uses, so the
 * store does not know or care which client it was handed.
 *
 * @param {string} appId
 */
export function publicClient(appId) {
  const entity = (name) => ({
    /**
     * @param {Record<string, string|number|boolean>} [query]
     * @param {string} [sort]   "seq" or "-created_date"
     * @param {number} [limit]
     */
    async filter(query = {}, sort, limit) {
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(query)) {
        // `undefined` must not become the string "undefined" — a query term that
        // silently stops filtering is how a page ends up showing somebody else's
        // rows and nobody notices for a week.
        if (v !== undefined && v !== null) params.set(k, String(v));
      }
      if (sort) params.set("sort", sort);
      if (limit) params.set("limit", String(limit));

      const res = await fetch(`${API}/${appId}/entities/${name}?${params}`);
      if (!res.ok) throw new Error(`${name}: ${res.status}`);
      const rows = await res.json();
      return Array.isArray(rows) ? rows : [];
    },

    async list(sort, limit) {
      return this.filter({}, sort, limit);
    },
  });

  return { entities: new Proxy({}, { get: (_t, name) => entity(String(name)) }) };
}
