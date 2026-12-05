# Background Work, Queue and Delivery Audit

**Branch inspected:** refactor/microkernel-core-and-plugins  
**Status:** Source-backed operational audit; documentation only  
**Queue/job execution:** Not run  
**Database changes:** None

## 1. Executive findings

The repository has several background or external side-effect paths, but no common durable queue contract.

- NestJS TasksService starts process-local timers from OnModuleInit. The Vercel handler calls app.init(), so these timers are initialized inside each warm NestJS serverless application instance.
- The NestJS Telegram job polls unprocessed database messages every 15 minutes and processes up to 20 sequentially, without a database claim/lease.
- Hono Telegram long polling is disabled when running in a serverless environment. Its fallback is intended for a non-serverless, long-running process when a webhook secret is not configured.
- Both NestJS and Hono webhook paths parse/create unpublished devotional drafts inline after receiving Telegram updates.
- Push notifications are recorded and sent directly inside CommunityService; provider delivery is not queued, retried or receipt-tracked in the inspected code.
- NestJS and Hono sync services independently copy table data. Neither sync implementation is scheduled through a durable queue or uses a shared job registry.
- No outbox, job, lock/lease, retry schedule or dead-letter table appears in either current Drizzle schema.

These are source observations. They do not prove the exact runtime frequency in a particular Vercel instance or the behavior of the connected live databases.

## 2. Background workload inventory

| Workload | Current trigger | Current execution | Current persistence/coordination | Risk |
|---|---|---|---|---|
| Telegram webhook ingestion (NestJS) | Telegram POST /api/telegram/webhook | Insert inbound row, parse message, create unpublished devotional draft, broadcast realtime inline | Telegram message row and devotional row; DB conflict handling depends on schema parity | Request latency includes parsing and broadcast; partial completion possible |
| Telegram manual processing (NestJS) | Admin POST /api/telegram/messages/:id/process | Reads row and calls parser directly | processed flag/devotional ID | No exclusive claim; concurrent processors may duplicate work |
| Telegram polling (NestJS) | setInterval every 15 minutes | Selects up to 20 unprocessed messages and processes sequentially | processed flag only; no lease/retry counter | Every app instance can create its own timer; repeated poison messages can be selected repeatedly |
| Telegram webhook ingestion (Hono) | Hono POST /api/telegram/webhook | Inserts message, parses draft and broadcasts inline | Telegram row and devotional row; no explicit encompassing transaction | Same domain use case implemented twice |
| Telegram long polling (Hono) | Five-minute setInterval only when not serverless and no webhook secret | Calls Telegram getUpdates; inserts and parses each matching channel post | Process-local updateOffset plus DB message deduplication | Offset is process-local; multiple workers can poll same bot; no durable schedule |
| Daily devotional check | NestJS startup warm-up and daily 05:00 UTC timer | Reads today's published devotional and logs whether found | No job table; read-only check | No durable execution record or alerting contract |
| Database health check | NestJS startup warm-up and daily 02:00 UTC timer | Checks Neon/Supabase connection and logs result | Process logs only | Not an operational monitor with durable history/alerting |
| Push notifications | Called by CommunityService business methods | Inserts in-app notifications, reads push tokens and calls Expo HTTP synchronously | Notification rows; no queue or delivery receipt table | Request latency, no retry, notification persistence errors are swallowed |
| Database sync | Privileged HTTP endpoints | Table reads and upserts in Nest/Hono sync service | Per-table row upserts; no job record | Long-running administrative request and dual-writer/conflict risk |
| Chat archive | Explicit service/controller call | Reads messages, creates snapshot, writes object to Supabase Storage and inserts metadata | Snapshot record + object storage | Manual large operation; no durable archive job/lease/retry |
| Realtime devotional broadcast | Inline after Telegram parsing | HTTP POST to Supabase Realtime | Log on HTTP error | Realtime event is a side effect; failure has no durable replay record |

## 3. NestJS serverless timer lifecycle

### Observed source path

