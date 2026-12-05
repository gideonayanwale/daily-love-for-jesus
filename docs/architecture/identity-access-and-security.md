# Identity, Authorization, Public Access and Security

## 1. Separate identity from application authority

**Observed:** Supabase Auth tokens are validated in server code. The application profile is loaded from the `users` table, and the role is read from that server-controlled profile. The inspected auth guard provisions a missing profile with the default `user` role and does not promote an existing profile from client metadata.

Target separation:

- **Authentication:** Is this credential valid, and which external identity does it represent?
- **Principal resolution:** Which application profile corresponds to that identity?
- **Authorization:** May this principal perform this action on this resource in this scope?
- **Public access:** Is this operation intentionally available without a principal?
- **Session lifecycle:** How are login, refresh, logout, revocation and account deletion handled?

No feature plugin should independently parse tokens or invent role checks.

## 2. Canonical principal

A request principal should be server-created and immutable for the duration of a request:

```ts
type Principal = {
  userId: string;
  identityProvider: "supabase";
  authenticated: true;
  platformRole: string;
  memberships: ReadonlyArray<{
    communityId: string;
    role: string;
    status: string;
  }>;
  groupMemberships: ReadonlyArray<{
    groupId: number;
    role: string;
    status: string;
  }>;
};
```

This is a conceptual shape. The actual role vocabulary and whether memberships are loaded eagerly or queried per operation require verification. Never trust a client-supplied principal or membership list.

## 3. Authorization model

Use layered authorization:

1. Authentication policy: anonymous or authenticated.
2. Platform permission: e.g. platform administration.
3. Tenant scope: community membership and status.
4. Resource relationship: group teacher, student, owner or assigned administrator.
5. Action permission: read, create, update, publish, delete, appoint, export.
6. Data visibility: public, member-only, teacher-only, private, platform-only.

Authorization should be expressed as permissions and scoped policy checks, not only broad role string comparisons.

### Existing role facts requiring reconciliation

The inspected sources show multiple role vocabularies:

- Platform roles include `user`, `admin`, `elevated_admin`, and `superadmin` in API policy code.
- Community roles include `COMMUNITY_OWNER`, `COMMUNITY_ADMIN`, `COMMUNITY_MODERATOR`, and `MEMBER`.
- Group roles include `teacher`, `assistant_teacher`, `student`, and `moderator`.
- The NestJS `RolesGuard` grants a global bypass to `admin` and `superadmin`, but not `elevated_admin`; other API policy code includes `elevated_admin`.
- Community helper functions also treat some platform roles as globally privileged.

These differences are a real consistency risk. Do not normalize them by guesswork. Produce a permission matrix from every route and existing product rule, then get approval before changing behavior.

## 4. Public/guest viewing policy

Public viewing is a first-class access mode, not a fake authenticated account.

Existing frontend routes show public access paths for:
- Bible catalogue, chapters and reading.
- Hymns catalogue and details.
- Devotional list and detail.
- Community landing/view route.

The tRPC policy defines public procedures and rejects a supplied invalid credential rather than silently treating it as anonymous. The NestJS auth guard similarly permits a genuinely absent credential on a route explicitly marked public, but rejects invalid supplied credentials.

Target policy:

| Capability | Anonymous guest | Authenticated user | Scoped role |
|---|---:|---:|---:|
| Read explicitly published public content | Yes | Yes | Yes |
| Read private reflections | No | Owner only, subject to visibility | Authorized teacher only where explicitly configured |
| Read member-only community data | No | Active member only | Scoped administrator |
| Save personal favorites/progress | No | Own records only | Own records only |
| Create/publish devotional | No | No by default | Explicitly authorized publisher |
| Manage community membership | No | No by default | Owner/admin within own community |
| Manage Sunday School roster | No | No by default | Authorized teacher/admin within assigned scope |
| Assign elevated platform roles | No | No | Only explicitly authorized platform authority |

This matrix is a target baseline; exact feature visibility must be reconciled with the product rules before implementation.

Public content must be explicitly published and visibility-filtered server-side. A hidden button or private frontend route is not a security boundary.

## 5. Tenant and relationship isolation

Every community/group operation must derive scope from server-side records:

- Load the target community/group from the database.
- Resolve active membership for the authenticated principal.
- Verify role and relationship in that exact scope.
- Apply scope filters to the data query itself.
- Avoid fetching broad data and filtering it only in the client.
- Ensure IDs from another tenant cannot be substituted.
- Record privileged changes in an audit trail.

