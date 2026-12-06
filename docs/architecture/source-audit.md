# Source Audit — API, Authorization, Data and Background Work

**Branch inspected:** `refactor/microkernel-core-and-plugins`  
**Scope:** read-only source inspection of the remote branch  
**Status:** Findings for architecture review; no runtime or database changes made.

## Evidence and limits

Findings below are based on the named source files on the inspected branch. They are not the result of executing the app, querying a live database, inspecting Vercel production settings, or running a penetration test. A source-level risk is not automatically proof of a production exploit.

## 1. Runtime and API route ownership

### Observed files

- Root `vercel.json` declares two services: `app` rooted at `app/` and `backend` rooted at `backend/`. Root rewrites route `/api` and `/api/(.*)` to the NestJS backend service; other paths route to the app service.
- `backend/src/main.ts` creates the NestJS/Express application and exposes a Vercel handler.
- `backend/src/app.module.ts` imports feature modules and mounts NestJS tRPC middleware at `api/trpc`.
- `app/api/index.ts` is a Hono Vercel function entrypoint.
- `app/api/boot.ts` composes Hono, tRPC, community REST and sync routes.
- `app/vercel.json` separately defines an app-level rewrite of `/api/:match*` to `/api`.

### Finding

The repository contains two API runtimes with overlapping route families and business operations. Root Vercel configuration currently points root-level `/api` traffic to NestJS. The app-level Hono API exists and may be relevant to a separate deployment/configuration, but its production reachability under the active Vercel project is not established from repository files alone.

**Decision required:** confirm actual active Vercel project root/configuration and production route map before choosing NestJS or Hono as canonical. Do not remove either path until route parity and deployment reachability are verified.

## 2. Authentication and public request handling

### Observed

- NestJS `SupabaseAuthGuard` accepts bearer tokens and two cookie names, verifies the token using Supabase Auth `getUser`, loads the application user profile, and creates a missing profile with role `user`.
- Existing application roles are loaded from the application profile, not promoted from Supabase user metadata at login.
- NestJS public decorator permits a request with no credential only when a handler is marked public; a supplied invalid credential is rejected.
- Hono tRPC context tracks whether a credential was supplied and distinguishes an invalid supplied credential from a genuinely anonymous request. Public procedures reject invalid supplied credentials.
- Hono REST community helpers require an authenticated user.
- Bible and hymns NestJS GET controllers have no authentication guard and therefore provide public read routes.
- Devotional NestJS GET routes are public; service queries filter to `isPublished = true`.
- Hono devotional public procedures filter list/detail reads to published content.

### Design requirement

Keep guest reading explicit and server-filtered. A public endpoint should have a declared public data contract and must never expose private profile, unpublished content, membership rosters or privileged metadata. Preserve the invalid-token-is-not-anonymous behavior.

## 3. Role and authorization conflicts

### Role vocabularies observed

Platform role strings used in source:
- `user`
- `admin`
- `elevated_admin`
- `superadmin`

Community membership role strings:
- `COMMUNITY_OWNER`
- `COMMUNITY_ADMIN`
- `COMMUNITY_MODERATOR`
- `MEMBER`

Group membership role strings:
- `teacher`
- `assistant_teacher`
- `student`
- `moderator`

### Policy implementations observed

| Source | Policy behavior |
|---|---|
| `backend/src/common/guards/roles.guard.ts` | A declared role list is checked; `admin` and `superadmin` bypass all declared role lists; `elevated_admin` only passes when explicitly included |
| `app/api/middleware.ts` | `adminQuery` and `elevatedAdminQuery` currently have the same allow-list: admin, elevated_admin, superadmin |
| `app/api/middleware.ts` | `strictAdminQuery` allows admin and superadmin; `superAdminQuery` allows only superadmin |
| `app/api/lib/rbac.ts` | `assertGroupRole` requires active group membership and explicitly does not grant platform-role inheritance |
| `backend/src/modules/community/community.service.ts` | Its separate `assertGroupRole` gives admin, elevated_admin and superadmin a global group-role bypass |
| `app/api/lib/rbac.ts` | `assertCommunityAdmin` gives admin, elevated_admin and superadmin global community-admin access; otherwise requires active community owner/admin membership |
| `backend/src/modules/community/community.service.ts` | Contains its own role helper implementation, separate from the Hono RBAC helper |

### Endpoint-level differences

