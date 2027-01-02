import type { FetchCreateContextFnOptions } from "@trpc/server/adapters/fetch";
import type { User } from "@db/schema";
import { supabaseAdmin, type SupabaseAuthUser } from "./lib/supabase";
import { findUserById, upsertUser } from "./queries/users";
import { getPlatformRole } from "./lib/admin-ring";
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

    const existingUser = await findUserById(authUser.id);
    const signInTimestamp = authUser.last_sign_in_at
      ? new Date(authUser.last_sign_in_at)
      : undefined;
    const lastSignInAt =
      signInTimestamp &&
      Number.isFinite(signInTimestamp.getTime()) &&
      signInTimestamp.getTime() !== existingUser?.lastSignInAt?.getTime()
        ? signInTimestamp
        : undefined;
    // Reconcile on every verified request, not only first signup. This repairs
    // a previously missed Neon mirror and awaits it before protected routes run.
    // Only pass Supabase's verified sign-in time; never use the request time.
    const dbUser = await upsertUser({
      id: authUser.id,
      email: authUser.email ?? existingUser?.email ?? null,
      // The Supabase public.users profile is canonical after provisioning.
      // Auth user_metadata can be stale after an in-app profile edit.
      name: existingUser
        ? existingUser.name
        : authUser.user_metadata?.full_name ?? authUser.user_metadata?.name ?? null,
      avatar: existingUser
        ? existingUser.avatar
        : authUser.user_metadata?.avatar_url ?? null,
      role: existingUser?.role ?? "user",
      createdAt: existingUser?.createdAt,
      ...(lastSignInAt && Number.isFinite(lastSignInAt.getTime())
        ? { lastSignInAt }
        : {}),
    });

    // A concurrent first request may have inserted the same profile after our initial lookup.
    const resolvedUser = dbUser ?? existingUser ?? await findUserById(authUser.id);
    return resolvedUser ? { user: resolvedUser, authUser } : undefined;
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
    ctx.isSuperAdmin = false;
    if (suppliedCredential && identity) {
      try {
        ctx.isSuperAdmin = (await getPlatformRole(identity.user.id, identity.user.role)) === "superadmin";
      } catch (authorityError) {
        // The current Super Admin pointer must be verified; a settings outage
        // removes Super Admin access but does not make a valid member session invalid.
        console.warn("[auth] Platform authority could not be verified:", authorityError);
        ctx.isSuperAdmin = false;
      }
    }
    ctx.authError = suppliedCredential && !ctx.user;
    if (ctx.authError) ctx.isSuperAdmin = false;
  } catch {
    // Anonymous requests remain public; invalid supplied credentials do not.
    ctx.authError = suppliedCredential;
  }
  return ctx;
}
