# Data Ownership, Schema Parity and Persistence Audit

**Branch inspected:** `refactor/microkernel-core-and-plugins`  
**Status:** Source-backed audit; documentation only  
**Runtime/database changes:** None  
**Live database verification:** Not performed

## 1. Scope and evidence limits

This audit compares the branch's Drizzle schema definitions, Supabase SQL schema, migration metadata, seed scripts, database selectors and feature-level data access. It does not connect to Neon or Supabase, inspect production rows, execute a migration, run a seed, or prove that a particular schema is currently deployed.

Evidence labels:
- **Observed:** directly present in checked-in source.
- **Candidate owner:** a proposed feature boundary based on current code usage, not a confirmed live database owner.
- **Unverified:** requires a read-only inspection of the actual connected projects or an owner decision.
- **Target:** recommended future architecture, not implemented.

## 2. Executive findings

1. The repository has two Drizzle schema sources: `backend/src/database/schema.ts` and `app/db/schema.ts`. They are not in parity.
2. The backend schema declares 26 tables; the app schema declares 25. They share 24 table names. The backend alone declares `chatMessages` and `chatBulkSnapshots`; the app alone declares `mediaUploads`.
3. `app/db/supabase-schema.sql` and the checked-in Drizzle snapshot represent the app's 25-table set, not the backend's 26-table set. The SQL schema contains no `chat_messages` or `chat_bulk_snapshots` table.
4. Several shared table definitions disagree on columns and constraints: users, devotionals, communities, groups and attendance records.
5. The migration journal records one `0000` entry, but the migration directory contains `0001`, `0002` and `0003` SQL files and no matching `0000` SQL file. The three SQL files are not represented in the journal shown in this branch.
6. The Supabase SQL file enables RLS on all 25 declared tables. Seven of those tables have no explicit policy in that file. RLS enablement alone does not demonstrate the required guest, tenant, teacher, admin or service access behavior.
7. There is no dedicated outbox, durable job, retry, or dead-letter table in either Drizzle schema. Existing process-local timers and inline delivery are not a durable queue.
8. Both runtime database selectors prefer Neon and fall back to Supabase Postgres. That fallback does not establish which database is authoritative and can change the database used by an API process when configuration differs.
9. There are multiple seed entrypoints with different conflict behavior. Some update existing reference rows; one community seed inserts synthetic sample identities and community records. None was executed.

**Conclusion:** a microkernel data layer cannot safely be implemented against the current repository schemas as though they describe one database contract. First settle the canonical data authority, reconcile the schema set and migration baseline, and verify the actual newly connected Supabase project and Neon database without writing to either.

## 3. Schema parity

### 3.1 Table-set comparison

| Schema source | Declared tables | Distinctive scope |
|---|---:|---|
| `backend/src/database/schema.ts` | 26 | Includes chat messages and chat archive snapshots |
| `app/db/schema.ts` | 25 | Includes media uploads |
| `app/db/supabase-schema.sql` | 25 | Matches the app-side table set |
| `app/db/migrations/meta/0000_snapshot.json` | 25 | Snapshot table set matches the app-side table set |

The 24 common table names cover identity profiles, Bible books and verses, hymns, devotionals, Telegram messages, user favorites and reading progress, communities, community memberships, groups, group memberships, reading logs, announcements and reads, reading plans and assignments, assignment submissions, reflections, attendance sessions and records, push tokens, notifications and audit logs.

The two non-overlapping parts are not interchangeable:

- Backend-only: `chat_messages`, `chat_bulk_snapshots`. The NestJS community and archive services actively query these tables. The backend schema describes chat archive snapshots as secondary Supabase-project cold storage, but the checked-in Supabase SQL has no definitions for either table.
- App-only: `media_uploads`. The app schema and Supabase SQL define it, and app API query code uses it. The backend schema has no corresponding table.

This is not merely a naming discrepancy. Deploying an API path against a database that only has the other schema set can produce missing-table or missing-column failures. Which features are active in the current database remains unverified.

### 3.2 Shared-table field and constraint drift

