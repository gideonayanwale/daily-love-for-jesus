import { eq } from "drizzle-orm";
import * as schema from "@db/schema";
import type { InsertUser, User } from "@db/schema";
import { getNeonDb, getSupabaseDb } from "./connection";
import { getSupabaseServiceRoleClient } from "../lib/supabase";

function mapAccountProfile(row: any): User | undefined {
  if (!row) return undefined;
  return {
    id: row.id,
    email: row.email ?? null,
    name: row.name ?? null,
    avatar: row.avatar ?? null,
    phone: row.phone ?? null,
    whatsappNumber: row.whatsapp_number ?? row.whatsappNumber ?? null,
    role: row.role ?? "user",
    createdAt: row.created_at ? new Date(row.created_at) : row.createdAt ?? new Date(),
    updatedAt: row.updated_at ? new Date(row.updated_at) : row.updatedAt ?? new Date(),
    lastSignInAt: row.last_sign_in_at ? new Date(row.last_sign_in_at) : row.lastSignInAt ?? new Date(),
  } as User;
}

export async function findUserById(id: string): Promise<User | undefined> {
  try {
    const accountDb = await getSupabaseDb();
    if (!accountDb) throw new Error("Supabase account database is unavailable.");
    const rows = await accountDb
      .select()
      .from(schema.users)
      .where(eq(schema.users.id, id))
      .limit(1);
    if (rows[0]) return rows[0] as User;
  } catch (error) {
    console.warn(`[auth] Direct Supabase profile read failed for ${id}; using service-role REST: ${error instanceof Error ? error.message : "unknown error"}`);
  }

  const { data, error } = await getSupabaseServiceRoleClient()
    .from("users")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(`Supabase REST profile lookup failed: ${error.message}`);
  return mapAccountProfile(data);
}

export async function findUserByEmail(email: string): Promise<User | undefined> {
  try {
    const accountDb = await getSupabaseDb();
    if (!accountDb) throw new Error("Supabase account database is unavailable.");
    const rows = await accountDb
      .select()
      .from(schema.users)
      .where(eq(schema.users.email, email))
      .limit(1);
    if (rows[0]) return rows[0] as User;
  } catch (error) {
    console.warn(`[auth] Direct Supabase profile lookup by email failed; using service-role REST: ${error instanceof Error ? error.message : "unknown error"}`);
  }

  const { data, error } = await getSupabaseServiceRoleClient()
    .from("users")
    .select("*")
    .eq("email", email)
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Supabase REST email lookup failed: ${error.message}`);
  return mapAccountProfile(data);
}

export async function upsertUser(data: InsertUser): Promise<User | undefined> {
  const values = { ...data };
  const now = new Date();
  const updateSet: Partial<InsertUser> = {
    lastSignInAt: now,
    updatedAt: now,
    email: data.email,
    name: data.name,
    avatar: data.avatar,
  };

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
    result = rows.at(0) as User | undefined;
    accountWriteSucceeded = true;
  } catch (error) {
    console.warn(`[auth] Direct Supabase profile upsert failed; using service-role REST: ${error instanceof Error ? error.message : "unknown error"}`);
    const rest = getSupabaseServiceRoleClient();
    const { data: inserted, error: insertError } = await rest.from("users").insert({
      id: values.id,
      email: values.email,
      name: values.name,
      avatar: values.avatar,
      phone: values.phone,
      whatsapp_number: values.whatsappNumber,
    }).select("*").maybeSingle();

    if (!insertError) {
      result = mapAccountProfile(inserted);
      accountWriteSucceeded = true;
    } else if (insertError.code === "23505") {
      const { data: updated, error: updateError } = await rest.from("users")
        .update({
          email: values.email,
          name: values.name,
          avatar: values.avatar,
          updated_at: now.toISOString(),
          last_sign_in_at: now.toISOString(),
        })
        .eq("id", values.id)
        .select("*")
        .maybeSingle();
      if (updateError) throw new Error(`Supabase REST profile update failed: ${updateError.message}`);
      result = mapAccountProfile(updated);
      accountWriteSucceeded = Boolean(result);
    } else {
      throw new Error(`Supabase REST profile insert failed: ${insertError.message}`);
    }
  }

  if (accountWriteSucceeded && result) {
    void getNeonDb()
      .then((neonDb) => {
        if (!neonDb) return;
        return neonDb
          .insert(schema.users)
          .values({
            ...values,
            role: result?.role ?? values.role,
          })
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
