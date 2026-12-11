/**
 * A ledger event the timeline already holds is not written a second time.
 *
 * `steps` is not idempotent on its own: every item gets `seq = max + 1`. A
 * worker whose batch LANDED but whose answer arrived after its own deadline
 * (a cold start, load) is told "timeout" — outcome unknown — and is documented
 * to keep its cursor and retry (morning/lib/cloud.js), so the same events came
 * back and were appended again with new seqs: every step twice on the
 * founder's timeline, and every step-derived count inflated (audit F164).
 *
 * The key is `payload.local_hash`: the event's own chain hash
 * (morning/lib/ledger.js `chainCitation`), 64 lowercase hex. It names ONE
 * ledger event and nothing else — unlike `local_seq`, which restarts at 1 when
 * a claim's ledger is archived and restarted, so two different events of one
 * mission can share a seq. An item without a well-formed hash (transcript
 * prose, a note `report` builds itself) has no identity to compare and is
 * always written: dedupe that guessed would drop real evidence.
 */

const LOCAL_HASH = /^[0-9a-f]{64}$/;

/** The item's chain hash, or null when it carries none this rule can trust. */
export function localHashOf(item: unknown): string | null {
  const payload = (item as { payload?: unknown } | null)?.payload;
  const hash = payload && typeof payload === "object" && !Array.isArray(payload)
    ? (payload as Record<string, unknown>).local_hash
    : null;
  return typeof hash === "string" && LOCAL_HASH.test(hash) ? hash : null;
}

/** Every distinct well-formed chain hash in a batch, in first-seen order. */
export function localHashesOf(items: unknown[]): string[] {
  return [...new Set(items.map(localHashOf).filter((h): h is string => h !== null))];
}

/**
 * Split a batch into the items to write and the ones already stored — or
 * repeated earlier in the same batch. Order is kept.
 */
export function stepsNotYetStored<T>(
  items: T[],
  storedHashes: Iterable<string>,
): { fresh: T[]; skipped: number } {
  const seen = new Set(storedHashes);
  const fresh: T[] = [];
  let skipped = 0;
  for (const item of items) {
    const hash = localHashOf(item);
    if (hash !== null && seen.has(hash)) {
      skipped += 1;
      continue;
    }
    if (hash !== null) seen.add(hash);
    fresh.push(item);
  }
  return { fresh, skipped };
}
