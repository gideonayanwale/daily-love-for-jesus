# PWA and Client Architecture

## 1. Current implementation — observed

The web application is React 19 + Vite 7. The repository currently includes:

- `app/public/manifest.json`.
- `app/public/sw.js`.
- Manifest and Apple web-app metadata in `app/index.html`.
- Service-worker registration from `app/index.html`.
- A cache-first strategy for script/style/image/font requests.
- Network-first navigation behavior with a cached root fallback.
- API requests under `/api/` are skipped by the current service worker.

This is a starting point, not a verified production-ready PWA. The icon assets referenced by the manifest and service worker, HTTPS deployment behavior, update lifecycle, cache correctness and offline user journeys still require verification.

## 2. Product requirement

The web experience should be installable and usable as a PWA on supported browsers. The native Expo app remains a separate client; PWA support does not mean replacing native capabilities or pretending browser APIs exist on every device.

All core public reading experiences should degrade gracefully when offline, subject to content licensing and storage limits.

## 3. Client layers

Proposed web client structure:

- Application shell: routing, navigation, theme, accessibility and install state.
- Feature UI: Bible, hymns, devotionals, community and dashboard modules.
- API client: generated/typed contracts and consistent error handling.
- Auth client: session interaction with the approved identity provider.
- Offline repository: explicitly cacheable public content and user-approved local drafts.
- Sync coordinator: pending user actions with conflict and retry policy.
- Notification adapter: browser push capability detection and permission UX.
- Observability: client errors and performance without leaking personal content.

The web and mobile clients should share API contracts and domain DTOs, not import each other's UI/runtime code.

## 4. Offline policy

| Data category | Default offline policy |
|---|---|
| App shell/static assets | Cache with versioned lifecycle |
| Public Bible content | Cache only approved translations/content; bounded storage |
| Public hymns | Cache approved catalogue/detail records |
| Published public devotionals | Cache bounded recent content |
| Public community landing content | Cache only fields explicitly marked public |
| Authenticated profile/dashboard | Network-only by default |
| Community roster/attendance | Do not persist in shared browser cache by default |
| Private reflections/messages | Do not cache by default |
| Auth tokens/session secrets | Never place in Cache Storage |
| Admin/editorial content | Network-only unless a separately approved encrypted draft design exists |

A cache entry must be partitioned by content visibility and version. Do not use a broad cache-first rule for arbitrary API responses.

## 5. Offline mutations and synchronization

Do not silently queue every failed mutation.

Each offline-capable command must declare:
- Whether offline creation is allowed.
- Whether it is safe to replay.
- An idempotency key.
- Conflict strategy.
- Maximum local retention.
- Whether user confirmation is required before sync.
- What happens after logout or account switch.

Potential examples include personal reading progress and favorites, but the product owner must confirm desired offline behavior. Community attendance, publishing, role assignment, payments (if ever introduced) and other privileged actions should not be replayed offline without a reviewed workflow.

## 6. Service worker requirements

- Version static assets and content caches.
- Use explicit allowlists for cacheable requests.
- Never cache authenticated or privileged API responses by default.
- Avoid caching error responses as successful content.
- Provide a deterministic offline fallback page.
- Handle install, activate, skip-waiting and client refresh without losing user work.
- Notify clients of available updates and let them reload safely.
- Clear user-scoped caches on logout/account switch.
- Bound cache size and content age.
- Handle quota errors and private browsing gracefully.
- Test old-client/new-server compatibility.

## 7. Installability and accessibility

- Correct manifest name, short name, start URL, scope, display and theme metadata.
- Verify 192px and 512px icons exist and are valid.
- Use HTTPS in production.
- Provide a non-intrusive install prompt only when the browser supports it.
- Support keyboard navigation, screen readers, reduced motion and readable offline/error states.
- Do not block core content behind install prompts or notification permissions.

## 8. Push notifications

Browser push is optional and permission-based. It must not be conflated with Expo push tokens. A notification adapter should distinguish web push, FCM/APNs/Expo and in-app notification channels.

Push payloads should contain minimal information and link back to an authenticated/authorized resource. Permission denial must not break the application.

## 9. PWA acceptance tests

- Manifest loads and validates.
- Icon paths resolve.
- Service worker installs and activates.
- App shell loads offline after a successful online visit.
- Public content follows the documented cache policy.
- API errors are not cached as successful responses.
- Authenticated/private data does not leak between users on a shared device.
- Logout clears user-scoped local state.
- Update activation does not strand old clients.
- Offline mutations follow their declared replay/conflict policy.
- Lighthouse/browser installability checks run in CI or release validation where supported.


## 10. Source-backed PWA readiness audit

The current implementation details and risk review are recorded in [verification-readiness-audit.md](./verification-readiness-audit.md).

Observed in the checked-in source:
- Manifest, service-worker registration and both referenced icon files exist.
- Bible chapters have a separate IndexedDB offline store and a batch download flow.
- The service worker uses a broad default cache-first path for all GET requests outside `/api/`; it is not a strict public-content allowlist.
- The service-worker API exclusion matches `/api/` but not the exact `/api` path.
- Activation deletes every origin cache except `devotional-v1`.
- There is no general user-scoped offline mutation queue or broad hymns/devotional offline store identified in this audit.
- Logout/account-switch cleanup of Cache Storage and the Bible IndexedDB is not established by the inspected service worker/hook code.

Do not treat these source observations as a browser installability test. Production manifest delivery, icon validity, HTTPS, offline navigation, cache privacy and update behavior still require browser-based validation.

## 11. Current web PWA baseline — source evidence

See [frontend-contract-and-pwa-offline-audit.md](./frontend-contract-and-pwa-offline-audit.md).

The current app is a Vite/React SPA with a registered service worker and manifest. The worker caches the app shell/static assets, but explicitly bypasses /api/*; therefore the current shell cache does not make server-backed public reading fully offline.

BibleReader has a dedicated IndexedDB chapter cache (DailyLoveBibleDB) and can fall back to cached chapter verses. Hymn and devotional pages use tRPC queries but do not show equivalent local read-through repositories in the inspected page files. Favorites, community, dashboard, authentication and admin operations remain online-dependent.

Do not describe the current product as fully offline-ready. The intended PWA target is offline-first for public read-only content, while private data and mutations remain network-only until a separate threat model and conflict/idempotency design is approved.

The existing service worker deletes every cache name other than its own during activation. Before adding more cache-backed features, scope deletion to an app-owned cache namespace and implement a versioned update strategy.