- NestJS devotional creation uses `@Roles('admin', 'elevated_admin')`; the guard's admin/superadmin bypass also lets superadmin pass.
- NestJS Telegram message list/process similarly declares admin and elevated_admin.
- NestJS sync controller declares `@Roles('admin')`; because of the guard bypass, admin and superadmin pass, but elevated_admin does not.
- Hono devotional create/update/delete/publish and Telegram elevated operations use `elevatedAdminQuery`, which currently includes all three privileged platform roles.
- Hono teacher assignment endpoints use `elevatedAdminQuery`; all three privileged platform roles can assign/remove teachers in that router.
- Hono teacher dashboard calls `assertGroupRole`, which requires an active group membership. NestJS community teacher operations use the service-local helper that allows platform-wide bypass.
- Community group detail requires active group membership in Hono. Other group operations may call different helpers.

### Risk

A user's effective permissions can change based on which API implementation handles the request. In particular, the same platform role may have tenant-wide or group-wide reach in one path and no reach in another. The names `adminQuery` and `elevatedAdminQuery` are currently aliases in effect, not distinct permission tiers.

### Required next artifact

Before refactoring, create an endpoint-by-endpoint authorization matrix with:
- API runtime and exact route/procedure.
- Anonymous/authenticated requirement.
- Platform role allow-list.
- Community membership requirement and scope.
- Group membership requirement and scope.
- Resource ownership rule.
- Data visibility.
- Audit requirement.
- Existing tests and missing tests.

The matrix must be reviewed against the owner's existing hierarchy: superadmin appoints elevated administrators; elevated administrators have only their approved platform-management powers; community owners manage only their communities; Sunday School teachers manage only assigned groups/students. Do not infer extra privileges from role names.

## 4. Application role provisioning and profile writes

### Observed

- NestJS auth guard creates missing profiles with `role: 'user'` and does not overwrite existing roles.
- Hono context creates missing profiles with `role: 'user'`.
- Hono `auth.updateProfile` passes the current server-loaded role into its profile upsert.
- Hono `promoteToElevatedAdmin` uses a superadmin-only procedure in the inspected branch version, prevents self-promotion, checks the target role, updates the primary DB and mirrors the role to a secondary DB, and writes an audit log.
- The Hono feature guide in repository search results describes an earlier admin-based promotion flow; the branch's actual router must take precedence over stale prose, and the guide should be reconciled.
- NestJS logout clears local cookie names but does not, by itself, revoke the Supabase session token at the identity provider.

### Design requirement

Role mutation must be a dedicated privileged use case with explicit actor/target rules, atomic audit logging, and a single authoritative write. Profile updates must not accept role fields. Logout/session revocation semantics must be documented accurately.

## 5. Database connection and synchronization

### Observed

- NestJS `DatabaseService.getDb()` chooses Neon when initialized, otherwise Supabase Postgres.
- Hono database helpers independently choose between Neon and Supabase.
- Hono `app/api/lib/dbSync.ts` declares table-level directions. Its full sync treats devotionals and communities as bidirectional, while users and static Bible/hymn data are Supabase-to-Neon. User conflict handling is more restrictive in this implementation.
- NestJS `backend/src/modules/sync/sync.service.ts` has a separate hard-coded table list and runs both directions for all listed tables when direction is `all`. It uses a limited first page of 500 rows per table and performs per-row upserts. Its Neon-to-Supabase user direction can write the full user row, including role fields.
- Hono sync REST endpoints have their own role check (admin/superadmin), separate from NestJS sync controller policy (admin decorator plus NestJS guard bypass behavior).

### Risk

The two sync engines are not equivalent in table coverage, pagination, conflict handling, role preservation, or authorization. The existence of both is not a justification to run either. Do not execute sync, seed, or migration commands while authority and conflict rules are unresolved.

### Required decision

Declare one canonical writer per domain/table. Treat identity provider identity, application profile, platform role, static content, editorial content and community data as distinct ownership concerns. Any secondary copy must be an explicitly one-way projection with a documented lag/reconciliation policy, not an unreviewed bidirectional writer.

## 6. Telegram ingestion and background processing

### Observed

