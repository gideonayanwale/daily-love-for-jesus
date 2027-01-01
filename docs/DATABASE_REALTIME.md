# Database Realtime Updates

## Delivery model

The app uses two database-owned invalidation signals:

- **Neon** emits a change-clock update whenever a statement writes to a public application table. The Realtime subscription exposes only the metadata clock. The browser or mobile client then pulls fresh data from the existing API.
- **Supabase** uses a statement-level trigger to send a private Broadcast event on `app:database`. Its payload is only `{ "changed": true }`. The client then pulls fresh data from the API using its normal access checks.

No scripture, profile, notification body, reading history, study note, attendance row, chat message, or media record is included in a Realtime payload. The event is a signal to refetch, not a replacement for API authorization.

The web app refreshes active TanStack Query/tRPC queries and notifies direct-fetch screens through a shared browser event. This covers private study plans/notes/jottings, community teacher rosters and reports, chat messages, community-owner administration, and the signed-in profile query. The mobile app uses the same change signal to refresh active Home, Bible, Devotional, Hymns, Community, and Notifications screens. Five-second chat polling and 30-second dashboard/inbox polling were removed where the realtime bridge now supplies updates. Existing public-content offline caches remain available when the network is unavailable.

## Required runtime configuration

Set these values in the matching production server/browser environments before enabling the feature:

| Variable | Runtime | Purpose |
| --- | --- | --- |
| `NEON_REALTIME_SECRET` | Hono API and NestJS API | Server-only key used to sign short-lived Neon query capabilities. Never expose it to a browser or mobile bundle. |
| `NEON_READING_LOGS_DATABASE_URL` | Hono API and NestJS API | Server-only connection string for the dedicated `dlfj_reading_logs` role. Never expose it to web/mobile bundles. |
| `NEON_REALTIME_URL` | NestJS API | Neon Realtime endpoint returned to the authenticated/public mobile API client. |
| `VITE_NEON_REALTIME_URL` | Web build | Public Neon Realtime endpoint used by the browser client. This is an endpoint URL, not a secret. |
| `EXPO_PUBLIC_API_URL` | Mobile build | Existing public NestJS API base URL used by the mobile app. |

Do not name the server secret with a `VITE_` or `EXPO_PUBLIC_` prefix.

Neon Realtime is enabled on the production branch. Its `allowed_origins` list is restricted to `https://daily-love-for-jesus-beryl.vercel.app`. Applying this restriction restarted the production compute; the configuration was subsequently verified.

## Database setup

### Neon

Migration `app/db/migrations/0009_realtime_change_clock.sql` creates the metadata clock and statement triggers for all current public base/partitioned tables. It is registered in the Drizzle migration journal.

Apply it to the intended Neon branch using the normal migration workflow. After adding a new public application table in the future, call:

```sql
SELECT app_private.install_realtime_change_triggers();
```

### Supabase

Migration `app/db/migrations/0010_supabase_database_realtime.sql` is **Supabase-only**. Apply it to the Supabase project after the core schema (including `public.users`) and the devotional Realtime policies are present. Do not run this file against Neon because it uses Supabase's `realtime` schema and Broadcast API. It is intentionally **not** registered in the Drizzle `_journal.json`; apply it with the Supabase migration workflow (or the Supabase SQL editor), not `drizzle-kit migrate`.

The migration creates a public metadata-only Broadcast topic and attaches statement-level triggers to the current public tables. It is public so signed-out readers can receive invalidations; clients cannot publish to it without the separate Realtime INSERT authorization. When adding a new public table in the future, call:

```sql
SELECT app_private.install_dlfj_database_change_triggers();
```

## Security and rollout status

Neon Realtime does not enforce Postgres RLS on the live query subscription. The live query therefore reads only the non-sensitive metadata clock in the private `app_private` schema. Personal rows are retrieved through authenticated APIs. Reading-log reads and writes now use a separate `dlfj_reading_logs` connection with `NOBYPASSRLS` and a transaction-local verified user ID.

## Production rollout record (2027-01-01)

