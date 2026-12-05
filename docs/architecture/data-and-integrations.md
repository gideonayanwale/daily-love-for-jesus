# Data Ownership and Integration Boundaries

## 1. Current data access — observed

The inspected source contains Drizzle schemas and access paths in both `backend/` and `app/`.

The NestJS `DatabaseService` initializes Neon and Supabase PostgreSQL clients when their configured URLs exist. Its `getDb()` currently prefers Neon and falls back to Supabase. The app-side connection helpers also exist independently.

The repository contains separate sync and seed implementations. This creates a risk that different runtimes select different databases or apply different ownership/conflict rules.

## 2. Ownership principle

Every table/domain must have exactly one authoritative writer unless an explicit multi-writer conflict protocol is approved.

A replica/projection is not an authority. Read replicas and synchronized projections must have:
- Named source of truth.
- Allowed write path.
- Direction of replication.
- Stable key.
- Conflict resolution rule.
- Deletion/tombstone behavior.
- Retry and reconciliation process.
- Freshness objective.
- Monitoring and repair procedure.

Never infer authority merely because a connection is available or a helper mirrors rows to a second database.

## 3. Existing documented data decisions — require fresh verification

Prior architecture notes recorded:
- Supabase Auth as the identity/session authority.
- Neon as the proposed authoritative application-data store for profiles, content and community activity.
- Supabase Postgres as a possible limited projection/realtime store.
- Existing Bible and hymnal content in Neon that must not be reseeded or overwritten.

These are existing project decisions/proposals, not proof of the current connected Supabase project's live state. The user has since connected a new Supabase project. Before any data operation, re-check the actual project identity, schema, tables, migrations, RLS and current data. Do not use an older test project or assume the newly connected project matches previous findings.

## 4. Proposed domain ownership matrix

| Domain | Candidate authority | Write policy |
|---|---|---|
| Auth identities/sessions | Supabase Auth | Only through approved identity flows |
| Application profile and platform role | To confirm; prior design assigns Neon | Server-side only; role changes audited |
| Bible catalogue/translations | Existing Neon dataset, subject to verification | Controlled import/migration; no blind reseed |
| Hymns | Existing Neon dataset, subject to verification | Controlled import/migration; no blind reseed |
| Devotionals | To confirm from live environment | Editorial workflow and publication authorization |
| Telegram source messages | To confirm from live environment | Idempotent ingestion |
| Communities and memberships | To confirm from live environment | Scoped server-side operations |
| Sunday School records | To confirm from live environment | Scoped server-side operations |
| Favorites/reading progress | To confirm from live environment | User-owned writes |
| Notifications/audit logs | To confirm from live environment | Server-created; append-oriented where possible |
| Realtime projections | Supabase if retained | Derived from authoritative state |

No migrations or data movement are implied by this table.

## 5. Database access ports

Plugins should depend on domain repositories, not raw Drizzle instances or vendor connections.

A repository port should expose domain operations and typed results. It should not expose a generic unrestricted query builder to every plugin.

Data adapters own:
- Connection lifecycle and pooling.
- Transactions.
- Query instrumentation.
- Retry classification.
- Schema/version checks.
- Database-specific capabilities.
- Migration execution.

## 6. Migrations and schema governance

- One canonical migration history per authoritative database.
- Every migration has an owner, purpose, rollback/forward-fix plan and test.
- No production schema push from a developer workstation as an undocumented shortcut.
- Migrations must be tested against a disposable database matching the supported engine/version.
- RLS policy changes require explicit policy tests and review.
- Schema changes must preserve current data and be backward-compatible during rolling deployments where possible.
- Seed scripts must be idempotent and distinguish reference data from production content.

## 7. Neon and Supabase boundary

If the prior model is reconfirmed:
- Supabase Auth verifies identity.
- Neon stores canonical application data.
- Supabase service-role credentials remain server-only.
- Any Supabase Postgres projection is narrowly scoped and explicitly directional.
- Realtime messages are notifications about committed authoritative changes, not the source of truth.
- No unrestricted bidirectional synchronization.

If the live environment demonstrates a different approved model, update this document before implementing adapters.

## 8. Integration adapters

Candidate adapters:
- Identity provider (Supabase Auth).
- Application database (Neon and/or Supabase Postgres after authority decision).
- Realtime broadcaster.
- Object/file storage.
- Telegram webhook/client.
- Email delivery.
- Web push and native push.
- AI provider.

Each adapter must define timeout, retry, rate limit, secret handling, observability and failure behavior. Plugins must not directly depend on vendor SDKs.

## 9. Data safety gates

Before any migration/sync/seed:
1. Confirm project and database identity from the active connection.
2. Confirm environment (local, preview, staging, production).
3. Inspect schema and row counts using read-only operations.
4. Export or verify a recoverable backup.
5. Run migration/sync in dry-run mode where available.
6. Review row-level impact and conflict policy.
7. Obtain explicit approval for destructive or production-affecting operations.
8. Verify post-operation invariants.

This architecture phase performs none of these data mutations.


## 10. Source-backed schema parity findings

The detailed table-by-table audit is in [data-ownership-matrix.md](./data-ownership-matrix.md). The key observed facts are:

- `backend/src/database/schema.ts` declares 26 tables; `app/db/schema.ts` declares 25, with 24 shared names.
- Backend-only tables are `chat_messages` and `chat_bulk_snapshots`; app-only is `media_uploads`.
- `app/db/supabase-schema.sql` and the checked-in Drizzle snapshot match the app-side 25-table set, not the backend set.
- Shared-table drift affects `users`, `devotionals`, `communities`, `groups` and `attendance_records`; it also affects Telegram uniqueness constraints.
- The Drizzle migration journal has a single `0000` entry but no matching SQL file, while visible SQL files `0001`–`0003` are not listed in that journal.
- RLS is enabled on all 25 tables in the checked-in Supabase schema; seven have no explicit policy in that file. The `users` update policy is row-scoped and must be tested together with grants/column privileges to prove role fields cannot be changed by the user.
- Neither Drizzle schema contains a durable outbox/job/dead-letter table.

These are source-level findings. They do not prove which migrations were applied or which tables/columns exist in the newly connected Supabase project or Neon. A read-only environment/schema inspection is still required before selecting an authority or planning DDL.

## 11. Data access and module ownership target

The microkernel should expose typed domain repositories and a transaction boundary; plugins must not receive a raw unrestricted Drizzle client or call a generic cross-database sync function. Candidate data-owning plugins are listed in [data-ownership-matrix.md](./data-ownership-matrix.md): identity/profile, Bible, hymns, devotional, Telegram ingestion, personal library, community, Sunday School, messaging/media, notifications and audit.

The kernel should own only framework-neutral ports for identity context, authorization, repositories/transactions, outbox/events, plugin lifecycle, configuration and telemetry. Vendor-specific database, realtime, storage, Telegram, AI and delivery SDKs remain in adapters.

No canonical DB authority is selected in this document. The Neon-first/Supabase-fallback code is an observed connection strategy, not an approved source-of-truth policy.