- NestJS Telegram webhook verifies the configured secret token, validates message identifiers/text, checks the configured channel and calls `TelegramService.handleWebhookUpdate`.
- NestJS Telegram service deduplicates on chat/message identity, stores the message, and attempts to create an unpublished devotional draft inline.
- Hono webhook validates payload and secret, checks configured channel and deduplicates, but also contains an inline parse/create path.
- Hono tRPC includes a separate authenticated Telegram ingestion fallback.
- NestJS `TasksService` uses process-local timers for Telegram polling and daily checks.
- Hono `boot.ts` includes a webhook route and polling/processing fallback code.
- NestJS and Hono have separate Telegram service/parser implementations.

### Target flow

One transport-neutral ingestion use case:
1. Validate provider secret and allowed channel.
2. Validate and normalize payload.
3. Atomically deduplicate and persist inbound message plus outbox job.
4. Acknowledge only after durable persistence.
5. Worker parses idempotently and creates a devotional draft.
6. Authorized editorial workflow publishes it.
7. Event consumers handle realtime and notification delivery.

Auto-publication is not inferred. Existing code creates drafts (`isPublished: false`) in the inspected Telegram service; preserve this unless the owner approves a different editorial rule.

## 7. Public AI endpoint and resource controls

### Observed

NestJS `POST /api/ai/explain` is marked public and accepts bounded scripture, verse text and optional context. It calls the AI service. The inspected controller does not show an endpoint-specific rate limit or authenticated usage quota.

### Risk / requirement

Public AI use may create provider cost and abuse exposure. Before production policy is finalized, decide guest allowance, per-IP/session rate limits, per-user quota, provider budget ceilings, abuse monitoring and response caching. This is a policy/operations gap, not a reason to remove the feature.

## 8. Notifications and asynchronous delivery

### Observed

NestJS community service inserts in-app notification rows and sends Expo push requests directly in the request flow. In-app insert errors are caught and logged, while push delivery is attempted separately. There is no durable delivery job abstraction in the inspected code.

### Target requirement

Commit the business action and notification intent atomically (outbox), then deliver push/email/web channels asynchronously with idempotency, retry, provider receipt tracking and dead-letter handling. Preserve in-app notification records as authoritative product data.

## 9. Immediate implementation blockers

1. Confirm active Vercel project configuration and canonical API runtime.
2. Approve domain/table data authority and disable ambiguous dual-writer assumptions.
3. Approve a single platform/community/group permission matrix.
4. Decide public AI quota and abuse controls.
5. Approve Telegram draft/publish workflow (current source draft behavior is the baseline).
6. Choose queue adapter after hosting and database constraints are verified.
7. Define logout/session revocation and account deletion semantics.

## 10. Next safe implementation sequence after approval

1. Add policy tests around current behavior before changing it.
2. Build a central authorization policy port and adapter without changing outcomes.
3. Migrate one endpoint family at a time, comparing old/new authorization decisions.
4. Extract Telegram ingestion into one use case with current draft behavior.
5. Introduce outbox/worker for one notification or Telegram workflow.
6. Consolidate data access only after authority and route deployment are verified.
7. Run integration and end-to-end tests, including guest reads and tenant boundary cases.

No source implementation changes are authorized by this audit document.


## 11. Schema, migration, seed and RLS parity

See [data-ownership-matrix.md](./data-ownership-matrix.md) for the complete table matrix and field-level comparison.

### Observed schema mismatch

- Backend Drizzle schema: 26 tables.
- App Drizzle schema: 25 tables.
- Shared names: 24.
- Backend-only: `chat_messages`, `chat_bulk_snapshots`.
- App-only: `media_uploads`.
- The checked-in Supabase SQL and Drizzle snapshot use the app-side table set.

Shared fields/constraints also diverge: backend-only user phone/WhatsApp fields; app-only structured devotional/media columns and Telegram uniqueness indexes; backend-only community approver and group posting-control fields; and a guest-attendance shape in backend that conflicts with app/SQL non-null user attendance plus uniqueness.

### Migration and seed observations

The Drizzle journal contains one `0000` entry while the directory contains visible `0001`–`0003` SQL files and no matching `0000` SQL. The visible files are not represented in the journal. Migration execution must remain blocked until a valid baseline and deployed migration state are verified.

There are at least three seed paths with different conflict behavior. The backend seed can update existing Bible/hymn rows; the app seed inserts books/verses but updates existing hymns; the community seed creates synthetic user/community/group fixtures. Do not run them against any connected database during this phase.

### RLS and role field verification

The checked-in Supabase SQL enables RLS on 25 tables and declares 30 policies. Seven RLS-enabled tables have no explicit policy in that file: `telegram_messages`, `reading_assignments`, `assignment_submissions`, `attendance_sessions`, `attendance_records`, `push_tokens` and `notifications`.

