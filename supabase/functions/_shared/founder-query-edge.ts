/**
 * Founder Q&A from an already-built Edge OS snapshot. No LLM. No fiction.
 *
 * Answers only from fields G0b actually loads. Missing collections are named
 * Unknown — never a health score, never Chain complete, never PASS without
 * a verdict_source on a mission card.
 */
import { sliceChars } from "./char-length.ts";
import { VERIFIED_LINE_WORKER_ATTESTED } from "./os-brief-edge.ts";
export type QueryCitation = { type: string; id?: string | null };

export type FounderQueryCtx = {
  management?: {
    state?: unknown;
    last_tick_at?: unknown;
    live_objectives?: unknown;
  } | null;
  /* `omitted` is the §38 Unknown sentinel `workspace/index.ts` writes when the
   * approvals read FAILS: `{ omitted: true, reason: judgment_source }`. It was
   * unrepresentable here, so `asCount(ctx.judgment?.count)` read `undefined`
   * and answered 0 — and `deno check` had been reporting exactly that as
   * TS2322 at workspace/index.ts:6420 the whole time. */
  /* `truncated: true` — the open-approvals read was cut at its cap, so `count`
   * is a floor. Said as "At least N", never as the whole queue. */
  judgment?: { count?: unknown; omitted?: unknown; reason?: unknown; truncated?: unknown } | null;
  judgment_source?: unknown;
  headcount?: unknown;
  headcount_source?: unknown;
  /* `true` — the live roster read was cut at its cap (`data_limits.
   * agents_truncated`), so `headcount` is a floor and a department with no
   * staff in hand may still be staffed (audit F244). */
  roster_truncated?: unknown;
  departments?: {
    departments?: Array<{ id?: unknown; name?: unknown; staffed?: unknown }>;
    totals?: { staffed?: unknown; departments?: unknown; staffed_source?: unknown };
    /* false when the agents read FAILED. The producer emits `staffed: null`
     * beside it rather than a zero — see `departmentsFromRows` in
     * os-brief-edge.ts. Without this field the two states are one shape. */
    roster_read?: unknown;
  } | null;
  objectives?: Array<{ id?: unknown; statement?: unknown; status?: unknown }> | null;
  /* Widened 2026-08-29. The object handed in at runtime is os-brief-edge's
   * mission card, which has carried goal / last_step / lease / cost since the
   * run-state fix — this type declared five fields and silently threw the
   * rest away, so no arm could ever answer "why did it fail" even though the
   * answer was already in ctx. The type now admits what is actually sent. */
  mission_cards?: Array<{
    id?: unknown;
    goal?: unknown;
    status?: unknown;
    verdict_label?: unknown;
    verdict_source?: unknown;
    verified_line?: unknown;
    updated_at?: unknown;
    last_step?: { title?: unknown; at?: unknown } | null;
    lease_holder?: unknown;
    repo?: unknown;
    executor?: unknown;
    cost_usd?: unknown;
    cost_source?: unknown;
    /* Widened again 2026-08-31, for the same reason and with a worse
     * consequence. `os-brief-edge.ts:934-936` has put the four-word join on
     * every card since it was written — `verdict_state`, `verdict_state_source`,
     * `verdict_state_reason` — and this type admitted none of them, so the arm
     * that answers "what happened overnight" held an INCONCLUSIVE verdict in its
     * hand and could not read it. It then told the founder no verdict existed.
     * See `undecidedInWindow` below. */
    verdict_state?: unknown;
    verdict_state_source?: unknown;
    verdict_state_reason?: unknown;
  }> | null;
  memory?: unknown;
  brain?: {
    decision?: unknown;
    why?: unknown;
    recorded_at?: unknown;
  } | null;
};

export type FounderQueryResult = {
  answer: string;
  citations: QueryCitation[];
};

function cite(type: string, id?: unknown): QueryCitation {
  return id == null || id === "" ? { type } : { type, id: String(id) };
}

