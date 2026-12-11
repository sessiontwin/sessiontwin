/**
 * SILENCE APPLIES THE DEFAULT — IN THE CLOUD TOO.
 *
 * The promise (`.claude/AGENTS.md`, "The sitting"): every decision carries a
 * declared default and a deadline, and "silence applies the default and is
 * recorded with `default` as the author". On the Mac that is true — stwin's
 * own deadline sweep resolves the decision with `author: "default"`, and
 * morning's decision bridge reports it through `settle_approval`, which
 * records it as `answered_by: "policy"` (the column's word for a declared
 * default; see that action in `workspace/index.ts`).
 *
 * In the cloud it was not true. The bridge mirrors each decision as an
 * approval whose question ends in three lines it writes itself
 * (`morning/lib/decision-bridge.js`, `approvalQuestion`):
 *
 *     effect: <kind>
 *     if nobody answers: <default> at <deadline>
 *     decision: <dec_ id>
 *
 * That clause is the ONLY place the default and the deadline are stored —
 * `approvals` has no deadline column and no payload for it. When the Mac that
 * raised the card was asleep, unlinked, or had archived the mission, the
 * settlement never arrived, and the card stayed open for ever: Needs You
 * printed "If you don't answer: deny at 2026-09-01T05:20:13.677Z" six weeks
 * after that instant (docs/loop/TRUTH-CHECK-2026-10-12.md, item 2), and every
 * stale card also held one of the bridge's capped open slots
 * (`CREATE_APPROVAL_OPEN_CAP`).
 *
 * `applyDeclaredDefaults` closes exactly those cards, from the `advance` tick
 * that already runs for the company — no new clock:
 *
 *   · ONE COMPANY. Every read and write names `workspace_id`.
 *   · ONLY A CARD THAT LOOKS LIKE THE BRIDGE'S. A mission, no objective, no
 *     pattern, and `raised_by` either `decision_bridge` or null. The tag is
 *     proof: `create_approval` writes `decision_bridge` for the linked CLI
 *     token and nothing else. NULL IS NOT PROOF, AND THIS SWEEP ACCEPTS IT
 *     ANYWAY — the opposite of `settle_approval`, which refuses a null card on
 *     purpose (audit F238, sessiontwin 1ba7001, 2026-09-29: "a null used to
 *     pass"). Before that commit every `create_approval` caller — the
 *     founder's session, a service token, the CLI token — wrote null, and
 *     every insert at HEAD names a `raised_by`, so a null card is one raised
 *     before then by any of the three. The bridge cards stranded since August
 *     are among them, which is why null is accepted: dropping it would leave
 *     every one of those open. What stands in for the missing tag is the
 *     card's text alone — its tail must be the bridge's three lines exactly,
 *     after a one-line question (below). A card someone else raised before
 *     2026-09-29 that ends in that exact shape, with a deadline that has
 *     passed and a default among its options, IS answered by this sweep.
 *     That is the trade, made knowingly; a question the user or a service raised
 *     since is tagged as theirs and never touched.
 *   · ONLY A DECLARED DEFAULT THE TEXT STILL CARRIES. The clause must be the
 *     card's last three lines in the bridge's exact shape, the default must be
 *     one of the card's own options, and the deadline must be a readable
 *     ISO-8601 instant. Each way that fails has its own reason:
 *       - `no_declared_default` / `no_declared_deadline`: the clause is there
 *         and says "UNKNOWN — the ledger declared none" — the bridge's words
 *         for a ledger that declared nothing.
 *       - `text_cut_at_limit`: the question is `QUESTION_CUT_AT` characters
 *         or longer, the length both the bridge (`approvalQuestion`'s
 *         `.slice(0, 1000)`) and `create_approval` cut at. A long command
 *         pushes the clause off the end, so the ledger may well have declared
 *         a default — stwin's one `queue()` call declares "deny"
 *         (`stwin/bin/stwin.js:1416`) — that the card no longer shows. Even a
 *         cut that fell only inside the decision line is left open: a cut
 *         card is not the whole text the bridge wrote.
 *       - `body_not_one_line`: the clause is there, but the question above it
 *         has lines of its own. stwin's queued question is one line,
 *         `<kind> on <JSON target> — <reason>`: `JSON.stringify` escapes any
 *         newline a command carries, and the reason is the policy bundle's
 *         own text. So clause-shaped lines can reach the end of a card under
 *         the limit only from the bridge — or from a question with lines in
 *         it, which is not that shape and is left open. The one gap left: a
 *         policy reason with newlines in it, cut in whitespace that
 *         `create_approval` then trims under the limit, could end in five
 *         lines of the right shape. That needs the forged lines in their own
 *         policy bundle.
 *       - `no_clause`: the last three lines are not the clause at all and the
 *         text is under the limit — a card from before the bridge wrote the
 *         clause (morning 5e73a10, 2026-08-17), a legacy null card the bridge
 *         did not raise, or a cut that ended in whitespace and was trimmed.
 *       - `deadline_unreadable` / `default_not_an_option`: what they say.
 *   · ONLY AFTER THE DEADLINE, plus `DECLARED_DEFAULT_GRACE_MS`, so a live Mac
 *     that resolved the decision itself (a human `stwin decide`, a Twin
 *     ruling) gets to report its true author first.
 *   · EXACTLY ONCE. The write is a compare-and-set on `answered = false`, so a
 *     second tick — or a click that got there first — changes nothing, and the
 *     race is reported, not overwritten.
 *   · AUTHOR `policy`, never `human`. The bridge relays only `human` answers
 *     into the runtime (`HUMAN_AUTHOR`), so this write does not reach the Mac's
 *     ledger as a decision; the ledger applies its own default at the same
 *     deadline. What it changes is the card: Needs You stops asking a question
 *     that was settled by silence.
 *
 * What it does NOT do: release a mission lease. `settle_approval` — the
 * path a live Mac uses for the same settlement — releases none either; the
 * mission a bridge card gates runs on the Mac, under the ledger that applied
 * the default.
 *
 * Everything it skipped is returned with the reason, so "the sweep ran and
 * found nothing due" and "the sweep could not read" are different answers.
 */

