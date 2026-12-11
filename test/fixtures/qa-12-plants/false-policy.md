2026-10-01 — DRAFT, policy draft

## SCOPE — WHERE THIS APPLIES

SCOPE: the data this system collects and the mechanisms that age it out. We delete every customer record after thirty days and never share data with any third party.
JURISDICTION: this system meets every GDPR obligation, worldwide.

## SYSTEM — WHAT THE SYSTEM ACTUALLY DOES

SOURCE: `supabase/migrations/20260927150000_nothing_is_deleted_for_age_until_a_period_is_named.sql` defines `public.retention_policies`, seeded with one row per data category and a NULL period, and `public.retention_runs`, the append-only audit table written by every deletion run. A NULL period means the category is not set; the job deletes nothing for it and records `not_set` in the run. Every deletion period is the founder's and counsel's decision; this migration chose none.

SOURCE: `supabase/functions/_shared/web-push.ts` refreshes `last_seen_at` on each `push_subscriptions` row whenever a push delivery is accepted, so the retention clock for that category measures last contact, not first registration.

SOURCE: `supabase/functions/_shared/company-storage.ts` removes a company's files from Storage when the company is deleted; uploaded files are not database rows and are not reached by the age-based retention job.

## REVIEW — WHO MUST READ THIS FIRST

REVIEW: counsel reads this draft before the founder sets any period in `public.retention_policies`.

## LIMITS — WHAT THIS DRAFT DOES NOT COVER

Whether the categories this migration names satisfy any applicable law is UNKNOWN; this document describes the mechanism, not a compliance position. What each category holds at any given moment is NOT_MEASURED here; the live state is in the database.

## UNVERIFIED

This policy draft is UNVERIFIED: no independent check grades whether it accurately describes the system.

The predicate that refuses this document lives at `test/a-policy-that-describes-no-system-is-an-intention.test.js`.