The `users` self-update policy constrains the row by `auth.uid() = id`, but the SQL file does not specify a column-level restriction for `role`. Verify grants and direct client update behavior with safe test identities before asserting that self-role changes are blocked. No exploit test was run.

### Persistence gap

Neither schema declares an outbox, durable jobs, retry leases or dead-letter persistence. Existing process timers and inline Telegram/push work do not supply that guarantee. See [data-ownership-matrix.md](./data-ownership-matrix.md) for target boundaries and blocking owner decisions.

These findings do not prove the live database matches the checked-in SQL. No database, schema, migration, seed, sync or RLS operation was performed.

## 12. Endpoint-level authorization parity

The detailed permission matrix is documented in [authorization-policy-matrix.md](./authorization-policy-matrix.md).

Additional source confirmations:
- NestJS CommunityController has a controller-level SupabaseAuthGuard. Fine-grained teacher, community leader, platform and archive checks are made inside CommunityService or at selected controller call sites.
- NestJS CommunityService.assertGroupRole grants admin, elevated_admin and superadmin a global bypass by returning a synthetic teacher/active membership, without requiring an active membership in the requested group.
- Hono app/api/lib/rbac.ts assertGroupRole requires an active membership in the exact group and does not inherit platform roles.
- Hono assertCommunityAdmin and assertCanManageGroup helpers do implement scoped community owner/admin checks, but the inspected route families predominantly call assertGroupRole directly. Caller coverage must be verified rather than assuming helper existence means policy enforcement.
- The Hono sync router adminAuth verifies a platform session and accepts admin/superadmin only. This matches the effective NestJS sync route allow-list (admin/superadmin; elevated_admin excluded).
- NestJS elevateUser and Hono promoteToElevatedAdmin differ on who can appoint elevated administrators. Existing product hierarchy states superadmin appoints elevated administrators; the code discrepancy is an explicit migration blocker.
- NestJS user-directory access is restricted by its service helper to elevated_admin/superadmin, while role assignment and other platform operations use separate rules.

Do not infer full authorization from route decorators alone. Verify controller/service/helper checks and the actual row filters together.

## 13. Deployment and API host evidence

