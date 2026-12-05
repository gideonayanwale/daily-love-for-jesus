# System Context and Module Boundaries

## 1. Current system — observed

The inspected branch contains three client/runtime areas:

| Area | Current implementation | Notes |
|---|---|---|
| Web | React 19, React Router 7, Vite 7 | SPA; public Bible, hymns, devotional and community routes are present; dashboard/settings are route-protected in the client |
| API path A | NestJS 10 + Express | Feature modules, REST controllers, Swagger and tRPC adapter |
| API path B | Hono + fetch adapter | tRPC router, REST routes, webhook handling, Drizzle access |
| Native client | Expo SDK 52 / React Native | Separate native app; shares Supabase client dependency |
| Data access | Drizzle + PostgreSQL driver | Database selection currently prefers Neon when configured, then Supabase |
| Identity | Supabase Auth | Server code validates access tokens and resolves application profiles |
| PWA | Web manifest + service worker | Existing basic implementation; cache/offline behavior needs a dedicated audit |

Both NestJS and Hono expose overlapping business/API concerns. The repository must not continue growing two independent sources of truth for the same operation.

The inspected root `vercel.json` routes `/api` traffic to the NestJS service, while `app/vercel.json` defines a separate app-level API rewrite. The exact deployed configuration must be confirmed against the active Vercel project before consolidation.

The inspected source also confirms parallel sync implementations (`app/api/lib/dbSync.ts` and `backend/src/modules/sync/sync.service.ts`) and separate seed implementations (`app/db/seed.ts` and `backend/src/database/seed.ts`). Their table coverage and conflict behavior are not identical. These paths must be compared and assigned ownership before either is removed or scheduled.

## 2. Target system context — proposed

```text
                 ┌──────────────────────────────┐
                 │         Web PWA              │
                 │ React client + offline shell │
                 └──────────────┬───────────────┘
                                │ HTTPS / versioned API
                 ┌──────────────▼───────────────┐
                 │       Native mobile          │
                 │        Expo client           │
                 └──────────────┬───────────────┘
                                │
                    ┌───────────▼───────────┐
                    │    API host / BFF     │
                    │ framework adapter     │
                    └───────────┬───────────┘
                                │
              ┌─────────────────▼─────────────────┐
              │            Microkernel            │
              │ plugin registry · context · auth  │
              │ permissions · events · jobs      │
              │ config · health · observability  │
              └───────┬───────────┬───────────────┘
                      │           │
             ┌────────▼───┐   ┌───▼───────────────────┐
             │ Plugins    │   │ Infrastructure ports  │
             │ Bible      │   │ Identity adapter       │
             │ Hymns      │   │ Data/repository ports  │
             │ Devotional │   │ Durable job queue      │
             │ Community  │   │ Realtime adapter       │
             │ Sunday     │   │ Object storage         │
             │ School     │   │ Email/push adapters    │
             │ Telegram   │   └───────────────────────┘
             │ Favorites  │
             │ Notices    │
             │ Analytics  │
             │ AI         │
             └────────────┘
```

The diagram is logical, not a claim that every box must be a separate process or package.

## 3. Proposed bounded contexts

| Context | Owns | Must not own |
|---|---|---|
| Identity | External identity validation, local principal mapping, session lifecycle integration | Product roles or community membership policy |
| Platform administration | Platform-level role assignment and privileged operations | Feature-specific data rules |
| Bible | Translation catalogue, books, chapters, verses, search | User identity/session verification |
| Hymns | Hymn catalogue, categories, search | Community membership |
| Devotionals | Devotional lifecycle, publishing state, content visibility | Telegram transport mechanics |
| Telegram ingestion | Webhook verification, message ingestion, deduplication and parsing trigger | Direct arbitrary devotional publication bypassing devotional policy |
| Communities | Community ownership, membership, community-scoped settings | Platform-wide role assignment |
| Sunday School | Groups, teacher/student relationships, assignments, attendance and progress | Cross-community data access |
| Favorites/progress | Per-user bookmarks and reading progress | Role assignment |
| Notifications | Notification creation, targeting, delivery status and read state | Authorization decisions for the originating action |
| Analytics/audit | Consent-aware events and security audit records | Authentication secrets |
| AI | Explicitly authorized AI workflows and their usage limits | Independent access to raw database credentials |

Some contexts may remain grouped in one plugin initially. These boundaries are intended to prevent hidden cross-feature dependencies.

## 4. Module dependency rules

Proposed dependency direction:

1. Clients depend on API contracts only.
2. API adapters depend on kernel ports and plugin contracts.
3. Plugins depend on kernel contracts and declared infrastructure ports.
4. The kernel must not import feature implementation code.
5. A plugin may call another plugin only through a versioned public service/event contract.
6. Database schema ownership belongs to a declared data adapter/domain; plugins do not import another plugin's private tables or services.
7. No plugin may instantiate its own Supabase service-role client, raw Postgres connection or queue connection.
8. Infrastructure adapters may depend on vendor SDKs; domain plugins must not.

## 5. API host consolidation

**Observed:** NestJS and Hono both contain application routes and tRPC composition. The root deployment configuration and package scripts must be inspected together before choosing the canonical host.

**Proposed:** choose one host after route parity and deployment audit. Do not choose by framework preference alone. The decision must consider:

- Existing production routing and Vercel/other hosting configuration.
- Signup/login and profile provisioning behavior.
- Current REST and tRPC route coverage.
- Webhook and scheduled-work execution.
- Existing tests and deployment smoke tests.
- Runtime compatibility for long-lived tasks versus serverless functions.
- Required backwards compatibility for web and native clients.

During migration, old routes may delegate to the new plugin service layer. They must not retain duplicate business logic.

## 6. Feature registration order

Plugins declare dependencies; the registry validates them before startup. A dependency cycle or missing required plugin fails startup/readiness rather than silently omitting a capability.

Suggested dependency groups, subject to code verification:

- Platform foundation: identity, authorization, data access, audit.
- Content: Bible, hymns, devotionals.
- Community: communities, Sunday School, favorites/progress.
- Integrations: Telegram, notifications, media/storage.
- Optional capabilities: analytics, AI.

Optional plugin failure must not take down unrelated public content. Required plugin failure must prevent the affected API from reporting ready.

## 7. Compatibility and migration

Do not rename or move the existing `backend/`, `app/` and `mobile/` folders in a single change. Introduce contracts and adapters in place first. Relocation can occur only after import boundaries, builds, route parity and deployment configuration are tested.

No feature is removed because it is absent from this diagram. Existing product requirements and data structures must be mapped before any deprecation.


## 10. Deployment topology — source evidence

The repository declares several deployment modes, not one verified active topology. Root vercel.json routes /api to the NestJS backend service; app/vercel.json declares an app-root Hono function route through app/api/index.ts; the Dockerfile builds/runs NestJS with the static Vite bundle. The actual Vercel project root directories/domains and the active browser API host remain unverified. See [deployment-topology-audit.md](./deployment-topology-audit.md).

The target must use one canonical external API contract and one business-rule implementation per operation. Transitional adapters may coexist only with explicit ownership and route-parity tests.
