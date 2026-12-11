// Budget. Four dimensions, because "how much did it cost" is four different
// questions and only one of them is money.
//
// The enforcement point is capability minting, not the prompt. A mission that
// has exhausted its budget cannot obtain a credential, so it cannot act — the
// same mechanism that enforces policy, reused. There is no second mechanism to
// get wrong.

export const DIMENSIONS = ["usd", "wallClockMs", "irreversibleEffects", "blastRadius", "tokens"];

const UNITS = { ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000 };

/** "8h" → 28800000. Accepts ms|s|m|h|d, or a bare number of milliseconds. */
export function parseDuration(v) {
  if (typeof v === "number") return v;
  const m = String(v).trim().match(/^(\d+(?:\.\d+)?)(ms|s|m|h|d)?$/);
  if (!m) throw new Error(`unparseable duration: ${v}`);
  return Math.round(Number(m[1]) * UNITS[m[2] || "ms"]);
}

/**
 * Build a budget with every dimension explicitly present. A budget with a
 * missing dimension is refused at PLANNED rather than being treated as
 * unlimited — the most expensive default in infrastructure is "unset means no".
 */
export function declareBudget({ usd, wallClock, irreversibleEffects, repos, envs, tokens } = {}) {
  return {
    usd: usd === undefined ? 200 : Number(usd),
    wallClockMs: parseDuration(wallClock === undefined ? "8h" : wallClock),
    irreversibleEffects: irreversibleEffects === undefined ? 3 : Number(irreversibleEffects),
    blastRadius: { repos: repos || ["."], envs: envs || ["staging"] },
    tokens: tokens === undefined ? 5_000_000 : Number(tokens),
  };
}

/**
 * The three states a spend figure can be in, named once for the whole runtime.
 *
 *   measured     a provider said what it cost. Enforceable.
 *   estimated    somebody computed it from a price table. Real information, but
 *                not evidence — it is displayed with a `~` and it is NEVER
 *                summed into the measured total.
 *   unavailable  nobody knows. Not zero. Never rendered as a number.
 *
 * The state is DERIVED from the values rather than carried beside them, on
 * purpose: a `{usd: 5, usdState: "unavailable"}` record is a record that
 * disagrees with itself, and there would be no way to tell which half is the
 * lie. Presence and shape of the value IS the state — see `usdMeasurement` in
 * src/state.js, which is the one place the derivation happens.
 */
export const COST_STATES = ["measured", "estimated", "unavailable"];

/**
 * Money, formatted once for every surface that shows it.
 *
 * `toFixed(0)` was the defect: `$0.0038` and `$0` are the same string, so a
 * mission that measured a real sub-dollar spend printed the exact figure this
 * file spends a hundred lines refusing to print. `toFixed(4)` everywhere would
 * be the other extreme — `$12.0000/200` on a status line nobody can scan.
 *
 * So: as many digits as it takes to not be zero, and no more.
 *
 *   0        → $0          a MEASURED zero is a real answer, and the caller
 *                          only reaches here once the state says measured
 *   12       → $12
 *   12.5     → $12.50
 *   0.019935 → $0.0199
 *   0.00004  → $<0.0001    below the resolution, said as a bound rather than
 *                          rounded into the lie
 *   NaN/null → $—          the same dash every unmeasured surface uses
 */
export function fmtUsd(n) {
  if (!Number.isFinite(n)) return "$—";
  const sign = n < 0 ? "-" : "";
  const a = Math.abs(n);
  if (a === 0) return "$0";
  if (Number.isInteger(a)) return `${sign}$${a}`;
  if (a >= 1) return `${sign}$${a.toFixed(2)}`;
  if (a >= 0.0001) return `${sign}$${a.toFixed(4)}`;
  return `${sign}$<0.0001`;
}

/**
 * What has been spent so far, derived from the ledger like everything else.
 *
 * `usdState` rides beside `usd` because the number alone cannot be read: `0` is
 * both "a free mission" and "four launches reported tokens and no money". Every
 * caller that formats or enforces money must consult the state, not the sum.
 *
 * @returns {{usd:number, usdState:string, usdEstimated:number, wallClockMs:number, irreversibleEffects:number, tokens:number}}
 */
/**
 * How long this mission has been waiting for a human, closed windows plus the
 * one still open.
 *
 * Defaults to 0 rather than to `null`, and that is the one place in this file
 * where "unknown is not zero" does NOT apply — deliberately. A state folded
 * before these counters existed (an old ledger, a hand-built fixture) knows of
 * no waiting, and 0 reproduces exactly the behaviour it was written against.
 * The alternative — treating unknown as "some unknown amount was waited" —
 * would make an old mission's budget larger than it was declared to be, which
 * is the direction that must never be guessed.
 */
