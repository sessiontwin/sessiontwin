/**
 * EMPLOYEES BEYOND THE PLAN — the seat item on a Company subscription.
 *
 * ── THE DECISION (docs/NOW.md §2, founder, 2026-08-29) ────────────────────
 *     Free     office · full company map · 1 hired employee · 3 started runs   $0
 *     Company  office · the recommended employees · unlimited started runs     $29
 *     Each employee beyond those                                               $10/mo
 * Until 2026-10-04 the third row did not exist in code. This module is it.
 *
 * ── DARK UNTIL ARMED ──────────────────────────────────────────────────────
 * Two secrets arm it, both required, both read at call time
 * (`employeeSeatArming` in `stripe-checkout.ts`):
 *   STRIPE_EMPLOYEE_PRICE_ID                the recurring seat Price
 *   SESSIONTWIN_COMPANY_INCLUDED_EMPLOYEES  N, the employees Company includes
 * Either unset or malformed ⇒ `seatGateBeforeHire` answers `{kind: "dark"}`
 * and `seatReconcile` answers `null` WITHOUT reading the team or calling
 * Stripe, and every door that calls them behaves exactly as before.
 *
 * ── DERIVED, NEVER STORED ─────────────────────────────────────────────────
 * The `plan-limits.ts` rule: a paying customer was once refused in the name of
 * a plan the user no longer had, because a limit lived in a column. So nothing
 * here writes a number down. seats = max(0, live − N), live counted from
 * `agents` rows at the moment of asking (`isLiveAgent`, the free cap's own
 * predicate), and Stripe's seat quantity is SET to that — never incremented.
 * A retry recomputes the same number and finds Stripe already holding it.
 *
 * Only the `pro` plan word is seat-billed. `free` has its one-hire cap (the
 * plan word plus the `agents_free_plan_one_live` trigger); `founder` — and a
 * row with no plan word — is the founder's own company and is never billed.
 *
 * ── FAIL CLOSED, BY NAME ──────────────────────────────────────────────────
 * Armed, a hire that would take a company past N is refused unless its seat
 * is on the subscription FIRST:
 *   employee_seat_check_unreadable   the team could not be counted
 *   employee_seat_no_subscription    Company with no subscription to bill
 *                                    (a license-key or hand-granted Pro)
 *   employee_seat_billing_unavailable armed, but the Stripe API key is missing
 *                                    or malformed — nothing to bill with
 *   employee_seat_sync_failed        Stripe refused, could not be reached, or
 *                                    was read back NOT holding the quantity
 * Never silently free, never silently charged: every write is read back
 * (`setSeatQuantity`); on a failed one the quantity is set from the rows and
 * `charged` says false only when Stripe is read holding that — otherwise null,
 * which is UNKNOWN, never false. The same holds for a door whose own write
 * failed after the gate billed (`seatPutBack`), and a door that landed says
 * what was billed (`seatAfterHire`).
 *
 * A dismiss is never blocked by billing. `seatReconcile` after a retire that
 * cannot reach Stripe returns `{synced: false, flagged: true, reason}`, the
 * handler puts that on its answer and in the function log, and the next seat
 * sync of any kind sets the absolute number and heals it. The flag is not a
 * stored column either: the drift is the observable difference between the
 * rows and Stripe's quantity, which `billing` status reads while armed.
 *
 * ── NOT MEASURED ──────────────────────────────────────────────────────────
 * No Stripe account has ever answered this code. Every call below has run
 * only against an in-memory fake of the four endpoints it uses. Proration is
 * Stripe's default for a subscription item update; nothing here sets it.
 */
import { type AgentRow, isLiveAgent } from "./agent-retire.ts";
import { sliceChars } from "./char-length.ts";
import { logInternalError } from "./client-error.ts";
import { planOf } from "./plan-limits.ts";
import {
  employeeSeatArming,
  type FetchLike,
  looksLikeSecretKey,
  seatsBeyondIncluded,
  STRIPE_ENV_KEYS,
  type StripeEnv,
  stripeRequest,
} from "./stripe-checkout.ts";

/** The one plan word billed per employee beyond N. */
export const SEAT_BILLED_PLAN = "pro";

export function seatBilledWorkspace(ws: { plan?: unknown } | null | undefined): boolean {
  return planOf(ws) === SEAT_BILLED_PLAN;
}

