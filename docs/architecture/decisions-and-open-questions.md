# Architecture Decisions and Open Questions

This register prevents assumptions from becoming implementation. Status values: **Open**, **Proposed**, **Needs evidence**, **Approved**. No item is approved merely because it appears in a design document.

## A. Decisions that block implementation

| ID | Question | Current proposal | Why it blocks |
|---|---|---|---|
| ADR-001 | Which API runtime is canonical: NestJS or Hono? | Select one after deployment/route parity audit | Avoid two independent business logic implementations |
| ADR-002 | Which database owns each domain today? | Reconfirm Supabase Auth + prior Neon application-data proposal | Prevent writing to the wrong connected project or creating conflicting sources of truth |
| ADR-003 | Which role vocabulary and inheritance rules are authoritative? | Build a permission matrix from current product decisions and all routes | Existing guards disagree on elevated-admin handling |
| ADR-004 | Which community content is public to guests? | Explicit per-resource visibility | Public community route does not prove all community data is public |
| ADR-005 | Which queue technology is acceptable for current hosting/budget? | Evaluate PostgreSQL outbox first, keep adapter replaceable | Avoid introducing unsupported infrastructure or a fragile process-local queue |
| ADR-006 | What is the expected PWA offline scope? | Public Bible, hymns and published devotionals as initial candidates | Cache policy affects privacy, storage and sync complexity |
| ADR-007 | What is the intended Telegram publication workflow? | Persist → process → create draft/candidate unless existing rule says auto-publish | Current webhook path appears to parse/create content directly |
| ADR-008 | What is the account deletion and retention policy? | Define data ownership and cascading/anonymization rules first | User data, audit records and community records have different retention needs |

## B. Evidence needed

| ID | Evidence | Required inspection |
|---|---|---|
| E-001 | Current branch head and full Git graph | Verify branch refs, commits and exact base before any branch mutation |
| E-002 | API route inventory | Compare NestJS controllers, Nest tRPC, Hono routes and deployed routing |
| E-003 | Database environment identity | Read-only inspection of the newly connected Supabase project and Neon project; never expose secrets |
| E-004 | Current schema/migrations/RLS | Compare Drizzle schema, SQL migrations and live database policies |
| E-005 | Current user/role data model | Inspect all role fields, membership tables and role assignment paths |
| E-006 | PWA asset completeness | Verify manifest icon files, service worker registration and production headers |
| E-007 | Test coverage and CI | Inspect all workflows, tests and latest check results |
| E-008 | Hosting/runtime topology | Confirm whether deployment is serverless, long-lived or mixed, including worker support |

## C. Existing observed inconsistencies to resolve

1. NestJS and Hono both contain API composition and business procedures.
2. Database connection selection exists in more than one runtime.
3. NestJS in-process timers and Hono Telegram polling/webhook paths overlap.
4. Telegram webhook ingestion appears to process content inline in one path.
5. The NestJS `RolesGuard` grants a global bypass to `admin` and `superadmin`, while other authorization helpers include `elevated_admin`.
6. Group/community authorization is implemented in helper functions, but policy coverage across every endpoint remains unverified.
7. The PWA has a manifest and service worker, but the cache strategy is broad for static resources and requires verification of referenced icons and offline behavior.
8. Existing app and backend schemas/seed/sync paths risk drift.

These are audit findings from source inspection, not proof that each issue is currently exploitable or active in production.

## D. Product rules to preserve unless the owner explicitly changes them

- Guests can access designated public devotional, Bible and hymnal content.
- All users have a dashboard structure after signup.
- Sunday School teachers see and manage only their assigned students/groups.
- Community owners manage only their own communities.
- Superadmin/platform authority controls appointment of elevated administrators.
- Elevated administrators have their explicitly approved platform-management capabilities.
- Telegram devotional content belongs within the devotional experience; do not reintroduce a separate standalone Telegram page without approval.
- Authorized administrators can publish devotionals and send appropriate notifications.
- Realtime updates must respect authorization and tenant scope.
- Existing Bible and hymnal data must be preserved.
- Signup → profile creation → onboarding → dashboard is a critical regression path.

