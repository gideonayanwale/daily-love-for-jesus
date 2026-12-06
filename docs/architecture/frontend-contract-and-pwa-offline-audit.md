# Frontend API Contract, Authentication and PWA Offline Audit

**Branch inspected:** refactor/microkernel-core-and-plugins  
**Status:** Source-backed frontend contract audit; documentation only  
**Build/browser tests:** Not run  
**Service worker or cache:** Not changed

## 1. Executive findings

The current web client is a Vite + React SPA. It uses the root /api/trpc endpoint, Supabase Auth directly for session lifecycle, and TanStack Query for server state. The current Vercel production topology routes root /api/* to NestJS, so the active web contract is the NestJS tRPC router—not the parallel Hono router.

The PWA already has a service worker and a manifest, and Bible chapters have an IndexedDB cache. It is not yet an offline-capable application end to end:
- the service worker excludes all /api/* requests, so public reading API calls cannot be served from HTTP cache;
- BibleReader explicitly loads cached chapters from IndexedDB and saves fetched chapters;
- other Bible catalogue, hymn and devotional screens do not show equivalent offline query fallback in the inspected page components;
- authentication, favorites, community and admin features remain network-dependent;
- the service worker caches the shell and static assets but does not implement a durable API/data cache or background mutation queue.

## 2. Frontend request topology

### Current source path

- app/src/main.tsx mounts React Router and TRPCProvider.
- app/src/providers/trpc.tsx creates one tRPC client with httpBatchLink.
- The request URL is VITE_API_URL + /api/trpc, with the base URL empty when VITE_API_URL is not configured.
- The client attaches a Supabase access token as a Bearer header when a session exists.
- It also sends analytics consent/session headers and the current page path from the browser.
- Requests use credentials: include and a 15-second AbortController timeout.
- TanStack Query default retry is 1 and refetchOnWindowFocus is false.
- The root Vercel configuration rewrites /api and /api/* to the NestJS backend service in the two inspected production projects.

### Architectural implication

The web frontend's default same-origin API target is NestJS tRPC. Do not migrate or remove Hono based only on its presence in the repository; first inventory its unique REST routes and any non-Vercel deployments. Conversely, do not design a new web API contract against Hono while the production web client is reaching NestJS.

The API base URL should be one explicit environment-specific setting with validated allowed origins. Same-origin is the preferred production default where frontend and backend are deployed together.

## 3. Contract drift and type safety

- The frontend imports AppRouter from app/src/types/trpc-router.ts, a locally declared tRPC router shape with placeholder resolver implementations and many any casts.
- The production NestJS router type is separately defined in backend/src/modules/trpc/trpc.router.ts.
- These are two independent declarations, not a type imported from a shared contract package or generated from the backend router.
- Some frontend stub inputs and outputs do not precisely match the NestJS router (for example optional IDs and any payloads in the local declaration versus stricter positive IDs and bounded schemas in NestJS).
- This can let the frontend compile even when the deployed API changes or a page calls a procedure whose signature has drifted.
- The backend router has procedures not present in the frontend stub and the frontend stub includes namespaces/procedures that must be checked against the actual backend router before use.

Target:
1. Create a single shared API contract package or generate client types from the authoritative NestJS router.
2. Keep server implementation and validation schemas in the backend; do not duplicate permissive server schemas in the browser.
3. Add contract tests that exercise every client-used procedure against the actual deployed router.
4. Fail CI on client/server contract drift.
5. Version breaking API changes and support a controlled compatibility window during migration.

Do not make browser imports pull backend runtime modules, database drivers or secret-bearing config into the client bundle. Share only types and safe schemas.

## 4. Authentication lifecycle and route guards

### Observed client behavior

- Supabase client uses PKCE, persistSession, autoRefreshToken and detectSessionInUrl.
- useAuth subscribes to onAuthStateChange and updates session state synchronously in the callback; it does not await profile/network work inside that callback.
- The application profile is queried through trpc.auth.me only when a Supabase session exists.
- If the profile query is still loading, auth is loading. If it fails, the hook can still construct a display fallback from Supabase user metadata with role user; PrivateRoute renders a profile-verification error instead of silently granting a privileged page.
- Sign-in and sign-up return after Supabase authentication and invalidate the profile query asynchronously; they do not wait for the profile API before reporting authentication success.
- Logout calls supabase.auth.signOut(), invalidates tRPC query state and navigates to the login route. A separate backend logout mutation exists but the client hook does not call it.
- PrivateRoute checks authentication and profile loading/error. AdminRoute checks the loaded application role against admin/elevated_admin/superadmin.
- These frontend guards are navigation/UI controls only. Every privileged server procedure must independently enforce actor role, resource ownership and tenant boundary.

### Signup-to-dashboard consequence

Supabase Auth success is not equivalent to a complete application profile and onboarding. The client may be authenticated while the profile query is pending or failed. The fallback user is deliberately role user and should not be mistaken for a persisted application profile.

A robust flow needs explicit states:
- unauthenticated;
- authenticated/profile-pending;
- profile-ready/onboarding-required;
- profile-ready/onboarding-complete;
- profile-error/retryable;
- disabled/deleted account.

The server should idempotently create the base application profile on first authenticated request or via an auth event, and the client should wait for the authoritative profile/onboarding state before routing to role dashboards. Do not add a permanent loading spinner for profile failure; preserve retry/sign-out recovery.

### Session and query cache rules

- On sign-out, clear user-scoped TanStack Query cache, favorites, private local state and any private IndexedDB records.
- On account switch, ensure no previous account's community/dashboard data is briefly rendered while new profile loads.
- Do not persist private query cache to an unencrypted shared browser cache.
- Public Bible/devotional cache may remain local if content is explicitly public and its retention is documented.
- A role change should invalidate/re-fetch authoritative profile and server permissions; the client must never optimistically elevate role.

## 5. Service worker and installability

### Observed files

- app/index.html links /manifest.json, sets mobile/Apple metadata and registers /sw.js on window load.
- app/public/manifest.json declares standalone display, root scope/start URL, theme/background and 192/512 icons.
- app/public/sw.js caches shell entries on install, removes caches with a different cache name on activation, and claims clients.
- It skips non-GET requests and all /api/* requests.
- Static scripts, styles, images and fonts use cache-first; navigation uses network-first with cache fallback; other GET resources use cache-first.
- A failed navigation can return the cached root HTML shell.

### Risks and gaps

- The install event uses cache.addAll(STATIC_ASSETS); a missing icon/manifest or any failed request can reject the install event and prevent service-worker installation. Verify all listed assets exist in the built output.
- The service worker's activation handler deletes every cache except its own cache name, including caches that may belong to another application feature or a future library. Use a namespaced cache prefix and delete only known app-owned versioned caches.
- The service worker has no explicit navigation fallback for a failed cache.addAll/install scenario.
- API calls are network-only. The shell can load offline but most data screens cannot.
- There is no explicit update UX, skip-waiting coordination, cache migration or rollback policy.
- A stale cached HTML shell can refer to hashed assets that are no longer cached after deployment. Deploy versioned assets and test old-client/new-server combinations.
- Manifest presence alone does not prove browser installability; validate icons, HTTPS, response MIME/cache headers and browser install criteria.

## 6. Offline content behavior

### Bible

- app/src/lib/bibleOffline.ts uses IndexedDB database DailyLoveBibleDB, version 1, with chapters and metadata object stores.
- Chapter keys are translation/bookNumber/chapter.
- BibleReader reads cached chapter data on mount, caches successful tRPC verse responses and falls back to cached verses when the network query has no result.
- The reader marks a translation downloaded after saving the currently loaded chapter.
- The download helper downloadBook fetches all chapters in batches of four through REST /api/bible/verses and stores each successful chapter in IndexedDB.
- A downloaded-translation metadata marker does not itself prove every book/chapter in that translation is stored. The current marker is set from the current chapter download handler, while isBookDownloaded checks all chapters for one book.

### Important cache consistency questions

- The current key uses the URL book parameter bNum for cache writes and reads, while the tRPC verse query uses the resolved book.bookNumber. Confirm that the route parameter is always the primary book ID and that the cache uses the same canonical book key in all call paths.
- The REST endpoint used by downloadBook must be contract-tested against the NestJS production route and response shape.
- The IndexedDB helper catches storage errors and often resolves with no data; UI must distinguish not cached from storage unavailable where that affects user expectations.
- There is no quota estimate, cache-size management, partial download resume manifest or checksum/version validation visible in this helper.
- Deleting a translation iterates all chapter keys in one transaction; large libraries may require bounded deletion or an upgrade-safe strategy.

### Other public content

Hymns, devotional list/detail, book metadata and chapter indexes use tRPC queries in the inspected pages, but no equivalent IndexedDB content repository was found in those page components. The service worker bypasses API routes, so these pages should be treated as online-dependent until an explicit cache/read-through implementation is added and tested.

### Offline target contract

- Public Bible, hymns and published devotionals may be cached locally with content version, fetch time, locale/translation and visibility metadata.
- Private data (favorites, community rosters, student progress, attendance, reflections, admin drafts) must not enter a shared service-worker cache.
- Public cached content should remain readable offline with a clear last-synced indicator.
- Mutations should not be queued offline unless the feature has explicit conflict resolution, authorization revalidation and idempotency. For the first PWA release, prefer read-only offline behavior and show a clear unavailable state for mutations.
- If offline mutations are later supported, use a separate user-scoped durable queue, encryption/key lifecycle appropriate to the data sensitivity, expiry, replay authorization and conflict UI. Never store bearer tokens in the service worker cache or queued payload.
- Cache invalidation should follow content version/ETag and a bounded retention policy.

## 7. PWA-first acceptance criteria

1. App shell installs on supported browsers and passes manifest/service-worker checks.
2. First install works even when an optional icon or third-party asset is missing.
3. Update from version N to N+1 preserves the current page or gives an explicit refresh prompt; no mixed HTML/chunk versions.
4. Offline launch renders shell and navigation to cached public content.
5. Cached Bible chapters, hymns and published devotionals remain readable after a cold restart and airplane-mode launch.
6. Cache metadata clearly reports last successful sync and partial/complete download state.
7. Private API responses and authenticated user data are never cached by service worker.
8. Sign-out/account switch clears all private client query state.
9. Guest users can read public cached content without creating an account.
10. AI explain, search requiring network, login, favorites, community, dashboard and admin actions show clear offline-unavailable states.
11. Storage quota exhaustion and IndexedDB denial do not crash the reader.
12. API contract tests confirm every client-used tRPC procedure and direct REST route against the NestJS router.
13. Signup tests cover auth success with missing profile, delayed profile creation, profile failure/retry and first-time onboarding.
14. Accessibility tests cover offline banners, loading/error/retry states, keyboard navigation and install/update prompts.

## 8. Migration plan

1. Freeze the currently observed production API contract and list all frontend-used procedures/direct REST endpoints.
2. Generate or share types from the authoritative NestJS router and add contract tests before changing router internals.
3. Implement explicit auth/profile/onboarding states and query-cache cleanup; preserve the current safe role fallback.
4. Audit every current service-worker cache entry against built assets; namespace cache ownership and add update/version strategy.
5. Add an offline content repository abstraction; migrate Bible first using stable book keys and translation/version metadata.
6. Add public hymn and published-devotional read-through cache only after visibility and expiry policy is approved.
7. Keep private user/community data network-only until a threat model and encryption/data deletion plan are approved.
8. Run browser tests for install, update, offline cold launch, cache corruption, quota failure and account switching.
9. Only then label the PWA offline-ready.

**No runtime source, service worker, IndexedDB data, API route, Supabase session or deployment setting was changed during this audit.**
