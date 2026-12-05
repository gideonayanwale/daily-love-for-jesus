# Module Dependency and Kernel Boundary Audit

**Branch inspected:** `refactor/microkernel-core-and-plugins`  
**Status:** Source-backed architecture audit; documentation only  
**Runtime changes:** None  
**Test/build execution:** Not performed in this audit

## 1. Purpose and evidence limits

This document compares the proposed microkernel/plugin design with the actual source structure in the NestJS backend, Hono API and React client.

It records code dependencies that are visible in the inspected branch. It does not claim that the app is currently deployed with both API runtimes active, that every source module is reachable, or that the code has passed runtime tests. Production route reachability remains a separate deployment verification item.

## 2. Main finding

The repository currently has **feature modules and routers, but no framework-neutral microkernel plugin registry**.

- NestJS uses static module composition in `backend/src/app.module.ts`.
- Hono uses static router composition in `app/api/router.ts` and route mounting in `app/api/boot.ts`.
- The two runtime trees contain overlapping content, identity, devotional, Telegram, favorites and community operations.
- Both runtimes have direct Drizzle schema and connection dependencies.
- The React client imports a separately hand-authored tRPC type router from `app/src/types/trpc-router.ts`, rather than importing a type generated from the real Hono router or NestJS router.

The current structure should therefore be described as a multi-runtime modular application with partial feature grouping, not an implemented microkernel architecture.

## 3. Observed runtime composition

### 3.1 NestJS composition

`backend/src/app.module.ts` statically imports:

- Common and database infrastructure.
- Auth, Bible, Hymns, Devotionals, Telegram, Favorites and Community.
- Sync, tRPC, Tasks and AI.

It mounts the NestJS tRPC middleware at `/api/trpc`.

Infrastructure modules are global:
- `DatabaseModule` is marked `@Global()` and exports `DatabaseService`.
- `CommonModule` is marked `@Global()` and exports Reflector, SupabaseAuthGuard and RolesGuard.

Feature modules generally provide a controller and service. Several list imports for guards or DatabaseModule even though the services resolve shared dependencies from the global module. This is NestJS dependency injection, not a framework-neutral plugin lifecycle.

### 3.2 Hono composition

`app/api/boot.ts` creates the Hono app and directly mounts:
- A Telegram webhook handler at `/api/telegram/webhook`.
- Community REST routes at `/api`.
- Sync routes at `/api/sync`.
- Hono tRPC fetch adapter at `/api/trpc/*`.
- A catch-all API 404 handler.

The boot file itself imports database/schema helpers, Telegram persistence, devotional parsing, analytics rate-limiting and sync-related helpers. Some feature orchestration is therefore still located in the HTTP bootstrap layer.

`app/api/router.ts` separately composes tRPC namespaces:
- auth
- bible
- hymns
- devotional
- telegram
- favorite
- community
- media
- teacherAssignment
- anonymousLog

This router is a different runtime composition from the NestJS tRPC router.

### 3.3 Client contract duplication

`app/src/providers/trpc.tsx` configures the browser tRPC client and imports `AppRouter` from `app/src/types/trpc-router.ts`.

The latter is a manually declared `initTRPC` router with placeholder implementations and broad `any` return types. It includes procedures such as `promoteToElevatedAdmin`, media upload/archive, teacher assignment and devotional operations. It is not imported from the actual Hono router or NestJS router, and it is not a generated contract in the inspected source.

There are therefore at least three router/type definitions to keep in alignment:
1. NestJS `backend/src/modules/trpc/trpc.router.ts`.
2. Hono `app/api/router.ts` and its child routers.
3. The hand-authored client type in `app/src/types/trpc-router.ts`.

This is a contract-drift risk. The architecture should establish one canonical API contract source and generate or derive client types from it. Do not hand-maintain a fourth schema during migration.

## 4. Current dependency and coupling map

| Source area | Direct dependencies observed | Boundary issue |
|---|---|---|
| AuthService | DatabaseService, Drizzle schema, ConfigService | Profile persistence and identity-provider/session concerns are in one service |
| BibleService | DatabaseService, Bible schema, Drizzle query helpers, external Bolls.life HTTP fetch, in-process chapter cache | Catalogue persistence, external translation provider and cache are coupled |
| HymnsService | DatabaseService, Drizzle schema/query helpers | Direct database adapter dependency |
| DevotionalsService | DatabaseService, Drizzle schema/query helpers | Editorial use cases are coupled to Drizzle |
| FavoritesService | DatabaseService, favorites schema/query helpers | Personal library use case has direct persistence dependency |
| TelegramService | DatabaseService, Telegram + devotional schemas, ConfigService, direct Supabase Realtime HTTP broadcast | Telegram ingestion writes devotional records directly and sends realtime itself |
| CommunityService | DatabaseService, broad community/group/user/attendance/notification/chat schema set, ConfigService, direct Expo Push HTTP | A large service owns multiple business contexts and delivery integration |
| ChatArchiveService | DatabaseService, chat schemas, Supabase SDK, storage configuration, crypto | Archive policy, data access and object storage are coupled |
| SyncService | DatabaseService, several domain tables, direct Neon/Supabase dual writes | Replication is implemented as a broad application service |
| AiService | ConfigService, direct provider HTTP calls | AI use cases and provider protocols are coupled |
| TasksService | DevotionalsService, TelegramService, SyncService, process-local timers | Schedules and job execution are tied to the Nest application process |
| NestJS TrpcService/router | Express adapter, Supabase SDK, DatabaseService, all feature services, Drizzle schema, cookie and request objects | Transport context, data queries and feature orchestration are mixed in the API layer |
| Hono boot/router and child routers | Hono/tRPC, Drizzle query functions, schemas, Telegram parser, devotional broadcaster, external adapters | HTTP bootstrap and routers still coordinate domain workflows directly |