| Table | Backend schema | App schema / checked-in SQL | Impact to resolve |
|---|---|---|---|
| `users` | Includes `phone` and `whatsapp_number` | Those fields are absent | Decide whether contact fields are supported profile data and where they are stored |
| `devotionals` | Does not declare `topic`, `declaration_of_faith`, `daily_capsule`, `brothers_keeper`, `daily_bible_reading`, `other_info` or `media_url` | App/SQL declare those fields | Backend writes/reads may not represent the structured devotional model used by the app |
| `devotionals` | No unique index for `telegram_message_id` | App schema declares `uq_devotional_telegram_message` | Ingestion idempotency differs by runtime/schema |
| `telegram_messages` | No unique index for `(message_id, chat_id)` | App schema declares `uq_telegram_message_chat` | Concurrent webhook deduplication is not represented consistently |
| `communities` | Includes `approved_by` | App/SQL omit it | Community approval audit shape is inconsistent |
| `groups` | Includes `only_admins_can_post` | App/SQL omit it | Chat/posting behavior has no matching app/SQL column in this branch |
| `attendance_records` | Allows null `user_id`; includes `guest_name`, `guest_phone`, `is_guest`; no session/user unique index | App/SQL require `user_id`; app/SQL define uniqueness on `(session_id, user_id)` | Backend describes guest attendance; the app/SQL contract cannot represent it as written |
| `attendance_records` | Ordinary index on session id and user id | App/SQL unique session/user key | Duplicate attendance semantics differ |

These differences must be reconciled against real rows and product behavior. Do not resolve them by dropping fields, making values nullable, inventing defaults, or applying a schema push.

## 4. Candidate domain ownership matrix

The feature owner below is a proposed code boundary based on current imports and service usage. It is not evidence that the corresponding database is canonical.

| Domain / proposed plugin | Tables | Current source evidence | Authority status |
|---|---|---|---|
| Identity and profile | Supabase Auth identity; `users` application profile | Auth guards and Hono profile queries create/read profile rows; profile row id references Auth user id in SQL | Auth provider is the identity authority in source. Profile/role writer and database authority still need approval |
| Bible reference content | `bible_books`, `bible_verses` | NestJS Bible service; app Bible router/data service; app and backend seed scripts | Existing Bible content must be preserved. Live source-of-truth and seed provenance are unverified |
| Hymnal reference content | `hymns` | NestJS Hymns service; app hymns router; both seed paths | Existing hymns must be preserved. Live source-of-truth and seed provenance are unverified |
| Devotional publishing | `devotionals` | NestJS Devotionals service; Hono devotional router/query; editorial admin UI | One authoritative editorial write path is required; current runtime duplication must be resolved |
| Telegram ingestion | `telegram_messages` plus linked `devotionals` | NestJS Telegram service/controller; Hono Telegram router/parser | Raw inbound source record and devotional draft need one durable, idempotent writer |
| Personal library/progress | `user_favorites`, `user_reading_progress` | NestJS Favorites service; app query/router and UI use | User-scoped write ownership; guest reads must not imply access to personal rows |
| Community tenancy | `communities`, `community_members` | NestJS Community service/controller; Hono community routes and RBAC | Community owner/admin writes must be scoped to the specific community |
| Sunday School / discipleship | `groups`, `group_members`, `reading_logs`, `reading_plans`, `reading_assignments`, `assignment_submissions`, `reflections`, `attendance_sessions`, `attendance_records` | NestJS Community service; Hono community/teacher-assignment routes | Teacher writes/reads must be limited to assigned active groups and enrolled students |
| Group communications | `announcements`, `announcement_reads`, `chat_messages` | NestJS Community service and ChatArchiveService; app community APIs/UI | Chat table exists only in backend schema in this branch; visibility and retention rules need explicit ownership |
| Chat archive | `chat_bulk_snapshots` | NestJS ChatArchiveService; backend schema documents secondary cold storage | Storage/database target and recovery policy are unverified |
| Media | `media_uploads` | App media query/router; app schema and Supabase SQL | App-side table only; backend parity and actual storage provider usage require verification |
| Delivery | `push_tokens`, `notifications` | NestJS Community service writes notifications and sends push; app schemas include both | In-app notifications should remain product data; push delivery should become an asynchronous projection |
| Audit | `audit_logs` | NestJS Community service and Hono role-management path write audit data | Server-authored, append-oriented records; retention/access policy still needs review |
| Platform infrastructure | No current outbox/job/dead-letter table found | NestJS task timers, sync service, inline Telegram/push work | Proposed kernel-owned queue/event ports; no durable queue schema is currently established |