The exact permission/action mapping must be derived and tested; this list does not authorize broader access than the existing rules.

## E. Additional source-audit blockers

| ID | Finding | Required resolution |
|---|---|---|
| AUD-001 | NestJS and Hono API runtimes overlap; root Vercel config routes root /api to NestJS | Confirm active Vercel project configuration and full route map |
| AUD-002 | Authorization helpers disagree on platform-role bypass for group operations | Approve one platform/community/group permission matrix and add parity tests |
| AUD-003 | adminQuery and elevatedAdminQuery currently allow the same three platform roles | Decide whether these are intentionally equivalent or should represent distinct capabilities |
| AUD-004 | Two sync engines differ in direction, table handling, pagination and role write behavior | Declare one authoritative writer per domain/table; prohibit ambiguous dual-writer sync |
| AUD-005 | Telegram webhook, polling and tRPC ingestion paths duplicate processing | Approve one transport-neutral ingestion flow and preserve draft-first behavior |
| AUD-006 | Public AI explanation endpoint has no endpoint-specific rate/quota control visible in inspected controller | Approve guest access, per-session/IP/user quotas and provider budget ceilings |
| AUD-007 | Notification push dispatch occurs inline in request path | Approve outbox/worker delivery with retry and provider receipt handling |
| AUD-008 | Logout clears local cookies but does not visibly revoke Supabase session at provider | Decide whether logout must revoke current provider session and all-device sessions |

See [source-audit.md](./source-audit.md) for evidence and file paths.

## F. Explicitly out of scope for this architecture-only phase

- No merge to `main`.
- No rebase of the microkernel branch.
- No production deploy or preview promotion.
- No database writes, migrations, RLS changes, seeds or sync execution.
- No secret/environment-variable changes.
- No deletion or replacement of existing API routes.
- No bulk folder moves or dependency upgrades.
- No queue vendor installation.
- No claims that builds or tests passed without running them.

## G. Approval record

Record owner decisions here with date, rationale, affected documents, migration impact and test requirements. Until an item is marked Approved by the project owner, implementation must treat it as unresolved.


## H. Additional data and persistence blockers

| ID | Finding / owner question | Current safe position | Required evidence or decision |
|---|---|---|---|
| DATA-001 | Backend and app Drizzle schemas differ in table count and table set | No schema is assumed canonical | Approve the active feature/table set; compare with live Neon and newly connected Supabase schemas |
| DATA-002 | Shared fields and constraints differ for users, devotionals, communities, groups, attendance and Telegram uniqueness | Preserve all existing data until field purpose is confirmed | Decide each field/constraint and check live rows before writing any migration |
| DATA-003 | Backend-only chat tables and app-only media table | Neither feature is silently removed or synthesized | Confirm both feature requirements and the database/storage home for each |
| DATA-004 | Drizzle migration journal does not match visible SQL migration files | Migration execution is blocked | Reconstruct the applied baseline from live migration metadata and approve one canonical runner |
| DATA-005 | Seven RLS-enabled tables have no explicit policy in checked-in Supabase SQL | No access behavior is inferred | Approve anon/authenticated/server/service-role access matrix and test each table |
| DATA-006 | Self-row users update policy has no documented column-level role restriction | Profile role remains server-controlled by design | Verify SQL grants, API paths and direct client update attempts |
| DATA-007 | Seed scripts have different conflict/overwrite semantics | Do not seed current databases | Classify reference data vs production data and approve per-environment dry-run behavior |
| DATA-008 | Multiple child rows carry tenant ids independently of group/session/assignment ids | Do not rely on supplied ids alone | Add cross-tenant integrity tests and decide whether composite DB constraints are needed |
| DATA-009 | No durable outbox/job/dead-letter persistence exists in current schemas | Do not select a queue provider yet | Approve database authority and transaction boundary, then choose a replaceable queue adapter |
| DATA-010 | Foreign-key cascades can remove user/community/group history | No deletion behavior is changed | Approve account deletion, anonymization, tenant archive and retention policies |

