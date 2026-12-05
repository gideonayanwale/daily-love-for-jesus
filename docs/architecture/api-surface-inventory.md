# API Surface Inventory — Microkernel Migration Input

**Branch:** `refactor/microkernel-core-and-plugins`  
**Method:** static inspection of route/controller declarations and router composition  
**Status:** Partial source inventory. It does not establish deployed reachability or replace OpenAPI generation and route-level authorization tests.

## 1. NestJS REST surface

Controller base paths are included in the first column. The guard policy is inherited from the controller or shown at the method.

| Controller | Route | Method | Source-level access notes |
|---|---|---:|---|
| `/api/auth` | `/me` | GET | Controller-level SupabaseAuthGuard |
| `/api/auth` | `/profile` | PATCH | Controller-level SupabaseAuthGuard |
| `/api/auth` | `/logout` | POST | Controller-level SupabaseAuthGuard; clears local cookies |
| `/api/bible` | `/translations`, `/translations/popular`, `/books`, `/books/:id`, `/chapters`, `/verses`, `/verse`, `/compare`, `/search`, `/random` | GET | No controller-level auth guard; public read surface |
| `/api/hymns` | `/`, `/random`, `/categories`, `/:id`, `/number/:number` | GET | No controller-level auth guard; public read surface |
| `/api/devotionals` | `/today`, `/`, `/:id` | GET | No guard on reads; service filters to published content |
| `/api/devotionals` | `/` | POST | SupabaseAuthGuard + RolesGuard; `admin`, `elevated_admin` declared; global guard bypass also permits superadmin |
| `/api/telegram` | `/webhook` | POST | Explicit Public decorator; webhook secret and configured-channel checks |
| `/api/telegram` | `/messages` | GET | SupabaseAuthGuard + RolesGuard; admin/elevated_admin declared; superadmin passes global bypass |
| `/api/telegram` | `/messages/:id/process` | POST | Same role declaration as message listing |
| `/api/favorites` | `/` | GET | Controller-level SupabaseAuthGuard; user ID comes from CurrentUser |
| `/api/favorites` | `/` | POST | Controller-level SupabaseAuthGuard; user ID comes from CurrentUser |
| `/api/favorites` | `/` | DELETE | Controller-level SupabaseAuthGuard; user ID comes from CurrentUser |
| `/api` | `/groups/invite`, `/groups/join`, `/tracking/sync`, `/dashboard/roster`, `/announcements`, `/attendance/session`, `/attendance/record`, `/dashboard/reports/weekly`, `/teacher/followup` | POST/GET | Controller-level SupabaseAuthGuard; fine-grained scope checks live in CommunityService and need per-method verification |
| `/api` | `/community/my-communities`, `/community/my-groups`, `/community/groups/:id`, `/community/teacher-overview`, `/community/push-token` | GET/POST | Controller-level SupabaseAuthGuard; group/community ownership checks require service review |
| `/api` | `/admin/users`, `/admin/elevate`, `/communities/custom`, `/communities/pending`, `/communities/:id/approve`, `/communities/:id/members`, chat moderation/backup/cleanup/archive routes | GET/POST | Controller-level auth exists; this inventory does not yet confirm each service-level role and tenant check |
| `/api/sync` | `/health` | GET | Explicit Public decorator; returns aggregate health only |
| `/api/sync` | `/run`, `/supabase-to-neon`, `/neon-to-supabase` | POST | SupabaseAuthGuard + RolesGuard; `admin` declared; guard bypass also allows superadmin, not elevated_admin |
| `/api/ai` | `/explain` | POST | Explicit Public decorator; bounded request input; controller shows no endpoint-specific rate-limit/quota guard |
| `/api/ai` | `/sermon-notes` | POST | SupabaseAuthGuard |

## 2. Hono/tRPC API surface

The Hono tRPC root router composes these namespaces:

- `ping` — public health-style query.
- `auth` — authenticated profile/session operations and superadmin-only elevation in the inspected branch.
- `bible` — public translation, book, chapter, verse, comparison, search and random verse queries.
- `hymns` — public catalogue/detail/search operations.
- `devotional` — public published reads; elevated-admin middleware for admin listing, create, update, delete, publish and Telegram send.
- `telegram` — elevated-admin ingestion fallback; admin list/process; elevated-admin manual paste ingestion.
- `favorite` — per-user operations; exact procedures to be mapped from the complete router source.
- `community` — authenticated community/group reads and push-token registration; teacher overview uses group-role helper.
- `media` — present in root router; exact procedure and upload authorization inventory still required.
- `teacherAssignment` — elevated-admin middleware for list groups, list eligible users, assign and remove teacher.
- `anonymousLog` — strict-admin access in the Hono router.

Hono REST routes are additionally mounted by `app/api/boot.ts`:
- `/api` → community REST router.
- `/api/sync` → sync router.

The exact externally reachable Hono route set depends on which Vercel project/configuration is active. Root repository `vercel.json` currently routes root `/api` to the NestJS service.

## 3. Important route parity questions

1. Are all routes declared in NestJS also exposed in Hono, or vice versa?
2. Which implementation is actually reached in the current production and preview projects?
3. Does each write operation have identical validation, authorization and audit behavior?
4. Are Hono REST community endpoints duplicated by NestJS controller endpoints?
5. Are admin/editorial workflows represented by one state machine or separate implementations?
6. Which routes are public by product intent, and which are public only because no guard is attached?
7. Are public reads consistently filtering published/visible records at the database query layer?
8. Are every community/group operation and every resource download scoped to active membership/ownership?

## 4. Migration requirement

Do not migrate based on controller/module names alone. Build a route parity ledger with one row per operation, including:
- Method + normalized path or tRPC procedure.
- Active deployment/runtime.
- Request schema and response contract.
- Authentication policy.
- Authorization policy and resource scope.
- Data owner/table.
- Side effects/events/jobs.
- Existing tests.
- Client callers.
- Compatibility/deprecation plan.

Only after this ledger is complete can one API runtime become canonical without losing routes or silently changing access.
