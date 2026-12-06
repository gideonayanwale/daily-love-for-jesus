# Deployment and API Runtime Topology Audit

**Branch inspected:** refactor/microkernel-core-and-plugins  
**Status:** Source-backed deployment audit with read-only Vercel production evidence; documentation only  
**Deployment changes:** None  
**Live Vercel project/deployment evidence inspected:** Yes; project settings were not fully exported and no secret values were read

## 1. Executive finding

The repository contains more than one plausible production routing topology:

1. The root vercel.json describes an integrated multi-service deployment with the Vite app and NestJS backend. It explicitly rewrites /api and /api/* to the backend service.
2. The app/vercel.json describes an app-root deployment that rewrites /api/* to /api and all other non-API paths to the SPA index. The app tree contains app/api/index.ts, a Hono Vercel function entrypoint.
3. The repository Dockerfile builds the Vite SPA and NestJS backend and runs NestJS. It does not build or run the Hono Vercel function as a separate runtime.

Source configuration alone cannot identify the active production host. A read-only inspection of the two connected Vercel production projects and their latest READY deployments shows both are built from the repository root in multi-service mode, with the root rewrite directing /api to NestJS. This establishes NestJS as the API target for those two inspected production domains. It does not prove that no other hosting target exists, does not fully export each project's settings, and does not settle whether both domains should be retained.

## 2. Deployment configurations observed

### 2.1 Root Vercel configuration

Root vercel.json declares:
- An app service rooted at app, using Vite and output directory dist/public.
- A backend service rooted at backend, using NestJS.
- A service binding from backend to app exposed as FRONTEND_URL.
- Rewrites for /api and /api/(.*) to the backend service.
- A catch-all /(.*) rewrite to the app service.

This configuration routes browser API paths to NestJS by source declaration.

### 2.2 App-root Vercel configuration

app/vercel.json declares:
- Build command npm run build.
- Output directory dist/public.
- Rewrite /api/:match* to /api.
- SPA fallback /(.*) to /index.html.

The app folder contains app/api/index.ts, which exports Hono handlers using hono/vercel and imports app/api/boot.ts. That Hono application mounts the Telegram webhook, community REST routes, sync routes and Hono tRPC adapter.

This is a separate routing contract from the root configuration. Its production reachability depends on whether a Vercel project uses app as its Root Directory and how the API function rewrite is resolved.

### 2.3 NestJS runtime

backend/src/main.ts:
- Builds the NestJS Express application using AppModule.
- Configures CORS, validation, Swagger and tRPC.
- Exports a Vercel serverless handler that initializes and caches the Express server.
- Also supports standalone bootstrap outside Vercel.
- In standalone production mode, it can serve the built Vite SPA when a public directory exists.

The NestJS application therefore supports both serverless and long-lived/standalone hosting patterns in source.

### 2.4 Hono runtime

app/api/index.ts exports GET, POST, PUT, DELETE, PATCH and OPTIONS handlers through hono/vercel.

app/api/boot.ts:
- Creates the Hono application and mounts the REST/tRPC route families.
- Has a local/long-lived Node server fallback outside serverless platforms.
- Has a Telegram polling fallback guarded by runtime and webhook-secret conditions.
- Maintains process-local limiter/polling state.

This is a separate runtime lifecycle from the NestJS application.

### 2.5 Docker runtime

The root Dockerfile:
- Builds the React/Vite SPA.
- Copies backend source and compiles NestJS.
- Copies the built SPA into the final image.
- Runs node dist/main.js from the backend working directory.
- Uses /api/sync/health as the container health check.

The Docker image therefore uses the NestJS API host and serves the SPA from NestJS. It does not configure a second Hono API process.

## 3. Consequences

- The same browser request to /api/trpc may reach NestJS or Hono depending on the deployed project/root config.
- Different APIs have different auth context/profile provisioning and permission helper code.
- A user may experience different route authorization, data selection, error shape or feature availability on different deployment domains.
- The same codebase can build as a root multi-service Vercel deployment, an app-root Hono deployment or a NestJS Docker deployment.
- The API host cannot be selected by repository layout alone. The actual domain-to-project-to-root-directory mapping must be verified.

## 4. Source-backed topology matrix

| Deployment mode | SPA host | API host | Telegram work | Status |
|---|---|---|---|---|
| Root Vercel config | app service (Vite) | NestJS backend service via /api rewrites | Nest webhook/tasks path; check actual scheduler activation | Confirmed for both inspected production Vercel projects |
| App-root Vercel config | Vite SPA | Hono serverless function under app/api | Hono webhook; polling fallback disabled on serverless | Declared in source; live project use unverified |
| Repository Dockerfile | Static Vite bundle served by NestJS Express | NestJS | Nest webhook/tasks path | Dockerfile build/run intent is explicit; image not built in this audit |
| Other standalone hosting | Depends on hosting/build setup | NestJS bootstrap and/or Hono Node bootstrap are both in source | Both contain scheduler/polling code paths | Must be reviewed per deployed process |

## 5. Required read-only deployment verification

Before canonical API or service consolidation:
1. Enumerate connected Vercel projects relevant to this repository.
2. For each project, record project ID/name (non-secret), production domain and Preview domain.
3. Record Root Directory, framework preset, build command, output directory and install command.
4. Inspect the latest successful production deployment for each domain and the commit SHA it was built from.
5. Confirm whether the deployment uses root vercel.json or app/vercel.json.
6. Verify /api, /api/trpc, /api/health or known health routes against each domain without sending mutations.
7. Confirm whether both NestJS and Hono endpoints are externally reachable and which project serves each.
8. Check whether the Docker image is an active deployment target or only a CI validation artifact.
9. Record worker/scheduler execution topology and avoid duplicate timer/Telegram polling instances.
10. Do not read or expose secret values. Confirm only presence, variable scope and correct project association.

## 6. Target architecture options

Live topology is partially verified for the two connected Vercel production projects. NestJS is the selected API target there; do not generalize this to other hosts or Docker without separate evidence.

### Option A — NestJS canonical API

Keep NestJS as the single external API host; Hono remains a temporary compatibility layer only until its callers and route contracts are migrated. The Docker and root Vercel paths are already Nest-oriented in source, but this does not prove they are the active deployment.

### Option B — Hono canonical API

Use the app-root Hono entrypoint as the single API host and retire NestJS routes after parity is proven. This would require a supported deployment model for database/auth adapters and removal of duplicate business logic, not just a rewrite change.

### Option C — compatibility proxy during migration

A single public gateway can route legacy paths to old adapters while all business use cases are moved to shared application modules. The gateway must not allow two implementations of the same state transition to diverge. This is a transition pattern, not a permanent multi-authority design.

## 7. Guardrails

- Do not change Vercel root directories, rewrites, environment variables or deployment domains during this audit.
- Do not merge or rebase the branch to force one configuration.
- Do not remove app/api or backend routes before deployed caller and route parity is proven.
- Do not allow one domain to use a different authorization policy by accident.
- Do not run Telegram polling or scheduled tasks in more than one active worker path without shared leases/idempotency.
- Do not describe a CI Docker build as proof of production deployment topology.

## 8. Remaining open decisions

- Which of the two verified Vercel production domains is the preferred public canonical URL, and should both projects remain?
- Is there a separate app-root/Hono deployment outside the two inspected Vercel projects?
- Is Docker an active production deployment or a CI-only build target?
- Which API host is used by the native Expo client?
- Which runtime executes Telegram polling and scheduled devotional/database work?
- Is there one authoritative production profile-provisioning path across all hosting targets?

**No deployment, Vercel project, domain, environment variable, API route, runtime or secret was modified or read for secret content during this audit.**


## 9. Read-only Vercel account verification

The connected Vercel account was inspected read-only. No environment-variable values were requested, and no project settings or domains were changed.

### 9.1 Two projects are connected to the same Git repository

| Vercel project | Project ID | Attached production domain |
|---|---|---|
| daily-love-for-jesus | prj_uLkgJ6XDnAaWd28GAVs7x08nRQO4 | daily-love-for-jesus-beryl.vercel.app |
| daily-love-for-jesus-c9oyu | prj_wMvQyWqyDw77GilXh69qRtLwjHGF | daily-love-for-jesus.vercel.app |

Both are linked to gideonayanwale/daily-love-for-jesus. Both have an attached production domain that the Vercel Domains API reports as verified. Both projects have a READY production deployment from main at commit cc3adeb5b5fe622fa8c3ea8b9c5b456faf3666d4. Therefore there are two production project/domain surfaces for the same repository, not one.

The domain daily-love-for-jesus.vercel.app is attached to daily-love-for-jesus-c9oyu. This is an observed attachment, not a determination that this is the only supported public URL or the one the owner wants to retain.

### 9.2 Production deployment build evidence

The latest READY production deployments retrieved for both projects:
- Were built from main at cc3adeb5b5fe622fa8c3ea8b9c5b456faf3666d4.
- Have production as their deployment target and READY state.
- Report the Vercel build entrypoint as the repository root (".").
- Run two service builds across two install scopes.
- Build the backend package daily-love-backend and frontend package my-app.
- Build the Vite app with npm run check && vite build.
- Build the NestJS backend with tsc --project tsconfig.json.
- Report backend src/main.ts as the root entrypoint in the Vercel service build output.

This matches the root vercel.json services configuration: an app service and a NestJS backend service, with root /api and /api/* rewrites directed to the backend. For these inspected production deployments, the intended external API host is therefore NestJS. The Hono app/api/index.ts implementation exists in source, but is not the API target selected by the root production rewrite configuration.

The project details endpoint does not expose the rootDirectory setting as a separate returned field. The build entrypoint and the two-scope service build are the available deployment evidence. They indicate repository-root services mode; they do not replace a full project-settings export.

### 9.3 Current microkernel-branch previews

At the time of this read-only check, the latest Vercel previews for refactor/microkernel-core-and-plugins both reference commit 9b0315f3fb1138a329543e789dae652a76338e21:

| Project | Preview deployment | State | Target |
|---|---|---|---|
| daily-love-for-jesus | daily-love-for-jesus-l82ugl8ku.vercel.app | BUILDING | null / not production |
| daily-love-for-jesus-c9oyu | daily-love-for-jesus-c9oyu-q0r4dp3rq.vercel.app | READY | null / not production |

The latest branch head subsequently advanced to 5d81aee2db0297ebaa6efa9e5dc6e17c3a50722d. On that exact commit, both Vercel status contexts reported success. The GitHub Actions workflow for that commit completed with failure: focused lint failed and the app dependency audit failed; the app unit-test command and Docker image build passed, while the production bundle job stopped before compilation. See [CI latest-run audit](./ci-latest-run-audit.md) for the exact run and failures. These are branch checks, not a production promotion.

### 9.4 Topology conclusion

The production topology is now sufficiently evidenced to update the current source audit:

- Two Vercel projects for the same repository are attached to two separate production .vercel.app domains.
- Both latest READY production deployments build the root multi-service Vercel configuration.
- The root configuration routes /api to the NestJS backend service.
- Hono remains a second API runtime in source and may still be used by other non-Vercel/alternate build paths, but it is not the API service selected by these root-config production deployments.
- The project owner still needs to decide whether to retain both production domains/projects or consolidate to one. Do not remove or redirect either project without explicit approval.
- The latest branch CI status was rechecked on 2026-12-06 and is failing; the exact snapshot is recorded in [ci-latest-run-audit.md](./ci-latest-run-audit.md). Recheck again before any future merge or release.

The Dockerfile remains a separate NestJS-hosted deployment mode; its production use was not verified by this Vercel inspection.