The detailed source paths and table inventory are in [data-ownership-matrix.md](./data-ownership-matrix.md).

## I. Module and contract boundary decisions

| ID | Finding / owner question | Current safe position | Required evidence or decision |
|---|---|---|---|
| MOD-001 | There is no framework-neutral plugin registry; NestJS uses static modules and Hono uses static routers | Treat the microkernel as target architecture only | Approve a framework-neutral plugin contract and staged adapter path |
| MOD-002 | NestJS, Hono and the client type shim maintain separate tRPC router representations | No router is silently deleted | Choose canonical API runtime/contract and derive client types from the real contract |
| MOD-003 | Feature services and API routers directly use Drizzle schemas/DatabaseService | Do not move all modules at once | Approve repository/transaction ports and one read-only pilot |
| MOD-004 | Telegram code writes devotional records directly from transport workflows | Preserve current draft/publication behavior | Approve a Devotional application use case and Telegram ingestion boundary |
| MOD-005 | CommunityService combines community, Sunday School, chat, attendance, notifications and push behavior | No feature is removed or moved until caller/data inventory is complete | Approve bounded contexts and migration order for Community, Sunday School, Messaging and Notifications |
| MOD-006 | Community archive service directly uses Supabase Storage SDK; AI and Bible translation code use direct provider HTTP | No new provider is selected | Approve provider ports and secrets/rate-limit/timeout behavior |
| MOD-007 | TasksService uses process-local timers; no durable queue schema exists | Keep scheduler technology undecided | Confirm host/workload and DB authority before selecting an outbox/worker implementation |

The source evidence and proposed migration slices are recorded in [module-dependency-audit.md](./module-dependency-audit.md).


## J. Verification and PWA decisions

| ID | Finding / owner question | Current safe position | Required evidence or decision |
|---|---|---|---|
| VERIFY-001 | Five focused app test files exist; no backend/mobile unit tests or browser E2E suite were found | Treat current coverage as partial | Approve a staged unit/integration/E2E test plan for critical flows |
| VERIFY-002 | Backend `test` script is a TypeScript no-emit check, not a test runner | Do not claim backend unit test coverage from this script | Add a real runner or rename the command and add backend tests |
| VERIFY-003 | CI runs targeted `lint:ui`, app Vitest, mobile typecheck and backend build | No lint/test completion assumed | Decide required CI gates for all workspaces and changed-code policy |
| PWA-001 | Service worker caches all GET requests outside `/api/` by default | Do not cache dynamic/private content by design | Approve explicit cache allowlist and path-boundary exclusions |
| PWA-002 | Service worker deletes every origin cache except its own exact cache name | No assumption of exclusive origin ownership | Namespace cache names and only delete app-owned caches |
| PWA-003 | Bible chapter IndexedDB exists, but broad offline content and mutation sync do not | Preserve current Bible offline capability | Approve offline scope for hymns, published devotionals and user actions |
| PWA-004 | Logout/account switch cleanup of local cache/IndexedDB is not established | Keep user/private data network-only | Define and test user-scoped local data clearing |
| PWA-005 | Service-worker update and quota handling are minimal | Do not rely on worker caching for release safety | Approve version update, bounded storage and offline fallback behavior |

See [verification-readiness-audit.md](./verification-readiness-audit.md) for source paths and acceptance checks.


## K. Authorization policy blockers

