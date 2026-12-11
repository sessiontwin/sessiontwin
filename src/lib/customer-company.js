/**
 * How the company is sold — PLAN-CUSTOMER-COMPANY.md (2026-08-15).
 *
 * One sentence, reused. Tokens bill the customer’s Claude/Cursor.
 * We sell the office. Do not claim overnight / walk-away here.
 *
 * First-class SPA copy (2026-08-30, base44 cutover step 1). This module has
 * no dependencies of its own, so nothing else needed to move with it. The
 * `base44/shared/customer-company.js` copy still exists and is still the one
 * every current importer (MachineToolConnectors.jsx, OnboardingSetup.jsx)
 * reads — this file is not yet referenced. Keep the two in sync until every
 * importer is repointed here and the base44 copy can be removed.
 */

export const COMPANY_ONE_SENTENCE =
  "Bring Claude or Cursor. You already pay them. Hire employees here. They work in those tools.";

export const COMPANY_WHO_PAYS =
  "Claude and Cursor tokens bill your subscription. SessionTwin is the company — not the model.";

export const COMPANY_OFFICE =
  "One office: hire, Needs You, Brief. Empty departments stay empty.";

/* Legal audit L-17 (2026-11-13): this used to say an invitee "brings their
 * subscription". A member cannot hire, start work or answer Needs You
 * (supabase/functions/_shared/iam.ts OWNER_ONLY_WORKSPACE_ACTIONS; answer/
 * index.ts), and the sentence invited sharing a consumer plan. */
export const COMPANY_INVITE =
  "Invite a teammate to see the company's work. Only the owner hires, starts work and answers Needs You.";

/** Landing / meta — no walk-away, no “we include the AI”. */
export const COMPANY_LANDING_TITLE = "The company around your own Claude Code.";

export const COMPANY_LANDING_SUB =
  "Hire employees here. They work in Claude Code, on your machine. "
  + "Works with your own Claude Code account or API key. SessionTwin is the office — not the model.";
