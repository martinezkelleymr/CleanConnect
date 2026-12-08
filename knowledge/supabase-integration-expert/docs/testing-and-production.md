# Testing the database and the production checklist

Sources:
- https://supabase.com/docs/guides/database/testing
- https://supabase.com/docs/guides/database/extensions/pgtap
- https://supabase.com/docs/guides/deployment/going-into-prod

## Testing
- Two approaches: tests through a Supabase client in your app's language, or SQL tests with the CLI. Put SQL tests in `supabase/tests/database/*.sql` and run `supabase test db`.
- Tests use **pgTAP**: `begin; select plan(n); ... select * from finish(); rollback;`
- RLS tests switch role and claims inside the transaction: `set local role authenticated; set local request.jwt.claims = '{"sub":"<uuid>"}';` then assert with `results_eq`, `is_empty`, `throws_ok`.
- CleanConnect CI runs pgTAP for every policy (owner can read, other user can't, anon can't).

## Production checklist (Free plan items that matter for CleanConnect)
- Security: RLS on every table, SSL enforcement, network restrictions, MFA on the Supabase account, review Security Advisor.
- Performance: indexes for common queries and for every column used in RLS policies; use Performance Advisor and `pg_stat_statements`.
- Availability: **custom SMTP** (built-in sends only 2 emails/hour); the Free plan **pauses projects after low activity in 7 days**; Free backups are not downloadable, so take your own `pg_dump`.
- Abuse prevention: CAPTCHA on sign-up/sign-in; tune auth rate limits.
