import { eq } from "drizzle-orm";
import * as schema from "@db/schema";
import type { InsertUser, User } from "@db/schema";
import { getDb, getNeonDb, getSupabaseDb } from "./connection";

export async function findUserById(id: string): Promise<User | undefined> {
  const rows = await (await getDb())
    .select()
    .from(schema.users)
    .where(eq(schema.users.id, id))
    .limit(1);
  return rows.at(0);
}

export async function findUserByEmail(email: string): Promise<User | undefined> {
  const rows = await (await getDb())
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
  let primaryDb: Awaited<ReturnType<typeof getDb>> | undefined;
  try {
    primaryDb = await getDb();
    const rows = await primaryDb
      .insert(schema.users)
      .values(values)
      .onConflictDoUpdate({
        target: schema.users.id,
        set: updateSet,
      })
      .returning();
    result = rows.at(0);
  } catch {
    result = await findUserById(values.id);
  }

  // ─── Mirror write to the secondary DB (fire-and-forget) ───────────────────
  // Ensures user record exists in both Neon AND Supabase Postgres regardless
  // of which one is the primary.
  if (primaryDb) {
    void Promise.all([getNeonDb(), getSupabaseDb()])
      .then(([neonDb, supabaseDb]) => {
        const secondaryDb = primaryDb === neonDb ? supabaseDb : neonDb;
        if (!secondaryDb || secondaryDb === primaryDb) return;
        return secondaryDb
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