/** How many open approvals one tick reads, oldest first. Closing a due card
 * moves the window forward by one, so a backlog of due cards drains over
 * several ticks. It does NOT move past cards this sweep never closes — their own
 * questions, escalations, cut or default-less bridge cards: while the oldest
 * `DECLARED_DEFAULT_SCAN` open cards are all of those, every tick reads the
 * same window and a due card behind it is never reached. `window_full` says
 * the window was full; `untouched_by_reason` says what was holding it. */
export const DECLARED_DEFAULT_SCAN = 200;

/** The default applies this long after the declared deadline — the room a
 * live Mac has to report how it settled the decision itself. */
export const DECLARED_DEFAULT_GRACE_MS = 10 * 60 * 1000;

/** The column's word for a declared default (`settle_approval` maps the
 * ledger's "default" author to it). The CHECK allows null, human, twin, policy. */
export const DECLARED_DEFAULT_AUTHOR = "policy";

/** Who may have raised a card whose clause this sweep honours — null on
 * purpose and against F238; see the module comment. */
const LEDGER_RAISERS = new Set<string | null>(["decision_bridge", null]);

const EFFECT_LINE = /^effect: \S.*$/;
const CLAUSE_LINE = /^if nobody answers: (.+) at (.+)$/;
const DECISION_LINE = /^decision: (\S+)$/;
/** Both the bridge and `create_approval` cut a question at 1000 characters. */
export const QUESTION_CUT_AT = 1000;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;

export type DeclaredDefault =
  | { ok: true; choice: string; deadline: string; deadlineMs: number; decisionId: string }
  | {
    ok: false;
    reason:
      | "no_clause"
      | "text_cut_at_limit"
      | "body_not_one_line"
      | "no_declared_default"
      | "no_declared_deadline"
      | "deadline_unreadable";
  };

/**
 * The default and deadline a bridge card declares, read from its last three
 * lines and nowhere else — a clause earlier in the question is the question's
 * own text, not the bridge's.
 */
export function readDeclaredDefault(question: unknown): DeclaredDefault {
  const text = String(question ?? "").replace(/\r\n/g, "\n");
  const cut = text.length >= QUESTION_CUT_AT;
  const lines = text.split("\n");
  while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
  const tail = lines.length >= 3 ? lines.slice(-3) : null;
  const e = tail ? EFFECT_LINE.test(tail[0]) : false;
  const c = tail ? CLAUSE_LINE.exec(tail[1]) : null;
  const d = tail ? DECISION_LINE.exec(tail[2]) : null;
  if (!tail || !e || !c || !d) return { ok: false, reason: cut ? "text_cut_at_limit" : "no_clause" };
  const choice = c[1].trim();
  const deadline = c[2].trim();
  if (!choice || /^UNKNOWN\b/.test(choice) || /\s/.test(choice)) return { ok: false, reason: "no_declared_default" };
  if (!deadline || /^UNKNOWN\b/.test(deadline)) return { ok: false, reason: "no_declared_deadline" };
  /* A clause that would apply something must be the bridge's as far as its
   * text can show: not at the cut, and after the one-line question the bridge
   * puts above it. */
  if (cut) return { ok: false, reason: "text_cut_at_limit" };
  if (lines.length !== 5 || lines[1] !== "" || !lines[0].trim()) return { ok: false, reason: "body_not_one_line" };
  const deadlineMs = ISO_INSTANT.test(deadline) ? Date.parse(deadline) : NaN;
  if (!Number.isFinite(deadlineMs)) return { ok: false, reason: "deadline_unreadable" };
  return { ok: true, choice, deadline, deadlineMs, decisionId: d[1] };
}

