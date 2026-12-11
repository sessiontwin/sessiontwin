/**
 * Appending to the ledger, and reading work back out of it.
 *
 * Every step is signed before it is stored. The private key lives in a secret
 * the functions read and the entity rules can never expose — so a service-role
 * rewrite of a `Step` row, the most privileged write the platform offers,
 * still cannot produce a matching signature. That is the difference between a
 * log that is protected by permissions and one that is protected by a key.
 */
import { canonical } from "./canonical.js";
import { leafHash } from "./merkle.js";
import { sign } from "./sign.js";

/** The bytes a step's key signs. `seq` is excluded — the log assigns position. */
export function stepMessage(s) {
  // owner_email is NOT signed. It is a routing field the runtime denormalises
  // for access control, not a claim the worker makes — signing it would mean a
  // later correction to who owns a mission invalidates every signature in it.
  return canonical({
    mission_id: s.mission_id,
    kind: s.kind,
    title: s.title,
    detail: s.detail ?? "",
    state: s.state ?? "done",
    payload: s.payload ?? {},
  });
}

/** The bytes the tree commits to: everything, position and signature included. */
export function stepLeaf(s) {
  return leafHash(canonical({
    seq: s.seq,
    mission_id: s.mission_id,
    kind: s.kind,
    title: s.title,
    detail: s.detail ?? "",
    state: s.state ?? "done",
    resolves_seq: s.resolves_seq ?? null,
    payload: s.payload ?? {},
    signer: s.signer,
    signature: s.signature,
  }));
}

/**
 * Append one step. Position is read and assigned here, never accepted from the
 * caller, so a worker cannot choose where in its own history something lands.
 *
 * @param {any} sr        a service-role base44 client
 * @param {object} step
 * @param {{privateKey: CryptoKey, signer: string}} identity
 */
export async function appendStep(sr, step, identity) {
  const [last] = await sr.entities.Step.filter({ mission_id: step.mission_id }, "-seq", 1);
  const seq = last ? last.seq + 1 : 0;

  // Team read is denormalised the same way owner_email is: a workspace member
  // must be able to read a teammate's ledger, and RLS cannot join to the
  // mission to find out who that is. The first step (written by `chat`) carries
  // the snapshot; every step after it inherits from the one before, so no
  // caller has to remember to pass it. Neither field is signed or hashed into
  // the leaf, so denormalising them cannot invalidate a signature.
  const workspace_member_emails =
    step.workspace_member_emails ?? last?.workspace_member_emails ?? null;
  const workspace_id = step.workspace_id ?? last?.workspace_id ?? null;
  const acl_epoch = step.acl_epoch ?? last?.acl_epoch ?? null;

  const base = {
    seq,
    mission_id: step.mission_id,
    owner_email: step.owner_email ?? null,
    workspace_member_emails,
    ...(workspace_id ? { workspace_id } : {}),
    ...(acl_epoch != null ? { acl_epoch } : {}),
    kind: step.kind,
    title: String(step.title ?? "").slice(0, 300),
    detail: step.detail ? String(step.detail).slice(0, 20000) : "",
    state: step.state ?? "done",
    payload: step.payload ?? {},
    ...(step.resolves_seq !== undefined ? { resolves_seq: step.resolves_seq } : {}),
  };

  const signature = await sign(identity.privateKey, stepMessage(base));
  const signed = { ...base, signer: identity.signer, signature };

  return sr.entities.Step.create({ ...signed, leaf_hash: await stepLeaf(signed) });
}

/**
 * Pull the final source out of the worker's reply.
 *
 * Deliberately strict about one thing: a fenced block containing an ellipsis is
 * rejected rather than passed to the verifier. An elided body is the single
 * most common way a model's "complete" answer turns into a syntax error, and
 * failing here names the cause. Failing in the verifier reports it as a wrong
 * answer, which sends the worker off to fix a bug that does not exist.
 *
 * @param {string} text
 * @returns {{code: string|null, reason: string|null}}
 */
export function extractCode(text) {
  if (!text) return { code: null, reason: "the worker replied with nothing" };
  // A ```json block is the worker's answer sheet, not its work. Taking the last
  // block unconditionally made the live page display the answers under the
  // heading "Wrote 6 lines toward the contract" — the code was never shown at
  // all, and the verifier was handed the answers as if they were the source.
  const blocks = [...String(text).matchAll(/```([a-zA-Z]*)\n([\s\S]*?)```/g)]
    .filter((m) => m[1].toLowerCase() !== "json")
    .map((m) => m[2]);
  if (blocks.length === 0) return { code: null, reason: "the worker's reply contained no fenced code block" };

  const code = blocks[blocks.length - 1].trim();
  if (/^\s*(\/\/|#)?\s*\.\.\.\s*$/m.test(code) || /\/\*\s*\.\.\.\s*\*\//.test(code)) {
    return { code: null, reason: "the code block was elided with '...' rather than written out in full" };
  }
  if (!code) return { code: null, reason: "the code block was empty" };
  return { code, reason: null };
}

/**
 * Read the worker's reply.
 *
 * The worker has no write access to anything — it produces prose and a code
 * block, and the runtime turns that into signed ledger rows. So this is the only
 * channel by which it can say "I need a decision" or "I cannot do this", and a
 * marker that fails to parse does not degrade gracefully: an unrecognised
 * APPROVAL line becomes ordinary narration, the mission never blocks, and the
 * work proceeds past a question its author thought it had asked.
 *
 * Hence the deliberate looseness on whitespace and case, and the deliberate
 * strictness about what counts as narration: anything that looked like a marker
 * is never silently reclassified as prose.
 *
 * @param {string} text
 */
export function parseReply(text) {
  const raw = String(text ?? "");
  const withoutCode = raw.replace(/```[\s\S]*?```/g, "");

  const marker = (word) => {
    const m = withoutCode.match(new RegExp(`^\\s*${word}\\s*:\\s*(.+)$`, "im"));
    return m ? m[1].trim() : null;
  };

  const approval = marker("APPROVAL");
  const refusal = marker("REFUSE");

  const narration = withoutCode
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !/^(APPROVAL|REFUSE)\s*:/i.test(l))
    .filter((l) => !/^#{1,6}\s/.test(l))
    .map((l) => l.replace(/^[-*•]\s*/, ""))
    .filter((l) => l.length > 1 && l.length <= 300);

  const { code, reason } = extractCode(raw);

  // The answer the worker computed for the contract's inputs. It is fenced and
  // labelled so it cannot be confused with the code block above it, and it is
  // parsed here rather than in the verifier — a verifier that has to guess
  // which block was the answer is one that can be misled by formatting.
  let output;
  const m = raw.match(/```json\s*\n([\s\S]*?)```/i);
  if (m) { try { output = JSON.parse(m[1]); } catch { output = undefined; } }

  return { narration, approval, refusal, code, reason, output };
}
