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