/** Live employees on this team — the free cap's predicate, so the two never disagree. */
export function liveEmployeeCount(rows: AgentRow[]): number {
  return rows.filter((r) => isLiveAgent(r)).length;
}

export type TeamRead = { rows: AgentRow[] | null; error?: unknown };

export type SeatContext = {
  env: StripeEnv;
  workspace: Record<string, unknown> | null | undefined;
  /** `agents` rows for this workspace. `rows: null` is a failed read — never an empty team. */
  readTeam: () => Promise<TeamRead>;
  fetchImpl?: FetchLike;
  /** Scopes the Stripe Idempotency-Key to one request; a client retry may resend it. */
  requestKey: string;
  /**
   * One seat sync per company at a time (migration 20261005090000). Absent,
   * the gate runs unserialized as it did before the lease existed; the
   * workspace function always passes one.
   */
  lease?: SeatLease;
  /** How long the gate waits between tries for a held lease, and how many tries. */
  leaseWaitMs?: number;
  leaseTries?: number;
};

/** `true` held, `false` held by another hire, `null` the lease could not be read. */
export type SeatLease = {
  acquire: (holder: string, ttlSeconds: number) => Promise<boolean | null>;
  release: (holder: string) => Promise<void>;
};

/** Long enough for a slow Stripe round trip and the write; short enough that a crashed hire wedges nothing for long. */
export const SEAT_LEASE_TTL_SECONDS = 30;

/**
 * The request's name in the log and on Stripe's request list: the caller's
 * `idempotency_key` when it sent one, else a fresh one. It is a TRACE, never
 * what makes a Stripe write unique — see `seatIdempotencyKey`.
 */
export function seatRequestKey(body: Record<string, unknown> | null | undefined): string {
  const sent = typeof body?.idempotency_key === "string" ? body.idempotency_key.trim() : "";
  if (sent && /^[A-Za-z0-9_.:-]{1,128}$/.test(sent)) return sent;
  return crypto.randomUUID();
}

/** Stripe's limit on an Idempotency-Key, in characters. */
const STRIPE_IDEMPOTENCY_KEY_MAX = 255;

/**
 * Stripe's Idempotency-Key for ONE seat write: the subscription, the item as
 * it was observed (`new` when there is none), the transition, a nonce minted
 * for this write, and — last, cut to fit — the request's trace.
 *
 * WHY A NONCE, AND NOT THE CALLER'S KEY (2026-10-04 review). Stripe answers a
 * reused key from its cache for 24 hours, whatever the subscription looks like
 * now. Bound to (transition, caller key) the sequence hire → retire → hire with
 * one `idempotency_key` sent the second create to the cache: Stripe replayed
 * the first item, which the retire had deleted, the seat was not on the
 * subscription, and the hire answered green — silently free. No caller input
 * and no observable state tells "no seat item" today from "no seat item"
 * yesterday, so the nonce is what makes a write a new write.
 *
 * What de-duplicates a retried hire is not the key. It is that the quantity is
 * READ FIRST and SET, never added to (a retry finds Stripe already holding it
 * and writes nothing), and READ BACK after (`setSeatQuantity`).
 */
export function seatIdempotencyKey(p: {
  subscriptionId: string;
  itemId?: string | null;
  from: number;
  to: number;
  requestKey: string;
  nonce: string;
}): string {
  const head = `sessiontwin-seats:${p.subscriptionId}:${p.itemId || "new"}:${p.from}->${p.to}:${p.nonce}:`;
  /* By character, not code unit (`a-cut-through-free-text-is-by-character`):
   * a caller's key is text, and Stripe's limit on the whole key is 255. */
  const room = Math.max(0, STRIPE_IDEMPOTENCY_KEY_MAX - [...head].length);
  return head + sliceChars(String(p.requestKey || ""), Math.min(128, room));
}

function subscriptionIdOf(ws: Record<string, unknown> | null | undefined): string | null {
  const id = String(ws?.stripe_subscription_id ?? "").trim();
  return /^sub_[A-Za-z0-9_]+$/.test(id) ? id : null;
}

function priceIdOf(value: unknown): string | null {
  if (typeof value === "string") return value || null;
  if (value && typeof value === "object") {
    const id = (value as Record<string, unknown>).id;
    return id ? String(id) : null;
  }
  return null;
}