### 4.1 Proposed ownership rules

- **Auth identity:** Supabase Auth owns authentication identity and sessions. The application profile is a separate domain record; its role is server-controlled and must not be a client-editable profile field.
- **Bible and hymnal content:** preserve the existing corpus. Treat it as controlled reference data with a known provenance and a one-way import/update process only after the current dataset is verified.
- **Devotional content:** the editorial publishing use case owns the canonical row. Telegram is a source/ingestion adapter, not a second editorial authority. Keep inbound Telegram message identity and devotional identity separate.
- **Community and Sunday School data:** use a tenant-scoped repository boundary. A community/group id supplied by a client is a selector, not proof of authority.
- **Personal data:** favorites, progress and personal reading activity are owned by the authenticated user, subject to approved export/deletion rules.
- **Notifications and push:** the in-app notification row is authoritative product state. Push/email/web delivery is retryable downstream work.
- **Audit:** write audit intent in the same transaction as the privileged business action where the database can support it.
- **Replicas:** secondary databases and realtime tables are projections with explicit source, direction, freshness and reconciliation rules. They must not become competing writers.

## 5. Database selection and synchronization

### Observed connection behavior

- NestJS `backend/src/database/database.service.ts` initializes Neon and Supabase Postgres clients separately. `getDb()` returns Neon when present, otherwise Supabase.
- Hono `app/api/lib/db.ts` independently implements the same Neon-first, Supabase-fallback selection.
- `app/drizzle.config.ts` can select Supabase or Neon with `DRIZZLE_DB_TARGET`; if unset it prefers `NEON_DATABASE_URL`, then `DATABASE_URL`.
- The two runtime selectors are separate connection pools and can be configured differently.

A fallback selector is an availability mechanism, not a data-authority policy. It must not silently cause the same write use case to target different databases in different deployments.

### Observed synchronization scope

The app Hono sync configuration covers five table groups:
- `users`: Supabase → Neon.
- `devotionals`: bidirectional.
- `communities`: bidirectional.
- `bible_books`: Supabase → Neon.
- `hymns`: Supabase → Neon.

The NestJS sync service has its own table list and handling. The source audit records differences in direction, pagination, conflicts and user-role writes. These implementations are not a safe common ownership contract.

**Target:** remove general-purpose bidirectional table synchronization. Define one canonical writer per domain, then use explicit one-way projections with versioning, idempotency, retry, tombstones/deletion handling and reconciliation metrics.

No sync operation was executed.

## 6. Seed and migration governance

### Seed entrypoints observed

| Entrypoint | Data scope | Conflict behavior / risk |
|---|---|---|
| Root `db:seed` → `backend/src/database/seed.ts` | Canonical Bible book list, hymn records and devotional seed data | Uses `onConflictDoUpdate` for Bible books and hymns; can overwrite existing rows |
| `app/db:seed` → `app/db/seed.ts` | Bible books, Bible verses and hymns from checked-in JSON/JSONL data | Books/verses use `onConflictDoNothing`; hymns are selected and then updated or inserted |
| `app/db/seed-community.ts` | Synthetic user, Love Fellowship community, sample Sunday School/groups and related rows | Inserts fixed sample identities and records when missing; not a production content seed |

The backend seed selects `NEON_DATABASE_URL`, then `DATABASE_URL`, then a local fallback URL. The app seed calls the app database selector, which is Neon-first. Running a seed without first proving the target database and intended dataset could write to the wrong store or change existing content.

