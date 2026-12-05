# Authorization and Permission Parity Matrix

**Branch inspected:** refactor/microkernel-core-and-plugins  
**Status:** Source-backed policy audit; documentation only  
**Authorization tests executed:** None

## 1. Purpose and interpretation

This matrix records the effective checks visible in the NestJS and Hono implementations. It is not an endorsement of every existing permission. It must be reconciled with the owner's hierarchy before policy code is changed.

A route marked authenticated is not automatically tenant-safe. A route marked admin is not automatically scoped to a community. Service-level resource checks, database filters and RLS remain important.

### Role vocabulary observed

| Scope | Values found in source |
|---|---|
| Platform | user, admin, elevated_admin, superadmin |
| Community | COMMUNITY_OWNER, COMMUNITY_ADMIN, COMMUNITY_MODERATOR, MEMBER |
| Group | teacher, assistant_teacher, student, moderator |

These are separate scopes. A group role must not be inferred from a platform role or vice versa, except where an explicit platform permission is intentionally granted.

## 2. Authentication and role middleware behavior

### NestJS

- SupabaseAuthGuard resolves a bearer token or supported cookie using Supabase Auth getUser.
- An absent credential is accepted only for handlers explicitly marked @Public().
- A supplied invalid/expired token is rejected; it is not silently treated as anonymous.
- The app profile is loaded from the application users table; a missing row is created with role user.
- Existing role is read from the profile and is not overwritten from user metadata at sign-in.
- RolesGuard grants a global bypass to admin and superadmin for every declared role list. elevated_admin passes only if explicitly named in the handler's list.

### Hono tRPC

- publicQuery permits a genuinely anonymous request and rejects a supplied invalid credential.
- authedQuery requires a resolved user.
- adminQuery and elevatedAdminQuery currently have the same allow-list: admin, elevated_admin, superadmin.
- superAdminQuery permits only superadmin.
- strictAdminQuery permits admin and superadmin.

### Hono REST

The community REST routes authenticate the caller and then invoke assertGroupRole and/or assertGroupMember against active membership rows. Hono's assertGroupRole does not grant group access to platform roles implicitly.

### Direct parity conflicts

| Concern | NestJS behavior | Hono behavior | Reconciliation required |
|---|---|---|---|
| Platform bypass for a group-teacher action | CommunityService.assertGroupRole treats admin, elevated_admin and superadmin as a teacher for any group | app/api/lib/rbac.ts assertGroupRole requires an active teacher/assistant membership in that group | Decide the exact platform exception; do not let an API runtime decide the policy |
| Teacher / group roster / attendance operations | Platform roles inherit broad access through the service helper | Hono community REST uses group membership helper | Add endpoint-parity tests and one shared policy |
| Elevated-admin sync | Nest sync routes declare @Roles('admin'); elevated_admin fails, superadmin passes via bypass | Hono sync uses its own middleware; verify exact route guard before consolidation | Declare whether sync is a restricted operator capability |
| Role appointment | Nest elevateUser permits admin or superadmin to appoint elevated_admin (but only superadmin can appoint admin); Hono promoteToElevatedAdmin is superAdminQuery | Different actor authority | Product hierarchy says superadmin appoints elevated admins; align both only after approval |
| Admin role aliases | Nest global bypass makes admin/superadmin special; elevated_admin only when declared | Hono adminQuery and elevatedAdminQuery are currently identical | Replace aliases with named capabilities, not role-name guessing |

## 3. Route-family matrix

### 3.1 Public reading and AI

