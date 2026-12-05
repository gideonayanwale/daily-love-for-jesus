# Public Access, Guest Analytics and Abuse-Protection Audit

**Branch inspected:** refactor/microkernel-core-and-plugins  
**Status:** Source-backed security audit; documentation only  
**Security tests executed:** None  
**Live IP/analytics records inspected:** No

## 1. Executive findings

The repository intentionally permits anonymous public reading and has a separate guest-analytics path. These must remain distinct from account identity and privileged application operations.

- Bible and hymns read routes are public in the NestJS and Hono source.
- Devotional public reads filter to published rows in the inspected service/query paths.
- Hono publicQuery allows a truly anonymous request but rejects a supplied invalid/expired credential.
- The Hono boot middleware logs only anonymous GET traffic when the client supplies an explicit analytics-consent header and a UUID-shaped anonymous session ID.
- The visitor IP is HMAC-SHA256-derived with appSecret before being stored in auditLogs.ipAddress; raw IP is not placed in that row by the shown code. If appSecret is absent, the stored IP field is null.
- The analytics limiter is process-local, keyed by IP + page path, defaults to a 60-second window and a 20,000-entry bound.
- The analytics database write is fire-and-forget; the response path does not wait for completion.
- The admin visitor-log query is restricted by strictAdminQuery to admin/superadmin and returns the pseudonymous IP field, path, user agent and metadata.
- NestJS AI explain is a public endpoint with input length bounds but no endpoint-level quota/rate limit visible in the controller/service. The provider calls can incur cost/limits and have no visible durable usage accounting.
- Profile update endpoints accept profile fields rather than role values and preserve the server-loaded role. Elevated-role changes are a separate privileged procedure, but the audited mutation has a multi-write transaction gap across role update, audit log and secondary DB mirror.

No live visitor record or secret was inspected.

## 2. Public read contract

### Source behavior observed

| Resource | Guest access | Visibility protection |
|---|---:|---|
| Bible books/chapters/verses/search | Yes | Read-only catalogue/query paths |
| Hymns/list/detail/search | Yes | Read-only catalogue/query paths |
| Devotional today/list/detail | Yes | Query/service filters isPublished=true |
| Public visitor landing / public content routes | Yes | Client route does not itself authorize private data |
| Favorites / personal progress | No | Authenticated caller context required |
| Community rosters, attendance, teacher reports, reflections | No | Authenticated context plus service membership/role checks |
| Draft/unpublished devotional | No via public read query | Server query must retain published filter; never rely only on UI visibility |
| Platform admin lists and mutations | No | Platform role middleware and service-level checks |

### Required invariant

A public route may expose only explicitly public content. A visitor must not gain access to:
- unpublished devotional drafts or moderation metadata;
- private profile details or user identifiers;
- community membership lists, private group records or student progress;
- reflections, private follow-up notes, attendance contact details or private chat;
- audit/security logs, provider tokens, internal IDs not required for public content or service credentials.

The server-side query must enforce publication and visibility conditions. A hidden button, client router or public page wrapper is not authorization.

## 3. Invalid credential and anonymous distinction

Hono request context distinguishes:
- no credential: potentially anonymous;
- valid credential: authenticated principal loaded from Supabase and application profile;
- supplied but invalid/expired credential: authError, rejected by publicQuery and protected procedures.

This is the correct distinction to preserve in the shared authentication port. An invalid token must not silently fall back to guest behavior on a protected or public procedure where a credential was supplied.

The NestJS SupabaseAuthGuard similarly permits a missing credential only on @Public handlers and rejects an invalid supplied credential.

## 4. Anonymous visit telemetry

### Conditions required for a visit log

The Hono boot middleware logs only when all relevant conditions hold:
1. Method is GET.
2. No bearer token and no supported auth cookie are present.
3. Header x-analytics-consent equals granted.
4. Header x-anonymous-session contains a UUID-shaped value.
5. Request is not classified as a static asset.
6. The process-local IP+path limiter allows the event.

The path uses a validated x-client-path header when it matches the restricted path pattern, otherwise the request URL pathname. Query strings are removed from the client path.

### Stored data

The audit row includes:
- action anonymous_visit and resourceType page;
- resourceId containing the selected page path;
- actorId null;
- ipAddress containing a truncated HMAC-derived pseudonym when appSecret is configured, otherwise null;
- userAgent from the request header;
- metadata including method, timestamp, supplied sessionId and consentVersion v1.

This is pseudonymous analytics, not anonymous data in the strict sense: a stable HMAC key and a stable session ID can correlate visits. The user-agent may also contribute to re-identification. Define a purpose, notice, retention window, access boundary and deletion process. Do not reuse the analytics identifier as an authentication or authorization principal.

### Rate limiter limitations

The AnonymousVisitRateLimiter:
- keys by network address + path rather than the user-supplied session ID;
- has a 60-second default interval;
- bounds its local map to 20,000 entries and evicts expired/old entries.

The limiter is in process memory. It is not shared across Vercel instances, worker instances or regions. A visitor can therefore be logged again by another instance during the same time window. The implementation also depends on the platform's trusted proxy headers for the IP address; do not trust arbitrary client-supplied X-Forwarded-For values without verifying the Vercel proxy chain.

### Fire-and-forget reliability

