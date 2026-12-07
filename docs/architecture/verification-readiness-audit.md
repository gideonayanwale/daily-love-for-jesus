# Verification, Test Coverage and PWA Readiness Audit

**Branch inspected:** `refactor/microkernel-core-and-plugins`  
**Status:** Source-backed verification audit; documentation only  
**Test execution:** Not performed  
**PWA browser/runtime testing:** Not performed

## 1. Scope and evidence

This audit inspects checked-in test files, package scripts, CI workflow, manifest, service worker, browser registration, offline Bible persistence and online-status/realtime hooks. It does not claim CI has passed, launch browsers, install the PWA, connect to databases, or run tests.

## 2. Existing automated test inventory

The inspected repository tree contains five test files, all under `app/`. No backend test files, mobile test files, Playwright/Cypress end-to-end suite or browser-installability suite were found in the inspected test-file search.

| Test file | Existing coverage | Important gaps not established by this file |
|---|---|---|
| `app/api/context.test.ts` | New user profile provisioning with least-privileged role; preserve existing elevated role; reject supplied invalid token; allow genuinely anonymous request; fail closed if profile provisioning fails | Full signup/confirmation/password-reset/session-expiry/logout journey; database uniqueness/concurrency; provider revocation |
| `app/api/middleware.test.ts` | Anonymous access to explicitly public procedures; invalid credential rejected on public procedure; admin accepted and ordinary user rejected | Full community/group scope matrix; all route/procedure policies; cross-tenant resource substitution |
| `app/api/community.test.ts` | Student denied teacher-only operation; platform admin not treated as an unassigned teacher; assigned teacher succeeds; offline log batch duplicate handling; invite-code join | Every attendance/assignment/reflection/roster/member operation; tenant boundary matrix; integration with actual DB constraints and RLS |
| `app/api/lib/anonymous-analytics.test.ts` | In-memory rate limiting by IP/path and bounded local limiter cache | Distributed rate limits across instances; trusted-proxy/IP spoofing; consent and retention integration |
| `app/src/lib/supabase.test.ts` | Browser client configuration; missing env handled; refreshed token retrieval; token not forwarded on session error | Full auth screens/flows, refresh races, shared-device logout cleanup, PWA cache and offline state |

The five files contain focused unit-level tests, not an end-to-end coverage suite. This table records test intents visible in source and should not be mistaken for a test run.

### Missing coverage for critical product journeys

The following are required by the project rules but are not covered by a discovered end-to-end suite:

- Signup → email/identity confirmation where applicable → profile provisioning → onboarding → dashboard.
- Login, logout, token refresh, expiry and account deletion.
- Guest access to Bible, hymns and only published devotionals.
- Public access blocked from private profiles, draft devotionals, community rosters, reflections and member-only records.
- Each platform/community/group role across every route in both API runtimes.
- Community owner isolation and teacher/student isolation under cross-tenant ID substitution.
- Elevated admin appointment and subsequent role mutation audit.
- Telegram webhook signature/secret validation, duplicate concurrency, durable acknowledgement and draft creation.
- Notification outbox transaction, push retry, provider failure and replay.
- Migration baseline and repository schema parity.
- RLS behavior for anon/authenticated/service access and role-column protection.
- PWA installation, offline access, cache isolation, account switching, update and storage quota.
- Native app startup/auth/dashboard and offline behavior.

No pass/fail status is assigned to these cases because they were not executed here.

## 3. Package scripts and CI observations

### Package scripts

- `app/package.json`: `build` runs TypeScript project check then Vite build; `test` runs Vitest; `lint` runs ESLint over the app; `lint:ui` targets an explicit subset of files.
- `backend/package.json`: `test` is `tsc --project tsconfig.json --noEmit`, a TypeScript compile/type check, not a unit-test runner. Backend `build` also compiles TypeScript.
- `mobile/package.json`: has Expo start/run scripts and `typecheck`; no test script is defined in the inspected package.
- No backend or mobile unit test files were found in the inspected source tree.

### CI workflow observed

`.github/workflows/ci-cd.yml` runs for pushes to `main`, `fix/**` and `refactor/**`, pull requests targeting `main`, and manual dispatch.

The quality job:
1. Checks out the repository and runs Gitleaks.
2. Installs app dependencies.
3. Runs `npm --prefix app run check`.
4. Runs `npm --prefix app run lint:ui` (not the full app `lint` script).
5. Installs mobile dependencies and runs mobile TypeScript typecheck if installation succeeded.
6. Runs app Vitest if app dependency installation succeeded.

The build job installs app and backend dependencies, runs high/critical `npm audit` checks for both, builds the web SPA and NestJS backend, and verifies expected artifacts. The Docker job builds the repository Dockerfile without pushing an image. The deploy-trigger job is configured for successful quality checks on pushes to `main`; this architecture audit did not invoke it.

**Coverage gaps in the workflow:**
- It does not run a dedicated backend unit/integration test runner; the backend `test` script itself is only a typecheck.
- It does not run the full app ESLint script.
- It does not run a mobile unit or end-to-end test suite.
- It does not run browser-based PWA install/offline/cache tests.
- It does not run deployed route-parity or database migration/RLS integration tests.

A successful frontend typecheck and build do not prove backend behavior, data authority, authorization parity or PWA offline correctness.

## 4. PWA source implementation — observed

### Manifest and registration

- `app/public/manifest.json` declares standalone display, root start URL/scope, portrait orientation, English locale and two icons.
- `app/public/icon-192x192.png` and `app/public/icon-512x512.png` are present in the repository tree.
- `app/index.html` links the manifest and Apple touch icon, declares mobile web-app metadata and registers `/sw.js` after window load.
- Install prompt handling stores `beforeinstallprompt` in `window.deferredPrompt`.