function awaitedMs(state) {
  const closed = Number.isFinite(state.awaitedHumanMs) ? state.awaitedHumanMs : 0;
  if (!state.awaitSince) return closed;
  const open = Date.now() - new Date(state.awaitSince).getTime();
  return closed + (Number.isFinite(open) && open > 0 ? open : 0);
}

export function consumed(state) {
  // UNKNOWN counts: it was authorised and started, and nobody can say it did not
  // happen. An uncounted UNKNOWN let the cap skip exactly the effects the
  // runtime cannot account for.
  const irreversible = [...state.effects.values()].filter(
    (e) => e.reversibility === "IRREVERSIBLE" && ["AUTHORIZED", "STARTED", "COMMITTED", "UNKNOWN"].includes(e.status)
  ).length;
  return {
    usd: state.spendUsd,
    usdState: costState(state),
    usdEstimated: state.spendUsdEstimated || 0,
    // Elapsed, MINUS the time the mission spent waiting for a person.
    //
    // See the note at `DecisionQueued` in src/state.js for the measurement that
    // produced this: a live mission burned 14 of its 60 minutes blocked on four
    // harmless approvals and then died at the wall with its work written and
    // uncommitted, and the ledger called it "budget exhausted".
    //
    // A still-open wait is subtracted too, live. Otherwise a mission sitting on
    // an unanswered question would look like it was working, and the founder
    // would come back to a budget spent on their own silence.
    wallClockMs: state.startedAt
      ? Math.max(0, Date.now() - new Date(state.startedAt).getTime() - awaitedMs(state))
      : 0,
    irreversibleEffects: irreversible,
    // Only measured tokens count against the ceiling. An unmeasured report
    // cannot be enforced — it is surfaced instead, loudly, by fmtTokens().
    //
    // Cache-CREATION tokens are inside `input` by the time they arrive here
    // (src/observe.js `tokensFrom`), so they are enforced. That is deliberate:
    // they are billed tokens, they are typically the largest component of a
    // long agentic run, and a ceiling that ignored them would be a ceiling the
    // biggest spender walks straight through. Cache-READ tokens stay OUT, as
    // they always have — changing that would silently redefine what every
    // already-declared `--budget-tokens` means.
    tokens: state.spendTokens ? state.spendTokens.input + state.spendTokens.output : 0,
  };
}

/**
 * Decide whether one more effect may be afforded.
 * Returns the dimensions that are exhausted; empty means the effect is affordable.
 *
 * Note the asymmetry: blast radius is checked against the *effect*, the other
 * three against the mission. An effect outside the declared radius is refused
 * however much money is left.
 */
export function check(state, effect = null) {
  const b = state.budget;
  if (!b) return { affordable: true, exhausted: [], warnings: [], reason: "no budget declared" };

  const c = consumed(state);
  const exhausted = [];
  if (c.usd >= b.usd) exhausted.push(`usd ${c.usd.toFixed(2)}/${b.usd}`);
  // Budgets declared before tokens existed have no `tokens` key. They are not
  // retroactively capped — a missing dimension on an old ledger is history,
  // not a hole. Every budget this code declares carries the dimension.
  if (Number.isFinite(b.tokens) && c.tokens >= b.tokens)
    exhausted.push(`tokens ${c.tokens.toLocaleString("en-US")}/${b.tokens.toLocaleString("en-US")}`);
  if (c.wallClockMs >= b.wallClockMs) exhausted.push(`wall-clock ${Math.round(c.wallClockMs / 60000)}m/${Math.round(b.wallClockMs / 60000)}m`);

  // An irreversible effect must fit *within* the cap, so the cap is a count of
  // effects permitted rather than a count already exceeded.
  //
  // The number printed is the number that was COMPARED (§38 No Fiction).
  // The message used to be hard-coded `c.irreversibleEffects + 1`, which is only
  // the truth on the branch where the effect being asked for is itself
  // irreversible. This same branch also fires for a REVERSIBLE or absent effect
  // once `c.irreversibleEffects > b.irreversibleEffects` — a mission already
  // over its cap, refusing everything — and there the `+ 1` counts an
  // irreversible effect that nobody proposed. Measured: three committed
  // irreversible effects against a cap of two, asked for a REVERSIBLE effect,
  // reported `irreversible-effects 4/2`. Four is a count of nothing; the ledger
  // holds three. One binding, used for both the comparison and the sentence, so
  // the two cannot drift apart again.
  const wouldBeIrreversible = effect?.reversibility === "IRREVERSIBLE";
  const irreversibleAfter = c.irreversibleEffects + (wouldBeIrreversible ? 1 : 0);
  if (irreversibleAfter > b.irreversibleEffects) {
    exhausted.push(`irreversible-effects ${irreversibleAfter}/${b.irreversibleEffects}`);
  }

  if (effect?.target?.env && !b.blastRadius.envs.includes(effect.target.env)) {
    exhausted.push(`env "${effect.target.env}" outside declared blast radius [${b.blastRadius.envs.join(", ")}]`);
  }

  // The other half of the radius. `repos` was declared (and `stwin start` fills
  // it with this repository's name) but nothing read it, so an effect naming
  // `someone-elses-repo` was affordable. An effect that carries no repo
  // (absent or null) is not in scope of this check — most effects name none.
  // A repo that IS present but is not a non-empty string, or a budget whose
  // `repos` cannot be read, fails closed: `""`, `0` or a list must not make
  // the check stop existing (rule 11), and an exact string match is the only
  // reading that cannot widen the radius by interpretation.
  const repo = effect?.target?.repo;
  if (repo !== undefined && repo !== null) {
    const repos = Array.isArray(b.blastRadius?.repos) ? b.blastRadius.repos : null;
    if (!repos) exhausted.push(`repo ${JSON.stringify(repo)} — declared blast radius repos is unreadable`);
    else if (typeof repo !== "string" || repo === "" || !repos.includes(repo))
      exhausted.push(`repo ${JSON.stringify(repo)} outside declared blast radius [${repos.join(", ")}]`);
  }

  // A declared cap with no measurement behind it is not a cap. It is not
  // reported as EXHAUSTED — refusing every effect on four of the five adapters
  // would end the mission rather than govern it, and this runtime's own law is
  // that a participant which reports nothing is a legal participant whose
  // mission honestly SAYS so. But it is no longer silent either: `c.usd >= b.usd`
  // being `0 >= 200` forever is precisely the "check that ceases to exist"
  // shape from CLAUDE.md rule 11, and the answer to that rule is visibility.
  //
  // The comparison itself is left alone on purpose. Gating it on
  // `usdState === "measured"` would PERMIT a `--budget-usd 0` mission that the
  // current code refuses, and weakening a live refusal is not a fix for a
  // missing one.
  return { affordable: exhausted.length === 0, exhausted, warnings: warnings(state, c), unenforceable: unenforceable(state), consumed: c, budget: b };
}