| ID | Finding / owner rule | Current safe position | Required resolution |
|---|---|---|---|
| AUTH-001 | NestJS group-role helper globally bypasses group membership for admin/elevated_admin/superadmin, while Hono requires active exact-group membership | Keep current outcomes documented; do not change either side silently | Approve explicit platform capabilities and scope exceptions for each group action |
| AUTH-002 | NestJS role promotion permits admin or superadmin to appoint elevated_admin; Hono requires superadmin | Product rule states superadmin appoints elevated admins | Confirm this as the target and align both APIs with a tested role-assignment use case |
| AUTH-003 | Community owner/admin group-management capabilities are not applied consistently across inspected route families | Do not assume every community owner operation exists | Confirm the exact actions community owners may perform within their own community and implement scoped checks |
| AUTH-004 | Hono adminQuery and elevatedAdminQuery are identical allow-lists | No capability meaning inferred from helper names | Replace broad aliases with explicit action capabilities in the common policy model |
| AUTH-005 | Route-level decorators do not expose the complete policy; service helpers and query filters add more conditions | No endpoint is considered approved by a route decorator alone | Maintain route → action → resource → scope → data-visibility matrix and test both runtimes |
| AUTH-006 | Sync operations are allowed to admin/superadmin, not elevated_admin, across inspected NestJS/Hono sync routes | Keep as a restricted operations capability; never expose as general user workflow | Confirm whether this should be superadmin-only, dual approval or controlled operator access |

See [authorization-policy-matrix.md](./authorization-policy-matrix.md) for the current source-backed matrix.

## L. Authentication and dashboard journey blockers

| ID | Finding / product decision | Current safe position | Required evidence or decision |
|---|---|---|---|
| FLOW-001 | Signup with immediate Supabase session navigates to /dashboard; signup without a session requires email confirmation first | Preserve both provider outcomes; do not bypass confirmation | Confirm active Supabase email-confirmation policy and expected confirmation return flow |
| FLOW-002 | No onboarding route/state is present in the inspected React route table | Do not invent onboarding fields or skip requirements | Approve onboarding data, completion state, skip/resume policy and role-specific steps |
| FLOW-003 | A universal dashboard exists, while teacher UI is embedded in Community and teacher assignment in platform DevotionalAdmin | Preserve current actions until new routes are proven | Approve role dashboard capabilities and route boundaries for all platform/community/group roles |
| FLOW-004 | No distinct community-owner dashboard was identified in inspected route/page role logic | Do not claim community owner workflows are complete | Confirm scoped owner operations and the intended UI location |
| FLOW-005 | Client logout calls Supabase signOut; tRPC auth.logout cookie-clearing mutation is not called by the inspected hook | Do not assume all server cookies/provider sessions are revoked | Confirm session revocation scope and wire/test one canonical logout path |
| FLOW-006 | Logout/account switch cleanup of service worker Cache Storage and Bible IndexedDB is not established | Do not store user-private offline data without partition/clear rules | Approve and test local cache/IndexedDB cleanup for shared-device safety |
| FLOW-007 | Active production API host/profile provisioning path remains unverified | Do not assume Hono or Nest profile provisioning is canonical | Verify active Vercel project root, rewrite chain and auth.me request path |

See [auth-dashboard-journey-audit.md](./auth-dashboard-journey-audit.md) for the current route and state flow evidence.


## M. Deployment topology blockers

| ID | Finding / question | Current safe position | Required evidence or decision |
|---|---|---|---|
| DEPLOY-001 | Root Vercel config sends /api to NestJS; app-level Vercel config declares a Hono function path | Vercel production build logs from both linked projects confirm root multi-service builds and the NestJS backend /api target; project rootDirectory property itself was not returned | Preserve the verified production route; only change after owner-approved route parity and deployment plan |
| DEPLOY-002 | Dockerfile serves SPA from NestJS and does not run Hono as a second API | Do not assume Docker and Vercel route behavior are the same | Confirm whether Docker is active production or only CI validation |
| DEPLOY-003 | Browser tRPC endpoint is relative (/api/trpc); Vercel production builds for both inspected domains use root multi-service configuration and route /api to NestJS | Treat NestJS as the current production browser API target for those domains | Keep this as a deployment-specific fact; recheck if project root/build configuration changes |
| DEPLOY-004 | NestJS and Hono both contain webhook/scheduler work paths, but root Vercel production routes /api to NestJS; Hono polling is guarded off in serverless mode | Do not infer that Hono is an active production ingress/worker from source presence | Verify any external Hono deployment before consolidating or disabling its alternate paths |

