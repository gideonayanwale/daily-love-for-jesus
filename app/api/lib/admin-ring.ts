import { eq, and, inArray, notInArray } from "drizzle-orm";
import * as schema from "@db/schema";
import { getDb, getSupabaseDb } from "../queries/connection";
import { env } from "./env";

type PlatformProfile = {
  id: string;
  email: string | null;
  name: string | null;
  avatar: string | null;
  phone: string | null;
  whatsappNumber: string | null;
  role: string | null;
  createdAt: Date | null;
  updatedAt: Date | null;
  lastSignInAt: Date | null;
};

async function supabaseRest<T>(resource: string, init?: RequestInit): Promise<T> {
  if (!env.supabaseUrl || !env.supabaseServiceRoleKey) {
    throw new Error("Supabase service-role REST access is not configured.");
  }
  const response = await fetch(`${env.supabaseUrl.replace(/\/$/, "")}/rest/v1/${resource}`, {
    ...init,
    headers: {
      apikey: env.supabaseServiceRoleKey,
      Authorization: `Bearer ${env.supabaseServiceRoleKey}`,
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const responseText = await response.text();
  let payload: unknown = null;
  if (responseText) {
    try { payload = JSON.parse(responseText); }
    catch { throw new Error(`Supabase returned a non-JSON response (HTTP ${response.status}).`); }
  }
  if (!response.ok) {
    const message = payload && typeof payload === "object" && "message" in payload
      ? String((payload as { message: unknown }).message)
      : `Supabase request failed (HTTP ${response.status}).`;
    throw new Error(message);
  }
  return payload as T;
}

function toDate(value: unknown): Date | null {
  if (!value) return null;
  const parsed = value instanceof Date ? value : new Date(String(value));
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

function mapProfile(row: any): PlatformProfile {
  return {
    id: String(row.id),
    email: row.email ?? null,
    name: row.name ?? null,
    avatar: row.avatar ?? null,
    phone: row.phone ?? null,
    whatsappNumber: row.whatsappNumber ?? row.whatsapp_number ?? null,
    role: row.role ?? "user",
    createdAt: toDate(row.createdAt ?? row.created_at),
    updatedAt: toDate(row.updatedAt ?? row.updated_at),
    lastSignInAt: toDate(row.lastSignInAt ?? row.last_sign_in_at),
  };
}

export async function getActivePlatformSuperAdminId(): Promise<string> {
  const rows = await supabaseRest<Array<{ super_admin_user_id: string }>>(
    "platform_admin_settings?id=eq.primary&select=super_admin_user_id&limit=1",
  );
  const id = rows[0]?.super_admin_user_id;
  if (!id) throw new Error("The primary platform Super Admin setting is missing.");
  return id;
}

/** Resolve authority from the settings pointer; a stale profile or env var is not sufficient. */
export async function getPlatformRole(userId: string, fallbackRole?: string | null): Promise<string> {
  const superAdminId = await getActivePlatformSuperAdminId();
  let profile: PlatformProfile | undefined;
  try {
    const accountDb = await getSupabaseDb();
    if (accountDb) {
      const rows = await accountDb.select({
        id: schema.users.id,
        email: schema.users.email,
        name: schema.users.name,
        avatar: schema.users.avatar,
        phone: schema.users.phone,
        whatsappNumber: schema.users.whatsappNumber,
        role: schema.users.role,
        createdAt: schema.users.createdAt,
        updatedAt: schema.users.updatedAt,
        lastSignInAt: schema.users.lastSignInAt,
      }).from(schema.users).where(eq(schema.users.id, userId)).limit(1);
      if (rows[0]) profile = mapProfile(rows[0]);
    }
  } catch (databaseError) {
    console.warn("[admin-ring] Direct Supabase role read failed; retrying REST:", databaseError);
  }
  if (!profile) {
    const rows = await supabaseRest<any[]>(
      `users?id=eq.${encodeURIComponent(userId)}&select=id,email,name,avatar,phone,whatsapp_number,role,created_at,updated_at,last_sign_in_at&limit=1`,
    );
    if (rows[0]) profile = mapProfile(rows[0]);
  }
  if (superAdminId === userId) return "superadmin";
  const role = profile?.role ?? fallbackRole ?? "user";
  return role === "superadmin" ? "user" : role;
}

export async function getAccountProfile(userId: string): Promise<PlatformProfile | undefined> {
  try {
    const accountDb = await getSupabaseDb();
    if (accountDb) {
      const rows = await accountDb.select({
        id: schema.users.id,
        email: schema.users.email,
        name: schema.users.name,
        avatar: schema.users.avatar,
        phone: schema.users.phone,
        whatsappNumber: schema.users.whatsappNumber,
        role: schema.users.role,
        createdAt: schema.users.createdAt,
        updatedAt: schema.users.updatedAt,
        lastSignInAt: schema.users.lastSignInAt,
      }).from(schema.users).where(eq(schema.users.id, userId)).limit(1);
      if (rows[0]) return mapProfile(rows[0]);
    }
  } catch (databaseError) {
    console.warn("[admin-ring] Direct Supabase profile read failed; retrying REST:", databaseError);
  }
  const rows = await supabaseRest<any[]>(
    `users?id=eq.${encodeURIComponent(userId)}&select=id,email,name,avatar,phone,whatsapp_number,role,created_at,updated_at,last_sign_in_at&limit=1`,
  );
  return rows[0] ? mapProfile(rows[0]) : undefined;
}

export async function syncAccountProfileToContentDb(userId: string): Promise<PlatformProfile | undefined> {
  const profile = await getAccountProfile(userId);
  if (!profile) return undefined;
  const db = await getDb();
  await db.insert(schema.users).values(profile).onConflictDoUpdate({
    target: schema.users.id,
    set: {
      email: profile.email,
      name: profile.name,
      avatar: profile.avatar,
      phone: profile.phone,
      whatsappNumber: profile.whatsappNumber,
      role: profile.role ?? "user",
      updatedAt: profile.updatedAt ?? new Date(),
      lastSignInAt: profile.lastSignInAt,
    },
  });
  return profile;
}

export async function callPlatformRoleRpc(
  functionName: "set_platform_user_role" | "transfer_platform_super_admin",
  args: Record<string, string>,
): Promise<any> {
  return supabaseRest<any>(`rpc/${functionName}`, {
    method: "POST",
    body: JSON.stringify(args),
  });
}

/**
 * THE RING is an existing private group. Membership is derived from platform
 * roles and active Community Owner/Admin assignments; no synthetic accounts
 * are created and Supabase remains the canonical account source.
 */
export async function ensureAdminRingMembership(userId: string): Promise<void> {
  const profile = await getAccountProfile(userId);
  if (!profile) return;

  const db = await getDb();
  const [platformRole, communityAdminRows] = await Promise.all([
    getPlatformRole(userId, profile.role),
    db.select({ id: schema.communityMembers.id }).from(schema.communityMembers).where(and(
      eq(schema.communityMembers.userId, userId),
      eq(schema.communityMembers.status, "active"),
      inArray(schema.communityMembers.role, ["COMMUNITY_OWNER", "COMMUNITY_ADMIN"]),
    )).limit(1),
  ]);
  const isPlatformAdmin = ["superadmin", "elevated_admin", "admin"].includes(platformRole);
  const isCommunityAdmin = communityAdminRows.length > 0;

  const platformCommunity = await db.query.communities.findFirst({
    where: and(
      eq(schema.communities.slug, "daily-love-for-jesus-platform"),
      eq(schema.communities.status, "active"),
    ),
  });
  if (!platformCommunity) {
    console.warn("[THE RING] Active Daily Love for Jesus Platform community was not found.");
    return;
  }

  let ring = await db.query.groups.findFirst({
    where: and(
      eq(schema.groups.communityId, platformCommunity.id),
      eq(schema.groups.name, "THE RING"),
    ),
  });
  if (!ring) {
    const inserted = await db.insert(schema.groups).values({
      communityId: platformCommunity.id,
      name: "THE RING",
      slug: "the-ring",
      description: "Private coordination space for Daily Love for Jesus administrators.",
      category: "Admin Operations",
      joinMethod: "invite_only",
      privacySetting: "private",
      status: "active",
      createdBy: null,
    }).returning();
    ring = inserted[0];
  }

  if (!isPlatformAdmin && !isCommunityAdmin) {
    await db.update(schema.groupMembers)
      .set({ status: "removed" })
      .where(and(
        eq(schema.groupMembers.groupId, ring.id),
        eq(schema.groupMembers.userId, userId),
      ));
    return;
  }

  await syncAccountProfileToContentDb(userId);
  await db.insert(schema.groupMembers).values({
    groupId: ring.id,
    userId,
    role: "moderator",
    status: "active",
  }).onConflictDoUpdate({
    target: [schema.groupMembers.groupId, schema.groupMembers.userId],
    set: { status: "active", role: "moderator" },
  });
}

export async function ensureAllAdminRingMemberships(): Promise<void> {
  const db = await getDb();
  let accountUsers: Array<{ id: string; role: string | null }> = [];
  try {
    const accountDb = await getSupabaseDb();
    if (accountDb) {
      accountUsers = await accountDb.select({
        id: schema.users.id,
        role: schema.users.role,
      }).from(schema.users);
    }
  } catch (databaseError) {
    console.warn("[admin-ring] Direct Supabase directory read failed; retrying REST:", databaseError);
  }
  if (!accountUsers.length) {
    const rows = await supabaseRest<Array<{ id: string; role: string | null }>>(
      "users?select=id,role&order=id.asc",
    );
    accountUsers = rows.map((row) => ({ id: row.id, role: row.role ?? "user" }));
  }

  const [communityAdmins, superAdminId] = await Promise.all([
    db.select({ userId: schema.communityMembers.userId }).from(schema.communityMembers).where(and(
      eq(schema.communityMembers.status, "active"),
      inArray(schema.communityMembers.role, ["COMMUNITY_OWNER", "COMMUNITY_ADMIN"]),
    )),
    getActivePlatformSuperAdminId(),
  ]);
  const communityAdminIds = new Set(communityAdmins.map((row) => row.userId));
  const administratorIds = new Set(accountUsers
    .filter((row) => ["elevated_admin", "admin"].includes(row.role ?? "") || communityAdminIds.has(row.id))
    .map((row) => row.id));
  administratorIds.add(superAdminId);
  for (const id of administratorIds) await ensureAdminRingMembership(id);

  // A role revocation or Community Owner replacement must also remove the
  // previous administrator from the private Ring, even if they do not sign in.
  const platformCommunity = await db.query.communities.findFirst({
    where: and(
      eq(schema.communities.slug, "daily-love-for-jesus-platform"),
      eq(schema.communities.status, "active"),
    ),
  });
  if (platformCommunity) {
    const ring = await db.query.groups.findFirst({
      where: and(
        eq(schema.groups.communityId, platformCommunity.id),
        eq(schema.groups.name, "THE RING"),
      ),
    });
    if (ring) {
      await db.update(schema.groupMembers)
        .set({ status: "removed" })
        .where(and(
          eq(schema.groupMembers.groupId, ring.id),
          notInArray(schema.groupMembers.userId, [...administratorIds]),
        ));
    }
  }
}

