# Daily Love for Jesus — Architecture Handbook

**Status:** Architecture proposal for review  
**Target branch:** `refactor/microkernel-core-and-plugins`  
**Implementation status:** Documentation only; no runtime, schema, secret, or deployment changes are authorized by this document.

## Purpose

This handbook defines a verifiable path from the current repository to a PWA-first, scalable modular monolith with a small microkernel and independently registered feature plugins. It is not a declaration that the target architecture already exists.

The architecture must preserve existing product behavior and decisions. Unknown behavior is recorded as an open decision, not filled in by assumption.

## Evidence labels

- **Observed:** directly visible in the inspected branch source.
- **Existing documented decision:** recorded in project architecture notes or prior project decisions, but still requires a fresh environment/data check before operational use.
- **Proposed:** target design recommendation, not implemented.
- **Unverified:** requires additional source, database, CI, or product-owner evidence.

## Repository baseline inspected

The inspected remote branch is `refactor/microkernel-core-and-plugins`. The latest GitHub comparison during this audit reports a diverged history relative to `main`. Ahead/behind counts are only snapshots and must be rechecked before any future integration. It must not be merged or rebased as part of this architecture phase.

Observed repository shape:

- `backend/`: NestJS API, feature modules, Drizzle database access and one tRPC integration.
- `app/`: React 19/Vite 7 web client, Hono API runtime, tRPC routers and Drizzle schema.
- `mobile/`: Expo SDK 52 / React Native client.
- `docs/architecture/`: this architecture handbook and source-backed audits.
- `app/public/manifest.json`, `app/public/sw.js`, and registration in `app/index.html`: an initial PWA implementation exists; this is not proof of complete offline or installability behavior.

The repository currently has two API runtimes with overlapping route families, separate database access layers, and duplicate synchronization and seed paths. This duplication must be reconciled before choosing a single production API host or database authority.

## Target architecture in one sentence

A **modular monolith** with one small application kernel, versioned framework-neutral plugin contracts, one authoritative API host, explicit adapters for identity/data/queue/realtime/storage, and separate web-PWA and native-mobile clients.

This is not a microservices mandate. Plugins are modular units in one deployable application until measured operational needs justify service extraction.

## Architecture documents

1. [System context and module boundaries](./system-context.md)
2. [Kernel and plugin contracts](./kernel-and-plugins.md)
3. [Identity, authorization and public access](./identity-access-and-security.md)
4. [Events, queues and scheduled work](./queues-events-and-scheduling.md)
5. [PWA and client architecture](./pwa-client-architecture.md)
6. [Data ownership and integrations](./data-and-integrations.md)
7. [Scalability, operations and verification](./scalability-operations-and-testing.md)
8. [Architecture decisions and open questions](./decisions-and-open-questions.md)
9. [Source-backed API, authorization and data audit](./source-audit.md)
10. [API surface inventory](./api-surface-inventory.md)
11. [Data ownership, schema parity and persistence audit](./data-ownership-matrix.md)
12. [Module dependency and kernel boundary audit](./module-dependency-audit.md)
13. [Verification, test coverage and PWA readiness audit](./verification-readiness-audit.md)
14. [Authorization and permission parity matrix](./authorization-policy-matrix.md)
15. [Authentication, signup and dashboard journey audit](./auth-dashboard-journey-audit.md)
16. [Deployment and API runtime topology audit](./deployment-topology-audit.md)
17. [Background work, queue and delivery audit](./background-work-and-queue-audit.md)
18. [Public access, guest analytics and abuse-protection audit](./public-access-and-abuse-protection-audit.md)
19. [Frontend contract, authentication and PWA offline audit](./frontend-contract-and-pwa-offline-audit.md)
20. [Latest CI run and remediation gates](./ci-latest-run-audit.md)

## Non-negotiable guardrails

- Do not merge this branch into `main`.
- Do not rebase it onto `main` without explicit approval.
- Do not alter production databases, migrations, RLS policies, credentials, environment variables or deployment settings during architecture review.
- Do not remove or silently change current API routes, roles, guest access or user journeys.
- Do not reseed, overwrite or mirror production content as part of architecture work.
- Do not treat frontend route guards as authorization.
- Do not trust client-supplied user IDs, roles, community IDs or ownership claims.
- Do not expose service-role keys or privileged database credentials to browser/mobile clients.
- Do not introduce a queue vendor, cache vendor, message broker or new paid service without a recorded decision.
- Every proposed behavior must be linked to current source evidence or marked as a product decision.
- Implementation begins only after the owner reviews the architecture and resolves blocking questions.

## Delivery sequence

1. Verify the branch and the exact source snapshot.
2. Complete source/API/schema/test inventory.
3. Approve module boundaries and canonical API host.
4. Approve identity, roles, resource scope and guest policy.
5. Approve data ownership and sync policy.
6. Approve durable queue and scheduler implementation.
7. Approve PWA offline and cache policy.
8. Implement one vertical slice at a time with compatibility tests.
9. Validate before any merge or deployment request.

## Definition of architecture completion

Architecture is ready for implementation only when every module has an owner, public contract, dependency list, permission declaration, data ownership declaration, migration plan, health signal and test plan; every open decision marked blocking has an explicit owner-approved answer; and no target-state diagram contradicts the inspected code or established product rules.