**Guardrail:** do not execute any seed path during architecture work. Preserve the currently existing Bible and hymnal corpus. Separate immutable reference imports from application demo fixtures and real editorial/community data before future seed tooling is approved.

### Migration history observed

- Drizzle is configured under `app/drizzle.config.ts`, with schema `app/db/schema.ts` and output `app/db/migrations`.
- The checked-in journal contains a single entry with index `0` and tag `0000_magical_stepford_cuckoos`.
- The migration directory shown in this branch contains `0001_add_devotional_fields.sql`, `0002_unique_telegram_message_identity.sql`, and `0003_devotional_realtime_rls.sql`, but no matching `0000_magical_stepford_cuckoos.sql` file. The journal does not list the three visible SQL files.
- `0002` includes data consolidation and deletion of duplicate Telegram rows before creating unique indexes. Its comment asks that it be run against both Neon and any mirrored Supabase database.
- `0003` is Supabase Realtime-specific and documents an additional dashboard setting for private channels.

This is a migration-history inconsistency and a safety blocker. Do not run `drizzle-kit migrate`, `db:push`, or any standalone SQL migration until the intended baseline and the state of each live database have been inspected. Do not assume the visible SQL files have been applied.

## 7. RLS and tenant-boundary observations

### RLS coverage in checked-in Supabase SQL

The SQL file enables RLS on all 25 tables it declares and contains 30 policy declarations. Seven RLS-enabled tables have no explicit policy in that file:

- `telegram_messages`
- `reading_assignments`
- `assignment_submissions`
- `attendance_sessions`
- `attendance_records`
- `push_tokens`
- `notifications`

For Supabase roles subject to RLS, an enabled table with no matching policy is not automatically public; access is normally denied unless another applicable policy/grant or privileged server path changes the outcome. Verify access separately for `anon`, `authenticated`, the server connection role and the service role. Do not infer behavior for a direct PostgreSQL connection solely from the SQL policy file.

The `users` table has a self-row update policy using `auth.uid() = id`. That row predicate is not, by itself, a column-level rule. The checked-in SQL does not document a column-level restriction for `role`; verify table/column grants and prove that a user cannot change their own platform role through direct PostgREST or any client-accessible API. This is a verification requirement, not a claim that an exploit has been demonstrated.

### Tenant integrity

Several child records carry both a group identifier and a community identifier, or both a session/assignment identifier and a group identifier. The inspected declarations use individual foreign keys for these values; they do not show composite constraints that prove the identifiers belong to the same tenant/group. Examples include announcements, assignment submissions, attendance records, reading plans and notifications.

The target design must enforce resource ownership in server-side domain use cases and transactions. Add database constraints only after current data has been checked and the intended relationships approved. Tests must attempt cross-community and cross-group identifier substitution, not just role checks.

### Deletion and retention

The schema uses cascading foreign keys for many user-owned records and for group/community children. Some actor references use `ON DELETE SET NULL`, such as creator/approver or audit actor references. The implications are significant:

- Deleting an auth identity can cascade to its `public.users` profile and user-linked activity.
- Deleting a community or group can cascade to memberships, assignments, attendance, announcements, reflections and notifications.
- Audit actor references can remain with a null actor, depending on the path.

Use explicit account deactivation, anonymization, export and deletion policies. Community/group status fields already include archive-like states in portions of the schema; prefer approved archival/retention workflows over destructive deletes when history is required. Do not alter these behaviors until product and legal retention rules are approved.

## 8. Missing durable queue persistence

Neither Drizzle schema declares an outbox, job, retry, lease/lock or dead-letter table. The repository instead contains process-local NestJS timers and inline Telegram/push work. That is insufficient as a durable background-work contract for horizontally scaled or serverless execution.

**Target:** add framework-neutral kernel ports for:
- transactional outbox append;
- queue publication and idempotency key;
- worker claim/lease and bounded retry;
- dead-letter/manual replay;
- scheduled-job registration;
- job visibility, metrics and tracing.