See [deployment-topology-audit.md](./deployment-topology-audit.md).


| DEPLOY-005 | Two Vercel projects for this repository are both attached to production domains and both have READY production deployments from the same main commit | Preserve both project/domain mappings; do not delete or redirect either | Owner decides whether both production surfaces should remain or one should become the sole canonical public domain |
| DEPLOY-006 | Both inspected production build logs show root multi-service Vercel builds: app and NestJS backend, with root /api rewrites to NestJS | Treat NestJS as the current production API host for these project domains; Hono remains a source-level/alternate runtime until separately proven reachable | Route any future API consolidation through parity tests and an explicit deployment change request |



## N. Background processing and queue blockers

| ID | Finding / risk | Current safe position | Required resolution |
|---|---|---|---|
| JOB-001 | NestJS TasksService registers process-local timers during app initialization, including under the Vercel handler | Do not treat these timers as durable or single-instance | Move schedules to a dedicated worker/approved scheduler with durable leases |
| JOB-002 | Telegram processing has no atomic claim, worker lease, retry count or terminal failure state | Preserve current unpublished draft and manual reprocess behavior | Approve inbound, parsing, manual-review and retry states |
| JOB-003 | Telegram parsers and webhook flows are duplicated across NestJS and Hono | Do not add a third parser or route | Select one transport-neutral ingestion use case and parser contract |
| JOB-004 | Push notifications are dispatched synchronously and in-app insert errors are swallowed | Do not block business actions on a provider, but do not claim durable delivery | Approve transactional notification/outbox semantics, retries, provider receipts and invalid-token handling |
| JOB-005 | Sync is implemented as two incompatible bulk-copy engines | Do not schedule or run full sync | Resolve canonical ownership and migrate only approved one-way projections |
| JOB-006 | No durable outbox, job, lease or dead-letter tables exist in the inspected schemas | No queue vendor or schema selected | Approve database transaction boundary and worker hosting, then implement a replaceable queue adapter |
| JOB-007 | Archive snapshot work is manually invoked and can be large | Do not add it to process timers by assumption | Approve retention, schedule, object consistency and restore verification |
| JOB-008 | Telegram parsing can return null without a persistent terminal status; unprocessed rows remain eligible | Do not assume every repeated failure is transient | Define poison-message/review policy and bounded retries |

See [background-work-and-queue-audit.md](./background-work-and-queue-audit.md) for current code paths and the proposed job lifecycle.

## O. Public access, analytics and abuse-control decisions

| ID | Finding / decision | Current safe position | Required resolution |
|---|---|---|---|
| PUBLIC-001 | Bible, hymns and published devotionals are intentionally public | Preserve guest reading; protect unpublished/personal/member-only records by query/use case | Approve exact public catalogue/visibility list and regression tests |
| PUBLIC-002 | Anonymous analytics requires explicit consent and stores HMAC pseudonym when appSecret is configured | Keep analytics separate from auth; treat data as pseudonymous | Approve notice, consent source/version, retention, deletion and secret rotation |
| PUBLIC-003 | Visitor limiter is in-memory and write is fire-and-forget | Analytics is best-effort only unless owner requires durable counts | Decide acceptable loss/duplication and whether distributed limiting is necessary |
| PUBLIC-004 | Visitor IP comes from forwarded headers | Do not trust raw client headers as authoritative | Verify Vercel proxy chain and use trusted platform IP resolution |
| PUBLIC-005 | AI explain is public with input limits but no endpoint-level quota/budget in inspected path | Do not gate all public Bible reading for AI cost control | Approve AI per-IP/identity quotas, daily provider budget, concurrency and abuse response |
| PUBLIC-006 | Hono role promotion writes role, audit and mirror separately | Preserve server-only role change; no client role field | Move to one privileged use case with atomic audit/outbox and controlled mirror |
| PUBLIC-007 | Profile changes mirror asynchronously to secondary DB | Keep current role authority separate from profile fields | Define one-way profile projection and monitor/reconcile its lag |

