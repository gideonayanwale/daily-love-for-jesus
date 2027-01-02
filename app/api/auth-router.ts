import { z } from "zod";
import * as cookie from "cookie";
import { eq } from "drizzle-orm";
import { createRouter, authedQuery, superAdminQuery } from "./middleware";
import { getNeonDb, getSupabaseDb } from "./queries/connection";
import * as schema from "@db/schema";
import { TRPCError } from "@trpc/server";
import { ensureAdminRingMembership, callPlatformRoleRpc, syncAccountProfileToContentDb } from "./lib/admin-ring";

export const authRouter = createRouter({
  me: authedQuery.query(async (opts) => {
    try {
      await ensureAdminRingMembership(opts.ctx.user.id);
    } catch (error) {
      console.warn("[community] THE RING membership reconciliation failed:", error);
    }
    return { ...opts.ctx.user, isSuperAdmin: opts.ctx.isSuperAdmin === true };
  }),

  updateProfile: authedQuery
    .input(
      z.object({
        name: z.string().trim().min(1).max(255).optional(),
        avatar: z.string().url().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (input.name === undefined && input.avatar === undefined) return ctx.user;
      const changes = {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.avatar !== undefined ? { avatar: input.avatar } : {}),
        updatedAt: new Date(),
      };
      const accountDb = await getSupabaseDb();
      if (!accountDb) {
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Supabase account database is unavailable." });
      }
      const rows = await accountDb.update(schema.users).set(changes)
        .where(eq(schema.users.id, ctx.user.id)).returning();
      const updated = rows[0];
      if (!updated) throw new TRPCError({ code: "NOT_FOUND", message: "Account profile not found." });
      const mirrorDb = await getNeonDb();
      if (mirrorDb && mirrorDb !== accountDb) {
        await mirrorDb.update(schema.users).set(changes).where(eq(schema.users.id, ctx.user.id));
      }
      return updated;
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
      try {
        const result = await callPlatformRoleRpc("set_platform_user_role", {
          p_requester_id: ctx.user.id,
          p_target_user_id: input.userId,
          p_target_role: "elevated_admin",
        });
        await syncAccountProfileToContentDb(input.userId);
        await ensureAdminRingMembership(input.userId);
        return { success: true, user: result };
      } catch (error) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: error instanceof Error ? error.message : "Elevated Admin appointment failed.",
        });
      }
    }),

});
