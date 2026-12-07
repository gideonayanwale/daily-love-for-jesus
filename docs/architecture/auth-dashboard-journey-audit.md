# Authentication, Signup and Dashboard Journey Audit

**Branch inspected:** refactor/microkernel-core-and-plugins  
**Status:** Source-backed user-journey audit; documentation only  
**Browser/E2E execution:** Not performed

## 1. Purpose

This audit maps the current web flow from signup/sign-in to application profile resolution and dashboard access. It also compares the route structure with the established product requirements for all-user dashboards, community owners and Sunday School teachers.

It does not claim the deployed authentication provider configuration, email-confirmation settings or active API host have been verified.

## 2. Current signup and sign-in flow — observed

### 2.1 Login page

The web app has one /login page with Sign In and Sign Up modes. It collects a name on signup and calls the shared useAuth hook.

Signup handler:
1. Validates email, name and password client-side.
2. Calls Supabase Auth signUp with name/full_name metadata.
3. If Supabase returns an error, displays the error.
4. If the response includes a session, displays success and navigates to /dashboard.
5. If no session is returned, displays a message asking the user to confirm the email before signing in.

Sign-in handler:
1. Validates email and password.
2. Calls Supabase Auth signInWithPassword.
3. On success, navigates to /dashboard.
4. The component also watches isAuthenticated and redirects an authenticated user away from /login.

This means automatic dashboard entry depends on Supabase returning a session after signup. When email confirmation is required and Supabase returns no session, the current code intentionally does not enter the dashboard until the user confirms and signs in.

### 2.2 Client authentication state

The useAuth hook:
- Subscribes to Supabase onAuthStateChange.
- Sets the current session and ends the initial auth-check state when the auth event arrives.
- Enables the tRPC auth.me query only when a session exists.
- Uses a five-minute stale time and disables automatic query retry.
- Invalidates the profile query after successful password sign-in or signup with a session.
- Returns a session-derived fallback profile with role user when there is a session but the profile query has no data.
- Exposes an isLoading value that remains true during initial auth checking and while the profile query is loading.

The sign-up callback invalidates auth.me but does not await that query before returning. The route guard is responsible for waiting for the profile query before rendering the protected dashboard.

### 2.3 Server-side profile provisioning

The Hono tRPC context resolves the supplied bearer token/cookie through Supabase Auth, then:
- Finds the application user row by Supabase Auth user ID.
- Creates a missing row with role user.
- Preserves an existing row and its server-assigned role.
- Marks a supplied but invalid credential as authError so public middleware rejects it instead of downgrading to guest access.

The NestJS SupabaseAuthGuard contains a similar profile-resolution path and creates a missing row with role user. Because the active production API host and Vercel root configuration are not yet confirmed, the actual request path must be verified before treating one profile-provisioning implementation as canonical.

### 2.4 Dashboard route guard

App.tsx declares /dashboard under PrivateRoute.

PrivateRoute:
- Shows a spinner while authentication or profile data is loading.
- Redirects to /login when there is no authenticated session.
- If the profile query errors, shows an explicit verification error with Retry and Sign Out actions.
- Renders the dashboard only after the session check and profile query have cleared the loading/error states.

This is a better failure mode than waiting indefinitely on the profile call, but the complete behavior still requires an end-to-end run with a fresh account, an existing account, an invalid token and a profile database failure.

## 3. Current route and dashboard structure

### Routes found in app/src/App.tsx

| Route | Current guard / behavior |
|---|---|
| / | Public home |
| /dashboard | PrivateRoute |
| /bible and Bible reader routes | Public |
| /hymns and hymn detail | Public |
| /devotionals and devotional detail | Public |
| /community | Public route; page displays guest access and requires auth for participation actions |
| /settings | PrivateRoute |
| /admin/devotionals | AdminRoute; requires platform role admin, elevated_admin or superadmin |
| /login | Public sign-in/sign-up page |

No /onboarding, /teacher-dashboard, /community-owner-dashboard or equivalent distinct route appears in the inspected App.tsx route table.

