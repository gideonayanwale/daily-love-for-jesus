# Microkernel Architecture and Migration Plan

## Goal

Refactor Daily Love for Jesus into a modular monolith with a small, stable application kernel and independently registered feature plugins. The first milestone is architectural separation and testable contracts, not a risky big-bang rewrite or a second production deployment.

## Current repository inventory

The repository currently contains several overlapping execution paths:

- app/: Vite/React web client, Hono API runtime, tRPC routers, Drizzle schema, migrations and content seeders.
- backend/: NestJS API runtime, controllers/modules, a second tRPC integration, database service and a second sync implementation.
- mobile/: mobile client and its own Supabase/Bible integrations.
- app/api/lib/dbSync.ts and backend/src/modules/sync/sync.service.ts: duplicate database synchronization implementations.
- app/db/seed.ts and backend/src/database/seed.ts: separate seed implementations with different content coverage.
- Root vercel.json routes API traffic to the NestJS service, while the app package also contains a Hono API and a separate Vercel configuration.

This duplication is a major source of drift. The migration should converge on one API kernel and one set of plugin contracts, while keeping web and mobile as separate clients.

## Target repository layout

    apps/
      web/                 # React/Vite client
      mobile/              # mobile client
      api/                 # the single deployable API host
    packages/
      kernel/              # plugin registry, lifecycle, request context, event bus
      plugin-contracts/    # versioned public plugin interfaces and shared DTOs
      adapters/
        neon/              # canonical application-data persistence
        supabase-auth/     # Supabase Auth/JWT identity adapter
        supabase-realtime/ # optional realtime broadcast adapter
        storage/           # media/storage adapter
      plugins/
        bible/
        hymns/
        devotionals/
        telegram/
        communities/
        sunday-school/
        notifications/
        favorites/
        media/
        analytics/
        ai/

This is the intended destination. Do not move all existing folders in one commit. Introduce the new packages alongside the existing code, migrate one feature at a time, and keep compatibility adapters until callers have moved.

## Kernel responsibilities

The kernel owns only cross-cutting capabilities:

1. Plugin discovery, dependency ordering, registration and lifecycle.
2. Typed request context: request ID, authenticated principal, tenant/community scope, locale and timezone.
3. Authentication and authorization interfaces; plugins request capabilities rather than reading tokens or role tables themselves.
4. Event bus with typed domain events and retry/dead-letter semantics.
5. Job registry for scheduled and recurring work.
6. Configuration validation, health/readiness checks and structured observability.
7. Migration and data-access ports; no feature plugin receives raw database credentials.

The kernel must not contain Bible, devotional, community or Sunday-school business rules.

## Plugin contract

Each plugin declares a stable ID, version, dependencies, capabilities, routes, event handlers, scheduled jobs and migrations. A plugin registers through a typed context supplied by the kernel.

Illustrative contract:

    export interface AppPlugin {
      id: string;
      version: string;
      dependsOn?: string[];
      register(context: PluginContext): Promise<void> | void;
      start?(context: PluginContext): Promise<void> | void;
      stop?(context: PluginContext): Promise<void> | void;
    }

    export interface PluginContext {
      routes: RouteRegistry;
      events: EventBus;
      jobs: JobRegistry;
      auth: AuthPort;
      permissions: PermissionPort;
      repositories: RepositoryPorts;
      config: ConfigPort;
      logger: LoggerPort;
    }

The real implementation must use the repository's actual framework types and avoid the explicit-any escape hatch. Plugin contracts should be framework-neutral; the API host adapts them to NestJS/Hono only during the transition.

## Data ownership and synchronization rules

The audit found the following production data distribution:

- Neon DAILY DEVOTION: 66 Bible books, 31,100 verses, 101 hymns; no application user profiles or community activity rows.
- Supabase dailyloveforjesus: 3 Auth users and 3 matching public.users profiles; Bible, hymnal, devotional and community content tables are empty.

Proposed ownership model:

