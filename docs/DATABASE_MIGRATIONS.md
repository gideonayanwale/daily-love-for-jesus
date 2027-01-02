# Database migrations

## Backend content database

The NestJS backend owns the content database schema in Neon. Backend SQL files live in
`backend/src/database/migrations` and use the naming convention
`YYYYMMDD_NNN_description.sql`.

Run them manually from the repository root with:

```bash
NEON_DATABASE_URL='postgresql://…' npm run db:migrate
```

On Windows PowerShell:

```powershell
$env:NEON_DATABASE_URL = 'postgresql://…'
npm run db:migrate
```

The command requires `NEON_DATABASE_URL` and refuses to fall back to `DATABASE_URL`.
It never migrates the Supabase account database.

Production backend startup also runs this runner before opening the application:
- Vercel deployments run migrations only when `VERCEL_ENV=production`.
- Preview and development deployments skip automatic migrations.
- Standalone production Docker deployments run migrations when `NODE_ENV=production`.
- The Docker build copies the SQL files alongside the compiled runner.

The runner records each successful migration in
`public.dlfj_backend_migrations`. Each migration and its ledger record commit in the
same transaction. A transaction-scoped PostgreSQL advisory lock prevents concurrent
instances from applying the same migration twice. It verifies SHA-256 checksums and
fails startup if an already-applied migration file is edited; add a new migration
instead of changing an applied file.

The existing `20261227_001_restore_chat_tables.sql` migration uses
`CREATE TABLE IF NOT EXISTS` and `CREATE INDEX IF NOT EXISTS`. The chat tables are
already present in the verified Neon production branch, but they were applied before
this runner existed and therefore are not yet in its ledger. The first production
startup with this runner will safely reconcile the existing objects and record the
migration without deleting or reseeding application data.

## Legacy app Drizzle migrations

`app/db/migrations` is a separate Drizzle migration set used by the legacy Hono app.
Its `app/drizzle.config.ts` and `meta/_journal.json` do not control the NestJS
backend's `backend/src/database/schema.ts`. Do not use that legacy migration
directory to apply backend-owned schema changes.

## Supabase account and community database

Supabase migrations live in `supabase/migrations` and are tracked separately from
the Neon backend migration ledger. The platform-admin implementation had already
been applied to the connected Supabase project, but four matching SQL source files
were missing from Git history. The files below restore the applied version numbers
so fresh environments can reproduce the same authority and group setup:

- `20270102164132_platform_admin_settings_and_group_membership.sql`
- `20270102164204_platform_admin_ring_group.sql`
- `20270102165735_sync_platform_super_admin_profile_role.sql`
- `20270102170434_platform_admin_role_rpcs.sql`

- `20270102190949_platform_admin_authority_and_role_rpcs_20270102.sql`

The final migration adds the restricted `platform_admin_audit` table and replaces
the initial role RPCs with invoker-security implementations. The current production
functions are executable only by `service_role`, pin their search path, and verify
the requester against `platform_admin_settings`. This later migration is also
already recorded as applied; restore its source, but do not reapply it to the
connected project.

These are source restorations for versions already recorded as applied in the
connected Supabase project. Do not manually reapply them to that project. Verify
the Supabase migration history before any future migration operation. The
`platform_admin_settings` singleton pointer is the authority source; the RPCs
must remain callable only through the trusted server service role and must verify
the requester against that pointer.

## Group membership uniqueness

`backend/src/database/migrations/20270102_001_group_membership_unique.sql`
declares the unique `(group_id, user_id)` conflict target used by backend
membership upserts. Production Neon already has the matching unique index and
contains no duplicate pairs. The migration checks for duplicates before creating
the index and uses `IF NOT EXISTS`; it does not delete or rewrite membership
records. The backend schema declares the same unique index through Drizzle.