### Dashboard page

The current Dashboard page:
- Uses the same page structure for any authenticated user.
- Shows a role badge.
- Provides common links to Bible, Hymns, Devotionals, Community and Settings.
- Adds an Admin Panel link only for admin, elevated_admin and superadmin.
- Does not branch into a dedicated community-owner dashboard or teacher dashboard in the inspected page.

### Community page

The Community page is a public route with a guest-facing landing state and an authenticated participation experience. It loads the signed-in user's groups and selects an active group. It renders teacher-specific tabs/actions when the current group's role is teacher or assistant_teacher. These include overview, chat, roster, attendance and report behaviors.

In the inspected page, role-sensitive teacher UI is keyed from the group membership role. No explicit COMMUNITY_OWNER or COMMUNITY_ADMIN dashboard state is visible in the searched role logic. Group owners/community leaders may have some service-level authorization, but this page does not demonstrate a separate owner dashboard.

### Teacher assignment UI

A TeacherAssignmentAdmin component exists. It is imported into the DevotionalAdmin page as a lazy component and displayed as a tab for platform admin tiers. It is not a standalone route in App.tsx.

This indicates that teacher assignment UI is currently nested under the platform devotional admin page, rather than being presented as a scoped community-owner management surface.

## 4. Logout and session lifecycle observations

- The useAuth logout function calls Supabase Auth signOut, invalidates tRPC query state and navigates to the configured login path.
- The Hono tRPC auth.logout procedure clears two cookie names in its response, but the browser useAuth logout hook does not call that tRPC mutation in the inspected source.
- The earlier source audit also found that the NestJS logout handler clears its local cookie names but does not visibly revoke the Supabase identity-provider session.
- Local service-worker Cache Storage and Bible IndexedDB clearing on logout/account switch are not established in the inspected auth hook.
- Exact signOut scope, refresh-token invalidation and cookie usage must be verified against the active Supabase client configuration and deployment topology.

Do not claim that logout, revocation or local-data clearing is complete until these layers are tested together.

## 5. Current behavior versus product journey

| Product requirement | Current source evidence | Status |
|---|---|---|
| Guests can read designated Bible, hymns and published devotionals | Public client routes and public API read paths exist | Implemented in source; production access still needs smoke test |
| Signup creates a least-privileged app profile | Hono context and NestJS auth guard provision missing profiles as user; auth context tests cover it | Source/test evidence exists; live API path and database still need verification |
| Successful session enters dashboard | Signup with session and successful sign-in navigate to /dashboard | Present in source |
| Email-confirmation signup enters dashboard automatically | No; current handler tells user to confirm email when no session is returned | Provider setting and desired UX decision required |
| Onboarding after signup | No onboarding route or route step found in App.tsx | Not present in inspected route tree |
| Every authenticated account has a dashboard structure | Shared /dashboard page exists for all authenticated users | Basic structure exists |
| Teacher receives a scoped teacher dashboard | Teacher-specific functionality is embedded in /community based on active group role | Partial; not a separate dashboard route |
| Community owner receives a scoped community management dashboard | No owner dashboard route/state found in inspected App.tsx/Community page role logic | Not demonstrated in current UI |
| Platform administrators receive admin dashboard functionality | /admin/devotionals with platform role guard; teacher assignment is a tab inside it | Partial and currently coupled to devotional administration |
| Dashboard waits for application profile or shows a recoverable error | PrivateRoute waits and displays Retry/Sign Out on profile error | Present in source; requires live flow test |
| Logout clears server session and user-scoped offline data | Client calls Supabase signOut; server logout mutation not used by hook; local cache clear not established | Needs evidence and implementation plan |

## 6. Recommended target journey

The proposed target should preserve public content access and make onboarding explicit without assuming every signup has an immediate session:

1. Public visitor may read explicitly public content without creating an account.
2. Signup sends the user through Supabase Auth and the configured confirmation policy.
3. If a session is returned, the server resolves/provisions the least-privileged application profile.
4. The application loads the authoritative role and onboarding state from the server.
5. A required onboarding step is shown only when server-side onboarding state says it is incomplete.
6. Completion is persisted by an authenticated server-side use case, not only local storage.
7. User reaches a universal dashboard shell.
8. Dashboard navigation/modules are selected from the authoritative principal and current resource memberships:
   - ordinary user: personal activity and public content shortcuts;
   - Sunday School teacher: only assigned groups and students;
   - community owner/admin: only the communities where the active scoped role exists;
   - elevated admin: only approved platform operations;
   - admin/superadmin: capabilities defined by the approved platform permission model.
9. Each feature API rechecks authorization; hiding dashboard tabs is not security enforcement.
10. Logout ends the approved provider/session state and clears user-specific local cache/storage before another person can use the device.

Onboarding fields and required screens have not been inferred. The owner must approve which data is essential, whether it can be skipped, and how users with pending email confirmation resume the journey.

## 7. Regression tests required before dashboard/auth refactor

- Fresh signup with immediate session.
- Fresh signup requiring email confirmation; ensure no invalid dashboard access.
- Email confirmation return/deep link and subsequent sign-in.
- Existing account sign-in.
- Invalid password and expired token.
- Supabase provider error and missing client config.
- Profile row missing; concurrent first-session provisioning.
- Profile provisioning fails; bounded retry/sign-out UX, no infinite spinner.
- Existing elevated/admin role survives sign-in and profile update.
- User cannot update own platform role through profile procedure or direct client DB access.
- Onboarding incomplete/completed and interrupted/resumed.
- Ordinary user, teacher, community owner, elevated admin, admin and superadmin dashboard navigation.
- Teacher cannot query another teacher's group/student.
- Community owner cannot access another community's management data.
- Direct API requests fail when dashboard links are hidden.
- Logout, refresh, back-navigation and account switching on a shared device.
- User-scoped Cache Storage and IndexedDB are cleared or partitioned correctly.

## 8. Blocking decisions

1. Confirm whether email confirmation is required in the active Supabase Auth project and whether users without a returned session should be guided through confirmation, or whether another approved onboarding behavior is expected.
2. Define onboarding data and whether it is required, optional or role-specific.
3. Define dashboard capabilities for ordinary members, Sunday School teachers, community owners, elevated administrators, admins and superadmins.
4. Decide whether a community owner can assign teachers, manage attendance/announcements and view a community member directory, and the exact tenant scope.
5. Confirm which API runtime serves the current browser client and which profile-provisioning/logout path is actually active.
6. Approve provider logout/revocation and local offline-state clearing behavior.

## 9. Implementation progress

The first additive auth-readiness slice is now implemented on `refactor/microkernel-core-and-plugins`:

- `app/src/lib/auth-profile-state.ts` defines explicit auth/profile readiness states.
- `app/src/lib/auth-profile-state.test.ts` covers six state transitions.
- `app/src/hooks/useAuth.ts` exposes `profileStatus` and `isProfileReady`; an auth session alone does not imply a verified application profile.
- The new helper and tests are included in the focused lint target.

This does not change sign-in/sign-up provider behavior, onboarding requirements, dashboard permissions, role assignments or database provisioning. It is not an end-to-end signup/dashboard fix. The CI run for the implementation commit is pending; no passing result is claimed.

## Route-guard implementation update

The frontend now consumes the auth-profile state introduced in the current implementation branch. `PrivateRoute` and `AdminRoute` require `profile-ready` before rendering protected content. A missing profile is handled separately from a query error and presents retry/sign-out actions; administrator routing does not evaluate fallback metadata roles while the authoritative profile is pending or unavailable. The focused `lint:ui` command includes both route guards.

This is a frontend fail-closed improvement, not proof that profile provisioning is correct. The backend tRPC `auth.me` procedure returns the authenticated context user; the authoritative profile lookup/provisioning path in the Supabase auth guard/context still needs a focused source trace and tests. Do not create or promote profiles from the client as a workaround. CI has not yet produced a run for the latest branch commit, so type-check, lint, tests, and builds remain unverified.