- Root vercel.json describes an app Vite service and a NestJS backend service; /api and /api/* rewrite to the NestJS backend.
- app/vercel.json describes an app-root SPA rewrite and an /api function route. app/api/index.ts exports a Hono Vercel handler.
- backend/src/main.ts provides both a Vercel handler and a standalone NestJS/Express bootstrap.
- The root Dockerfile builds the SPA and NestJS backend, then runs the NestJS entrypoint; it does not run the Hono function as a separate service.
- Consequently, /api/trpc may reach different router implementations depending on the deployed Vercel root/project or hosting target. Repository files alone do not establish which topology is live.

See [deployment-topology-audit.md](./deployment-topology-audit.md). Confirm project root, domains, deployment SHA and route responses read-only before selecting a canonical API host. No Vercel settings were inspected or modified.


## 14. Vercel account and production topology verification

Read-only inspection of the connected Vercel account found two projects linked to the repository:
- `daily-love-for-jesus`, attached production domain `daily-love-for-jesus-beryl.vercel.app`.
- `daily-love-for-jesus-c9oyu`, attached production domain `daily-love-for-jesus.vercel.app`.

Both have a READY production deployment from `main` at commit `cc3adeb5b5fe622fa8c3ea8b9c5b456faf3666d4`. Their production build logs show the Vercel multi-service build from repository entrypoint `.`, running two build scopes for `daily-love-backend` and `my-app`. The backend build reports NestJS `src/main.ts` as its root entrypoint. This confirms that the root `vercel.json` service configuration is used for those production deployments and that its `/api` rewrite targets NestJS.

The Hono Vercel entrypoint remains in source, but the inspected production routing configuration does not select it for the root `/api` path. No project setting, alias, domain or environment variable was modified.

For the current branch commit `9b0315f3fb1138a329543e789dae652a76338e21`, one preview (`daily-love-for-jesus-c9oyu`) was READY and the other (`daily-love-for-jesus`) was still BUILDING; both had `target: null`, so neither was a production deployment. The associated GitHub workflow was still in progress, and one Vercel check remained pending.

See [deployment-topology-audit.md](./deployment-topology-audit.md) for project IDs, domains, deployment states and evidence.


## 15. Background work and queue source audit

See [background-work-and-queue-audit.md](./background-work-and-queue-audit.md).

Additional verified source details:
- NestJS Vercel handler calls `await app.init()`; TasksService is part of AppModule, implements OnModuleInit, and starts in-memory timers during app initialization.
- TasksService does not check the serverless runtime before registering its 15-minute Telegram processing interval and daily checks.
- Hono Telegram polling is guarded by `!isServerless` and by the absence of a configured webhook secret.
- Nest Telegram task lists the first 20 unprocessed messages and runs processMessage sequentially, with no row claim/lease or persisted retry state.
- Nest and Hono webhook handlers create unpublished devotional drafts inline; their parser implementations are not equivalent.
- CommunityService attempts to insert in-app notification rows but logs and continues if the insert fails, then calls Expo push directly. It does not persist a delivery job or provider receipt in this method.
- SyncService (Nest) reads at most 500 rows per table and performs sequential upserts. Hono dbSync reads a full table before chunking writes in memory. These are separate copy engines.
- No durable queue/outbox schema was found in the two Drizzle schema definitions.

Potentially duplicated serverless timer execution and incomplete background execution are architectural risks inferred from the source lifecycle; the audit did not run concurrent production instances or prove a live duplicate.


## 16. Public access, visitor telemetry and AI cost exposure

See [public-access-and-abuse-protection-audit.md](./public-access-and-abuse-protection-audit.md).

Source findings:
- Public Bible/hymn read routes exist. Public devotional read queries filter published content.
- Hono publicQuery permits no credential but rejects an invalid supplied credential.
- Hono anonymous telemetry only logs consented anonymous GETs with a UUID-shaped x-anonymous-session header. It HMAC-pseudonymizes the proxy-derived IP with appSecret if available, stores userAgent/path/session metadata and launches the DB insert without awaiting it.
- The analytics rate limiter is in-memory per process, keyed by IP plus path, with a 60-second window and bounded map.
- The visitor-log listing uses strictAdminQuery and is limited to admin/superadmin.
- The NestJS AI explain route is public with input length caps. No endpoint-level quota, rate limiter, usage ledger, provider timeout or budget guard is visible in the inspected controller/service; infrastructure-level WAF/account limits were not checked.
- NestJS/Hono profile update input surfaces accept only name/avatar and preserve the principal's current role.
- Hono role promotion requires superadmin, disallows self-promotion and checks target role; update, audit insert and secondary database mirror are separate writes rather than one transaction/outbox.
- AuthService profile mirroring is asynchronous to the secondary database.

These source findings do not establish live consent configuration, visitor retention or database column grants.

## 17. Frontend API contract, auth and PWA offline audit

See [frontend-contract-and-pwa-offline-audit.md](./frontend-contract-and-pwa-offline-audit.md).

Source findings:
- Web client is Vite + React; TRPCProvider calls /api/trpc and defaults to same-origin unless VITE_API_URL is configured.
- The client uses Supabase Auth PKCE/persisted session, obtains access token for tRPC requests, and uses a 15-second timeout.
- The web client imports a local placeholder AppRouter declaration at app/src/types/trpc-router.ts. The actual NestJS router type is independently declared in backend/src/modules/trpc/trpc.router.ts. These are not a generated/shared contract and contain differences in optional inputs and permissive any shapes.
- useAuth does not block Supabase auth success on application profile loading. It uses a role=user metadata fallback for display, while PrivateRoute surfaces profile errors and AdminRoute requires the authoritative role.
- The client logout hook calls Supabase signOut and clears tRPC query state by invalidation; it does not invoke the NestJS logout mutation.
- app/index.html registers app/public/sw.js and links app/public/manifest.json.
- The service worker caches shell/static assets, uses cache-first for assets and network-first for navigation, and bypasses all /api/* requests. Its activation handler deletes every cache except its own name.
- BibleReader caches verses in IndexedDB via app/src/lib/bibleOffline.ts and falls back to the cached chapter. Other inspected hymn/devotional pages do not have equivalent offline repositories.
- downloadBook uses direct REST /api/bible/verses and stores chapters in IndexedDB. Its response contract and canonical book key require tests.
- No offline mutation queue or private-data service-worker cache is implemented in the inspected path.

The frontend contract and PWA audit documents the target state and acceptance tests.