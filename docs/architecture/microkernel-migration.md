# Microkernel Architecture and Migration Plan

This document is now the entry point for the current architecture handbook:

- [Architecture handbook](./README.md)
- [System context and module boundaries](./system-context.md)
- [Kernel and plugin contracts](./kernel-and-plugins.md)
- [Identity, authorization, public access and security](./identity-access-and-security.md)
- [Queues, events and scheduling](./queues-events-and-scheduling.md)
- [PWA and client architecture](./pwa-client-architecture.md)
- [Data ownership and integrations](./data-and-integrations.md)
- [Scalability, operations and testing](./scalability-operations-and-testing.md)
- [Decisions and open questions](./decisions-and-open-questions.md)

## Status

The linked documents replace the earlier single-file proposal. They distinguish observed source behavior from proposed target behavior and unresolved product decisions.

The current target is a modular monolith with a small microkernel, framework-neutral plugin contracts, a single API host selected only after route/deployment verification, explicit data ownership, server-side authorization, a durable queue abstraction and a PWA-first web client.

## Safety

This is an architecture/documentation phase only. No runtime code, database schema, production data, secrets, environment variables or deployment configuration should be changed until the project owner approves the relevant architecture decisions.

The remote branch `refactor/microkernel-core-and-plugins` must remain separate from `main`. Do not merge or rebase it as part of this work.