A PostgreSQL outbox is a candidate because PostgreSQL is already present, but the database authority and transaction boundary must be approved first. No queue vendor or schema is selected here.

## 9. Plugin and kernel data boundaries

A proposed modular-monolith layout based on the observed feature surface:

| Module/plugin | Owns business rules for | Must not own |
|---|---|---|
| Identity & access | Profile lifecycle, sessions, permission decisions, role assignment use cases | Arbitrary user-table updates from feature plugins |
| Bible | Bible catalogue, verse search, translation/reference read models | Auth roles or community membership |
| Hymns | Hymn catalogue and public reading | User identity |
| Devotional | Draft, edit, publish, unpublish, public visibility | Telegram transport parsing |
| Telegram adapter | Webhook verification, payload normalization, inbound dedupe | Editorial publish decision |
| Personal library | Favorites and user reading progress | Community administration |
| Community | Tenant lifecycle, membership, community owner scope | Cross-tenant unrestricted data access |
| Sunday School | Group membership, teacher assignments, lessons/plans, submissions, reflections and attendance | Global role promotion |
| Messaging & media | Chat, archive, media metadata and storage adapter | Auth provider internals |
| Notifications | In-app notification records and dispatch orchestration | Owning the business action that caused a notification |
| Audit | Append-only audit use case and read policy | Mutating the event actor or payload after write |
| Sync/projection adapter | One-way copies and reconciliation | Owning source-domain business decisions |

Kernel owns only cross-cutting ports and lifecycle: request context, plugin registration, authorization interface, transaction/repository interfaces, outbox/event interface, configuration, telemetry and health checks. Feature plugins own their use cases and domain policies. No plugin should receive a raw unrestricted database connection or an all-purpose sync method.

## 10. Blocking owner decisions

Do not generate DDL or change a runtime module until these are settled:

1. **Canonical application database:** is Neon still the authoritative application-data store, is the newly connected Supabase Postgres now authoritative, or is there a different split by domain? Confirm the actual project identifiers read-only before proceeding.
2. **Schema feature set:** are chat messages and cold-storage snapshots required active features, and is media uploads required? Approve the single table set.
3. **Profile fields:** retain or retire phone and WhatsApp fields; confirm whether role changes are only via the privileged role-assignment use case.
4. **Devotional fields:** confirm all structured devotional/media fields remain supported and which API runtime owns them.
5. **Community/group fields:** confirm community approval actor and the `only_admins_can_post` control.
6. **Guest attendance:** can a teacher record a non-account visitor? If so, approve the guest identity/contact model and uniqueness rule; if not, explicitly retire the backend-only guest fields.
7. **Telegram uniqueness:** confirm the idempotency identity is `(chat_id, message_id)`, and confirm the data-retention/duplicate-resolution rule before any migration.
8. **Migration history:** approve one canonical migration runner and baseline procedure for each authoritative database.
9. **RLS and client access:** approve the public/anonymous/authenticated/server role matrix, including profile role-field protection and the seven tables without explicit policies.
10. **Deletion and archival:** approve account deletion, tenant archival, chat retention and audit retention semantics.

## 11. Acceptance criteria before data-layer implementation

- One canonical schema definition or a generated, CI-enforced parity contract.
- Every table has one named owning plugin, authoritative database, writer, read paths, retention rule and access matrix.
- Migration history has a valid baseline and every deployed schema change is accounted for.
- Database identity and current schema are verified on the newly connected Supabase project and Neon using read-only inspection.
- Seed scripts are classified into reference-data import, fixture generation and production content; each has an explicit target and dry-run.
- All tenant child relationships have application and database integrity tests.
- Guest reading is verified without exposing unpublished devotional drafts or personal/community records.
- Role self-escalation, cross-tenant ID substitution, unauthorised teacher access and direct database access are tested.
- Queue/outbox behavior is durable, idempotent, observable and safe under duplicate delivery.
- No schema/seed/sync operation occurs without a reviewed plan, recoverable backup and explicit owner approval.

**No migration, seed, synchronization, RLS change, database mutation or runtime implementation was performed as part of this audit.**