### Key cross-domain examples

**Telegram → Devotional:** NestJS TelegramService persists Telegram messages and creates devotional rows; Hono Telegram route/router also imports the devotional parser and creates devotional content. The transport adapter should validate/normalize/deduplicate an inbound message and call a Devotional application use case. It should not own the editorial aggregate or bypass publication policy.

**Community → Sunday School → Notifications → Push:** NestJS CommunityService handles community operations, teacher/group membership, reading logs, assignments, attendance, announcements, audit activity, chat and push notifications. It also calls the Expo push endpoint directly. These are separable use cases with shared tenant/member policies, not one undifferentiated domain service.

**Community → Chat archive → Storage:** ChatArchiveService reads chat rows, constructs snapshots, writes archive objects using Supabase Storage and inserts snapshot metadata. The archive feature should depend on ChatRepository and ObjectStorage ports, not instantiate a vendor client within the feature service.

**API router → Domain persistence:** NestJS tRPC router and Hono child routers import Drizzle schema and sometimes perform database operations directly. The API layer should validate transport input, resolve a principal, invoke an application use case and map its result to the transport response.

## 5. Proposed plugin boundaries and ownership

These are proposed boundaries based on observed source usage and the earlier product rules. They do not authorize changing existing behavior.

| Proposed plugin / module | Owns use cases | Depends on ports | Must not directly do |
|---|---|---|---|
| Identity & Profile | Profile provisioning/update, session lifecycle integration, principal resolution | IdentityProvider, ProfileRepository, Clock, Audit | Treat profile update as permission to change role |
| Platform Administration | Platform role appointment, privileged platform administration | Authorization, UserRepository, Audit, Transaction | Modify arbitrary feature rows without feature use case |
| Bible | Public catalogue/verse reads, search, translation selection | BibleRepository, TranslationProvider, Cache | Parse auth tokens or manage community memberships |
| Hymns | Public hymn listing/detail/search/category | HymnRepository | Access user or community data |
| Devotional | Draft/edit/publish/unpublish/read visibility, editorial history | DevotionalRepository, Authorization, Transaction, EventPublisher | Depend on Telegram webhook SDK/HTTP payload |
| Telegram Adapter | Webhook validation, payload normalization, inbound dedupe and processing request | TelegramProvider, InboundMessageRepository, Job/Outbox, DevotionalUseCase | Directly insert/publish devotional content |
| Personal Library | Favorites and personal reading progress | FavoritesRepository, ProgressRepository, Principal | Accept a client-supplied owner user ID |
| Community | Community lifecycle, member and owner administration, tenant settings | CommunityRepository, MembershipRepository, Authorization, Audit | Access another community based only on a supplied ID |
| Sunday School | Groups, teacher assignments, enrollment, attendance, plans, submissions, reflections | GroupRepository, MembershipRepository, StudentRepository, Transaction, Authorization | Treat platform admin as a teacher in every group by implication |
| Messaging | Chat messages, moderation, channel membership and retention | ChatRepository, Authorization, Clock, EventPublisher | Decide community tenancy or identity-provider roles |
| Media & Archive | Media metadata, uploads, archive snapshots and restore | MediaRepository, ObjectStorage, Authorization, JobQueue | Instantiate Cloudinary/Supabase clients inside domain rules |
| Notifications | In-app notification state, preferences and delivery request orchestration | NotificationRepository, Outbox, Push/Email/WebPush providers | Own the authorization or business action that triggers the notice |
| AI | Passage explanation and sermon-summary use cases, usage policy | AIProvider, UsageQuota, RateLimiter, Cache | Hold database credentials or expose provider key to clients |
| Analytics & Audit | Consent-aware analytics and security audit records | AnalyticsRepository, AuditRepository, Clock, PrivacyPolicy | Conflate guest analytics with security logs |
| Projection / Sync Adapter | One-way projection, reconciliation, replay and lag monitoring | Source repositories, ProjectionWriter, JobQueue | Be a general-purpose bidirectional business writer |

The platform hierarchy remains unchanged: superadmin appoints elevated administrators; elevated admins receive only explicitly approved platform powers; community owners remain within their own community; Sunday School teachers are scoped to assigned groups/students. The final permission matrix remains an approval gate.