See [public-access-and-abuse-protection-audit.md](./public-access-and-abuse-protection-audit.md).

## P. Frontend contract and PWA blockers

| ID | Finding | Current safe position | Required resolution |
|---|---|---|---|
| FE-001 | Frontend and NestJS maintain separate tRPC AppRouter declarations | Treat NestJS router as current production authority; do not change procedure signatures without contract tests | Generate/share types from backend or a neutral contract package |
| FE-002 | Frontend Supabase auth success and application profile readiness are separate states | Preserve profile-error recovery; never infer elevated role from metadata | Formalize profile/onboarding state machine and first-login provisioning |
| FE-003 | Service worker bypasses all API routes | Treat all server-backed screens as online-only except explicit IndexedDB paths | Build read-only public-content cache with visibility, version and expiry rules |
| FE-004 | Bible offline storage exists but downloaded marker does not prove complete translation/book coverage | Do not advertise whole-translation offline completeness from a single chapter save | Add book/translation manifest, progress, resume and cache quota handling |
| FE-005 | Service worker activation deletes all unrelated cache names | Do not add more cache owners before scoping cache deletion | Namespace cache names and implement versioned update/rollback behavior |
| FE-006 | Private query state is not visibly cleared on account switch/logout in the inspected hook | Avoid persisting private query cache | Clear user-scoped cache and local state on sign-out/account switch |
| FE-007 | Direct REST downloadBook path needs parity verification against NestJS API | Keep download action guarded by contract tests | Verify endpoint shape, translation validation and canonical book key |
| FE-008 | Current app is PWA-installable in structure but not fully offline-capable | Call it a PWA shell with Bible chapter offline support, not fully offline-ready | Pass install, update, offline cold-launch and public-content acceptance suite |

See [frontend-contract-and-pwa-offline-audit.md](./frontend-contract-and-pwa-offline-audit.md).

## Q. Latest CI blockers

| ID | Finding | Current safe position | Required resolution |
|---|---|---|---|
| CI-001 | Latest branch workflow run on `5d81aee2db0297ebaa6efa9e5dc6e17c3a50722d` failed focused lint with 45 errors and 2 warnings | Do not weaken lint rules or label the branch green | Fix effect/state sequencing, unused imports and replace the client router `any` shim with a verified canonical contract |
| CI-002 | App dependency audit reported 22 vulnerabilities: 17 moderate, 4 high and 1 critical | Do not run blanket `npm audit fix --force` | Resolve compatible dependency versions and lockfiles package by package; rerun both app and backend audits |
| CI-003 | Production bundle job stopped at app audit; backend audit and app/backend compilation were skipped | Build status is unknown, not failed compilation | Run complete audit, frontend/backend build and artifact verification after dependency remediation |
| CI-004 | Mobile install/typecheck was skipped after focused lint failed | Mobile verification is incomplete | Run mobile install and typecheck after quality job is green |
| CI-005 | Current app test command passed 20 tests across 5 files, but no backend/native/browser E2E suite was found in this audit | Unit-test pass is not full product verification | Add and run signup-to-dashboard, role/tenant, guest visibility, queue, RLS and PWA/browser acceptance suites |

See [ci-latest-run-audit.md](./ci-latest-run-audit.md) for exact job evidence and the remediation order.
