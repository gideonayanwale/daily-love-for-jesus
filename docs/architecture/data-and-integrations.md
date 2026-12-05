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