- Supabase Auth is authoritative for credentials, login identities, sessions and identity verification.
- Neon is authoritative for application profiles/roles, Bible and hymnal catalogues, devotionals, communities, Sunday-school groups, reading progress, attendance and application activity.
- If Supabase needs a profile projection for Realtime or Data API use, sync only the explicitly approved profile fields. Never copy password hashes, refresh tokens or auth sessions.
- Do not use unrestricted bidirectional table replication. Each table must have one owner, a declared direction, a stable conflict key, a version/timestamp strategy and deletion semantics.
- Bible and hymnal data already exist in Neon. Do not reseed or overwrite those production tables as part of the migration.

A current sync engine exists, but its table directions and conflict handling need redesign before it is scheduled. The sync route is not a cron job. The user-profile helper is not wired into the current auth context, and the current full-sync endpoint's admin check depends on a profile lookup in the Neon database it is meant to backfill.

## Scheduled synchronization design — pending product decision

Do not enable a scheduled full-database mirror yet. A safe scheduler should:

- Run a small idempotent reconciliation task, not copy every table in both directions.
- Store an IANA timezone per user if execution is required at each user's local noon.
- Claim each user's daily run using a unique key such as (user_id, job_name, local_date) to prevent duplicate executions.
- Use bounded batches, retries, per-user status and audit logs.
- Sync only the data domains explicitly approved by the product owner.
- Keep the sync endpoint private and authenticate scheduled invocations with a dedicated secret or platform identity.

## Security and tenancy requirements

- Every plugin must declare the permissions it requires.
- Community and Sunday-school queries must scope by tenant/community and verify membership/teacher relationships on the server.
- Never trust client-supplied roles, community IDs or user IDs for authorization.
- Keep service-role keys inside server-side adapters only.
- Supabase RLS protects Supabase tables; it does not protect Neon. The audit found RLS disabled on all 25 Neon public tables, so Neon access currently relies on server-side authorization and database credentials. This needs a deliberate DB-role/RLS strategy rather than blindly copying Supabase policies.
- Plugin migrations must be reviewed and applied per database owner; avoid ad-hoc production schema changes.

## Migration sequence

### Phase 0 — Stabilize and baseline
- Preserve the current production databases and existing Bible/hymnal data.
- Repair CI lint, dependency audit and missing backend/mobile test gates.
- Add DB integrity tests and a safe, idempotent seed strategy.
- Record current API routes, auth behavior and role/tenant policies.

### Phase 1 — Contracts
- Add plugin-contracts with typed plugin, event, job, permission and repository interfaces.
- Add contract tests and API compatibility tests.
- Do not change runtime routing yet.

### Phase 2 — Kernel
- Implement plugin registry, dependency validation, lifecycle and request context.
- Add a single API host and register one pilot plugin.
- Keep the old API paths as adapters until client migration is verified.

### Phase 3 — Pilot plugins
- Migrate Bible and Hymns first because their data is stable and already seeded in Neon.
- Then migrate Devotionals and Telegram.
- Then migrate Communities and Sunday School, including teacher/student scope tests.
- Migrate notifications, favorites, media and analytics last.

### Phase 4 — Consolidation
- Move all web/mobile calls to the single API contract.
- Retire duplicate Hono/Nest routes and duplicate sync/seed implementations only after route-level parity tests pass.
- Enable the approved scheduled reconciliation job after dry-run and idempotency tests.

### Phase 5 — Release
- Require lint, typecheck, unit tests, integration tests, DB migration tests, security scan, production build, Docker build and preview smoke tests.
- Promote only from a reviewed pull request with a green pipeline.
- Keep a rollback plan for API and schema changes.

## Acceptance criteria

- One authoritative API host and one versioned plugin contract.
- Every plugin can be registered, health-checked and tested independently.
- No cross-plugin imports of implementation internals.
- No production data is copied, deleted or overwritten by an unapproved sync.
- Auth signup → profile creation → dashboard route works end-to-end.
- Bible and hymns load from Neon without reseeding or duplication.
- Community and Sunday-school authorization tests prove tenant isolation.
- All required CI jobs complete successfully before pull request approval.
