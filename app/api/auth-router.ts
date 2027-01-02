import { z } from "zod";
import * as cookie from "cookie";
import { eq } from "drizzle-orm";
import { createRouter, authedQuery, superAdminQuery } from "./middleware";
import { upsertUser } from "./queries/users";
import { getNeonDb } from "./queries/connection";
import { getSupabaseServiceRoleClient } from "./lib/supabase";
import * as schema from "@db/schema";
import { TRPCError } from "@trpc/server";

export const authRouter = createRouter({
  me: authedQuery.query((opts) => ({ ...opts.ctx.user, isSuperAdmin: opts.ctx.isSuperAdmin === true })),

  updateProfile: authedQuery
    .input(
      z.object({
        name: z.string().trim().min(1).max(255).optional(),
        avatar: z.string().url().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const updated = await upsertUser({
        id: ctx.user.id,
        email: ctx.user.email,
        name: input.name ?? ctx.user.name,
        avatar: input.avatar ?? ctx.user.avatar,
        role: ctx.user.role,
      });
      return updated ?? ctx.user;
    }),

  logout: authedQuery.mutation(async ({ ctx }) => {
    for (const name of ["sb-access-token", "daily_love_token"]) {
      ctx.resHeaders.append(
        "set-cookie",
        cookie.serialize(name, "", { path: "/", maxAge: 0, httpOnly: true, sameSite: "lax", secure: true }),
      );
    }
    return { success: true };
  }),

  promoteToElevatedAdmin: superAdminQuery
    .input(z.object({ userId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      if (input.userId === ctx.user.id || input.userId === process.env.ADMIN_USER_ID) {
        throw new TRPCError({ code: "FORBIDDEN", message: "The Super Admin account cannot be changed through this operation." });
      }
      const accountRest = getSupabaseServiceRoleClient();
      const { data: existing, error: lookupError } = await accountRest.from("users")
        .select("id,role")
        .eq("id", input.userId)
        .maybeSingle();
      if (lookupError) {
        throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "The target account role could not be verified." });
      }
      if (!existing) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Target user not found." });
      }
      if (!["user", "elevated_admin"].includes(existing.role)) {
        throw new TRPCError({ code: "FORBIDDEN", message: "This account's platform role cannot be changed through this operation." });
      }
      const { data: updated, error: updateError } = await accountRest.rpc("set_platform_user_role", {
        p_requester_id: ctx.user.id,
        p_target_user_id: input.userId,
        p_target_role: "elevated_admin",
      });
      if (updateError) {
        throw new TRPCError({
          code: updateError.code === "42501" ? "FORBIDDEN" : "SERVICE_UNAVAILABLE",
          message: updateError.message,
        });
      }
      const secondaryDb = await getNeonDb();
      if (secondaryDb) {
        await secondaryDb.update(schema.users)
          .set({ role: "elevated_admin", updatedAt: new Date() })
          .where(eq(schema.users.id, input.userId));
      }
      return { success: true, user: updated };
    }),
});
