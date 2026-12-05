# Microkernel and Plugin Contracts

## 1. Purpose

The kernel is the smallest stable runtime foundation. It coordinates plugins; it does not contain the Bible, devotional, community or Sunday School business rules.

This design is a modular monolith. Plugin boundaries are logical and enforceable in code, but plugins do not need separate deployments.

## 2. Kernel responsibilities

The kernel may own:

- Plugin manifest validation and registration.
- Dependency ordering and lifecycle orchestration.
- Typed request context and request correlation IDs.
- Ports for identity, permissions, repositories, events, jobs, configuration and logging.
- Route and RPC registration adapters.
- Health/readiness aggregation.
- Configuration schema validation.
- Error normalization and audit hooks.
- Version compatibility checks for plugin contracts.

The kernel must not own:

- Feature-specific persistence queries or schemas.
- Business workflows such as devotional publication or teacher assignment.
- Direct vendor SDK usage.
- UI state, offline content decisions or PWA cache logic.
- Product-specific role names embedded in generic kernel logic.

## 3. Plugin manifest

Each plugin declares:

- Stable identifier and semantic version.
- Contract API version.
- Required and optional plugin dependencies.
- Required capabilities/permissions.
- Route/RPC registrations.
- Event subscriptions and publications.
- Job definitions.
- Owned data resources and migrations.
- Health checks.
- Startup/shutdown hooks.
- Whether it is required for overall readiness or optional.

The manifest is declarative and validated at startup. It must not permit arbitrary user-uploaded code or remote code execution.

## 4. Illustrative framework-neutral contract

```ts
export interface PluginManifest {
  id: string;
  version: string;
  contractVersion: string;
  required: boolean;
  dependsOn: string[];
  capabilities: string[];
}

export interface ApplicationPlugin {
  manifest: PluginManifest;
  register(context: PluginRegistrationContext): Promise<void>;
  start?(context: PluginRuntimeContext): Promise<void>;
  stop?(context: PluginRuntimeContext): Promise<void>;
  health?(context: PluginRuntimeContext): Promise<PluginHealth>;
}

export interface PluginRegistrationContext {
  routes: RouteRegistryPort;
  rpc: RpcRegistryPort;
  events: EventPublisherPort & EventSubscriberPort;
  jobs: JobDefinitionRegistryPort;
  permissions: PermissionRegistryPort;
  config: PluginConfigPort;
  logger: LoggerPort;
}

export interface PluginRuntimeContext {
  identity: IdentityPort;
  authorization: AuthorizationPort;
  repositories: RepositoryRegistryPort;
  clock: ClockPort;
  ids: IdGeneratorPort;
  logger: LoggerPort;
}
```

This is a design sketch, not production-ready code. Exact types, error contracts and package names must be aligned with the chosen API host and existing TypeScript configuration before implementation.

## 5. Lifecycle

Expected lifecycle:

1. Load statically trusted plugin manifests.
2. Validate IDs, versions, required dependencies and capabilities.
3. Detect duplicate IDs and dependency cycles.
4. Build a deterministic dependency graph.
5. Register routes, RPC procedures, event handlers and job definitions.
6. Validate all required registrations.
7. Start plugins in dependency order.
8. Report readiness only after required plugins and infrastructure dependencies are healthy.
9. On shutdown, stop accepting work, drain in-flight jobs within a bounded grace period, then stop plugins in reverse dependency order.

Startup must be deterministic. Plugin registration must not perform irreversible business actions or mutate production data.

## 6. Isolation and failure policy

- A plugin cannot read another plugin's private implementation state.
- Plugin failures are scoped: an optional analytics plugin should not block public Bible reading.
- A required dependency failure marks dependent plugins unavailable.
- Health status distinguishes `healthy`, `degraded`, and `unavailable`.
- Errors are typed and mapped at the API boundary.
- Plugin permissions are declared but still enforced at every protected operation.
- A manifest declaration is not proof of authorization.

## 7. Versioning and compatibility

- Plugin IDs are immutable once deployed.
- Contract versions use explicit compatibility rules.
- Breaking contract changes require a migration window or coordinated version bump.
- Events include schema versions.
- API routes have explicit versions or compatibility guarantees.
- Old clients continue to work until a documented deprecation window ends.

## 8. Testing requirements

- Manifest schema tests.
- Duplicate ID and missing dependency tests.
- Dependency cycle tests.
- Deterministic registration-order tests.
- Startup and shutdown lifecycle tests.
- Optional plugin failure isolation tests.
- Required plugin readiness tests.
- Contract compatibility tests.
- Cross-plugin dependency boundary tests.
- Authorization tests for every registered route/RPC operation.

## 9. First implementation slice

After approval, implement only the contract package, registry and a non-sensitive pilot plugin. Do not migrate all feature modules simultaneously. Bible or Hymns is a possible pilot because its read-only public API surface is relatively bounded, but selection must follow route and data verification.


## 10. Current source baseline — observed, not target

The source audit in [module-dependency-audit.md](./module-dependency-audit.md) confirms that the plugin registry described above does not yet exist.

- NestJS uses static `AppModule` composition. `DatabaseModule` and `CommonModule` are global modules; the former exports the shared `DatabaseService`.
- Feature services such as Bible, Hymns, Devotionals, Favorites, Telegram and Community directly depend on `DatabaseService` and Drizzle schema types.
- The NestJS tRPC router depends on all of those feature services and also imports the Drizzle schema and `DatabaseService` itself.
- Hono bootstrapping imports Telegram persistence and devotional parsing directly, and mounts separate community, sync and tRPC routes.
- The React client uses a separately hand-maintained tRPC router type. It is not derived from the real Hono or NestJS router in the inspected branch.
- Telegram and Community code cross feature boundaries: Telegram writes devotional rows; CommunityService owns group, attendance, announcement, chat and notification operations; delivery and storage services use provider HTTP/SDK calls directly.

The current implementation is therefore not yet enforcing the dependency direction described in Sections 2–6. Those rules are target-state constraints. Refactoring must introduce ports and adapters gradually, retain legacy route adapters during compatibility migration, and avoid a simultaneous rewrite of both API runtimes.
