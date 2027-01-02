import { getDb, getSupabaseDb } from "../queries/connection";
import { getSupabaseServiceRoleClient } from "./supabase";
import { groupMembers, communityMembers, groups, users, type User } from "@db/schema";
import { eq, and } from "drizzle-orm";
import { authenticateSupabaseRequest } from "../context";
import { isConfiguredSuperAdmin } from "./super-admin-identity";
import { canManageCommunity } from "./community-role-authorization";

function hasElevatedPlatformRole(user: Pick<User, "id" | "email" | "role"> | undefined): boolean {
  if (!user) return false;
  return isConfiguredSuperAdmin({ id: user.id, email: user.email }) ||
    user.role === "superadmin" ||
    user.role === "elevated_admin";
}

async function findAccountUser(userId: string): Promise<User> {
  try {
    const accountDb = await getSupabaseDb();
    if (!accountDb) throw new Error("Supabase direct account database is unavailable.");
    const row = await accountDb.query.users.findFirst({ where: eq(users.id, userId) });
    if (row) return row;
  } catch (error) {
    console.warn(`[rbac] Direct Supabase role lookup failed for ${userId}; using service-role REST: ${error instanceof Error ? error.message : "unknown error"}`);
  }

  const { data, error } = await getSupabaseServiceRoleClient()
    .from("users")
    .select("id,email,name,avatar,phone,whatsapp_number,role")
    .eq("id", userId)
    .maybeSingle();
  if (error) throw new AuthorizationError("The account role could not be verified.", 503);
  if (!data) throw new AuthorizationError("The authenticated account profile could not be found.", 401);
  return {
    id: data.id,
    email: data.email ?? null,
    name: data.name ?? null,
    avatar: data.avatar ?? null,
    phone: data.phone ?? null,
    whatsappNumber: data.whatsapp_number ?? null,
    role: data.role ?? "user",
  } as User;
}

export type GroupRole = "teacher" | "assistant_teacher" | "student" | "moderator";
export type CommunityRole = "COMMUNITY_OWNER" | "COMMUNITY_ADMIN" | "COMMUNITY_MODERATOR" | "MEMBER";

export class AuthorizationError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 403) {
    super(message);
    this.name = "AuthorizationError";
    this.statusCode = statusCode;
  }
}

/**
 * Extracts and authenticates the requesting user from headers/cookies.
 */
export async function authenticateRequestUser(req: Request): Promise<User> {
  const user = await authenticateSupabaseRequest(req.headers);
  if (!user) {
    throw new AuthorizationError("Authentication required to access this resource", 401);
  }
  return user;
}

/**
 * Ensures the user has one of the allowed roles within a group (e.g. ['teacher', 'assistant_teacher']).
 */
export async function assertGroupRole(
  userId: string,
  groupId: number,
  allowedRoles: GroupRole[] = ["teacher", "assistant_teacher"]
) {
  if (!Number.isSafeInteger(groupId) || groupId < 1) {
    throw new AuthorizationError("A valid group ID is required", 400);
  }

  const db = await getDb();
  // Group-specific permissions must come from an active membership in this group.
  // Platform-wide roles do not silently become teachers in every Sunday School.
  const membership = await db.query.groupMembers.findFirst({
    where: and(
      eq(groupMembers.groupId, groupId),
      eq(groupMembers.userId, userId),
      eq(groupMembers.status, "active")
    ),
  });

  if (!membership || !allowedRoles.includes(membership.role as GroupRole)) {
    throw new AuthorizationError(
      `Access denied: requires one of [${allowedRoles.join(", ")}] roles in group ${groupId}`,
      403
    );
  }

  return membership;
}

/**
 * Verifies that a user is an active member of the group (any role).
 */
export async function assertGroupMember(userId: string, groupId: number) {
  const db = await getDb();
  const membership = await db.query.groupMembers.findFirst({
    where: and(
      eq(groupMembers.groupId, groupId),
      eq(groupMembers.userId, userId),
      eq(groupMembers.status, "active")
    ),
  });

  if (!membership) {
    throw new AuthorizationError(`You are not a member of group ${groupId}`, 403);
  }

  return membership;
}

/**
 * Ensures the user has community administrator privileges.
 */
export async function assertCommunityAdmin(userId: string, communityId: string) {
  const db = await getDb();

  const userRecord = await findAccountUser(userId);
  if (hasElevatedPlatformRole(userRecord)) {
    return { role: "COMMUNITY_ADMIN" as CommunityRole, status: "active" };
  }

  const membership = await db.query.communityMembers.findFirst({
    where: and(
      eq(communityMembers.communityId, communityId),
      eq(communityMembers.userId, userId),
      eq(communityMembers.status, "active")
    ),
  });

  if (!canManageCommunity(membership)) {
    throw new AuthorizationError(
      `Access denied: Administrator privileges required for community ${communityId}`,
      403
    );
  }

  return membership;
}

/**
 * Ensures the requesting user is an admin or elevated_admin,
 * allowing them to assign Sunday School teachers.
 */
export async function assertCanAssignTeacher(requestingUserId: string): Promise<void> {
  const userRecord = await findAccountUser(requestingUserId);
  if (!hasElevatedPlatformRole(userRecord)) {
    throw new AuthorizationError('Only admins or elevated admins can assign Sunday School teachers', 403);
  }
}

/**
 * Ensures the requesting user can manage a group:
 * either globally as admin/elevated_admin/superadmin, or as a teacher within the group.
 */
export async function assertCanManageGroup(requestingUserId: string, groupId: number): Promise<void> {
  if (!Number.isSafeInteger(groupId) || groupId < 1) {
    throw new AuthorizationError("A valid group ID is required", 400);
  }
  const db = await getDb();
  const group = await db.query.groups.findFirst({
    where: eq(groups.id, groupId),
  });
  if (!group) {
    throw new AuthorizationError(`Group ${groupId} was not found`, 404);
  }

  const userRecord = await findAccountUser(requestingUserId);
  if (hasElevatedPlatformRole(userRecord)) {
    return;
  }

  // Community owners/admins can manage groups only inside their own community.
  const communityMembership = await db.query.communityMembers.findFirst({
    where: and(
      eq(communityMembers.communityId, group.communityId),
      eq(communityMembers.userId, requestingUserId),
      eq(communityMembers.status, 'active'),
    ),
  });
  if (communityMembership && ['COMMUNITY_OWNER', 'COMMUNITY_ADMIN'].includes(communityMembership.role)) {
    return;
  }

  const membership = await db.query.groupMembers.findFirst({
    where: and(
      eq(groupMembers.groupId, groupId),
      eq(groupMembers.userId, requestingUserId),
      eq(groupMembers.status, 'active')
    ),
  });
  if (!membership || !['teacher', 'assistant_teacher'].includes(membership.role)) {
    throw new AuthorizationError(
      `Access denied: teacher, assistant_teacher, or admin role required to manage group ${groupId}`,
      403
    );
  }
}
