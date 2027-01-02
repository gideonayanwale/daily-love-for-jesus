# Database migration ownership

`npm run db:migrate` is the **Neon** migration runner. It sets
`DRIZZLE_DB_TARGET=neon` and reads `NEON_DATABASE_URL`; it executes only the
SQL files listed in `meta/_journal.json`. A SQL file that is not registered in
the journal is not run by Drizzle Kit.

The journal contains Neon-compatible migrations. Supabase-only migrations
that depend on Supabase Realtime objects or Supabase-specific roles are
applied through the Supabase migration workflow and tracked in Supabase's
migration history. Do not add those statements to the Neon journal unless the
SQL explicitly guards for the absence of Supabase-only objects. In particular,
`0010_supabase_database_realtime.sql` is Supabase-only, while
`0011_reading_logs_rls.sql` is Neon-role-specific.

Historical baseline snapshots `0000_snapshot.json` and `0001_snapshot.json`
represent the pre-existing schema. The existing database migration history is
baselined separately by `0012_drizzle_history_baseline.sql`; this records the
already-provisioned `0000`–`0005` baseline so the runner does not replay those
historical migrations. Snapshot JSON files are metadata, not executable
bootstrap SQL. For a new database, provision the approved base schema and
establish the migration-history baseline before running the journaled
migrations for that target.

For each new Neon migration:

1. Add the SQL file and a matching `_journal.json` entry with a timestamp
   greater than the latest applied migration.
2. Generate and inspect the schema snapshot with `npm run db:generate`.
3. Test the migration on a temporary Neon branch before production.
4. Apply it to each intended database target and verify the resulting schema
   and data counts.
5. Keep the snapshot and journal in sync; do not use `db:push` as a substitute
   for a reviewed migration.

Some historical SQL files are deliberately owned by the Supabase migration
history instead of this Neon journal. For example, the Supabase migration
history records `production_schema_parity_20261225`,
`notifications_realtime_rls_0007`, and
`database_realtime_invalidations_20270101`. Those files are not implicitly
executed by the Neon runner. Check the migration history for the intended
target before applying any legacy SQL file manually.
