import { z } from "zod";
import * as cookie from "cookie";
import { eq } from "drizzle-orm";
import { createRouter, authedQuery, superAdminQuery } from "./middleware";
import { getNeonDb, getSupabaseDb } from "./queries/connection";
import * as schema from "@db/schema";
import { TRPCError } from "@trpc/server";
import { env } from "./lib/env";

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
    .input(z.object({
      userId: z.string().uuid(),
      targetRole: z.enum(["admin", "elevated_admin", "user"]).optional().default("elevated_admin"),
    }))
    .mutation(async ({ ctx, input }) => {
      if (input.userId === ctx.user.id) {
        throw new TRPCError({ code: "FORBIDDEN", message: "You cannot change your own platform role." });
      }
      const baseUrl = env.supabaseUrl.replace(/\/+$/, "");
      const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || env.supabaseServiceRoleKey;
      if (!baseUrl || !serviceKey) {
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Supabase role-management RPC is unavailable." });
      }
      const response = await fetch(`${baseUrl}/rest/v1/rpc/set_platform_user_role`, {
        method: "POST",
        headers: {
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          p_requester_id: ctx.user.id,
          p_target_user_id: input.userId,
          p_target_role: input.targetRole,
        }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw new TRPCError({
          code: response.status === 403 ? "FORBIDDEN" : response.status === 404 ? "NOT_FOUND" : "BAD_REQUEST",
          message: payload?.message || "Platform role change failed.",
        });
      }

      const accountDb = await getSupabaseDb();
      if (!accountDb) {
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Supabase account profile is unavailable." });
      }
      const profile = await accountDb.query.users.findFirst({ where: eq(schema.users.id, input.userId) });
      if (!profile) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Updated account profile could not be loaded." });
      }
      const mirrorDb = await getNeonDb();
      if (mirrorDb) {
        await mirrorDb.insert(schema.users).values(profile).onConflictDoUpdate({
          target: schema.users.id,
          set: {
            email: profile.email,
            name: profile.name,
            avatar: profile.avatar,
            phone: profile.phone,
            whatsappNumber: profile.whatsappNumber,
            role: profile.role,
            updatedAt: profile.updatedAt,
            lastSignInAt: profile.lastSignInAt,
          },
        });
      }
      return { success: true, user: { id: profile.id, role: profile.role }, audit: payload };
    }),
});
