# Events, Durable Queues and Scheduling

## 1. Current behavior — observed

The inspected repository has background work, but not yet a verified general-purpose durable queue abstraction:

- NestJS `TasksService` uses in-process timers for devotional checks, Telegram processing and database health checks.
- Telegram processing polls for unhandled messages and processes them sequentially.
- Hono runtime code contains Telegram webhook ingestion and a polling fallback for non-serverless environments.
- Telegram ingestion checks for duplicate message IDs before storing messages.
- Realtime broadcasts are sent after devotional creation in the Hono webhook path.
- These processes are tied to application runtime lifecycle and can be duplicated when multiple instances run.

An in-memory timer or a database row marked unprocessed is not, by itself, a durable distributed queue.

## 2. Target queue contract

The queue port should provide:

- Typed job names and versioned payload schemas.
- Durable enqueue and acknowledgement.
- At-least-once delivery semantics.
- Idempotency keys and deduplication.
- Bounded retry policy with exponential backoff and jitter.
- Visibility timeout/lease and safe recovery of abandoned jobs.
- Dead-letter state and operator replay.
- Per-queue concurrency and rate limits.
- Job timeout and cancellation where safe.
- Attempt count, timestamps, error classification and trace correlation.
- Graceful worker shutdown and bounded draining.
- Metrics for queue depth, age, success, failure and retry rate.

Exactly-once execution must not be promised. The system should make side effects idempotent and tolerate repeated delivery.

## 3. Job lifecycle

Suggested lifecycle:

```text
created → queued → leased → running → succeeded
                    │         │
                    │         ├── retryable failure → delayed retry
                    │         └── permanent/exhausted failure → dead-letter
                    └── lease expires → eligible for recovery
```

State transitions must be atomic. A worker must claim work using a concurrency-safe mechanism (e.g. row locking/lease semantics if PostgreSQL is selected).

## 4. Transactional outbox

When a business transaction must trigger asynchronous work, use an outbox record written in the same transaction as the domain change:

1. Validate the command and authorize the actor.
2. Apply the domain state change.
3. Insert an outbox event/job record in the same database transaction.
4. A dispatcher claims pending outbox records.
5. The worker handles the event idempotently.
6. The dispatcher records completion or retry state.

This prevents the failure case where the business row commits but the process crashes before the queue publish call.

Whether the outbox is stored in the canonical application database is contingent on the data ownership decision.

## 5. Domain events

Events describe facts that have already happened, not commands disguised as events.

Examples of candidate events:
- `DevotionalPublished`
- `TelegramMessageReceived`
- `CommunityMemberAdded`
- `SundaySchoolAssignmentPublished`
- `ReadingProgressRecorded`
- `NotificationRequested`

Each event should carry:
- Event ID.
- Schema version.
- Occurrence time.
- Actor/principal reference where applicable.
- Tenant/community scope where applicable.
- Aggregate/resource ID.
- Correlation/causation IDs.
- Minimal payload; avoid secrets and unnecessary personal data.

Consumers must validate event version and authorization context before performing privileged side effects.

## 6. Telegram ingestion flow

Proposed safe flow:

1. Verify Telegram webhook secret and configured channel.
2. Validate payload schema and size.
3. Deduplicate by stable Telegram chat/message identity.
4. Persist the inbound message and an ingestion job/outbox record atomically.
5. Return an acknowledgement promptly after durable persistence.
6. Worker parses the message and creates a devotional draft or candidate according to the approved product rule.
7. Publication remains subject to the authorized editorial workflow; do not assume every Telegram message should be public immediately.
8. Emit a devotional event after the approved state transition.
9. Realtime/push consumers deliver updates independently and idempotently.

The current source appears to parse and create devotional content in the webhook path. Whether that should remain auto-publish or become draft-first is a product decision, not something this architecture document changes.

## 7. Scheduling

Scheduled jobs should be registered by plugins but executed by a scheduler/worker adapter.

Requirements:
- No assumption that one web process runs continuously.
- No process-local interval as the only scheduler in horizontally scaled production.
- Use UTC instants for execution and explicit IANA timezone rules for user-local schedules.
- Persist a unique execution key for each logical scheduled occurrence.
- Use bounded batches and checkpointing.
- Support missed-run policy (skip, catch up once, or replay) per job.
- Prevent duplicate concurrent execution.
- Record run status and duration.
- Separate schedule definition from worker execution.

## 8. Technology choice — intentionally undecided

Do not add Redis, BullMQ, RabbitMQ, cloud queues, or a new queue vendor before answering the hosting and workload questions.

A PostgreSQL-backed queue/outbox may reduce infrastructure cost and fit the current data stack, but it must be evaluated for:
- Expected job volume and concurrency.
- Lock contention and table growth.
- Retention and archival.
- Connection pool constraints.
- Serverless worker support.
- Operational recovery and observability.

A dedicated broker may be justified later by throughput, isolation or delivery requirements. The architecture should keep the queue port replaceable.

## 9. Job security

- Only trusted server-side code can enqueue privileged job types.
- Public endpoints cannot select arbitrary job names or inject internal payload fields.
- Job payloads are validated again by workers.
- Actor and tenant context is recorded at enqueue time and revalidated where current authorization matters.
- Secrets are referenced through secret managers/configuration, never serialized into job payloads.
- Queue dashboards and replay operations require privileged authorization and audit logs.

## 10. Required tests

- Duplicate enqueue and duplicate delivery.
- Worker crash before and after side effect.
- Lease expiry and recovery.
- Retry/backoff and dead-letter transitions.
- Poison message handling.
- Outbox atomicity.
- Concurrent worker claims.
- Rate and concurrency limits.
- Graceful shutdown.
- Scheduled job duplicate prevention and timezone boundary behavior.
- Unauthorized enqueue/replay attempts.


## 10. Current background-work baseline — source evidence

The detailed implementation comparison is in [background-work-and-queue-audit.md](./background-work-and-queue-audit.md).

The current implementation does not yet contain the durable queue model described in this document:
- NestJS TasksService starts process-local timers in OnModuleInit. The Vercel handler calls app.init(), so the timers are initialized in serverless app instances without a shared lease or leader election.
- NestJS Telegram processing selects up to 20 unprocessed messages every 15 minutes and processes them sequentially. There is no atomic worker claim, attempt counter, lease, durable retry schedule or dead-letter state.
- Hono long polling is explicitly disabled for serverless execution and is a non-serverless fallback only when webhook mode is not configured.
- Both Telegram HTTP ingress implementations parse devotional content inline and create unpublished drafts; their parsing implementations differ.
- CommunityService sends Expo push notifications directly in the request path after attempting an in-app notification insert. There is no durable push delivery queue or persisted provider receipt in the inspected method.
- NestJS and Hono sync remain separate bulk copy implementations, not a queue-backed projection worker.
- Neither current Drizzle schema defines an outbox/job/lease/dead-letter table.

The current production Vercel builds use root multi-service configuration and route /api to NestJS. The existing Hono polling guard does not protect the NestJS TasksService timer. No background process or queue was started during this audit.