- \`backend/src/modules/tasks/tasks.service.ts\` implements Nest \`OnModuleInit\` and \`OnModuleDestroy\`.
- On module init it starts a 10-second warm-up timer, a 15-minute Telegram interval, a daily 05:00 UTC devotional check and a daily 02:00 UTC database health check.
- The class stores NodeJS timer handles in an instance array and clears them in OnModuleDestroy.
- \`backend/src/main.ts\` creates a cached Nest Express app for Vercel and calls \`await app.init()\` before retaining the Express handler.
- The TasksModule is imported into AppModule; there is no serverless-mode conditional in TasksService itself.

### Architectural consequence

Every newly initialized Vercel function process that creates the Nest app also initializes its own TasksService timers. There is no source-level shared leader election, distributed lock, durable schedule record or lease preventing simultaneous instances from running the same periodic task. Serverless runtimes may freeze, recycle or terminate a process; an in-memory timer is not a durable scheduler.

This can cause:
- duplicate Telegram poll/processing attempts across warm instances;
- schedules that do not fire when the platform has frozen or recycled an instance;
- missed executions without a durable run record;
- background activity being coupled to API traffic/cold starts.

Do not assume one timer per Vercel project. Do not treat these timers as a reliable production scheduler.

The Hono polling fallback differs: boot.ts checks that Telegram credentials/channel are present, webhook secret is absent and the runtime is not serverless before starting its five-minute poll interval. The NestJS task interval does not apply that guard.

## 4. Telegram processing details

### NestJS webhook and processing

- The webhook controller is public only in the sense that Telegram does not provide a user session; it validates the configured secret token with a timing-safe comparison and checks the configured channel.
- The controller validates message/chat integer IDs and bounds the message text length.
- TelegramService checks for an existing (message_id, chat_id) record, attempts insert with onConflictDoNothing, then immediately calls the devotional parser.
- The parser may create an unpublished devotional draft and sets the Telegram message's processed flag and devotional ID after a draft exists.
- Realtime broadcast occurs inline after draft creation.
- The task processor later lists up to 20 records with processed=false and calls processMessage sequentially.
- processMessage reads the row then parses; it does not first atomically claim it.
- When input is too short or parsing returns null, the message remains unprocessed. Parser exceptions are logged and return null, with no persisted failure code, retry count or terminal status.

### Hono webhook and polling

- Hono boot.ts has a second Telegram webhook ingestion implementation that inserts the message, calls parseAndCreateDevotional and broadcasts.
- app/api/lib/devotionalParser.ts creates the draft with isPublished=false and sets processed=true only after a devotional ID is available.
- Hono polling fallback uses a process-local updateOffset. It is intentionally disabled for serverless execution and when webhook secret is configured.
- Hono and NestJS parsers are not equivalent: the Hono parser supports structured section markers such as Topic, Declaration of Faith, Daily Capsule, Brother's Keeper and Daily Bible Reading; the NestJS parser in TelegramService uses a simpler title/scripture/body/prayer extraction shape.
- Hono and NestJS webhook code therefore do not currently share one transport-neutral ingestion use case or one parser implementation.

### Idempotency limitation

The source uses database upsert/conflict handling, but the table/index declarations differ across backend and app schema. The backend Drizzle schema does not declare the same Telegram composite uniqueness indexes as app schema. Until the actual deployed database and migration history are verified, do not assume every conflict target is backed by the same deployed constraint.

Even with an inbound-message unique key, that only prevents duplicate source rows. It does not provide exclusive worker claiming, retry accounting, poison-message handling, transactionally consistent draft creation and outbox delivery.

## 5. Push notification delivery

CommunityService.sendPushNotification currently:
1. Resolves recipients from explicit user IDs or active group members.
2. Builds in-app notification rows.
3. Attempts to insert those rows; on failure it logs and continues.
4. Reads push tokens.
5. Sends messages directly to Expo's push endpoint.
6. Returns a count based on request message length and provider JSON body; it does not persist a delivery job or receipt in the inspected method.

The request does not atomically commit the business action, in-app notifications and push intent. A provider timeout can return failure after provider acceptance; retrying manually could duplicate delivery. A non-2xx response is not explicitly checked before the result body is returned. No retry/backoff/dead-letter flow is visible in this service.

Target behavior:
- Persist the in-app notification and a minimal push-delivery outbox record in the same database transaction as the business event (where the DB supports the transaction).
- Let workers deliver push asynchronously with per-token idempotency, bounded retries and provider receipts.
- Distinguish accepted, delivered, rejected, transient failure and permanently invalid token.
- Never block core attendance/announcement/group actions on Expo availability.
- Do not expose provider credentials or allow a client to choose arbitrary recipient IDs without authorization.

## 6. Sync is not a queue

Two independent sync implementations exist.

### NestJS SyncService

- Table list: users, devotionals, communities, Bible books and hymns.
- Uses \`limit(500)\` with no pagination cursor/offset.
- Performs per-row upserts sequentially.
- The all direction loops Supabase→Neon then Neon→Supabase for each table.
- User rows created from Supabase are assigned role user; conflict updates preserve existing Neon role fields, but Neon→Supabase writes the full row.
- Per-table results record row count, duration and errors, but there is no persistent job state or resumable checkpoint.

### Hono dbSync

- User, Bible book and hymn copies are Supabase→Neon; devotionals and communities are bidirectional.
- It reads an entire table into memory before slicing writes into chunks of 500; chunking does not bound source read memory.
- Users are copied with role user and onConflictDoNothing to avoid overwriting the Neon-controlled profile role.
- Other tables compare updatedAt values where configured and use upserts.
- It has its own syncUserToAllDbs path that selects Neon as primary when present, then optionally mirrors to Supabase.

The implementations differ in pagination, chunking, conflict behavior and role preservation. Neither should be treated as the queue implementation for feature work. The target is one authoritative writer per domain and explicit one-way projections with checkpointed jobs, not generic bidirectional synchronization.

No sync endpoint or sync operation was called during this audit.

## 7. Proposed durable work architecture

This is a target design, not implemented.

### 7.1 Kernel-owned ports

Define framework-neutral interfaces for:
- \`Outbox.append(event, idempotencyKey, occurredAt)\`
- \`JobQueue.enqueue(jobType, payloadVersion, idempotencyKey, availableAt)\`
- \`JobWorker.claim(queue, leaseDuration, batchSize)\`
- \`JobWorker.ack(jobId, leaseToken)\`
- \`JobWorker.retry(jobId, leaseToken, nextAttemptAt, safeErrorCode)\`
- \`JobWorker.deadLetter(jobId, leaseToken, safeErrorCode)\`
- \`Scheduler.register(scheduleId, rule, jobType, timezone)\`
- \`EventPublisher.publish(eventEnvelope)\`

Feature plugins own job definitions, input validation and idempotent use cases. Infrastructure adapters own PostgreSQL operations and external providers.

### 7.2 Durable job record

A candidate PostgreSQL job/outbox row needs:
- immutable job ID and event/job type;
- schema/payload version;
- minimal validated JSON payload;
- stable idempotency key;
- status (pending, leased, succeeded, retryable, dead-lettered, cancelled);
- available/next-attempt time;
- attempt count and maximum attempt policy;
- lease owner, lease token and lease expiry;
- created/updated/started/completed timestamps;
- safe error code and correlation/trace ID.

The event intent should be committed with the source business state in the same transaction. Workers claim a bounded batch with database concurrency controls such as row locking/skip-locked semantics, use a lease, and acknowledge only with the lease token. Expired leases can be reclaimed.

This is at-least-once delivery. Every handler must be idempotent; a queue does not promise exactly-once execution.

### 7.3 Work type separation

| Work type | Source transaction | Worker action | Retry behavior |
|---|---|---|---|
| Telegram inbound | Store verified normalized source message + outbox job | Parse into unpublished devotional draft; mark source as processed or terminal-invalid | Retry transient DB/provider errors; invalid payload goes to terminal/review state |
| Devotional realtime | Commit draft/publish state + outbox event | Broadcast minimal invalidation event after commit | Retry with dedupe key; event loss must not change editorial state |
| Push notification | Commit in-app notification + push intent | Send to each registered token; save provider receipt | Retry transient errors; invalidate permanent token failures |
| Daily reminders/checks | Durable schedule registration and due-job materialization | Execute idempotent check/reminder action | One run record per scheduled occurrence; lock prevents duplicate concurrent runs |
| Data projection | Commit source version/change marker | Apply one-way projection using version/sequence checkpoint | Resume from checkpoint; quarantine schema conflicts |
| Chat archive | Create archive job with channel/scope and requested range | Snapshot/upload, verify object, persist archive metadata | Retry safely with stable snapshot key and temporary object cleanup |
| Cleanup/retention | Durable scheduled job | Delete/archive rows only under approved retention policy | Idempotent bounded batches and audit record |

### 7.4 Worker deployment

For the Vercel production topology currently observed, keep request handling and workers separate:
- API services validate requests, perform authorized state transitions and commit outbox intent.
- A single dedicated worker process/service drains jobs and schedules due work.
- Worker process coordination uses durable leases and concurrency limits, not one in-memory timer per API instance.
- If a dedicated always-on worker is not available, use an approved external scheduler/queue trigger to invoke a small bounded worker endpoint; still keep durable jobs, leases and idempotency in the database.
- Avoid a new queue vendor until throughput, cost and hosting constraints are measured.

No worker service, queue vendor or schema migration has been selected.

## 8. Scaling, retries and operational rules

- Treat provider calls as unreliable and potentially duplicated.
- Keep retryable failure state separate from terminal business validation errors.
- Exponential backoff must include jitter and max delay; do not retry permanent 4xx/invalid payload failures indefinitely.
- Enforce maximum attempts and dead-letter/manual replay with audit.
- Limit concurrency by provider quotas and database connection pool size.
- Do not log tokens, secret headers, full private chat or devotional drafts.
- Every job must have correlation ID, safe error code, duration, attempt count and source event ID.
- Expose queue age, queue depth, retry count, dead-letter count, oldest pending job and worker heartbeat.
- Use graceful shutdown to stop new claims and let active leases finish or expire.
- Keep all time values UTC in persistence; each schedule declares an explicit timezone and daylight-saving policy.
- Use a monotonic schedule occurrence key so retries cannot create multiple reminders for one scheduled time.
- Reconcile outbox rows with source aggregates and provider receipts.
- Public APIs may only enqueue allow-listed job types through server-side use cases; never accept arbitrary queue topic names or privileged commands from client payloads.

## 9. Migration sequence

1. Choose the authoritative application database and verify transaction support/configuration.
2. Agree on job semantics and minimal event envelope.
3. Implement outbox repository/worker ports in the kernel; do not add a vendor SDK to feature modules.
4. Add database/job integration tests for lease contention, crash recovery, retry, idempotency and dead-letter replay.
5. Migrate one low-risk notification or realtime invalidation side effect first.
6. Migrate Telegram ingestion to one durable pipeline while preserving unpublished draft behavior and editorial approval.
7. Migrate scheduled checks/reminders away from TasksService timers.
8. Convert sync to approved one-way projection jobs only after table authority and migration history are settled.
9. Add archive jobs and retention only after records/tenant retention rules are approved.
10. Disable old process-local timers and alternate pollers only after worker parity and production observability are proven.

## 10. Blocking decisions

- Which database is authoritative and where can one transaction atomically store domain state plus outbox?
- Is the current NestJS Vercel API host expected to remain the production host?
- Which worker hosting is available without introducing an unwanted paid service?
- What is the Telegram parsing invalid-message policy: terminal rejected, manual review or retry?
- Should every Telegram post become an unpublished draft, preserving the current behavior?
- Which platform users can manually reprocess Telegram messages?
- What are the Expo push retry/expiry and token invalidation rules?
- Which sync domains remain as one-way projections, and which duplicate database copies can be retired?
- Which chat/archive retention and deletion rules have owner approval?
- Which timezone should the user-facing daily devotional schedule use? Existing scheduler uses UTC 05:00 and UTC 02:00 for operational checks, but product reminder time has not been established.

**No timers were run, no webhook was sent, no queue was created, no sync/seed/migration was executed, and no runtime code was changed.**