type SeatItem = { item_id: string | null; quantity: number };

/** The seat item on the subscription as Stripe holds it now. Throws when unreadable. */
export async function readSeatItem(
  env: StripeEnv,
  subscriptionId: string,
  seatPriceId: string,
  fetchImpl?: FetchLike,
): Promise<SeatItem> {
  const sub = await stripeRequest(env, `/subscriptions/${encodeURIComponent(subscriptionId)}`, { fetchImpl });
  const items = (sub.items as Record<string, unknown> | undefined)?.data;
  if (!Array.isArray(items)) throw new Error("the subscription's items could not be read");
  const seat = (items as Record<string, unknown>[]).find((i) => priceIdOf(i?.price) === seatPriceId);
  if (!seat) return { item_id: null, quantity: 0 };
  const q = Number(seat.quantity);
  if (!Number.isInteger(q) || q < 0) throw new Error("the seat quantity could not be read");
  return { item_id: String(seat.id), quantity: q };
}

export type SeatSync =
  | { ok: true; quantity: number; previous: number; changed: boolean }
  /** `observed`: a write answered, and the read-back showed this instead. */
  | { ok: false; previous: number | null; fault: unknown; observed?: number };

/**
 * Make the seat item hold `quantity` — exactly, or with `atLeast` no fewer
 * (the hire gate's mode: a hire only ever adds a seat, so a gate that read the
 * team a moment before another hire landed must not take that hire's seat
 * away). Reads first, writes only on a difference: create the item, update its
 * quantity, or remove it at zero. A create that loses a race to another create
 * (Stripe refuses a second item on one Price) reads again and sets the item
 * that won.
 *
 * READ BACK AFTER EVERY WRITE. A 200 from Stripe is not the subscription: a
 * cached idempotent replay answers 200 for a write that did nothing now. So
 * after a write the item is read again and the call is `ok` only when Stripe
 * HOLDS the quantity asked for. Anything else is a failed sync with the
 * quantity that was observed, and the door refuses by name.
 */
export async function setSeatQuantity(
  env: StripeEnv,
  p: {
    subscriptionId: string;
    seatPriceId: string;
    quantity: number;
    requestKey: string;
    fetchImpl?: FetchLike;
    atLeast?: boolean;
  },
): Promise<SeatSync> {
  let current: SeatItem;
  try {
    current = await readSeatItem(env, p.subscriptionId, p.seatPriceId, p.fetchImpl);
  } catch (e) {
    return { ok: false, previous: null, fault: e };
  }
  const targetFor = (cur: SeatItem): number => (p.atLeast ? Math.max(cur.quantity, p.quantity) : p.quantity);
  let wrote = false;
  const write = async (cur: SeatItem): Promise<void> => {
    const to = targetFor(cur);
    if (cur.quantity === to) return;
    wrote = true;
    if (cur.item_id && to === 0) {
      /* Stripe: a DELETE is idempotent by definition and takes no key. */
      await stripeRequest(env, `/subscription_items/${encodeURIComponent(cur.item_id)}`, {
        method: "DELETE",
        fetchImpl: p.fetchImpl,
      });
      return;
    }
    const idempotencyKey = seatIdempotencyKey({
      subscriptionId: p.subscriptionId,
      itemId: cur.item_id,
      from: cur.quantity,
      to,
      requestKey: p.requestKey,
      nonce: crypto.randomUUID(),
    });
    if (cur.item_id) {
      await stripeRequest(env, `/subscription_items/${encodeURIComponent(cur.item_id)}`, {
        method: "POST",
        body: { quantity: String(to) },
        idempotencyKey,
        fetchImpl: p.fetchImpl,
      });
      return;
    }
    await stripeRequest(env, "/subscription_items", {
      method: "POST",
      body: { subscription: p.subscriptionId, price: p.seatPriceId, quantity: String(to) },
      idempotencyKey,
      fetchImpl: p.fetchImpl,
    });
  };
  let basis = current;
  try {
    await write(current);
  } catch (e) {
    if (current.item_id) return { ok: false, previous: current.quantity, fault: e };
    try {
      const again = await readSeatItem(env, p.subscriptionId, p.seatPriceId, p.fetchImpl);
      if (!again.item_id) return { ok: false, previous: current.quantity, fault: e };
      basis = again;
      await write(again);
    } catch (e2) {
      return { ok: false, previous: current.quantity, fault: e2 };
    }
  }
  if (!wrote) return { ok: true, quantity: current.quantity, previous: current.quantity, changed: false };

  let after: SeatItem;
  try {
    after = await readSeatItem(env, p.subscriptionId, p.seatPriceId, p.fetchImpl);
  } catch (e) {
    return { ok: false, previous: current.quantity, fault: e };
  }
  const wanted = targetFor(basis);
  const holds = p.atLeast ? after.quantity >= p.quantity : after.quantity === wanted;
  if (!holds) {
    return {
      ok: false,
      previous: current.quantity,
      observed: after.quantity,
      fault: new Error(
        `the seat quantity read back as ${after.quantity} after Stripe accepted a write of ${wanted}`,
      ),
    };
  }
  return { ok: true, quantity: after.quantity, previous: current.quantity, changed: after.quantity !== current.quantity };
}

