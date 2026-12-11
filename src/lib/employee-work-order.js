/**
 * Employee chat → machine mission (Claude on this Mac).
 * Not a Claude GUI session. Cursor stays Blocked.
 */

import { parseJudgmentFromChat, parseObjectiveFromChat } from "./founder-home.js";

export function employeeExecutorKind(agent) {
  const uri = String(agent?.executor_uri || agent?.executor || agent?.bound_executor || "").toLowerCase();
  if (uri.includes("cursor")) return "cursor";
  if (uri.includes("codex") || uri.includes("gemini")) return "ungoverned";
  if (uri.includes("claude")) return "claude";
  return "unknown";
}

/**
 * @returns {{ ok: true } | { ok: false, reason: string, detail: string }}
 */
export function shouldQueueClaudeWork(raw, agent) {
  const q = String(raw || "").trim();
  if (q.length < 8) {
    return { ok: false, reason: "too_short", detail: "Say what to build — a short ping is not work." };
  }
  if (parseObjectiveFromChat(q) || parseJudgmentFromChat(q)) {
    return { ok: false, reason: "other_command", detail: "" };
  }
  if (q.endsWith("?")) {
    return { ok: false, reason: "question", detail: "" };
  }
  /* Review finding (2026-08-29): punctuation-only detection queued Hebrew
   * questions (rarely typed with "?") as real missions — "למה המשימה נכשלה"
   * burned a run whose goal was the question. An interrogative OPENER is the
   * language's own marker. */
  // (?=\s|$), not \b — Hebrew letters are non-word chars to \b, so the
  // boundary after למה/מה never matched and the gate silently never fired.
  /* 2026-09-04: that fix shipped behind a 120-character cap, which left the
   * same defect open one size up — a question longer than 120 characters fell
   * past this branch and returned `{ ok: true }`, and an `ok` work order is
   * queued immediately by `EmployeeChatView.jsx` as `startMachineMission({
   * goal: q })`. The goal was the question. Hebrew questions in particular run
   * long, which is the case the 2026-08-29 fix was written for.
   *
   * Raising the cap outright would buy that back at the price of the opposite
   * failure — a long INSTRUCTION read as a question and never queued — which
   * is the thing the cap was protecting. So the openers are split by what they
   * can actually be, not by how long the message is.
   *
   * INTERROGATIVE openers cannot open a work instruction: there is no way to
   * ask for a login page starting with "why" or "מתי". These mark a question
   * at ANY length — exactly as a trailing "?" already does one branch above,
   * with no cap at all. The wh-word IS the "?" for a language that does not
   * type one, so capping it and not the punctuation was the inconsistency.
   *
   * MODAL openers are the polite imperative — "Can you refactor…", "Would you
   * add…" — which is real work far more often than it is a question. They keep
   * the 120-character cap unchanged, so the class the cap existed for behaves
   * byte for byte as it did.
   *
   * Every Hebrew opener is interrogative, so the reported case closes without
   * widening the modal class by one character.
   *
   * NOT the Stage 6 `route_question` lane: it is only consulted after this
   * function has already returned not-ok, and it answers 503 when the model
   * lane is unarmed. A gate that stops being a gate when a secret is unset
   * would queue the question exactly as today. Routing rescues a phrasing;
   * it cannot decide whether to burn a machine run. */
  const INTERROGATIVE_OPENER =
    /^(why|what|how long|how many|how much|how is|how did|when|where|who|למה|מדוע|מה|מתי|מי|איך|האם|כמה)(?=\s|$)/i;
  const MODAL_OPENER = /^(should|can|could|would|will|have|did|does|is|are)(?=\s|$)/i;
  if (INTERROGATIVE_OPENER.test(q) || (q.length < 120 && MODAL_OPENER.test(q))) {
    return { ok: false, reason: "question", detail: "" };
  }

  const kind = employeeExecutorKind(agent);
  if (kind === "cursor") {
    return {
      ok: false,
      reason: "cursor_blocked",
      detail: "Cursor stays Blocked until it is proven live. Hire Claude Code for this work.",
    };
  }
  if (kind === "ungoverned") {
    return {
      ok: false,
      reason: "ungoverned",
      detail: "This employee’s tool is not governed by the company yet — not available to it.",
    };
  }
  if (kind !== "claude") {
    return {
      ok: false,
      reason: "not_claude",
      detail: "Only a Claude Code employee can take build work from this chat.",
    };
  }
  return { ok: true };
}

