# Latest CI Run Audit

**Repository:** `gideonayanwale/daily-love-for-jesus`  
**Branch:** `refactor/microkernel-core-and-plugins`  
**Commit inspected:** `5d81aee2db0297ebaa6efa9e5dc6e17c3a50722d`  
**Workflow run:** [Run #423](https://github.com/gideonayanwale/daily-love-for-jesus/actions/runs/47655448634)  
**Inspection date:** 2026-12-06  
**Changes made:** Documentation only; no source, dependency, lockfile, database, secret or deployment changes.

## Result

<badge>FAILURE</badge> The GitHub Actions workflow completed with a failing conclusion. Two Vercel status contexts on the same commit reported success, but they do not override the failed GitHub Actions workflow.

| Job / check | Result | Evidence |
|---|---|---|
| Secret scan | Passed | Quality job step completed successfully |
| App dependency install | Passed | `npm --prefix app ci --legacy-peer-deps` |
| App TypeScript check | Passed | `npm --prefix app run check` |
| Focused UI lint | Failed | 45 errors and 2 warnings |
| App Vitest suite | Passed | 5 files, 20 tests |
| Mobile install/typecheck | Skipped | Quality job stopped after lint failure |
| App/backend production build job | Failed before build | App dependency audit exited non-zero |
| Docker image build | Passed | Image built with push disabled |
| Production deploy trigger | Skipped | Not a main-branch push |
| Vercel status contexts | Passed | Both project checks on this commit reported success |

## Lint failure details

The focused lint command failed on the following inspected source areas:

- `app/src/pages/Community.tsx`: a React effect invokes `fetchRoster()`, which synchronously triggers state updates; ESLint reports `react-hooks/set-state-in-effect`.
- `app/src/pages/Home.tsx`: unused `CheckCircle2` and `Bookmark` imports.
- `app/src/types/trpc-router.ts`: numerous `@typescript-eslint/no-explicit-any` errors in the hand-maintained client router shim.
- The complete job log reports **45 errors and 2 warnings**. The router shim is a known contract-drift issue; replacing `any` with guessed types would not be a safe fix. The preferred resolution is to derive client types from the canonical API contract after the API host decision.

## Dependency audit failure details

The production bundle job installed app and backend dependencies, then failed at:

```sh
npm --prefix app audit --audit-level=high
npm --prefix backend audit --audit-level=high
```

Because the first command exited non-zero under the job's fail-fast shell behavior, the backend audit and both production compilation steps did not run. The app audit reported **22 vulnerabilities: 17 moderate, 4 high and 1 critical**.

Reported affected dependency families include:

- Critical: `cross-spawn`
- High: `react-router`, `source-map-js`, `vite`, `zod`
- Moderate: `hono`, `@hono/node-server`, `@vitest/mocker` / `vitest`, `esbuild`, `minimatch`, `postcss-selector-parser`

Some transitive remediation suggestions require a breaking downgrade or `npm audit fix --force`. Do not run blanket forced upgrades. Resolve direct/transitive ownership, supported version ranges, lockfile impact and runtime compatibility package by package; then rerun audit and the complete build/test matrix. The backend audit result remains unknown because it was not reached.

## Required remediation gates

1. Fix the React effect/state-fetch pattern without changing roster loading semantics or introducing stale-request races.
2. Remove genuinely unused imports.
3. Replace the manually maintained `any` router shim with a generated/shared contract from the approved canonical API runtime; retain procedure input/output compatibility tests.
4. Resolve the critical/high dependency advisories using supported compatible versions and regenerate lockfiles reproducibly. Do not apply forced major changes without review.
5. Run both app and backend dependency audits to completion.
6. Run app typecheck, full app lint (not only the focused subset), all Vitest tests, backend typecheck/build, frontend production build, mobile install/typecheck, and Docker build.
7. Add backend integration, authorization parity, tenant isolation, signup-to-dashboard and PWA/browser tests; current 20 app unit tests do not cover these journeys.
8. Verify the exact new commit's GitHub Actions jobs and both Vercel status contexts after remediation.

## Scope and safety

This report records failures; it does not change runtime code or dependencies. It does not authorize a database migration, RLS change, seed/sync, secret or environment change, deployment setting change, merge or rebase.