A platform-wide administrator may have broader access only where the existing approved policy grants it. Community owners must not gain authority over other communities.

## 6. Business logic protection

- Critical decisions live on the server.
- Input validation is schema-based and rejects unknown or unsafe fields where appropriate.
- State transitions are explicit (draft → published, active → archived, etc.).
- Ownership and actor IDs come from the authenticated principal, not request bodies.
- Sensitive operations use transaction boundaries and concurrency protection.
- Privileged operations are rate-limited and audited.
- Secrets are loaded only by server-side adapters.
- Browser bundles and service-worker caches must never contain privileged credentials.
- Errors returned to clients must not expose secrets, SQL, stack traces or internal topology.

## 7. PWA and offline security

Offline mode may cache only data approved for local persistence. Do not cache authenticated API responses, personal reflections, community rosters, private messages, session tokens or privileged dashboard data in a shared Cache Storage namespace by default.

Logout/account switch must clear user-scoped local data. A device shared by multiple people must not reveal a previous user's offline content.

## 8. Audit and privacy

Existing code includes consent-gated anonymous visit logging with IP pseudonymization in one API path. That is not equivalent to permission to collect arbitrary visitor identity data.

Define separate policies for:
- Security audit events.
- Product analytics.
- Guest page-view analytics.
- Authentication events.
- Administrative actions.

Record the minimum necessary data, define retention, protect audit access, and avoid storing raw visitor IP addresses unless a reviewed legal/product requirement explicitly requires it.

## 9. Security test matrix

For each operation, test:
- No credential.
- Valid credential.
- Expired/invalid credential.
- Authenticated user without permission.
- Correct role in the wrong community.
- Correct role in the wrong group.
- Inactive membership.
- Resource owned by another user.
- Spoofed actor/user/community IDs.
- Concurrent state changes.
- Rate-limit and replay behavior where applicable.

## 10. Blocking decisions

See [decisions and open questions](./decisions-and-open-questions.md). In particular, platform-role authority, community role inheritance, guest visibility for community content, private reflection visibility and account deletion semantics must be explicitly confirmed before code changes.


## 11. Source-backed permission parity

The endpoint-level matrix is now recorded in [authorization-policy-matrix.md](./authorization-policy-matrix.md).

The most consequential existing discrepancy is group-teacher authorization:
- NestJS CommunityService.assertGroupRole returns a synthetic teacher/active membership for any admin, elevated_admin or superadmin, bypassing actual membership for any group.
- Hono assertGroupRole requires an active teacher/assistant_teacher membership in the requested group.
- Hono also defines scoped assertCommunityAdmin and assertCanManageGroup helpers, but the inspected teacher assignment and community REST route families must be checked individually to confirm their use.

Role appointment also diverges: the inspected NestJS elevateUser allows admin or superadmin to appoint elevated_admin (with additional checks for admin accounts), while Hono promoteToElevatedAdmin is superadmin-only. The established product hierarchy is that superadmin appoints elevated administrators; this discrepancy is unresolved and must not be silently normalized.

The Hono sync REST middleware and NestJS sync controller both effectively allow admin and superadmin, while excluding elevated_admin. This is a privileged operational capability, not ordinary content administration.

See the matrix for route-family behavior, scope, and required parity tests. No role policy was changed.

## 12. Public reading, analytics and abuse-protection baseline

The source-backed review is recorded in [public-access-and-abuse-protection-audit.md](./public-access-and-abuse-protection-audit.md).

Preserve guest reading for Bible, hymns and published devotionals. Hono distinguishes a truly anonymous request from an invalid supplied credential; invalid credentials must not degrade into guest access. Private profiles, drafts, reflections, rosters, progress and member-only records remain protected at the server query/use-case boundary.

The current Hono anonymous-visit middleware requires an explicit x-analytics-consent: granted header, a UUID-shaped session ID, an anonymous GET and a local IP+path limiter. It stores an HMAC-derived IP pseudonym when appSecret exists, otherwise null; it also stores a user-agent, path and session metadata. The limiter is process-local and the persistence write is fire-and-forget. Treat this as best-effort pseudonymous analytics with a defined retention/consent boundary, not authentication or security proof.

NestJS public AI explain validates bounded inputs but no route/service-level usage quota or provider budget is visible in the inspected path. Protect the costly AI capability independently; do not remove public Bible access to solve AI abuse.

Profile update inputs are name/avatar only and reuse the server-loaded role. Direct database role-column privileges still need verification, and the role-promotion mutation needs an atomic audit/projection strategy.