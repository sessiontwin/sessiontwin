# SessionTwin on Supabase

Control plane lives here. Plan: `docs/MIGRATE-TO-SUPABASE.md` (repo parent or monorepo docs).

## Local

```bash
cd sessiontwin
npx supabase start
npx supabase db reset
npx supabase functions serve health
# curl http://127.0.0.1:54321/functions/v1/health
```

## Link cloud project

```bash
npx supabase login
npx supabase link --project-ref <YOUR_REF>
npx supabase db push
npx supabase functions deploy health --no-verify-jwt
npx supabase functions deploy report --no-verify-jwt
npx supabase functions deploy workspace --no-verify-jwt
```

Employee Chat + Auth (browser):

| Action / flow | Notes |
|--------|--------|
| `employee_chat_*` | Founder append + verified effects |
| Supabase Auth JWT | `Authorization: Bearer <access_token>` → workspace by `owner_email` |
| Vite | `VITE_SUPABASE_URL` + `VITE_SUPABASE_ANON_KEY` (see `.env.example`) |

```bash
# Auth JWT smoke (creates ephemeral user)
node supabase/scripts/auth-jwt-smoke.mjs
```

In Supabase Dashboard → Authentication → URL configuration, allow:
`http://localhost:8787/login` and your production `/login` redirect.