export type SeatRefusal = {
  kind: "refuse";
  status: number;
  body: {
    ok: false;
    error: string;
    reason: string;
    hired: false;
    /** false: nothing changed on Stripe. null: UNKNOWN — it could not be confirmed. */
    charged: boolean | null;
    blocked: { missing: string; why: string; do: string };
  };
};

export type SeatGate =
  | { kind: "dark" }
  | { kind: "within_included"; active: number; included: number; seats: 0; lease_holder?: string | null }
  | { kind: "billed"; active: number; included: number; seats: number; previous: number; subscription_id: string; lease_holder?: string | null }
  | SeatRefusal;

async function readLive(ctx: SeatContext): Promise<number | null> {
  try {
    const team = await ctx.readTeam();
    if (!team || team.error || !Array.isArray(team.rows)) return null;
    return liveEmployeeCount(team.rows);
  } catch {
    return null;
  }
}

/**
 * Run by every door that is about to make one more employee live —
 * `hire_agent`, `employee_create` before its flip, `restore_agent` — after
 * every other check and BEFORE the write. The employee being added is not
 * on the team yet (or is `archived`/`provisioning`), so the count is live + 1.
 */
export async function seatGateBeforeHire(ctx: SeatContext): Promise<SeatGate> {
  const arming = employeeSeatArming(ctx.env);
  if (!arming.armed || !seatBilledWorkspace(ctx.workspace)) return { kind: "dark" };

  /* Two hires at N used to both count N. The lease makes the count, the
   * Stripe write and the employee's row one company-wide step at a time; it
   * is released by seatAfterHire / seatPutBack, or by the refusals below. */
  const lease = await takeSeatLease(ctx);
  if (lease.kind === "refuse") return lease;
  const holder = lease.holder;
  const refuse = async (r: SeatRefusal): Promise<SeatRefusal> => {
    await dropSeatLease(ctx, holder);
    return r;
  };

  const live = await readLive(ctx);
  if (live == null) {
    return await refuse({
      kind: "refuse",
      status: 500,
      body: {
        ok: false,
        error: "The team could not be read, so nobody was hired. Nothing was charged.",
        reason: "employee_seat_check_unreadable",
        hired: false,
        charged: false,
        blocked: {
          missing: "the team count",
          why: "whether this hire is beyond what the Company plan includes could not be known",
          do: "Retry in a moment.",
        },
      },
    });
  }
  const active = live + 1;
  const seats = seatsBeyondIncluded(active, arming.included);
  if (seats === 0) return { kind: "within_included", active, included: arming.included, seats: 0, lease_holder: holder };

  const subscriptionId = subscriptionIdOf(ctx.workspace);
  if (!subscriptionId) {
    return await refuse({
      kind: "refuse",
      status: 402,
      body: {
        ok: false,
        error: "This employee was not hired: employees beyond those the Company plan includes are billed on its subscription, and this company has none to bill. Nothing was charged.",
        reason: "employee_seat_no_subscription",
        hired: false,
        charged: false,
        blocked: {
          missing: "a Company subscription",
          why: "this company is on the Company plan without a Stripe subscription (a license key or a granted plan)",
          do: "Subscribe from Settings → Billing, or retire an employee first.",
        },
      },
    });
  }
  if (!looksLikeSecretKey(ctx.env.secretKey)) {
    return await refuse({
      kind: "refuse",
      status: 503,
      body: {
        ok: false,
        error: "This employee was not hired: billing for employees beyond the plan is switched on here, but this deployment's Stripe API key is missing or malformed, so there is nothing to bill them with. Nothing was charged.",
        reason: "employee_seat_billing_unavailable",
        hired: false,
        charged: false,
        blocked: {
          missing: STRIPE_ENV_KEYS.secretKey,
          why: "per-employee billing is armed but this deployment's Stripe API key is missing or malformed",
          do: `Set ${STRIPE_ENV_KEYS.secretKey} in Supabase → Project → Edge Functions → Secrets.`,
        },
      },
    });
  }

  const sync = await setSeatQuantity(ctx.env, {
    subscriptionId,
    seatPriceId: arming.seat_price_id,
    quantity: seats,
    requestKey: ctx.requestKey,
    fetchImpl: ctx.fetchImpl,
    atLeast: true,
  });
  if (!sync.ok) {
    logInternalError("employee_seats.hire_sync", sync.fault);
    /* Never silently charged. Whatever Stripe did with the write, set the
     * quantity to what the ROWS say now — this hire is not among them — and
     * call it false only when Stripe is read holding that. Not "back to the
     * quantity before": a hire that landed beside this one may own the seat
     * in between, and putting the old number back would take it away.
     * Stripe unreadable, or the put-back refused: null, UNKNOWN. */
    let charged: boolean | null = null;
    if (sync.previous != null) {
      const back = await seatReconcile({ ...ctx, requestKey: `${ctx.requestKey}:undo` });
      charged = back?.synced === true ? false : null;
    }
    return await refuse({
      kind: "refuse",
      status: 502,
      body: {
        ok: false,
        error: charged === false
          ? "This employee was not hired: the extra employee could not be added to the Company subscription. Nobody was added and nothing was charged."
          : "This employee was not hired: the extra employee could not be added to the Company subscription, and whether the subscription changed could not be confirmed. Nobody was added.",
        reason: "employee_seat_sync_failed",
        hired: false,
        charged,
        blocked: {
          missing: "the subscription update",
          why: "Stripe refused or did not answer the change to this company's employee count",
          do: "Retry the hire in a moment.",
        },
      },
    });
  }
  return {
    kind: "billed",
    active,
    included: arming.included,
    seats,
    previous: sync.previous,
    subscription_id: subscriptionId,
    lease_holder: holder,
  };
}