The write is launched in a detached async function with a catch, then the request middleware immediately continues. This prevents analytics persistence errors from failing the public page request, but it is best-effort: serverless termination/freezing may occur before the database write completes. This is acceptable only if analytics is explicitly non-critical and loss is tolerated.

If analytics completeness becomes a requirement, use a bounded async ingestion path or durable outbox; do not block public reading on slow analytics storage.

## 5. Public AI and cost-abuse exposure

### Observed endpoint

NestJS exposes POST /api/ai/explain as @Public. The controller:
- validates a non-empty scripture reference up to 200 characters;
- validates verse text up to 5,000 characters;
- bounds optional userContext to 2,000 characters.

The service calls Gemini first, then tries configured OpenRouter free models, then returns curated commentary fallback. API keys remain server-side in ConfigService/environment variables.

The authenticated POST /api/ai/sermon-notes path requires a valid Supabase session and bounds transcript length to 15,000 characters and title to 200.

### Missing protections not found in the inspected path

No explicit endpoint-level request rate limiter, per-IP/user quota, daily provider budget, concurrency limit, usage ledger, cache, provider timeout/abort policy or cost alert was found in the inspected AI controller/service. The absence is scoped to the inspected application path; external Vercel/WAF/account limits were not examined.

### Target policy

Keep scripture explanation public only if the owner wants that feature public. Add:
- edge/IP rate limit for anonymous traffic, with trusted proxy configuration;
- short-lived cache keyed by normalized scripture + versioned prompt/model + bounded user context policy;
- global concurrency cap and provider timeout;
- daily/monthly budget guard and circuit-breaker fallback;
- usage ledger that stores model, source, duration, response status and approximate token/cost metadata without unnecessary raw personal context;
- maximum payload and response size, schema validation of model JSON and safe output handling;
- per-user quota for authenticated sermon summaries;
- abuse telemetry and clear response when the free budget is exhausted.

Do not make unauthenticated visitors able to trigger unbounded provider calls. Do not require login for all Bible reading merely to protect the AI endpoint; protect the costly capability separately.

## 6. Profile updates and role protection

### Positive controls observed

- NestJS UpdateProfileDto accepts name and avatar only.
- The app Hono auth.updateProfile Zod input accepts name and avatar only and constructs the upsert using ctx.user.role, not a client-supplied role.
- The profile id is taken from the authenticated principal, not an arbitrary userId in the request body.
- Role appointment is a separate superAdminQuery in Hono, has self-promotion protection and checks allowed target roles before updating.
- The Hono role mutation writes an audit_logs record.

### Remaining role-update concerns

- The role update, audit-log insert and secondary database mirror occur as separate operations in the current Hono procedure, without a cross-write transaction/outbox. A failure after the primary role update can leave an incomplete audit or stale mirror.
- NestJS has a different role-promotion service path and authorization rules; do not combine them without the role hierarchy decision in authorization-policy-matrix.md.
- Direct Supabase/PostgREST role-column privileges remain a separate verification requirement. The application schema's row-level self-update policy does not by itself prove that a client cannot change an allowed column.
- AuthService.updateProfile mirrors profile changes asynchronously to a secondary database. The response does not wait for mirror completion.

The target should use a single server-side role-assignment use case, actor/target policy, transactionally recorded audit event and one-way profile projection. Client profile updates cannot include role, tenant ownership, group memberships or admin flags.

## 7. Guest and analytics privacy rules

Before changing the current visitor tracking:
- Maintain explicit opt-in semantics. Do not infer consent from page load, URL parameters or the existence of a session ID.
- Keep analytics separate from operational security audit logs.
- Do not store raw IP if a pseudonymous keyed hash meets the stated purpose.
- Set a documented secret rotation strategy; rotation changes linkage across time and should not reveal old identifiers.
- Define retention and deletion; enforce database cleanup rather than indefinite row growth.
- Keep viewer/admin access restricted and audited.
- Do not add session IDs, user agents or hashed IP to public API responses.
- Validate the actual trusted proxy chain; never let a client select the recorded IP.
- Avoid logging private content, tokens, user notes or message bodies as analytics metadata.
- Ensure opt-out stops future logging and consider whether prior records need removal or expiry.

## 8. Required security tests

- Anonymous Bible, hymns and published devotional reads succeed.
- Draft/devotional moderation data and personal/community data stay unavailable to guest callers.
- Invalid/expired supplied token is rejected rather than treated as anonymous.
- Public route rejects malformed content identifiers and bounded query violations.
- Consent absent/denied never creates a visitor row.
- Authenticated request never creates an anonymous_visit row.
- Client cannot forge user/session identity to gain protected access.
- Client-supplied user ID or role never changes profile owner or platform role.
- Role mutation rejects self-promotion, invalid target roles and unauthorized actors.
- Role change and audit record remain consistent when secondary DB is unavailable.
- Analytics path normalization prevents query-string/long arbitrary-path storage.
- Proxy-header spoofing test proves only trusted proxy data determines visitor key.
- Cross-instance rate-limit behavior is measured or replaced with a shared limiter if required.
- Public AI rate, quota, budget, concurrency and provider-timeout limits are tested independently of ordinary public reads.
- Guest consent, retention and deletion behavior is tested.
- Public reads remain available when analytics storage is down.

**No public endpoint, analytics policy, AI quota, role, profile, database row or runtime behavior was changed during this audit.**