## 6. Kernel boundary — target, not current implementation

The kernel should remain smaller than the combined feature set. It should provide stable framework-neutral contracts for:

- Plugin manifest registration, validation and dependency ordering.
- Principal/request context creation and correlation IDs.
- Authentication and authorization ports (not product role assumptions).
- Repository/transaction registry.
- Event/outbox/job ports and scheduler registration.
- Config, secrets reference, clock, IDs and logging.
- Health/readiness and structured error mapping.
- Audit hooks and contract compatibility.

It should not:
- Know Bible, devotional, community or Sunday School business rules.
- Contain vendor SDKs or raw database query code.
- own page routes, UI state, offline cache policy or PWA shell behavior.
- Grant a plugin permissions merely because they are listed in a manifest.
- Allow plugins to import another plugin's private tables/services.

### Proposed dependency direction

```text
Web PWA / Native client
        │
        ▼
Canonical API contract
        │
        ▼
HTTP / RPC adapter
        │
        ▼
Kernel request context + authorization ports
        │
        ▼
Plugin application use cases
        │
        ├── Domain repository ports
        ├── Transaction / outbox / job ports
        └── Provider ports
                 │
                 ▼
          Infrastructure adapters
          (DB, Auth, Telegram, AI,
           storage, push, realtime)
```

The actual framework host may remain NestJS or Hono until ADR-001 is resolved. A plugin must not depend on Nest decorators, Hono context, Express Request/Response or Supabase SDK types in its application/domain contract.

## 7. First migration slices

Do not move every existing service at once. Use compatibility adapters and preserve existing endpoints while a vertical slice is proven.

### Slice 0 — contract and behavior baselines
- Snapshot every public REST and tRPC route, request/response shape and auth policy.
- Add contract tests for guest Bible/hymn/published devotional reads and protected personal data.
- Record current authorization decisions for each role/resource scope.
- Add cross-runtime compatibility tests where overlapping routes exist.

### Slice 1 — low-risk read-only plugin
- Select Bible or Hymns as a read-only pilot only after confirming the canonical route and source database.
- Define framework-neutral query input/output types and a repository port.
- Wrap the existing Drizzle query behind an adapter without changing results.
- Keep old controllers/routers as thin adapters to the same use case.
- Verify type, query and public-access parity before expanding.

### Slice 2 — API contract and request context
- Choose canonical runtime and route ownership.
- Replace hand-maintained client router types with types derived from the actual canonical API contract.
- Keep compatibility aliases until current clients are migrated.
- Unify principal resolution and permission interfaces without changing approved policy outcomes.

### Slice 3 — Devotional and Telegram
- Extract devotional lifecycle use cases first.
- Have Telegram ingestion persist idempotent source messages and enqueue processing.
- Call devotional draft creation through a use case; preserve current unpublished-draft behavior unless owner-approved otherwise.
- Introduce durable outbox/workers only after the authoritative database and transaction boundary are decided.

### Slice 4 — Community and Sunday School
- Split the large CommunityService along community tenancy, group/teacher, attendance/assignment, messaging and notification use cases.
- Centralize tenant/resource policy and add negative tests for cross-community and cross-group IDs.
- Preserve current records and routes during delegation.

### Slice 5 — providers, jobs and duplicate runtime retirement
- Extract AI, translation, object storage, Realtime, push and Telegram provider adapters.
- Move timers/inline side effects to an approved durable worker/scheduler.
- Retire a duplicate API runtime only after deployed route reachability, route parity and consumer migration are proven.

## 8. Guarded implementation rules

- Do not create a plugin registry that executes arbitrary downloaded/user-supplied code. Plugins are statically trusted application modules.
- Do not allow manifests to grant access; permissions are re-evaluated by the authorization port at each use case.
- Do not expose Drizzle builders, Supabase clients, Hono Context, Nest providers or Express objects through plugin contracts.
- Do not make an event consumer a second source of truth.
- Do not enqueue a privileged command directly from public client-controlled payload fields.
- Do not remove an endpoint, data field, public view or admin action until callers, policies and compatibility tests have been mapped.
- Do not choose a broker, cache or new paid provider before workload and hosting evidence exists.

## 9. Verification requirements

Before accepting a plugin boundary:
- Module import/dependency graph tests prohibit access to private feature folders.
- Contract tests cover valid and invalid inputs, principal context, tenant scope and errors.
- Repository tests verify transaction boundaries, uniqueness and owner filters.
- Authorization tests cover anonymous, invalid token, authenticated user, platform roles, community memberships and group assignments.
- Contract tests compare old and new response formats for each migrated endpoint.
- Plugin lifecycle tests cover missing dependency, duplicate ID, dependency cycle, readiness and shutdown.
- Worker tests cover duplicate delivery, retries, timeouts, replay and graceful shutdown.
- Client generation/typecheck proves the PWA consumes the canonical router contract.

**No source implementation, dependency, runtime, route, database, schema, migration, environment or deployment change was made during this audit.**