export type SeatReport =
  | { synced: true; active: number; included: number; seats: number; previous: number | null; changed: boolean }
  | {
    synced: false;
    flagged: true;
    reason: SeatReason;
    active: number | null;
    included: number;
    seats: number | null;
  };

/** How many times `seatReconcile` re-reads the team after a write before it calls the count unsettled. */
export const SEAT_CONVERGE_ROUNDS = 3;

/**
 * Set the seat quantity to what the rows say NOW. Run after a retire (the
 * dismiss), after a hire's write landed (a concurrent hire may have moved the
 * count), and to put a seat back when a write after a billed gate failed.
 * Never throws and never blocks: a failure comes back flagged and named.
 * `null` when dark.
 *
 * IT CONVERGES, IT DOES NOT SNAPSHOT. Two hires at N both pass the gate (each
 * sees N live and puts on one seat), and both reconcile after their write. A
 * reconcile that read the team before the other hire's row landed would set
 * the quantity one short, and if its write arrived last, that is where Stripe
 * would stay — the second employee free. So after its write this reads the
 * team again, and only stops when the number it set is the number the rows
 * still say. Whichever reconcile writes LAST therefore read the team after
 * every earlier write, and Stripe ends where the rows are. Bounded at
 * `SEAT_CONVERGE_ROUNDS`; a team still moving after that is flagged, by name,
 * and the next sync of any kind sets it again.
 */