function asCount(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

type MissionCard = NonNullable<FounderQueryCtx["mission_cards"]>[number];

/** "1 mission" / "2 missions". The founder reads sentences, not row templates. */
function missionsWord(n: number): string {
  return `${n} mission${n === 1 ? "" : "s"}`;
}

/**
 * THE WORDS IN THIS WINDOW THAT ARE NEITHER A PASS NOR A FAILURE.
 *
 * 2026-08-31. The two mission arms below branched on `verified_line === "PASS"`
 * and `=== "FAIL"` and on nothing else, which was complete while those were the
 * only two lines a graded card could carry. They stopped being the only two on
 * this same day: `verifiedLine` now returns "INCONCLUSIVE · verifier could not
 * decide" and "ABANDONED · attempt stopped", and `missionVerdictState` reports
 * both as `verdict_state: "INCONCLUSIVE"` with `state_source: "verdict"`.
 *
 * So a card carrying a real, independent, bound Verdict matched neither filter,
 * fell out of both counts, and the overnight arm printed its closing sentence —
 * "No independent Verdict in this window — completed is not PASS." A verdict
 * existed. It was independent. It said INCONCLUSIVE. That sentence does not
 * merely omit it; it ASSERTS ITS ABSENCE, in the exact arm the founder hits when
 * the user types "what happened overnight", which is worse than any missing tally:
 * a founder who is told nothing was graded stops looking.
 *
 * WHY THIS READS `verdict_state` AND NOT `verified_line`. `verified_line` is a
 * sentence for a human and `verdict_state` is the join, and only the join can
 * separate the four ways a Verdict row declines to decide — the verifier's own
 * INCONCLUSIVE, an ABANDONED attempt, a ledger head that would not bind, and a
 * row whose `passed` is neither true nor false (which carries NO line at all,
 * `gradeMission` returning `verdict_source: null` for it, so a `verified_line`
 * reader could never have seen it).
 *
 * DOWNWARD-ONLY, like every branch it sits beside. Nothing here is ever added to
 * the PASS count or to the FAIL count: those two filters are untouched, an
 * undecided card is reported as undecided under its own name, and no word in
 * this function can promote a non-PASS row to a pass or sharpen an undecided one
 * into a failure. `UNKNOWN` is kept apart from all of it because it is not a
 * grade — it is the verdicts read having failed, which is ignorance of a grade
 * and must never be printed with the same sentence as an absent one.
 *
 * THE RESIDUAL FALLS TOWARD THE CLAIM-LESS SENTENCE (added later the same day).
 * Every row-reason bucket below is selected by NAMING its reason, and the one
 * bucket left defined by exclusion is `unreadable`, whose sentence asserts the
 * least. It was the other way round for a few hours: `inconclusive` was the
 * residual, so `verdict_says_nothing` — a row whose `passed` is neither true nor
 * false (`verdict-evidence.ts:364-370`), which a partial insert or a dropped
 * column produces and which is a fact about a ROW — inherited "the verifier
 * could not decide", a fact about an AGENT nothing here observed, and inflated
 * that sentence's count by one per such row. §38 lists agent activity first
 * among the unfabricable, and `MissionDetailView.verdictSentence` had already
 * settled the rule this obeys, in capitals: THE REASON DECIDES, NOT THE WORD.
 *
 * The direction matters more than either sentence. Migration 20260901090000
 * keeps `passed` for one release and drops it after; with the column gone every
 * graded row classifies `verdict_says_nothing`, so this bucket is where the
 * whole company lands on that day. Nothing in it can mint a PASS either way —
 * but with the residual pointed here, that failure describes a row it could not
 * read instead of accusing a verifier of a decision it never made.
 *
 * NOTHING DROPS OUT SILENTLY. The four row-reason buckets partition
 * `undecided.all` by construction — three named reasons and their complement —
 * so a `state_reason` this build has never heard of still reaches the paragraph,
 * under the sentence that claims the least about it.
 */
function undecidedInWindow(cards: MissionCard[]) {
  const reason = (c: MissionCard) => String(c.verdict_state_reason || "");
  const gradedByRow = (c: MissionCard) =>
    String(c.verdict_state_source) === "verdict" || String(c.verdict_source) === "verdict";
  const undecided = cards.filter((c) =>
    String(c.verdict_state) === "INCONCLUSIVE" && String(c.verdict_state_source) === "verdict"
  );
  return {
    /** The verifier's own INCONCLUSIVE. Named, never inherited: this is the
     *  only bucket whose sentence says a verifier could not decide. */
    inconclusive: undecided.filter((c) => reason(c) === "verdict_inconclusive"),
    /** The attempt stopped. Its own line, never folded into the one above. */
    abandoned: undecided.filter((c) => reason(c) === "verdict_abandoned"),
    /** A verifier ran and the chain behind it would not bind. */
    unbound: undecided.filter((c) => reason(c) === "ledger_not_bound"),
    /** THE RESIDUAL. `verdict_says_nothing` today, and anything this build does
     *  not recognise — both are facts about a row, and neither is a verifier. */
    unreadable: undecided.filter((c) =>
      reason(c) !== "verdict_inconclusive"
      && reason(c) !== "verdict_abandoned"
      && reason(c) !== "ledger_not_bound"
    ),
    /** The worker's own `inconclusive` close, with no Verdict row over it. */
    worker: cards.filter((c) => String(c.status) === "inconclusive" && !gradedByRow(c)),
    /** Not a grade: the verdicts read did not complete (`verdict_read_failed`). */
    unknown: cards.filter((c) => String(c.verdict_state) === "UNKNOWN"),
    all: undecided,
  };
}

/**
 * One sentence per thing that did not resolve, or none at all on a clean night.
 *
 * The wording is the wording the rest of the plane settled on the same day —
 * `_shared/employee-chat.ts:325,328` and `VERIFIED_LINE_INCONCLUSIVE` /
 * `VERIFIED_LINE_ABANDONED` in `_shared/os-brief-edge.ts:696-697` — because the
 * same night must not read one way in the Brief and another in the answer. No
 * number here is anything but a count of rows in hand, and no sentence carries a
 * percentage or a confidence word, because nothing measured one (§38).
 *
 * The `unreadable` line is settled the same way and from the same surface:
 * "does not say whether it passed" and "that is unreadable" are verbatim from
 * `MissionDetailView.jsx:541`, and "not a PASS and not a FAIL" is verbatim from
 * the `ledger_not_bound` line below it. It describes the ROW — the only thing
 * that bucket knows about — and names no agent, because none was observed.
 */
function undecidedSentences(u: ReturnType<typeof undecidedInWindow>): string[] {
  const out: string[] = [];
  if (u.inconclusive.length) {
    out.push(`${missionsWord(u.inconclusive.length)} came back INCONCLUSIVE — the verifier could not decide.`);
  }
  if (u.abandoned.length) {
    out.push(`${missionsWord(u.abandoned.length)} came back ABANDONED — the attempt stopped and the work was not graded.`);
  }
  if (u.unbound.length) {
    out.push(`${missionsWord(u.unbound.length)} came back with a Verdict whose ledger head could not be bound — that is not a PASS and not a FAIL.`);
  }
  if (u.unreadable.length) {
    out.push(`${missionsWord(u.unreadable.length)} came back with a Verdict row that does not say whether it passed — that is unreadable, not a PASS and not a FAIL.`);
  }
  if (u.worker.length) {
    out.push(`${missionsWord(u.worker.length)} stopped inconclusive on the worker's own report, with no Verdict row over it.`);
  }
  if (u.unknown.length) {
    out.push(`The grade of ${missionsWord(u.unknown.length)} could not be looked up at all — the verdicts read did not complete.`);
  }
  return out;
}

/** Up to three ids, so "which ones?" has an answer and not a scroll. */
function citeMissions(cards: MissionCard[], citations: QueryCitation[]): void {
  for (const c of cards.slice(0, 3)) citations.push(cite("mission", c.id));
}

/**
 * Deterministic answers. Empty query is the caller's error at the wire.
 */
export function answerFounderQueryEdge(
  query: unknown,
  ctx: FounderQueryCtx = {},
): FounderQueryResult {
  const q = String(query || "").trim().toLowerCase();
  const citations: QueryCitation[] = [];
  const mgmt = ctx.management || {};
  const judgmentCount = asCount(ctx.judgment?.count);
  /* A read that failed is not a queue that is empty. §38: absent is not zero. */
  const judgmentMeasured = ctx.judgment?.omitted !== true;
  /* A cut read is a floor, not a count. */
  const judgmentCut = judgmentMeasured && ctx.judgment?.truncated === true;

  if (!q) {
    return {
      answer: "Ask what needs you, whether management has run, headcount, or what completed.",
      citations: [cite("management")],
    };
  }

  if (q.includes("brain") || q.includes("deliberation") || q.includes("what did the company decide")) {
    if (!ctx.brain || typeof ctx.brain !== "object") {
      return {
        answer: "The Brain record is Unknown — no deliberation was loaded.",
        citations: [cite("unknown")],
      };
    }
    const decision = String(ctx.brain.decision || "").trim();
    const why = String(ctx.brain.why || "").trim();
    if (!decision || decision === "PASS" || decision === "completed") {
      return {
        answer: "The Brain record is Unknown — the loaded row has no honest decision.",
        citations: [cite("unknown")],
      };
    }
    citations.push(cite("deliberation"));
    return {
      answer: why ? `Brain recorded ${decision}. ${why}` : `Brain recorded ${decision}.`,
      citations,
    };
  }

  if (q.includes("need you") || q.includes("judgment") || q.includes("awaiting") || q.includes("needs you")) {
    if (ctx.judgment_source) citations.push(cite(String(ctx.judgment_source)));
    citations.push(cite("judgment"));
    if (!judgmentMeasured) {
      /* The producer got §38 right and this consumer erased it: before
       * 2026-09-06 a failed approvals read was answered "Nothing in Judgment
       * needs you right now." — the one sentence that must never be guessed. */
      const why = ctx.judgment?.reason ? String(ctx.judgment.reason) : null;
      return {
        answer: "Unknown — Judgment could not be read"
          + (why ? ` (${why}).` : ".")
          + " This is not an empty queue; nothing here says how many decisions need you.",
        citations,
      };
    }
    if (judgmentCount > 0) {
      return {
        answer: judgmentCut
          ? `At least ${judgmentCount} decision${judgmentCount === 1 ? "" : "s"} need you`
            + " — more open approvals exist than one read returns."
          : `${judgmentCount} decision${judgmentCount === 1 ? "" : "s"} need you.`,
        citations,
      };
    }
    if (judgmentCut) {
      return {
        answer: "Unknown — more open approvals exist than one read returns."
          + " This is not an empty queue; nothing here says how many decisions need you.",
        citations,
      };
    }
    return {
      answer: "Nothing in Judgment needs you right now.",
      citations,
    };
  }

  if (q.includes("management") || q.includes("tick") || q.includes("stale") || q.includes("has it run")) {
    citations.push(cite("management"));
    const last = mgmt.last_tick_at ? String(mgmt.last_tick_at) : null;
    const state = String(mgmt.state || "unknown");
    if (!last) {
      return {
        answer: "Management has not run. last_tick_at is missing.",
        citations,
      };
    }
    return {
      answer: `Management state is ${state}. Last tick at ${last}.`,
      citations,
    };
  }

  if (q.includes("headcount") || q.includes("how many employee") || q.includes("hired")) {
    if (ctx.headcount_source) {
      citations.push(cite(String(ctx.headcount_source)));
      if (ctx.roster_truncated === true) {
        return {
          answer: `At least ${asCount(ctx.headcount)} hired (${ctx.headcount_source})`
            + " — the roster read was capped, so more employees exist than one read returns.",
          citations,
        };
      }
      return {
        answer: `${asCount(ctx.headcount)} hired (${ctx.headcount_source}).`,
        citations,
      };
    }
    return {
      answer: "Headcount is Unknown — hiredEmployees was not loaded.",
      citations: [cite("unknown")],
    };
  }

  if (q.includes("department") || q.includes("staffed") || q.includes("not staffed")) {
    const depts = ctx.departments?.departments || [];
    citations.push(cite("departments"));
    if (!ctx.departments) {
      return {
        answer: "Departments are Unknown — the snapshot did not load them.",
        citations: [cite("unknown")],
      };
    }
    /* THE FIFTH SURFACE of the same defect. `asCount` coerces a non-finite to
     * 0, and `!d.staffed` is true for null, so a roster that FAILED to read
     * answered "0 of 18 departments staffed. Not staffed: <all eighteen>."
     * The `!ctx.departments` arm above catches an absent block; it cannot
     * catch a present block whose counts were never measured. §38: a read that
     * failed is Unknown, and here it was a named list of eighteen accusations. */
    const rosterUnread = ctx.departments.roster_read === false
      || ctx.departments.totals?.staffed == null;
    const total = asCount(ctx.departments.totals?.departments);
    if (rosterUnread) {
      return {
        answer: (total ? `${total} departments. ` : "")
          + "How many are staffed is Unknown — the roster did not load. "
          + "This is not an empty company; nothing here counted anyone.",
        citations,
      };
    }
    const staffed = asCount(ctx.departments.totals?.staffed);
    /* A capped roster staffs only the departments it happened to hold: the
     * rest are Unknown, never "not staffed" (audit F244). */
    if (ctx.roster_truncated === true) {
      return {
        answer: `At least ${staffed} of ${total} departments staffed. `
          + "Which of the others are staffed is Unknown — the roster read was capped, "
          + "so this is not a list of empty departments.",
        citations,
      };
    }
    const unstaffed = depts.filter((d) => !d.staffed).map((d) => String(d.name || d.id));
    const line = `${staffed} of ${total} departments staffed.`;
    if (unstaffed.length) {
      return {
        answer: `${line} Not staffed: ${unstaffed.slice(0, 8).join(", ")}.`,
        citations,
      };
    }
    return { answer: line, citations };
  }

  /* Mission-scoped arms (2026-08-29). BEFORE the overnight arm below, which
   * greedily matches "what happened" / "pass" and would swallow these. Both
   * answer from rows already in ctx; both cite the mission id. */
  /* "why did" alone was greedy — "why did it pass?" answered "nothing
   * failed", truthful but wrong-shaped. A bare "why did" now needs the
   * absence of pass-words to mean failure. */
  if (q.includes("fail") || q.includes("went wrong")
    || (q.includes("why did") && !q.includes("pass") && !q.includes("succeed"))) {
    if (!ctx.mission_cards) {
      return {
        answer: "Failures are Unknown — mission cards were not loaded.",
        citations: [cite("unknown")],
      };
    }
    const failed = ctx.mission_cards.filter((c) =>
      (c.verified_line === "FAIL" && c.verdict_source === "verdict")
      || String(c.status) === "failed" || String(c.status) === "refused"
    );
    /* THE SENTENCE BELOW WAS TRUE, AND ON 2026-08-31 IT STOPPED BEING ENOUGH.
     *
     * "Nothing failed on the record in this window" is literally true of a
     * window whose only bad news is undecided — and it was harmless for exactly
     * as long as undecided work still arrived here stamped `failed`. It does not
     * any more. A verifier's INCONCLUSIVE used to reach `gradeMission` as
     * `passed:false` and print FAIL, so this filter caught it and the founder
     * saw it under the wrong word; and a mission that stopped undecided used to
     * close `failed`, so `String(c.status) === "failed"` caught that too. Both
     * were fixed the same day — the word demotes now, and `report/index.ts`
     * closes such a mission `inconclusive` — and the two corrections between
     * them emptied this filter of every row it used to catch by accident.
     * Measured: an all-INCONCLUSIVE window answered "Nothing failed on the
     * record in this window" and nothing else.
     *
     * The filter is NOT widened to swallow them. An undecided verdict is not a
     * failure, and folding it into `failed` would print "did not pass its
     * Verdict — that is the independent grade" over work no grade was ever
     * reached about: the same over-claim as PASS, pointed the other way, which
     * is the defect the rest of this plane spent the day removing. They get
     * their own sentences, and they go FIRST, because a founder who typed "why
     * did it fail" is not asking to be reassured. */
    const undecided = undecidedInWindow(ctx.mission_cards);
    const undecidedLines = undecidedSentences(undecided);
    if (!failed.length) {
      citations.push(cite("missions"));
      if (!undecidedLines.length) {
        return {
          answer: "Nothing failed on the record in this window — no FAIL Verdict and no failed/refused mission.",
          citations,
        };
      }
      citeMissions([...undecided.all, ...undecided.worker, ...undecided.unknown], citations);
      /* "No FAIL Verdict on the record" is itself a claim about verdict rows,
       * and it may not be made when the verdicts read is what failed — that is
       * the same assertion-of-an-absence this arm is being repaired for, one
       * sentence further down. The mission-status half stays, because mission
       * rows WERE read. */
      return {
        answer: undecidedLines.join(" ")
          + (undecided.unknown.length
            ? " Whether any Verdict in this window says FAIL is Unknown — no mission is stamped failed or refused,"
              + " and that is the only half of the question that was measured."
            : " No FAIL Verdict and no failed/refused mission on the record"
              + " — undecided is not failed, and it is not passed either."),
        citations,
      };
    }
    const newest = failed[0];
    citations.push(cite("mission", newest.id));
    const goal = sliceChars(String(newest.goal || "the work"), 120);
    const graded = newest.verdict_source === "verdict";
    /* THE THIRD SENTENCE, FOR THE ROW THAT NEEDED BOTH HALVES OF ONE FACT.
     *
     * Measured: a mission whose own loop ended failed, carrying a Verdict row
     * that PASSED, is caught by this arm on `status === "failed"`, and `graded`
     * is true for it — so it printed "did not pass its Verdict — that is the
     * independent grade" over a Verdict that passed. Not an omission: the
     * inversion of what the row says, in the arm the founder reaches by asking
     * why something failed.
     *
     * NEITHER FACT MAY EAT THE OTHER. Before today the loop failure erased the
     * pass; the fix must not now erase the failure, so the mission STILL
     * appears in this answer — it did end failed, and the user asked what failed —
     * and the sentence carries both halves in one line. The filter is
     * untouched and no count moves: this row was always in `failed` and still
     * is. What changed is only which sentence is printed about it.
     *
     * THE WORDING IS NOT NEW. `src/lib/brief-overnight.js:37` settled it for
     * this exact card — "The verifier passed it, but the mission itself ended
     * failed" — and four surfaces converged on one vocabulary today. A better
     * phrase here would be worth less than the convergence.
     *
     * Both fields are consulted because both come off the same row and older
     * snapshots carry only the second; either one alone answers "did the
     * Verdict pass", and it is read only inside `graded`, so nothing that lacks
     * a Verdict row can reach it.
     *
     * KNOWN, AND LEFT: WHICH CARD GETS NAMED. `newest` is `failed[0]` and this
     * change did not touch that. So a window holding BOTH a passed-Verdict /
     * failed-loop mission AND a genuinely graded FAIL names the first of them
     * and reduces the real failure to "1 more stopped in this window" — the
     * neutral suffix, which claims less than "did not pass" but also says less.
     * Measured, not supposed. Changing which card leads is an ordering decision
     * about what the user most needs to see first, it is not this sentence's job,
     * and whoever hits it should find this note rather than rediscover it. */
    const verdictPassed = graded
      && (String(newest.verdict_state) === "PASS" || newest.verdict_label === "PASS");
    /* The named failure is the answer to what the user asked, so it stays first. The
     * undecided rows follow it rather than being dropped: a window can hold a
     * FAIL and an INCONCLUSIVE at once, and this arm used to print only the
     * first of those two facts. */
    citeMissions([...undecided.all, ...undecided.worker, ...undecided.unknown], citations);
    return {
      answer: (verdictPassed
        ? `“${goal}” — the verifier passed it, but the mission itself ended failed.`
          + (failed.length > 1 ? ` ${failed.length - 1} more stopped in this window.` : "")
        : graded
        ? `“${goal}” did not pass its Verdict — that is the independent grade.`
          + (failed.length > 1 ? ` ${failed.length - 1} more did not pass in this window.` : "")
        : `“${goal}” stopped as ${String(newest.status)} — worker outcome, no Verdict row graded it.`
          + (failed.length > 1 ? ` ${failed.length - 1} more stopped in this window.` : ""))
        + (undecidedLines.length ? ` ${undecidedLines.join(" ")}` : ""),
      citations,
    };
  }

  if (q.includes("working on") || q.includes("in progress") || q.includes("running now")) {
    if (!ctx.mission_cards) {
      return {
        answer: "Running work is Unknown — mission cards were not loaded.",
        citations: [cite("unknown")],
      };
    }
    const running = ctx.mission_cards.filter((c) => String(c.status) === "running");
    if (!running.length) {
      citations.push(cite("missions"));
      return { answer: "No mission is running on the record right now.", citations };
    }
    const lines = running.slice(0, 3).map((c) => {
      citations.push(cite("mission", c.id));
      const goal = sliceChars(String(c.goal || "the work"), 100);
      const held = Boolean(c.lease_holder);
      const step = c.last_step && c.last_step.title ? ` · last step: ${sliceChars(String(c.last_step.title), 80)}` : "";
      return `“${goal}” — ${held ? "a machine holds the lease" : "queued, nothing has claimed it"}${step}`;
    });
    return {
      answer: lines.join(". ") + (running.length > 3 ? `. ${running.length - 3} more running.` : "."),
      citations,
    };
  }

  if (q.includes("overnight") || q.includes("what happened") || q.includes("completed") || q.includes("pass")) {
    const cards = ctx.mission_cards || [];
    citations.push(cite("missions"));
    if (!ctx.mission_cards) {
      return {
        answer: "Mission grades are Unknown — verdicts were not loaded.",
        citations: [cite("unknown")],
      };
    }
    /* A worker-attested PASS (audit v2 F4) is still a PASS from a Verdict row,
     * so it stays in the count — and is named beside it, because nothing
     * separate from the worker checked it. */
    const passed = cards.filter((c) =>
      (c.verified_line === "PASS" || c.verified_line === VERIFIED_LINE_WORKER_ATTESTED)
      && c.verdict_source === "verdict"
    );
    const workerAttested = passed.filter((c) => c.verified_line === VERIFIED_LINE_WORKER_ATTESTED);
    const failed = cards.filter((c) => c.verified_line === "FAIL" && c.verdict_source === "verdict");
    const completed = cards.filter((c) => String(c.status) === "completed");
    /* THE PARAGRAPH IS ORDERED BY WHAT THE USER HAS TO DO SOMETHING ABOUT.
     *
     * Not by arithmetic. A tally that adds up and opens with "3 completed" reads
     * as a good night, and the one row the user has to look at then arrives as a digit
     * inside the second sentence — or, before this change, not at all. So every
     * outcome that is not a pass
     * is named FIRST, in its own sentence, with the count and with what the word
     * means; the two settled tally lines follow unchanged and reconcile it; and
     * the closer is the only line that changed meaning.
     *
     * The tally lines are byte-for-byte what they were. `${n} PASS and ${m} FAIL
     * from Verdict rows` is still true of a window full of INCONCLUSIVE — the
     * lie was never in the count, it was in the closing sentence that read the
     * two zeros as proof no verifier had run. */
    const undecided = undecidedInWindow(cards);
    /* A VERDICT ROW THAT LANDED IN NO BUCKET AND IN NEITHER COUNT.
     *
     * Measured: a window whose only card carries a real PASS Verdict over a
     * mission whose own loop ended failed. `verifiedLine` prints "PASS · failed"
     * for it (`os-brief-edge.ts:701`) — one word cannot hold both halves — so it
     * is in neither the PASS filter nor the FAIL filter; its `verdict_state` is
     * PASS, so it is in no undecided bucket either; and the window then closed
     * "No independent Verdict in this window — completed is not PASS." A Verdict
     * row exists, it is independent, and it passed. That sentence is false about
     * all three, and it is the same assertion-of-an-absence this arm was
     * repaired for twice already.
     *
     * NEITHER COUNT MOVES. `passed` and `failed` are byte-for-byte what they
     * were and this row is deliberately not added to either: a PASS over a
     * mission that ended failed is the isolate's grade of the contract, not
     * walk-away success (§21), and `buildOsBriefSnapshot` already refuses to
     * call it verified. The lie was never in the two zeros — it was in a closer
     * that read them as proof nothing was graded. So only the closer learns
     * about this row, and what it learns is the one fact in hand: a row is
     * there. It is cited too, so "which one?" has an answer.
     *
     * The membership test is identity against the arrays already computed here,
     * not a second reading of `verified_line` — two implementations of "was this
     * counted" is exactly how the first two defects in this paragraph got in.
     *
     * ONE KNOWN, BOUNDED IMPRECISION, RECORDED RATHER THAN FIXED. In a window
     * that ALSO holds an undecided row, this row gets no sentence of its own:
     * the closer that would name it loses to "A verifier ran in this window",
     * which is true and claims more of what the user needs. The row is still CITED,
     * so fail-toward-visible holds at the citation level and not at the
     * sentence level for that one intersection. A sentence for every pairing of
     * two undecided kinds is more paragraph than the fact deserves, and the
     * imprecision runs in the direction that claims less — which is the rule
     * this whole arm was rebuilt on today: when you cannot be precise, be
     * imprecise in the direction that claims less. */
    const rowPresent = cards.filter((c) =>
      String(c.verdict_state_source) === "verdict" || String(c.verdict_source) === "verdict"
    );
    const counted = new Set<MissionCard>([...passed, ...failed, ...undecided.all]);
    const uncovered = rowPresent.filter((c) => !counted.has(c));
    citeMissions([...undecided.all, ...uncovered, ...undecided.worker, ...undecided.unknown], citations);
    return {
      answer: [
        ...(failed.length
          ? [`${missionsWord(failed.length)} did not pass ${failed.length === 1 ? "its" : "their"} Verdict — that is the independent grade.`]
          : []),
        ...undecidedSentences(undecided),
        `${completed.length} mission(s) reported completed (worker report, not a grade).`,
        `${passed.length} PASS and ${failed.length} FAIL from Verdict rows.`,
        ...(workerAttested.length
          ? [`${workerAttested.length} of those PASS ${workerAttested.length === 1 ? "is" : "are"} worker-attested — `
            + "nothing shows that a credential separate from the worker's checked "
            + `${workerAttested.length === 1 ? "it" : "them"}.`]
          : []),
        /* Four closers where there were two, and the third is the one this whole
         * change exists for: a window whose verdicts all declined to decide is
         * NOT a window with no verdict in it. The fourth keeps ignorance and
         * absence apart — with the read failed, two zeros are not a record. */
        /* FIVE, LATER THE SAME DAY, AND THE COUNT ABOVE WAS TRUE WHEN WRITTEN.
         *
         * The verifier-ran closer was guarded on `undecided.all.length`, which
         * includes `verdict_abandoned` and `verdict_says_nothing`. Executed on a
         * window whose only row is ABANDONED, the paragraph contradicted itself
         * in four sentences: "1 mission came back ABANDONED — the attempt
         * stopped and the work was not graded ... A verifier ran in this window
         * and returned no PASS and no FAIL." The first sentence says nothing
         * graded the work; the last says a verifier ran and returned a result.
         * That is the same defect fixed at `MissionDetailView.jsx:577` on this
         * same day — an ABANDONED attempt printing "The verifier ran" — and §38
         * lists agent activity first among the unfabricable.
         *
         * So the verifier closer is guarded on the two reasons where a verifier
         * demonstrably ran, and the abandoned / unreadable window gets a closer
         * that names the ABSENCE OF A DECISION and not the presence of an agent.
         * It may not fall through to the last line either: `verdict_abandoned`
         * and `verdict_says_nothing` both require a row to be PRESENT
         * (`verdict-evidence.ts:337,364`), so "No independent Verdict in this
         * window" would assert the absence of a row the founder could go and
         * read — the same shape as the lie being removed, pointed the other way.
         * The last line stays for the window that really is empty.
         *
         * IGNORANCE OUTRANKS THE NEW LINE, AND NOT THE ONE ABOVE IT. "A verifier
         * ran" is an existence claim about ONE row and stays true however many
         * other reads failed, so it keeps its place. "No Verdict row in this
         * window says PASS or FAIL" is a claim about ALL of them, and a window
         * that mixes an abandoned row with a failed read has rows nobody saw —
         * so the ignorance closer is tested first and this one speaks only where
         * every row was actually read. Both orderings are imprecise in that mix;
         * this is the ordering whose imprecision UNDERSTATES what is known,
         * which is the direction §38 requires and the same choice the fail arm
         * already makes at `:382-386`. Nothing is lost either way: the abandoned
         * and unreadable sentences are printed in full above the closer.
         *
         * AND THE UNCOVERED-ROW CLOSER OUTRANKS BOTH OF THEM, for the same
         * reason in the other direction. "No Verdict row in this window says
         * PASS or FAIL" and "the two zeros are ignorance of a grade" are each
         * FALSE in a window that also holds a PASS · failed row — one row does
         * say PASS, and one grade was measured. Tested above them, the uncovered
         * closer is the only one of the three that is true of every window that
         * can reach it, and it is still the one that claims the least: a row is
         * on the record, and that is all it says. */
        passed.length || failed.length
          ? "PASS/FAIL only when a Verdict row is the source."
          : undecided.inconclusive.length || undecided.unbound.length
            ? "A verifier ran in this window and returned no PASS and no FAIL — undecided is not PASS."
            : uncovered.length
              ? "A Verdict row is on the record in this window that neither count above covers — the two zeros are not a claim that nothing was graded."
              : undecided.unknown.length
                ? "The two zeros above are ignorance of a grade, not a record of one — no grade in this window was measured."
                : undecided.abandoned.length || undecided.unreadable.length
                  ? "No Verdict row in this window says PASS or FAIL — undecided is not PASS."
                  : "No independent Verdict in this window — completed is not PASS.",
      ].join(" "),
      citations,
    };
  }

  const live = asCount(mgmt.live_objectives);
  const objLine = live
    ? `${live} open objective${live === 1 ? "" : "s"}`
    : "no open objectives";
  citations.push(cite("management"));
  if (judgmentCount || !judgmentMeasured) citations.push(cite("judgment"));
  /* ctx.objectives was declared, passed by the caller, and never read — dead
   * weight since the type was written. The fallback now names the top open
   * objective instead of only counting, which is the difference between
   * "1 open objective" and knowing which one. */
  const topObjective = Array.isArray(ctx.objectives)
    ? ctx.objectives.find((o) => o && String(o.status || "") !== "achieved" && o.statement)
    : null;
  if (topObjective) citations.push(cite("objective", topObjective.id));
  /* A MESSAGE ABOUT AN OBJECTIVE THAT WAS NOT RECORDED IS TOLD THE FORM (E7,
   * 2026-10-29). This function writes nothing; the only door that records an
   * objective from chat is the client's `parseObjectiveFromChat`, which reads a
   * leading "Objective:" (or "New objective:", "Achieve:", "יעד:"). Anything
   * else that speaks of an objective lands here, and the reply used to list
   * questions without saying that nothing was recorded or what would record it. */
  const aboutObjective = /\b(?:objectives?|goals?)\b/.test(q);
  const formLine = aboutObjective
    ? "Nothing was recorded as an objective. To record one, start the message with "
      + "“Objective: ” — for example “Objective: ship the billing fix / done when: tests pass” — "
      + "or use the Objective… chip. "
    : "";
  return {
    answer: formLine + `I can cite this control plane: ${objLine}`
      + (topObjective ? ` — top: “${sliceChars(String(topObjective.statement), 100)}”` : "")
      + (!judgmentMeasured
        ? ", Judgment could not be read"
        : judgmentCount ? `, ${judgmentCut ? "at least " : ""}${judgmentCount} decision(s) need you` : "")
      + ". Ask what failed, what is working on, Judgment, headcount, or what completed.",
    citations,
  };
}