/** The share of a cap at which a dimension is reported, before it refuses anything. */
export const WARN_AT = 0.8;

/**
 * Dimensions at or past WARN_AT of their cap and not yet exhausted.
 *
 * Only what is measured may carry a percentage (§38): money only when a
 * provider reported it, tokens only when a launch reported them. An estimated
 * `$165/200` is not 82% of anything. `irreversibleEffects` is a count of a few,
 * where the refusal itself is the first signal, so it carries no warning.
 *
 * A dimension with unmeasured launches beside the measured ones carries
 * `atLeast: true`: its percentage is a floor, not the share.
 *
 * @returns {Array<{dimension: string, pct: number, used: number, limit: number, atLeast?: true}>}
 */
export function warnings(state, c = consumed(state)) {
  const b = state?.budget;
  if (!b) return [];
  const out = [];
  const add = (dimension, used, limit, floor = false) => {
    if (!Number.isFinite(limit) || limit <= 0 || !Number.isFinite(used)) return;
    const share = used / limit;
    if (share >= WARN_AT && share < 1) {
      out.push({ dimension, pct: Math.floor(share * 100), used, limit, ...(floor ? { atLeast: true } : {}) });
    }
  };
  if (costState(state) === "measured") add("usd", c.usd, b.usd, (state.costUnavailable || 0) > 0);
  if ((state.tokenReports || 0) > 0) add("tokens", c.tokens, b.tokens, (state.tokensUnmeasured || 0) > 0);
  add("wallClockMs", c.wallClockMs, b.wallClockMs);
  return out;
}

/** The warnings this mission has not recorded yet — each dimension is reported once. */
export function unrecordedWarnings(state, afford) {
  const seen = new Set((state.budgetWarnings || []).map((w) => w.dimension));
  return (afford?.warnings || []).filter((w) => !seen.has(w.dimension));
}

/**
 * Which declared dimensions cannot refuse anything, because nothing has
 * measured them.
 *
 * Named per dimension rather than as a boolean so a caller can say WHICH cap is
 * decorative. `blastRadius` and `irreversibleEffects` and `wallClockMs` are
 * absent by construction: the runtime measures all three itself.
 *
 * @returns {string[]}
 */
export function unenforceable(state) {
  const b = state?.budget;
  if (!b) return [];
  const out = [];
  if (Number.isFinite(b.usd) && costState(state) !== "measured") out.push("usd");
  if (Number.isFinite(b.tokens) && !((state.tokenReports || 0) > 0)) out.push("tokens");
  return out;
}