export async function seatReconcile(ctx: SeatContext): Promise<SeatReport | null> {
  const arming = employeeSeatArming(ctx.env);
  if (!arming.armed || !seatBilledWorkspace(ctx.workspace)) return null;
  const included = arming.included;
  const flag = (
    reason: SeatReason,
    active: number | null,
    seats: number | null,
    fault?: unknown,
  ): SeatReport => {
    logInternalError(`employee_seats.reconcile.${reason}`, fault ?? { message: reason, workspace_id: ctx.workspace?.id ?? null, seats });
    return { synced: false, flagged: true, reason, active, included, seats };
  };

  let active = await readLive(ctx);
  if (active == null) return flag("employee_seat_check_unreadable", null, null);
  let seats = seatsBeyondIncluded(active, included);
  const subscriptionId = subscriptionIdOf(ctx.workspace);
  if (!subscriptionId) {
    if (seats === 0) return { synced: true, active, included, seats: 0, previous: null, changed: false };
    return flag("employee_seat_no_subscription", active, seats);
  }
  if (!looksLikeSecretKey(ctx.env.secretKey)) return flag("employee_seat_billing_unavailable", active, seats);

  let previous: number | null = null;
  let changed = false;
  for (let round = 1; ; round++) {
    const sync = await setSeatQuantity(ctx.env, {
      subscriptionId,
      seatPriceId: arming.seat_price_id,
      quantity: seats,
      requestKey: ctx.requestKey,
      fetchImpl: ctx.fetchImpl,
    });
    if (round === 1) previous = sync.previous;
    /* A write Stripe refused or never answered is not a moving team; say so
     * now. A read-back that disagreed may be one — another sync wrote in
     * between — so that one is retried against the rows. */
    if (!sync.ok && sync.observed === undefined) return flag("employee_seat_sync_failed", active, seats, sync.fault);
    if (sync.ok && sync.changed) changed = true;
    const now = await readLive(ctx);
    if (now == null) return flag("employee_seat_check_unreadable", active, seats);
    const seatsNow = seatsBeyondIncluded(now, included);
    if (sync.ok && seatsNow === seats) {
      return { synced: true, active: now, included, seats, previous, changed };
    }
    if (round >= SEAT_CONVERGE_ROUNDS) {
      return flag(
        "employee_seat_sync_failed",
        now,
        seatsNow,
        sync.ok ? { message: "the team kept changing while its seats were set", workspace_id: ctx.workspace?.id ?? null } : sync.fault,
      );
    }
    active = now;
    seats = seatsNow;
  }
}

type SeatReason =
  | "employee_seat_check_unreadable"
  | "employee_seat_no_subscription"
  | "employee_seat_billing_unavailable"
  | "employee_seat_sync_failed";

/**
 * What a hire, an employee_create or a restore that LANDED says about billing,
 * as `employee_seats` on its answer. Absent (`{}`) when dark — unarmed, free,
 * founder — so those answers are byte for byte what they were.
 *
 *   billed   this employee is one beyond what the plan includes, and its seat
 *            was on the subscription before the row was written
 *   seats    employees beyond the plan the subscription carries now (the
 *            post-write sync's number; the gate's when that sync failed)
 *   synced   false: the post-write sync could not confirm Stripe matches the
 *            team, `reason` names why, and billing status shows the drift
 */
export async function seatAfterHire(gate: SeatGate, ctx: SeatContext): Promise<{ employee_seats?: Record<string, unknown> }> {
  if (gate.kind !== "billed" && gate.kind !== "within_included") return {};
  const report = await seatReconcile(ctx);
  await dropSeatLease(ctx, gate.lease_holder ?? null);
  const billed = gate.kind === "billed";
  if (report?.synced) {
    return {
      employee_seats: { billed, seats: report.seats, included: report.included, active: report.active, synced: true },
    };
  }
  return {
    employee_seats: {
      billed,
      seats: gate.seats,
      included: gate.included,
      active: report?.active ?? gate.active,
      synced: false,
      flagged: true,
      reason: report?.reason ?? "employee_seat_sync_failed",
    },
  };
}

/**
 * What a door says when its write did NOT land after the gate billed a seat:
 * the seat is taken off again (the quantity is set from the rows, which do not
 * hold this employee) and the answer carries the outcome.
 *
 *   charged: false   Stripe was read holding what the team says — nothing
 *                    was billed for this employee
 *   charged: null    UNKNOWN — the put-back could not be confirmed, and
 *                    `employee_seats.reason` names why
 *
 * `{}` when the gate billed nothing, so no other answer changes.
 */
