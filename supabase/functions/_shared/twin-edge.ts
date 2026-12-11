/**
 * Twin on Edge — fold human answers. Never compound its own.
 *
 * Port of `base44/shared/twin.js` `patternOf` + `precedent`. After a human
 * answers, the response reports whether Twin *would* answer next time.
 * This module does not write an auto-answer.
 *
 * Payment and high-risk judgment are irreversible: never `will_answer_next_time`.
 */

export const PATTERN_TOKENS = Object.freeze(["<hash>", "<n>", "<str>", "<path>"]);
export const TWIN_MIN_SAMPLE = 3;

export function patternOf(question: unknown): string {
  return String(question || "")
    .toLowerCase()
    .replace(/\b[0-9a-f]{7,}\b/g, "<hash>")
    .replace(/\b\d+(\.\d+)?\b/g, "<n>")
    .replace(/"[^"]*"|'[^']*'/g, "<str>")
    .replace(/\S*\/\S*/g, "<path>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

export type PrecedentHistoryRow = {
  question?: unknown;
  answer?: unknown;
  answered?: unknown;
  answered_by?: unknown;
  kind?: unknown;
  risk?: unknown;
};

export type Precedent = {
  pattern: string;
  answer: string | null;
  agreed: number;
  opposed: number;
  confident: boolean;
  examples: string[];
  reason: string;
};

export function precedent(
  question: unknown,
  history: PrecedentHistoryRow[] | null | undefined,
  { minSample = TWIN_MIN_SAMPLE }: { minSample?: number } = {},
): Precedent {
  const pattern = patternOf(question);

  /* A question that is not there is not a precedent. `patternOf` folds a
   * missing question to "", and matching on it collapsed every question-less
   * approval into one bucket that could reach unanimity and let the Twin answer
   * alone. Empty means UNKNOWN (§38). Mirrors base44/shared/twin.js. */
  if (!pattern) {
    return { pattern, answer: null, agreed: 0, opposed: 0, confident: false, examples: [], reason: "no question to match" };
  }

  const prior = (history || []).filter(
    (a) => a.answered && a.answered_by === "human" && patternOf(a.question) === pattern,
  );

  if (!prior.length) {
    return {
      pattern,
      answer: null,
      agreed: 0,
      opposed: 0,
      confident: false,
      examples: [],
      reason: "no precedent",
    };
  }

  const tally = new Map<string, number>();
  for (const a of prior) {
    const ans = String(a.answer ?? "");
    tally.set(ans, (tally.get(ans) || 0) + 1);
  }
  const [answer, agreed] = [...tally.entries()].sort((x, y) => y[1] - x[1])[0];
  const opposed = prior.length - agreed;
  const confident = agreed >= minSample && opposed === 0;

  return {
    pattern,
    answer,
    agreed,
    opposed,
    confident,
    examples: prior.slice(-3).map((a) => String(a.question || "")),
    reason: confident
      ? `you answered "${answer}" the last ${agreed} times this came up, and never otherwise`
      : opposed > 0
        ? `you have answered this both ways (${agreed} vs ${opposed}) — still yours to decide`
        : `only ${agreed} of ${minSample} prior answers — not enough yet`,
  };
}

/** Payment is always irreversible. High-risk judgment never auto. */
export function isIrreversible(approval: PrecedentHistoryRow | null | undefined): boolean {
  const kind = String(approval?.kind || "");
  const risk = String(approval?.risk || "");
  return kind === "payment" || risk === "high";
}

export type TwinReport = {
  will_answer_next_time: boolean;
  reason: string;
  pattern: string;
  confident: boolean;
  agreed: number;
  opposed: number;
  examples: string[];
};

/**
 * After a human CAS-answer. Does not auto-answer this request or any other.
 * History must already include the row just written (answered_by: human).
 *
 * `historyCut` — the caller's read of their answers stopped at its cap, so
 * older answers were not folded. "Never otherwise" cannot be proven over a
 * window, so the report is never confident then (audit F245).
 */
export function twinAfterAnswer(
  approval: PrecedentHistoryRow,
  history: PrecedentHistoryRow[] | null | undefined,
  { historyCut = false }: { historyCut?: boolean } = {},
): TwinReport {
  const fold = precedent(approval.question, history);
  if (historyCut && fold.confident) {
    return {
      will_answer_next_time: false,
      reason: `you answered "${fold.answer}" the last ${fold.agreed} times this came up, but older answers `
        + "were not read, so whether you ever answered otherwise is unknown — still yours to decide",
      pattern: fold.pattern,
      confident: false,
      agreed: fold.agreed,
      opposed: fold.opposed,
      examples: fold.examples,
    };
  }
  if (isIrreversible(approval)) {
    const why = String(approval.kind || "") === "payment"
      ? "payment is irreversible — Twin never auto-answers"
      : "high-risk is irreversible — Twin never auto-answers";
    return {
      will_answer_next_time: false,
      reason: why,
      pattern: fold.pattern,
      confident: fold.confident,
      agreed: fold.agreed,
      opposed: fold.opposed,
      examples: fold.examples,
    };
  }
  return {
    will_answer_next_time: fold.confident,
    reason: fold.reason,
    pattern: fold.pattern,
    confident: fold.confident,
    agreed: fold.agreed,
    opposed: fold.opposed,
    examples: fold.examples,
  };
}