/**
 * What state is this mission's money in — measured, estimated, or unavailable?
 *
 * `costMeasured` counts MEASUREMENTS; `costReports` counts ARRIVALS. They are
 * different numbers and conflating them was the defect: `src/supervise.js`
 * writes a `BudgetConsumed` with `usd: null` whenever a launch reported tokens
 * but no money, the fold added `+= 0` and incremented the arrival counter, and
 * one tokens-only launch flipped every money surface from an honest `$—` to a
 * confident `$0`.
 *
 * The `??` chain is the backward-compatibility rule this repository keeps
 * relearning: a state object that predates `costMeasured` — an old snapshot, a
 * hand-built fixture — does not know, and unknown is not zero. It falls back to
 * the arrival count, which is exactly the behaviour it was written against. Any
 * state produced by `fold()` always carries a real number, so the fold governs.
 */
export function costState(state) {
  const measured = state?.costMeasured ?? state?.costReports ?? 0;
  if (measured > 0) return "measured";
  if ((state?.costEstimated ?? 0) > 0) return "estimated";
  return "unavailable";
}

/**
 * Has anything actually MEASURED cost?
 *
 * The runtime does not call models, so it cannot know what a mission cost — a
 * participant has to tell it. Displaying `$0` when nothing is reporting is
 * indistinguishable from a free mission, which is how a dimension quietly stops
 * being enforced while still appearing on the dashboard.
 *
 * An estimate is deliberately NOT enough to make this true. An estimate is a
 * number somebody computed; this function's callers use it to decide whether a
 * figure may be printed as fact.
 */
export function costIsReported(state) {
  return costState(state) === "measured";
}

/**
 * The money figure, formatted once for every surface that shows it — status,
 * brief and the morning report must not be able to drift apart on what
 * "unmeasured" looks like. They already had: `src/observe.js` printed four
 * decimals while `fmt()` and the brief printed none.
 */
export function fmtSpend(state) {
  switch (costState(state)) {
    case "measured": return fmtUsd(state.spendUsd ?? 0);
    case "estimated": return `~${fmtUsd(state.spendUsdEstimated ?? 0)} (estimated)`;
    default: return "$—";
  }
}

/**
 * The token figure, formatted once for every surface that shows it — status
 * and brief must not be able to drift apart on what "unmeasured" looks like.
 *
 * Same law as money: a sum nobody measured is displayed as `—`, never as `0`,
 * and a partially measured mission confesses the remainder instead of letting
 * the known half impersonate the total.
 */
export function fmtTokens(state) {
  const reports = state.tokenReports || 0;
  const unmeasured = state.tokensUnmeasured || 0;
  const sum = state.spendTokens ? state.spendTokens.input + state.spendTokens.output : 0;
  const capN = state.budget?.tokens;
  const compact = (n) =>
    n % 1_000_000 === 0 ? `${n / 1_000_000}M` : n % 1_000 === 0 ? `${n / 1_000}k` : n.toLocaleString("en-US");
  const cap = Number.isFinite(capN) ? `/${compact(capN)}` : "";
  if (reports > 0 && unmeasured === 0) return `${sum.toLocaleString("en-US")}${cap}`;
  if (reports > 0) return `${sum.toLocaleString("en-US")}${cap} (+${unmeasured} unmeasured)`;
  if (unmeasured > 0) return `— (${unmeasured} unmeasured)`;
  return "—";
}

/**
 * The money segment of the budget line.
 *
 * Same three-way shape as `fmtTokens`, and for the same reason: a partially
 * measured mission confesses the remainder instead of letting the known half
 * impersonate the total.
 */
function fmtMoney(state, b) {
  const c = consumed(state);
  const unmeasured = state.costUnavailable || 0;
  switch (c.usdState) {
    case "measured":
      return `${fmtUsd(c.usd)}/${b.usd}${unmeasured > 0 ? ` (+${unmeasured} unmeasured)` : ""}`;
    case "estimated":
      return `~${fmtUsd(c.usdEstimated)}/${b.usd} (estimated, nothing measured)`;
    default:
      return `$—/${b.usd} (nothing reporting cost)`;
  }
}

export function fmt(state) {
  const b = state.budget;
  if (!b) return "no budget";
  const c = consumed(state);
  // The subtracted time is SHOWN, never silent. A budget line that quietly runs
  // slower than the clock on the wall is a number nobody can check — and the
  // first person to notice would reasonably conclude the meter was broken.
  const waited = Math.round(awaitedMs(state) / 60000);
  const note = waited >= 1 ? ` (${waited}m awaiting you, not charged)` : "";
  const near = warnings(state, c).map((w) => `${w.dimension} ${w.atLeast ? "≥" : ""}${w.pct}%`);
  return `${fmtMoney(state, b)} · tok ${fmtTokens(state)} · ${Math.round(c.wallClockMs / 60000)}m/${Math.round(b.wallClockMs / 60000)}m${note} · irreversible ${c.irreversibleEffects}/${b.irreversibleEffects}` +
    (near.length ? ` · ⚠ near cap: ${near.join(", ")}` : "");
}