/**
 * Prefer the hire's bound repo, then the workspace's only registered repo.
 * Never invent a name when two repos are registered.
 */
export function resolveWorkRepo(agent, snapshot) {
  const fromAgent = String(
    agent?.repo || agent?.bound_repo || agent?.repository || "",
  ).trim();
  if (fromAgent) return fromAgent;

  const bags = [
    snapshot?.repositories,
    snapshot?.repos,
    snapshot?.registered_repos,
  ];
  const names = [];
  for (const bag of bags) {
    if (!Array.isArray(bag)) continue;
    for (const r of bag) {
      const name = String(r?.full_name || r?.repo || r || "").trim();
      if (name) names.push(name);
    }
  }
  const unique = [...new Set(names)];
  if (unique.length === 1) return unique[0];
  return null;
}

export function formatWorkQueuedReply(res) {
  const id = res?.mission_id ? String(res.mission_id).slice(0, 8) : "";
  return [
    "Queued for Claude Code on this machine.",
    "This is the worker CLI — not the Claude chat window.",
    id ? `Mission ${id}…` : "",
    "Brief gets the Verdict.",
    "Progress in this thread while the page stays open. The Verdict is written even if you leave.",
  ].filter(Boolean).join(" ");
}

export function formatMissionReport(detail) {
  const mission = detail?.mission || {};
  const status = String(mission.status || detail?.card?.status || "").toLowerCase();
  const verdict = detail?.verdict || null;
  const goal = String(mission.goal || mission.title || "the work").slice(0, 120);

  const unbound = verdict?.unbound === true
    || verdict?.ledger_unbound === true
    || verdict?.binding === "unbound";
  if (unbound) {
    return {
      done: true,
      text: `Verify could not bind the ledger for “${goal}”. Not a PASS. See Brief / Needs You.`,
      status: "refused",
    };
  }
  if (verdict?.passed === true) {
    return {
      done: true,
      text: `Verdict on Claude: “${goal}”. Brief has the same row.`,
      status: "applied",
    };
  }
  /* 2026-08-31 DEFECT CLASS: a verdict word that renders as nothing — or, here,
   * as somebody else's word — is worse than one that renders wrong, because
   * nobody can see it to complain. `verdict.passed` is `verdict.verdict ===
   * "PASS"` by construction, so a bound row the verifier honestly reported
   * INCONCLUSIVE, or an attempt that was ABANDONED, both arrive with
   * `passed: false` and used to fall straight into "Verdict did not pass" —
   * the sentence for a measured failure, printed about a verifier that never
   * said that. Read `verdict.verdict` before falling back to the boolean.
   * Downward-only: PASS still requires `passed === true` above; a row with no
   * `verdict` word (written before the column existed) still falls through to
   * the byte-for-byte original "did not pass" sentence.
   * Wording matches the precedent in _shared/employee-chat.ts
   * (formatStoredVerdictChat) so the same mission does not read one way in
   * chat and another in the work order. */
  const verdictWord = typeof verdict?.verdict === "string" ? verdict.verdict.trim().toUpperCase() : "";
  /* 2026-08-31 DEFECT: both branches below used to write `status: "refused"`.
   * `refused` is not a description of an INCONCLUSIVE or ABANDONED verdict —
   * it is the Runtime's own word for an effect it declined to apply
   * (`_shared/employee-chat.ts` maps `kind: "refuse"` to exactly that
   * status), and it is not one of the four closed verdict words (PASS, FAIL,
   * INCONCLUSIVE, ABANDONED) either way. Sitting under a sentence that says
   * "the verifier could not decide," it read as a second, contradicting
   * claim about the same event. No status word in this module's small,
   * closed vocabulary (`recorded` / `applied` / `refused` / `queued`) is true
   * of a verdict that could not be measured, so none is written. The caller
   * (`EmployeeChatView.jsx`, `statusCite`) already treats an absent status
   * exactly as it treats `"recorded"` — no suffix — so leaving the key out
   * is not a change of behaviour beyond removing the false word. */
  /* 2026-08-31 REGRESSION: "See Brief / Needs You" pointed at a queue that has
   * no row for this event. `verify/index.ts` and `report/index.ts` mint zero
   * Approval rows for an undecided verdict — `judgmentFromApprovals` returns
   * `{items: [], count: 0}` for exactly this shape, so "Needs You" reads
   * "Nothing needs you" if a founder follows the pointer. Half the sentence
   * was already honest (the Brief does carry the row); the other half sent
   * the founder somewhere empty. Pointing at only what exists is the cheap
   * fix — an undecided verdict minting a real judgment item is a product
   * decision for another territory, not a wording fix in this one. */
  if (verdict && verdictWord === "INCONCLUSIVE") {
    return {
      done: true,
      text: `Verdict: inconclusive for “${goal}”. The verifier could not decide. See Brief.`,
    };
  }
  if (verdict && verdictWord === "ABANDONED") {
    return {
      done: true,
      text: `Verdict: abandoned for “${goal}”. The attempt stopped and the work was not graded. See Brief.`,
    };
  }
  if (verdict && verdict.passed === false) {
    return {
      done: true,
      text: `Verdict did not pass: “${goal}”. ${verdict.summary || "See Brief / Needs You."}`,
      status: "refused",
    };
  }
  if (status === "failed" || status === "refused") {
    return {
      done: true,
      text: `Stopped: “${goal}”. ${mission.last_error || "See Brief / Needs You."}`,
      status: "refused",
    };
  }
  /* An undecided close with no verdict row yet (or a verify call that failed
   * after close) is still terminal. With no arm it returned null, and the chat
   * watch said nothing and polled forever. Same words as report/index.ts. */
  if (status === "inconclusive") {
    return {
      done: true,
      text: `Could not tell — the check did not decide “${goal}” (not a failure). See Brief.`,
    };
  }
  if (status === "completed" || status === "verifying") {
    /* A verdicts read that FAILED is ignorance of the grade, not a verifier
     * still at work — nothing measured that verify is pending. */
    if (detail?.verdicts_loaded === false) {
      return {
        done: false,
        text: `Claude finished a pass on “${goal}” — its grade is Unknown: the verdicts could not be read.`,
      };
    }
    return { done: false, text: `Claude finished a pass — waiting on verify for “${goal}”.`, status: "queued" };
  }
  if (status === "running" || status === "claimed") {
    /* WHAT THE LEDGER SAYS, NOT WHAT THE ROW SAYS.
     *
     * Two problems lived in the single line this replaces.
     *
     * It was a FALSE LIVENESS CLAIM. `start_machine_mission` inserts the row
     * with status `running` at enqueue time, before any worker has seen it — so
     * within ~5s of typing, the chat asserted "Claude picked this up on this
     * Mac" while Claude had not been asked, and might never be if no worker was
     * online. A lease is the first moment a machine has actually taken the
     * work, so that is what the sentence may depend on (§38).
     *
     * And it was the WHOLE run: this function produced at most three distinct
     * strings, so a twenty-minute mission yielded three chat lines while the 5s
     * poll spent its entire budget confirming nothing had changed. The newest
     * step title is the one thing that actually moves. */
    const steps = Array.isArray(detail?.steps) ? detail.steps : null;
    const last = steps && steps.length ? steps[steps.length - 1] : null;
    const held = Boolean(mission.lease_holder || detail?.card?.lease_holder);

    if (last) {
      const what = String(last.title || last.kind || "").trim();
      if (what) {
        return {
          done: false,
          text: `Claude on “${goal}”: ${what.slice(0, 160)}`,
          status: "queued",
          // Lets the caller advance the thread even when two consecutive steps
          // happen to carry the same title.
          seq: Number.isFinite(Number(last.seq)) ? Number(last.seq) : null,
        };
      }
    }
    if (held) {
      return { done: false, text: `Claude picked this up on this machine: “${goal}”.`, status: "queued" };
    }
    // Queued is the honest word before any machine holds it.
    return {
      done: false,
      text: `Queued for Claude on this machine: “${goal}”. Nothing has claimed it yet.`,
      status: "queued",
    };
  }
  return null;
}