- Neon production branch `br-rapid-forest-az9pevic` in project `solitary-mud-89928704`: migrations `0006` through `0009` are applied and recorded in `drizzle.__drizzle_migrations`. The metadata clock advanced in a no-row-update smoke test, and 35 public-table statement triggers are installed.
- Supabase project `dailyloveforjesus` (`jxkjxrcycuvozcnezhua`): migration `database_realtime_invalidations_20270101` is recorded. It installed 33 public-table statement triggers and the metadata-only read policy; a no-row-update smoke test emitted a `database_changed` Broadcast.
- Vercel project `daily-love-for-jesus` (the `daily-love-for-jesus-beryl.vercel.app` production domain): production environment variables `NEON_REALTIME_SECRET`, `NEON_REALTIME_URL`, and `VITE_NEON_REALTIME_URL` are configured. The same values are scoped to the `redesign/super-admin-experience` preview branch.
- Neon Realtime is enabled and its origin allowlist is restricted to the production domain.
- The Neon-only security migration `0011_reading_logs_rls.sql` is registered in the Drizzle journal. It forces RLS on `public.reading_logs`, restricts the dedicated role to that table and two public lookup tables, and grants owner/active-teacher group policies. `NEON_READING_LOGS_DATABASE_URL` must be configured as a sensitive server-only environment variable before deployment.
- The frontend/backend implementation is still staged in draft PR #22. It is not live on the production domain until the reviewed PR is merged and Vercel successfully deploys that commit. The latest successful GitHub CI run is on the PR code; Vercel's one-deployment-per-day API limit prevented a fresh preview build after the earlier preview failure on an older commit.

The Broadcast/live-query payloads contain only invalidation metadata. Application data continues to be pulled through existing authenticated APIs and RLS policies.


## Reading activity row-level security

Production Neon uses the dedicated `dlfj_reading_logs` login role with `NOBYPASSRLS` and `NOINHERIT`. The role can select/insert only `public.reading_logs`, read the Bible book and translation lookup tables required by personal activity summaries, and use the reading-log sequence. RLS is enabled and forced on `public.reading_logs`.

Every request-scoped read-log operation uses `NEON_READING_LOGS_DATABASE_URL` and sets the authenticated user UUID transaction-locally as `app.user_id`. Policies allow a member to read/insert their own logs and allow an active teacher/assistant teacher to read only logs associated with their active group. Group-linked inserts must reference an active membership.

Both Hono REST/tRPC paths and Nest sync/tRPC/community-service paths route reading-log writes, personal summaries, teacher rosters, weekly reports and teacher activity counts through the scoped connection. A missing secure URL fails closed for these paths. The Super Admin dashboard retains aggregate-only row counts and does not expose individual reading histories.

The Supabase direct PostgreSQL role still has `BYPASSRLS`; reading-history application paths therefore use the Neon scoped connection rather than falling back to Supabase direct PostgreSQL access. Supabase's table policies are not presented as protecting its bypass-capable direct connection.


## Main-branch feature integration (2027-01-01)

The Gathering and personal Reading Journey schema and server routers from the newer `main` branch are retained in the merged tree. To avoid reusing migration identifiers already recorded in production, the Gathering migration is recorded as `0012_gathering_reading_journey.sql` and the translation-code activity migration as `0013_reading_activity_details.sql`. Their source SQL was additive; existing user, group, reading-plan and reading-history records are preserved.

The notification Broadcast policy in `0007_notifications_realtime_rls.sql` is a **Supabase-only** SQL migration. It is not registered in the Neon Drizzle journal and must be applied through the selected Supabase project migration workflow. The existing Supabase database-change migration remains separately recorded.

The reading-log schema supports both `translation` and `translation_code` during client compatibility. Reading records are written through the dedicated `dlfj_reading_logs` connection. Personal detailed reading-history endpoints are not exposed to Super Admin; the directory can show account details and aggregate metrics, while member-specific book/chapter/verse history remains available to the member and permitted active group teachers only.

## Responsive layout and no-horizontal-scroll policy

- The web mobile bottom navigation uses five fixed-width primary destinations and a vertical More menu; it does not use a horizontal scrolling strip.
- Community and translation filter chips wrap onto additional rows.
- The anonymous visitor table switches to stacked cards on narrow screens and remains constrained within the desktop content width.
- Native Community class and Hymns category chips wrap into rows.
- Root page containers are constrained to the viewport and long identifiers/text wrap rather than expanding the page horizontally.