export async function seatPutBack(
  gate: SeatGate,
  ctx: SeatContext,
): Promise<{ charged?: false | null; employee_seats?: SeatReport | null }> {
  if (gate.kind === "within_included") {
    await dropSeatLease(ctx, gate.lease_holder ?? null);
    return {};
  }
  if (gate.kind !== "billed") return {};
  const report = await seatReconcile({ ...ctx, requestKey: `${ctx.requestKey}:undo` });
  await dropSeatLease(ctx, gate.lease_holder ?? null);
  return { charged: report?.synced === true ? false : null, employee_seats: report };
}

/**
 * Take the company's seat lease, waiting a little for a hire already holding
 * it. Busy after the last try, or unreadable at any try, refuses the hire by
 * name — a hire never proceeds unserialized when the lease exists to say no.
 */
async function takeSeatLease(ctx: SeatContext): Promise<{ kind: "held"; holder: string | null } | SeatRefusal> {
  if (!ctx.lease) return { kind: "held", holder: null };
  const holder = `${sliceChars(String(ctx.requestKey || "hire"), 120)}:${crypto.randomUUID()}`;
  const tries = Math.max(1, ctx.leaseTries ?? 12);
  const wait = Math.max(0, ctx.leaseWaitMs ?? 250);
  for (let i = 0; i < tries; i++) {
    let got: boolean | null;
    try {
      got = await ctx.lease.acquire(holder, SEAT_LEASE_TTL_SECONDS);
    } catch {
      got = null;
    }
    if (got === true) return { kind: "held", holder };
    if (got !== false) {
      return {
        kind: "refuse",
        status: 503,
        body: {
          ok: false,
          error: "This employee was not hired: the company's billing step could not be reserved, so the count could not be made safely. Nothing was charged.",
          reason: "employee_seat_lease_unavailable",
          hired: false,
          charged: false,
          blocked: {
            missing: "the seat-sync lease",
            why: "seat_sync_lease_acquire did not answer (is migration 20261005090000 applied?)",
            do: "Retry in a moment; if it persists, apply the migration.",
          },
        },
      };
    }
    if (i < tries - 1) await new Promise((r) => setTimeout(r, wait));
  }
  return {
    kind: "refuse",
    status: 409,
    body: {
      ok: false,
      error: "This employee was not hired: another hire for this company is being billed right now. Nothing was charged.",
      reason: "employee_seat_sync_busy",
      hired: false,
      charged: false,
      blocked: {
        missing: "a free moment",
        why: "one seat change per company at a time, so two hires can never both count the same team",
        do: "Retry the hire in a few seconds.",
      },
    },
  };
}

async function dropSeatLease(ctx: SeatContext, holder: string | null): Promise<void> {
  if (!ctx.lease || !holder) return;
  try {
    await ctx.lease.release(holder);
  } catch (err) {
    // Never fatal: an unreleased lease expires in SEAT_LEASE_TTL_SECONDS.
    logInternalError("employee_seats.lease_release", err);
  }
}

/** True when nothing this door billed is left on the subscription. */
export function seatPutBackConfirmed(back: { charged?: false | null }): boolean {
  return !("charged" in back) || back.charged === false;
}

/**
 * What `billing` status shows while armed on a Company workspace: the
 * derived count, and Stripe's — so a dismiss whose sync failed is visible as
 * drift without a column remembering it. `billed_quantity: null` is UNKNOWN.
 */
export async function seatStatus(ctx: SeatContext): Promise<Record<string, unknown> | null> {
  const arming = employeeSeatArming(ctx.env);
  if (!arming.armed || !seatBilledWorkspace(ctx.workspace)) return null;
  const active = await readLive(ctx);
  const seats = active == null ? null : seatsBeyondIncluded(active, arming.included);
  const subscriptionId = subscriptionIdOf(ctx.workspace);
  let billed: number | null = null;
  if (subscriptionId && looksLikeSecretKey(ctx.env.secretKey)) {
    try {
      billed = (await readSeatItem(ctx.env, subscriptionId, arming.seat_price_id, ctx.fetchImpl)).quantity;
    } catch (e) {
      logInternalError("employee_seats.status_read", e);
      billed = null;
    }
  }
  return {
    included: arming.included,
    active,
    seats,
    billed_quantity: billed,
    in_sync: seats == null || billed == null ? null : seats === billed,
  };
}
