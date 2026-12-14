import { eq } from "drizzle-orm";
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

export async function upsertUser(data: InsertUser): Promise<User | undefined> {
  const values = { ...data };
  const updateSet: Partial<InsertUser> = {
    lastSignInAt: new Date(),
    updatedAt: new Date(),
    email: data.email,
    name: data.name,
    avatar: data.avatar,
  };

  // ─── Primary DB write ──────────────────────────────────────────────────────
  let result: User | undefined;
  let accountWriteSucceeded = false;
  try {
    const accountDb = await getSupabaseDb();
    if (!accountDb) throw new Error("Supabase account database is unavailable.");
    const rows = await accountDb
      .insert(schema.users)
      .values(values)
      .onConflictDoUpdate({
        target: schema.users.id,
        set: updateSet,
      })
      .returning();
    result = rows.at(0);
    accountWriteSucceeded = true;
  } catch {
    result = await findUserById(values.id);
  }

  // Supabase is the account source of truth; Neon receives a read replica.
  if (accountWriteSucceeded) {
    void getNeonDb()
      .then((neonDb) => {
        if (!neonDb) return;
        return neonDb
          .insert(schema.users)
          .values(values)
          .onConflictDoUpdate({
            target: schema.users.id,
            set: updateSet,
          });
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : "unknown error";
        console.warn("[sync] Secondary DB user mirror failed:", message);
      });
  }

  return result;
}
