/**
 * Customer Operations channel display labels.
 *
 * First-class SPA copy (2026-08-30, base44 cutover step 3 — a per-symbol pass
 * over the five modules `src/components/` still reached into `base44/shared/`
 * for). `customer-ops.js` is the 1,797-line case-intelligence-and-routing
 * engine that answers 503 on the Supabase plane today ("Gmail OAuth + CX
 * cases are not on Supabase tip yet") — it stays server logic, and this file
 * extracts ONLY `CHANNEL_LABELS`, the flat channel-id → English-label
 * dictionary. Every other export (`CUSTOMER_OPS_ROLES`, the escalation
 * pattern lists, the routing and rollup functions, `ANSWERED_BY_HUMAN` /
 * `MERGED_DUPLICATE` already read by `src/lib/os-presentation.js`) is
 * deliberately left on `base44/shared/customer-ops.js`.
 *
 * Why this one symbol is safe to fork: `base44/shared/customer-ops.js` itself
 * reads `CHANNEL_LABELS` exactly once (`channel_label: CHANNEL_LABELS[c.channel]
 * || c.channel`, a display fallback), and `CustomerOpsPanel.jsx` — the only
 * SPA reader — applies the identical `CHANNEL_LABELS[c.channel] || c.channel`
 * fallback. A copy that fell behind (a new channel added upstream without a
 * matching label here) degrades to the raw channel id on both sides, never to
 * an invented or contradicting label. No control flow anywhere branches on
 * this dictionary, and no test in `test/` pins its value against
 * `base44/shared/customer-ops.js`.
 */

export const CHANNEL_LABELS = {
  email: "Email",
  chat: "Website chat",
  slack: "Slack Connect",
  discord: "Discord",
  whatsapp: "WhatsApp",
  sms: "SMS",
  twitter: "X (Twitter)",
  linkedin: "LinkedIn",
  form: "Contact form",
  internal: "Internal",
};