Asset presence is confirmed in the repository tree, not successful delivery or installability on a production origin.

### Service-worker behavior

`app/public/sw.js` currently:
- Opens a single cache named `devotional-v1`.
- Pre-caches `/`, `/index.html`, `/manifest.json` and both icons.
- Calls `skipWaiting()` during install and `clients.claim()` on activation.
- Deletes every Cache Storage entry whose name is not exactly `devotional-v1`.
- Skips requests beginning with `/api/` (but the exact path `/api` does not match that prefix).
- Uses cache-first for scripts, styles, images and fonts.
- Uses network-first for navigations and caches successful status-200 responses.
- Uses cache-first for other GET requests outside `/api/`, also storing successful status-200 responses.

### PWA risks to resolve

1. **Broad GET caching:** the default branch caches any same-origin GET outside `/api/`, rather than an explicit static/public allowlist. If any authenticated or private dynamic GET is ever served outside `/api/`, it could be stored and replayed. Cache Storage should not be treated as respecting the application's privacy policy automatically.
2. **Exact `/api` path:** the exclusion checks `/api/`, not `/api`. Add an explicit path-boundary check for both when the service worker is revised.
3. **Cache namespace:** activation deletes all origin cache names except `devotional-v1`. Use a product-specific prefix and delete only caches owned by this application.
4. **Unbounded cache growth:** dynamically fetched images/styles/scripts/navigation requests may be added without an age or size policy.
5. **Immediate activation:** `skipWaiting` and `clients.claim` apply a new worker immediately; no app-level update notice or safe refresh handshake is visible in this implementation.
6. **Offline fallback:** navigation failure returns the cached root document. There is no dedicated offline HTML/document route in the observed service worker.
7. **HTTP errors:** cache writes check status 200, which avoids caching most error statuses, but request-specific privacy/cache-control behavior is not explicitly enforced.
8. **Authenticated data cleanup:** the service worker does not expose a user-scoped cache clearing strategy. API routes are skipped today, but offline IndexedDB or future caches still require a logout/account-switch contract.

These are risks in the service-worker implementation, not proof that private user data has already been exposed.

## 5. Existing offline capabilities

### Bible IndexedDB

`app/src/lib/bibleOffline.ts` defines a browser IndexedDB store for downloaded Bible chapters and translation metadata. It supports saving/retrieving chapters, marking translations downloaded, listing/deleting downloaded translations and downloading a book in batches of four chapter requests.

This is an existing, specific offline Bible capability. It does not establish general offline support for the whole PWA.

### Other web capabilities

- `useOnlineStatus` listens for browser online/offline events and exposes a boolean state.
- `useDevotionalRealtime` subscribes to public and admin devotional broadcast channels and invalidates tRPC queries; it is a realtime refresh path, not an offline sync engine.
- No shared offline mutation queue or general sync coordinator was found in the inspected files.
- No equivalent offline hymns/devotional catalogue storage was identified in this pass.

### Product-safe target

- Cache approved public Bible, hymns and bounded recent published devotional content only after licensing, freshness and storage decisions.
- Keep authentication secrets, private reflections, community rosters, private chat and privileged admin data out of shared Cache Storage.
- Partition offline state by user/visibility when user-specific offline data is explicitly approved.
- Clear user-scoped IndexedDB and caches on logout/account switch.
- Define idempotency/conflict policy for any offline mutation. Do not replay privileged teacher/admin/community actions blindly.

## 6. Required verification gates

### Automated test baseline

- Add a real backend unit/integration test runner or clearly rename its current `test` script to avoid implying test coverage.
- Add tests around feature use cases and database adapters, including tenant boundaries and failure behavior.
- Add native-client tests for auth and navigation critical flows.
- Add full lint and coverage thresholds only after fixing the existing baseline; do not present coverage percentages without running coverage.
- Add generated API contract validation to prevent Nest/Hono/client router type drift.

### End-to-end and security gates

- Verify signup → profile → onboarding → dashboard across valid, invalid and expired auth states.
- Test guest reading and denial of non-public resources through direct API requests.
- Test owner and teacher boundaries with records from a second tenant/group.
- Test admin/elevated-admin/superadmin permissions through every route family.
- Test role-field mutation through direct API/database client policies using non-production identities.
- Test Telegram duplicate and worker-crash scenarios.
- Test account deletion/anonymization and retention invariants.

### PWA/browser gates

- Validate manifest and icons from the built output and deployed origin.
- Install and activate service worker; simulate offline after a warm visit.
- Test public reading offline and API requests not intercepted/cached.
- Test shared-device account switch/logout and clear local user data.
- Test cache size/expiry/quota and new service worker update behavior.
- Test the install journey and core interactions at mobile and desktop breakpoints.

**No test suite or browser workflow was executed for this audit. The current CI/Vercel state must be checked on the exact latest commit before any verification claim.**


## 7. Implementation status update

An initial auth-readiness helper and six unit tests have been added to the microkernel branch. The `useAuth` hook now exposes explicit profile readiness, and the helper/test files are included in the focused lint target. This is a first testable slice, not completion of the authentication/dashboard journey.

The implementation commit's GitHub Actions workflow was queued when checked; its job results were not yet available. Vercel checks were also pending. The new tests have not been independently executed in this environment. Treat this slice as **implemented, verification pending**, not passed.

Remaining gates still include the real backend test runner, signup/profile provisioning integration, onboarding/dashboard browser flows, role/tenant authorization tests, API contract parity, PWA/offline tests, full lint, frontend/backend builds and security checks.