| Runtime / route | Anonymous | Authenticated | Additional source rule |
|---|---:|---:|---|
| Nest GET /api/bible/** | Yes | Yes | Read-only GET controllers without auth guard |
| Nest GET /api/hymns/** | Yes | Yes | Read-only GET controllers without auth guard |
| Nest GET /api/devotionals/today, /, /:id | Yes | Yes | Service queries are intended to return published devotional content |
| Hono bible.*, hymns.*, public devotional.today/byId/list | Yes | Yes | Uses publicQuery; public devotional queries filter published content |
| Nest POST /api/ai/explain | Yes | Yes | @Public; bounds scripture, verse text and context; no endpoint-specific quota/rate limit visible in controller |
| Nest POST /api/ai/sermon-notes | No | Yes | Authenticated Supabase guard; no platform role declaration visible |

Public access is only for deliberately public content. It does not authorize access to draft devotionals, member records, reflections, personal activity or admin listings. Public queries must enforce publication/visibility filters in the repository query itself.

### 3.2 Editorial and Telegram

| Runtime / route | Effective source check | Notes |
|---|---|---|
| Nest POST /api/devotionals | admin, elevated_admin, superadmin (the last passes global RolesGuard bypass) | Create endpoint declares admin + elevated_admin |
| Hono devotional admin list/create/update/delete/publish/send-to-Telegram | admin, elevated_admin, superadmin | All use elevatedAdminQuery |
| Nest Telegram webhook | Anonymous transport caller, but requires configured Telegram secret token and allowed channel | @Public does not mean unverified webhook |
| Nest Telegram message list/process | admin, elevated_admin, superadmin | Explicit auth and roles guards |
| Hono Telegram message list/process | admin, elevated_admin, superadmin | adminQuery |
| Hono Telegram webhook/pasted ingestion tRPC procedures | admin, elevated_admin, superadmin | Admin-triggered paths, separate from provider webhook in Hono boot code |

Nest/Hono/boot webhook paths should converge on one ingestion use case while preserving their distinct authentication mechanisms. Editorial publishing must remain a separate permission and business decision.

### 3.3 Synchronization

| Route | Effective source check | Risk |
|---|---|---|
| Nest GET /api/sync/health | Public | Returns health status only, but verify no connection diagnostics or secrets leak |
| Nest POST /api/sync/run, /supabase-to-neon, /neon-to-supabase | admin and superadmin; elevated_admin is not included in RolesGuard bypass and is not declared | High-impact multi-database operation; should be a restricted operator capability and disabled/hidden outside controlled operations |
| Hono /api/sync/** | Verified platform session; admin and superadmin only; elevated_admin is denied by adminAuth | Effective platform-role allow-list matches the NestJS sync routes; keep both routes restricted to a controlled operator capability |

No sync action was executed. The target policy should not expose general bidirectional sync as an ordinary feature action.

### 3.4 Community and Sunday School

The NestJS community controller applies SupabaseAuthGuard at controller level. The service then adds checks for particular operations. The following grouping reflects those observed calls.

| Operation family | NestJS service policy observed | Hono policy observed |
|---|---|---|
| Join group by invite | Authenticated caller with valid invite code; join logic validates group status and membership state | Hono REST validates invitation and authenticated caller |
| Sync own reading logs | Authenticated user; records are checked against user's active groups and bounded batch input | Hono REST checks assertGroupMember for each supplied group before writing |
| Generate group invite | assertGroupRole for teacher/assistant; platform admin/elevated/superadmin bypasses this helper globally | Hono REST requires active teacher/assistant membership via assertGroupRole |
| Read roster / weekly teacher report / teacher overview | assertGroupRole teacher/assistant; platform admin/elevated/superadmin bypasses | Hono REST teacher routes require active teacher/assistant membership |
| Create announcement / attendance session / attendance records / teacher follow-up | assertGroupRole teacher/assistant plus group/student/session relationship checks | Hono REST invokes strict group-role checks and validates active student/member records |
| Read own community and group list | Authenticated; service scopes queries to caller | Hono tRPC authedQuery; queries are intended to be caller-scoped |
| Read group details | Active membership or platform role in NestJS service | Hono tRPC requires auth; verify exact membership filter in the procedure/repository |
| Register push token | Authenticated; service receives caller ID from controller context | Hono tRPC authedQuery; caller identity comes from context |
| Assign/remove teacher | Hono teacherAssignment uses elevatedAdminQuery (platform roles only) and direct Drizzle operations | No community-owner role path is visible in that router |
| Community member directory | NestJS permits platform admin/elevated/superadmin or an active community owner/admin membership in that community | Hono helper assertCommunityAdmin supports platform roles or scoped owner/admin, but route coverage must be verified |
| Pending community review/approval | NestJS explicitly allows elevated_admin and superadmin | No equivalent Hono router operation identified in the inspected router tree |
| Create custom community | Any authenticated Nest controller caller appears able to invoke; created community membership is assigned COMMUNITY_OWNER | Confirm intended onboarding flow and abuse limits before altering |
| Platform user directory | NestJS service says only superadmin/elevated_admin | Hono router parity not established as equivalent |
| Elevated role assignment | NestJS service allows admin/superadmin with internal target checks; Hono promotes only through superAdminQuery | Conflicts with owner hierarchy that superadmin appoints elevated admins |

**Important:** the platform-role bypass in NestJS assertGroupRole is broad. It returns a synthetic teacher/active membership for any valid group, so downstream service methods may proceed as though the actor were a teacher without checking that group's membership. Hono's strict group helper does not do this. This is a policy inconsistency to reconcile; this document does not decide which exception should remain.

### 3.5 Messaging, moderation and archives

| Operation | NestJS policy observed |
|---|---|
| General/leadership channels | Platform admin roles only in service logic |
| Send to group/community channel | Active group/community member or platform admin; group onlyAdminsCanPost can restrict posting to teacher/assistant or platform admin |
| Read scoped chat channel | Active community/group member or platform admin |
| Moderate group/community messages | Service checks scoped group teacher/assistant or community owner/admin membership for moderation actions, with distinct rules for delete, pin and retention |
| Toggle group admin-only posting | assertGroupRole teacher-only; due helper's platform bypass, platform admin/elevated/superadmin also passes |
| Expired chat cleanup | admin or superadmin according to service's assertPlatformRole call |
| Cloudinary chat backup | Superadmin-only in service |
| Create/list/download chat archives | Controller explicitly calls superadmin-only assertPlatformRole |

These operations are authenticated at the NestJS controller level. They do not form public endpoints. The precise scoped moderation action matrix should be converted into tests before refactoring.

### 3.6 Favorites and personal data

- NestJS Favorites controller requires Supabase auth; user ID is supplied from CurrentUser, not request body.
- Hono favorites procedures use authedQuery; repository operations should be constrained to context user ID.
- This is a sound ownership direction, but direct API tests must still attempt spoofed user IDs and cross-account reads/writes.

## 4. Owner hierarchy versus current source

Product rules to preserve:
1. Superadmin appoints elevated administrators.
2. Elevated administrators have only expressly approved platform-management powers.
3. Community owners manage only their own communities.
4. Sunday School teachers manage only assigned groups/students.

Observed divergences:
- NestJS allows admin as well as superadmin to appoint elevated administrators; Hono requires superadmin.
- Hono teacher assignment currently has a platform-role middleware; the inspected router does not grant scoped community owner/admin access to teacher assignment.
- NestJS group teacher helper grants platform-wide bypass to admin/elevated/superadmin; Hono REST group helper requires actual active teacher/assistant membership.
- Community ownership is checked for some community directory/moderation operations, but not consistently present as a shared capability across group management routes.
- The Hono helper set includes distinct assertCommunityAdmin and assertCanManageGroup; callers must be inventoried to confirm whether owner-scoped policy is actually used on every relevant route.

Do not change role inheritance by role name alone. Derive explicit capabilities and scope and obtain owner approval for exceptions.

## 5. Target authorization contract

A kernel authorization port should check an action against a fully resolved resource context, not expose a global isAdmin boolean.

Conceptual operation:

    authorize({
      principal,
      action: "sunday-school.attendance.record",
      resource: { type: "group", id: groupId },
      scope: { communityId },
    });

Expected sequence:
1. Authenticate the credential (or verify operation is public).
2. Resolve the server-side principal and current profile/role.
3. Load the target resource and derive its actual community/group scope.
4. Check the platform capability only when the action explicitly allows platform scope.
5. Otherwise require the active community role or active group role in that resource's actual scope.
6. Enforce resource ownership and data visibility in the query itself.
7. Apply the state transition inside a transaction where needed.
8. Write the audit record atomically for privileged operations.
9. Emit only authorized events/notifications after commit.

A plugin manifest or client route guard cannot grant permission. Public content, platform administration, community tenancy and group membership remain separate dimensions.

## 6. Required parity tests

For every route/procedure, test:
- Anonymous/no credential.
- Invalid/expired credential.
- Valid authenticated user with no role.
- Each platform role (admin, elevated_admin, superadmin).
- Each scoped community role (owner, admin, moderator, member).
- Each scoped group role (teacher, assistant, student, moderator).
- Correct role in a different community/group.
- Inactive or revoked membership.
- Resource owned by a different user.
- Spoofed userId, communityId, groupId, teacherId and actor identity.
- Duplicate/concurrent role changes and resource updates.
- Public content visibility for published versus unpublished resources.

Build tests against both NestJS and Hono during migration and assert identical decisions for every endpoint intentionally shared by both hosts. Existing tests in verification-readiness-audit.md are a small starting set, not complete permission coverage.

**No permission implementation, API route, role, RLS policy or data record was changed during this audit.**