import type { FetchCreateContextFnOptions } from "@trpc/server/adapters/fetch";
import { platformAdminSettings, type User } from "@db/schema";
import { eq } from "drizzle-orm";
import { getSupabaseDb } from "./queries/connection";
import { supabaseAdmin, type SupabaseAuthUser } from "./lib/supabase";
import { isConfiguredSuperAdmin } from "./lib/super-admin-identity";
import { findUserById, upsertUser } from "./queries/users";
import * as cookie from "cookie";

export type TrpcContext = {
  req: Request;
  resHeaders: Headers;
  user?: User;
  isSuperAdmin?: boolean;
  authError?: boolean;
};

export interface VerifiedSupabaseIdentity {
  user: User;
  authUser: SupabaseAuthUser;
}

export async function authenticateSupabaseIdentity(headers: Headers): Promise<VerifiedSupabaseIdentity | undefined> {
  const authHeader = headers.get("authorization");
  let token: string | undefined;

  if (authHeader && authHeader.toLowerCase().startsWith("bearer ")) {
    token = authHeader.substring(7).trim();
  }

  if (!token) {
    const cookies = cookie.parse(headers.get("cookie") || "");
    token = cookies["sb-access-token"] || cookies["daily_love_token"];
  }

  if (!token) return undefined;

  try {
    // authUser is returned by Supabase's /auth/v1/user endpoint after token verification.
    const authUser = await supabaseAdmin.getUser(token);
    if (!authUser?.id) return undefined;

    let dbUser = await findUserById(authUser.id);
    if (!dbUser) {
      dbUser = await upsertUser({
        id: authUser.id,
        email: authUser.email ?? null,
        name: authUser.user_metadata?.full_name ?? authUser.user_metadata?.name ?? null,
        avatar: authUser.user_metadata?.avatar_url ?? null,
        role: "user",
      });
    }

    return dbUser ? { user: dbUser, authUser } : undefined;
  } catch (err) {
    console.error("[auth] Supabase request authentication error:", err);
    return undefined;
  }
}

export async function authenticateSupabaseRequest(headers: Headers): Promise<User | undefined> {
  const identity = await authenticateSupabaseIdentity(headers);
  return identity?.user;
}

export async function createContext(
  opts: FetchCreateContextFnOptions,
): Promise<TrpcContext> {
  const ctx: TrpcContext = { req: opts.req, resHeaders: opts.resHeaders };
  const authHeader = opts.req.headers.get("authorization") ?? "";
  const cookies = cookie.parse(opts.req.headers.get("cookie") || "");
  const suppliedCredential =
    (authHeader.toLowerCase().startsWith("bearer ") && authHeader.substring(7).trim().length > 0) ||
    Boolean(cookies["sb-access-token"] || cookies["daily_love_token"]);

  try {
    const identity = await authenticateSupabaseIdentity(opts.req.headers);
    ctx.user = identity?.user;

    if (suppliedCredential && identity) {
      try {
        const accountDb = await getSupabaseDb();
        if (!accountDb) throw new Error("The account database is unavailable.");
        const settings = await accountDb
          .select({ superAdminUserId: platformAdminSettings.superAdminUserId })
          .from(platformAdminSettings)
          .where(eq(platformAdminSettings.id, "primary"))
          .limit(1);
        ctx.isSuperAdmin = settings[0]?.superAdminUserId
          ? settings[0].superAdminUserId === identity.authUser.id
          : isConfiguredSuperAdmin({
              id: identity.authUser.id,
              email: identity.authUser.email,
            });
      } catch (authorityError) {
        // The authenticated session remains valid for ordinary app usage.
        // Platform privileges fail closed whenever the singleton is unavailable.
        console.error("[auth] Platform authority could not be verified; denying Super Admin privileges:", authorityError);
        ctx.isSuperAdmin = false;
      }
    } else {
      ctx.isSuperAdmin = false;
    }

    ctx.authError = suppliedCredential && !ctx.user;
    if (ctx.authError) ctx.isSuperAdmin = false;
  } catch {
    // Anonymous requests remain public; invalid supplied credentials do not.
    ctx.authError = suppliedCredential;
    ctx.isSuperAdmin = false;
  }
  return ctx;
}
