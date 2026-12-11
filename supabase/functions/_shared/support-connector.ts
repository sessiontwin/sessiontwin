/**
 * THE ONE DOOR A SUPPORT REPLY LEAVES THROUGH.
 *
 * Stage 1 of the Company OS plan is the support department: a customer writes,
 * a case opens, the support employee drafts a reply, the founder approves it,
 * and the reply is sent. This module is the "is sent" step's only door. It
 * holds no network of its own. It names the connector a reply may leave
 * through, or says that there is none.
 *
 * TWO STATES, AND NO THIRD.
 *
 *   · Nothing installed: `resolveSupportConnector()` answers
 *     `{ configured: false, reason: "connector_not_configured", error }`, and
 *     the error sentence says nothing was sent. That is production today. There
 *     is no outbound mail connector on Edge (`customer-ops-edge.ts` says the
 *     same: its transport stays unwired until Gmail OAuth exists here), so a
 *     send path built on this door can only answer "not configured" and can
 *     never report a reply that did not go out. That is the §38 rule applied
 *     to the one claim a customer can check from their own inbox.
 *
 *   · Something installed: `resolveSupportConnector()` returns
 *     `{ configured: true, connector }`, the very object that was installed.
 *
 * Production code must never call `installSupportConnector` or
 * `uninstallSupportConnector`. They exist ONLY for the local-plane rig, which
 * installs the recorder at `test/harness/support-journey/fake-connector.mjs`
 * so the stage gate can count sends without any real inbox on the other end.
 * `supabase/test/a-reply-leaves-only-through-a-connector-someone-installed.test.mjs`
 * scans every `.ts` under `supabase/functions` and fails if
 * `installSupportConnector(` appears anywhere except its own definition here.
 * A real connector, when one exists, gets its own reviewed wiring; it does not
 * ride in through the rig's door.
 */

export type SupportInboundMessage = {
  external_id: string;
  from_email: string;
  from_name?: string;
  subject: string;
  body: string;
  received_at?: string;
};

export type SupportOutboundMessage = {
  to: string;
  subject: string;
  body: string;
  case_id: string;
  draft_id: string;
};

export type SupportConnector = {
  name: string;
  listInbound(): Promise<
    | { ok: true; messages: SupportInboundMessage[] }
    | { ok: false; error: string }
  >;
  send(msg: SupportOutboundMessage): Promise<
    | { ok: true; external_id: string }
    | { ok: false; error: string }
  >;
};

export type SupportConnectorResolution =
  | { configured: true; connector: SupportConnector }
  | { configured: false; reason: typeof CONNECTOR_NOT_CONFIGURED; error: string };

/** The reason a not-configured answer carries. */
export const CONNECTOR_NOT_CONFIGURED = "connector_not_configured" as const;

/** The sentence a not-configured answer carries. It says what did not happen. */
export const CONNECTOR_NOT_CONFIGURED_ERROR =
  "No outbound connector is on this plane — Gmail OAuth is not on Edge. Nothing was sent.";

let installed: SupportConnector | null = null;

/** The connector a reply may leave through, or the named reason there is none. */
export function resolveSupportConnector(): SupportConnectorResolution {
  if (installed) return { configured: true, connector: installed };
  return {
    configured: false,
    reason: CONNECTOR_NOT_CONFIGURED,
    error: CONNECTOR_NOT_CONFIGURED_ERROR,
  };
}

/**
 * LOCAL-PLANE RIG ONLY. Installs `c` after checking its shape. A malformed
 * connector throws a TypeError and leaves whatever was installed before in
 * place, so a bad install can never turn the door into a half-working one.
 */
export function installSupportConnector(c: SupportConnector): SupportConnector {
  const problem = shapeProblem(c);
  if (problem) throw new TypeError(`support connector refused: ${problem}`);
  installed = c;
  return c;
}

/** LOCAL-PLANE RIG ONLY. Restores the not-configured state. */
export function uninstallSupportConnector(): void {
  installed = null;
}

function shapeProblem(c: unknown): string | null {
  if (c === null || typeof c !== "object") return "not an object";
  const o = c as Record<string, unknown>;
  if (typeof o.name !== "string" || o.name.trim() === "") return "name must be a non-empty string";
  if (typeof o.listInbound !== "function") return "listInbound must be a function";
  if (typeof o.send !== "function") return "send must be a function";
  return null;
}
