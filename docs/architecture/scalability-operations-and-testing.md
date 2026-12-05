# Scalability, Operations and Verification

## 1. Scaling model

Start with a modular monolith and scale measured bottlenecks. Do not introduce microservices simply because the architecture uses plugins.

Target deployment roles may be separated operationally:
- Stateless API host.
- Background worker process.
- Scheduler/dispatcher.
- PostgreSQL database.
- Optional cache/object storage/realtime providers.

These may share a deployment initially if the hosting platform supports safe process lifecycle and resource limits. The API must not rely on one in-memory process for durable work.

## 2. Horizontal scaling requirements

- API instances are stateless between requests.
- Sessions are validated through the identity provider; no process-local session authority.
- Durable jobs and scheduled execution are shared across instances.
- Idempotency protects retried requests and jobs.
- Rate limits use a shared store or a carefully defined edge policy when multiple instances are deployed.
- Database connection pools are bounded across all instances.
- Read-heavy public content can use bounded caching with explicit invalidation/versioning.
- Tenant-scoped queries use appropriate indexes and query limits.
- Long-running work is moved out of request handlers.
- WebSocket/realtime delivery uses a shared provider, not process-local state.

## 3. Caching

Cache only data with a defined visibility and freshness policy.

For every cache define:
- Key shape and tenant/user scope.
- TTL and invalidation trigger.
- Whether stale reads are acceptable.
- Whether the value contains personal or private data.
- Cache stampede protection.
- Maximum object size and memory limits.
- Behavior when the cache is unavailable.

Public Bible/hymn/catalogue reads may be candidates. Personal profiles, reflections, rosters and admin data require stricter controls.

## 4. Database capacity

- Bound max connections per API/worker instance.
- Avoid creating duplicate connection pools in parallel API runtimes.
- Use indexes based on observed query plans.
- Paginate all potentially unbounded lists.
- Add statement and request timeouts.
- Monitor slow queries, pool wait time and connection exhaustion.
- Use read replicas only after consistency requirements are defined.
- Keep transactions short; never hold DB locks while calling external services.

## 5. Observability

Every request/job should carry:
- Request or job ID.
- Correlation ID.
- Plugin ID/version.
- Operation name.
- Duration and outcome.
- Safe actor and tenant references where permitted.

Metrics:
- Request rate, latency and error rate.
- Authentication failures and authorization denials.
- Database latency/pool saturation.
- Queue depth, oldest-job age, retries and dead letters.
- Plugin readiness and health.
- Realtime delivery failures.
- PWA cache/offline errors (without private content).
- External integration rate limits and timeouts.

Logs must redact tokens, passwords, service keys, private message bodies and sensitive payloads.

## 6. Resilience

- Set explicit timeouts for external dependencies.
- Retry only transient failures and only when the operation is idempotent.
- Use bounded exponential backoff with jitter.
- Apply circuit breaking where repeated dependency failure can cause cascading load.
- Provide degraded read-only modes only where product policy allows them.
- Never report a write as successful before its authoritative transaction commits.
- Expose readiness separately from liveness.

## 7. Security and abuse controls

- Rate-limit login, signup, password reset, public search and expensive endpoints.
- Enforce request size limits.
- Validate webhook secrets and payload signatures.
- Prevent replay/duplicate ingestion.
- Apply tenant-scoped authorization before data access.
- Audit privileged role and ownership changes.
- Keep secrets out of build artifacts and client bundles.
- Scan dependencies and generated artifacts.
- Review CORS, cookie flags, CSRF posture and trusted proxy configuration for the actual deployment topology.

## 8. Test pyramid

Required gates before implementation is considered complete:

**Static**
- Formatting/lint.
- TypeScript checks for every workspace.
- Dependency and secret scanning.

**Unit**
- Kernel registry/lifecycle.
- Plugin contracts.
- Domain rules and state transitions.
- Authorization policies.
- Queue retry/idempotency behavior.

**Integration**
- API adapters and route parity.
- Identity provider test doubles.
- Database repositories and migrations.
- Outbox/worker integration.
- Webhook ingestion.
- Realtime and notification adapters.

**End-to-end**
- Guest public viewing.
- Signup → profile provisioning → onboarding → dashboard.
- Login/logout/session expiry.
- Role and tenant isolation.
- Sunday School teacher/student flows.
- Community owner/admin flows.
- Admin/elevated-admin/superadmin flows.
- PWA install/offline/update/logout.
- Telegram ingestion and duplicate handling.

**Release**
- Production build for web/API/mobile.
- Container build if used.
- Preview deployment smoke tests.
- Migration dry-run and rollback/forward-fix review.
- Security review.
- Performance test against a documented workload.
- Recovery/restore exercise for critical data.

## 9. Definition of done

A feature is done only when:
- Its contract is documented.
- Its owner and data scope are explicit.
- Its authorization matrix is tested.
- Its failure and retry behavior is documented.
- Its logs/metrics are useful and redacted.
- Its API/client compatibility is verified.
- Its migration and rollback are reviewed.
- Its unit, integration and end-to-end tests pass.
- Existing guest and authenticated journeys have no regression.

No green build or passing test is claimed by this document. The inspected remote source was not executed in this architecture-only pass.


## 10. Existing test and CI baseline — source audit

See [verification-readiness-audit.md](./verification-readiness-audit.md) for exact files and coverage.

The inspected tree contains five app test files covering a focused set of authentication context, tRPC middleware, community authorization/offline log idempotency/invite joining, anonymous analytics limiting and browser Supabase client behavior. No backend or mobile unit-test files or browser E2E suite were found in the inspected test-file search.

The backend package's `test` script is a TypeScript `--noEmit` check, not a test runner. The CI workflow compiles the backend in its build job, tests the app with Vitest, typechecks mobile and runs a targeted `lint:ui` file list. It does not run the full app lint command, backend unit/integration tests, mobile tests or browser-based PWA tests.

The test pyramid in this document is a required target gate. It is not a statement that the current repository already meets it. No test execution or pass claim is made by the source audit.