import { eq, or, sql } from "drizzle-orm";
import * as schema from "@db/schema";
import type { InsertUser, User } from "@db/schema";
import { getNeonDb, getSupabaseDb } from "./connection";

export async function findUserById(id: string): Promise<User | undefined> {
  const accountDb = await getSupabaseDb();
  if (!accountDb) throw new Error("Supabase account database is unavailable.");
  const rows = await accountDb
    .select()
    .from(schema.users)
    .where(eq(schema.users.id, id))
    .limit(1);
  return rows.at(0);
}

export async function findUserByEmail(email: string): Promise<User | undefined> {
  const accountDb = await getSupabaseDb();
  if (!accountDb) throw new Error("Supabase account database is unavailable.");
  const rows = await accountDb
    .select()
    .from(schema.users)
    .where(eq(schema.users.email, email))
    .limit(1);
  return rows.at(0);
}

/**
 * Supabase owns authentication and the canonical account profile. Neon mirrors
 * that profile because it is the primary application-data database and its
 * user-owned tables have foreign keys to users.id.
 *
 * The mirror is deliberately awaited. A successful login must not race the
 * first Neon write that depends on the user's profile row. If Neon is not
 * configured/available, getNeonDb returns null and the application can use its
 * documented Supabase fallback. If a configured Neon connection accepts a
 * client but rejects the profile write, fail this request rather than letting
 * the caller proceed with a missing foreign-key parent.
 */
export async function upsertUser(data: InsertUser): Promise<User | undefined> {
  const values = { ...data };
  const updateSet: Partial<InsertUser> = {
    updatedAt: new Date(),
    email: data.email,
    // Supabase profile fields remain canonical and are never overwritten by
    // request-time auth metadata; the Neon mirror is reconciled separately.
    ...(data.lastSignInAt ? { lastSignInAt: data.lastSignInAt } : {}),
  };

  // Avoid UPDATE triggers and realtime refetch loops for unchanged auth snapshots.
  const conflictCondition = data.lastSignInAt
    ? or(
        sql`${schema.users.email} IS DISTINCT FROM ${data.email}`,
        sql`${schema.users.lastSignInAt} IS DISTINCT FROM ${data.lastSignInAt}`,
      )
    : sql`${schema.users.email} IS DISTINCT FROM ${data.email}`;

  const accountDb = await getSupabaseDb();
  if (!accountDb) throw new Error("Supabase account database is unavailable.");

  const rows = await accountDb
    .insert(schema.users)
    .values(values)
    .onConflictDoUpdate({
      target: schema.users.id,
      set: updateSet,
      setWhere: conflictCondition,
    })
    .returning();
  const result = rows.at(0);
  // The conditional upsert can return no row when another request already
  // provisioned the account. Read canonical state before mirroring so a stale
  // request snapshot can never roll back a newer explicit profile edit.
  const canonicalUser = result ?? (await accountDb
    .select()
    .from(schema.users)
    .where(eq(schema.users.id, data.id))
    .limit(1)).at(0);

  const neonDb = await getNeonDb();
  if (neonDb && canonicalUser) {
    const mirrorUpdateSet: Partial<InsertUser> = {
      updatedAt: canonicalUser.updatedAt,
      email: canonicalUser.email,
      name: canonicalUser.name,
      avatar: canonicalUser.avatar,
      lastSignInAt: canonicalUser.lastSignInAt,
    };
    await neonDb
      .insert(schema.users)
      .values(canonicalUser)
      .onConflictDoUpdate({
        target: schema.users.id,
        set: mirrorUpdateSet,
        // Only mirror a snapshot at least as recent as the Neon row. If a
        // newer profile edit already reached Neon, this stale auth request
        // becomes a no-op instead of reverting it.
        setWhere: sql`${schema.users.updatedAt} <= ${canonicalUser.updatedAt}`,
      });
  }

  return result ?? canonicalUser;
}
