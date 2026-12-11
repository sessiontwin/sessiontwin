/**
 * A SUPPORT CONNECTOR THAT CANNOT REACH A MAILBOX.
 *
 * The recorder the local-plane rig installs through
 * `supabase/functions/_shared/support-connector.ts`, so the support stage gate
 * can prove "nothing sent without approval" and "exactly one send after
 * approval" by counting, with no real inbox on the other end. It is plain
 * JavaScript with no imports and no network call of any kind, and
 * `supabase/test/a-reply-leaves-only-through-a-connector-someone-installed.test.mjs`
 * scans this file to keep it that way.
 *
 * Shape (the SupportConnector type in support-connector.ts):
 *
 *   name           "fake://support-outbox"
 *   listInbound()  { ok: true, messages }   a copy of the inbox
 *   send(msg)      { ok: true, external_id: "fake-<n>" }, n counting the
 *                  sends that succeeded, or { ok: false, error }
 *
 * Rig controls, which no real connector has:
 *
 *   sent               the messages that left, in order, each a copy with its
 *                      external_id. A refused or failed send is NOT in it,
 *                      because it did not leave.
 *   attempts           every call to send, with its outcome, failures included.
 *   failNextSend(e)    the next send returns { ok: false, error: e }, once.
 *   deliverInbound(m)  a customer writes: m joins the inbox.
 *
 * The file is not named `*-run.js` on purpose: that shape is what
 * `test/a-harness-nobody-runs-is-not-a-gate.test.js` counts as a harness, and
 * this is a part a harness uses, not one.
 */

const NAME = "fake://support-outbox";
const REQUIRED = ["to", "subject", "body", "case_id", "draft_id"];

export function createFakeConnector({ inbox = [] } = {}) {
  const messages = inbox.map((m) => ({ ...m }));
  const sent = [];
  const attempts = [];
  let armedFailure = null;

  return {
    name: NAME,
    sent,
    attempts,

    async listInbound() {
      return { ok: true, messages: messages.map((m) => ({ ...m })) };
    },

    async send(msg) {
      const copy = msg && typeof msg === "object" ? { ...msg } : msg;
      const missing = REQUIRED.find((k) => !copy || typeof copy[k] !== "string" || copy[k].trim() === "");
      if (missing) {
        const out = { ok: false, error: `malformed message: ${missing} must be a non-empty string` };
        attempts.push({ message: copy, result: out });
        return out;
      }
      if (armedFailure !== null) {
        const out = { ok: false, error: armedFailure };
        armedFailure = null;
        attempts.push({ message: copy, result: out });
        return out;
      }
      const external_id = `fake-${sent.length + 1}`;
      sent.push({ ...copy, external_id });
      const out = { ok: true, external_id };
      attempts.push({ message: copy, result: out });
      return out;
    },

    failNextSend(error = "fake connector: send failed") {
      armedFailure = String(error);
    },

    deliverInbound(msg) {
      const m = { ...msg };
      messages.push(m);
      return { ...m };
    },
  };
}