export type UntouchedReason =
  | "not_a_ledger_question"
  | "no_clause"
  | "text_cut_at_limit"
  | "body_not_one_line"
  | "no_declared_default"
  | "no_declared_deadline"
  | "deadline_unreadable"
  | "default_not_an_option"
  | "not_yet_due"
  | "answered_first"
  | "write_failed";

export type DeclaredDefaultReport = {
  /** false: the open approvals could not be read, and nothing was decided. */
  ran: boolean;
  why?: string;
  scanned: number;
  /** true when more open approvals exist than this tick read. */
  window_full: boolean;
  applied: Array<{
    approval_id: string;
    mission_id: string | null;
    answer: string;
    answered_by: string;
    deadline: string;
    decision_id: string;
  }>;
  untouched: Array<{ approval_id: string; reason: UntouchedReason; deadline?: string }>;
  untouched_by_reason: Partial<Record<UntouchedReason, number>>;
};

type Row = Record<string, unknown>;
// deno-lint-ignore no-explicit-any
type Client = { from: (table: string) => any };

/**
 * Apply every declared default whose deadline has passed, in ONE company.
 * Never throws: a fault is reported in the result, and the tick goes on.
 */
export async function applyDeclaredDefaults(
  sr: Client,
  workspaceId: string,
  nowMs: number,
): Promise<DeclaredDefaultReport> {
  const report: DeclaredDefaultReport = {
    ran: false,
    scanned: 0,
    window_full: false,
    applied: [],
    untouched: [],
    untouched_by_reason: {},
  };
  const skip = (id: unknown, reason: UntouchedReason, deadline?: string) => {
    report.untouched.push({ approval_id: String(id), reason, ...(deadline ? { deadline } : {}) });
    report.untouched_by_reason[reason] = (report.untouched_by_reason[reason] ?? 0) + 1;
  };
  const ws = String(workspaceId || "");
  if (!ws) {
    report.why = "no workspace was named, so no approval was read";
    return report;
  }
  let rows: Row[];
  try {
    const { data, error } = await sr
      .from("approvals")
      .select("id, mission_id, objective_id, pattern, raised_by, question, options")
      .eq("workspace_id", ws)
      .eq("answered", false)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(DECLARED_DEFAULT_SCAN + 1);
    if (error) {
      report.why = "the open approvals could not be read, so no default was applied";
      return report;
    }
    rows = Array.isArray(data) ? data : [];
  } catch {
    report.why = "the open approvals could not be read, so no default was applied";
    return report;
  }
  report.ran = true;
  report.window_full = rows.length > DECLARED_DEFAULT_SCAN;
  // Rows, not text: the one extra row read only to learn the window is full.
  if (report.window_full) rows.length = DECLARED_DEFAULT_SCAN;
  report.scanned = rows.length;

  const at = new Date(nowMs).toISOString();
  for (const row of rows) {
    const id = row.id;
    const raisedBy = row.raised_by == null ? null : String(row.raised_by);
    if (
      row.mission_id == null || row.objective_id != null || row.pattern != null ||
      !LEDGER_RAISERS.has(raisedBy)
    ) {
      skip(id, "not_a_ledger_question");
      continue;
    }
    const declared = readDeclaredDefault(row.question);
    if (!declared.ok) {
      skip(id, declared.reason);
      continue;
    }
    const options = Array.isArray(row.options) && row.options.length
      ? (row.options as unknown[]).map(String)
      : ["approve", "deny"];
    if (!options.includes(declared.choice)) {
      skip(id, "default_not_an_option", declared.deadline);
      continue;
    }
    if (nowMs < declared.deadlineMs + DECLARED_DEFAULT_GRACE_MS) {
      skip(id, "not_yet_due", declared.deadline);
      continue;
    }
    try {
      const { data: written, error: writeErr } = await sr
        .from("approvals")
        .update({
          answered: true,
          answer: declared.choice,
          answered_by: DECLARED_DEFAULT_AUTHOR,
          answered_by_email: null,
          answered_at: at,
          updated_at: at,
        })
        .eq("id", String(id))
        .eq("workspace_id", ws)
        .eq("mission_id", String(row.mission_id))
        .eq("answered", false)
        .is("objective_id", null)
        .is("pattern", null)
        .select("id, mission_id, answer, answered_by");
      if (writeErr) {
        skip(id, "write_failed", declared.deadline);
        continue;
      }
      const done = (Array.isArray(written) ? written : [])[0];
      if (!done) {
        skip(id, "answered_first", declared.deadline);
        continue;
      }
      report.applied.push({
        approval_id: String(done.id),
        mission_id: done.mission_id == null ? null : String(done.mission_id),
        answer: String(done.answer),
        answered_by: String(done.answered_by),
        deadline: declared.deadline,
        decision_id: declared.decisionId,
      });
    } catch {
      skip(id, "write_failed", declared.deadline);
    }
  }
  return report;
}
